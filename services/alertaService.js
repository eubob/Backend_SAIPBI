"use strict";

/**
 * Alertas operacionais (FEAT 14).
 *
 * As regras são as mesmas das telas (posição, sugestão de compra e compras).
 * Cada problema vira uma OCORRÊNCIA persistida na tabela `alerta`, por tipo e
 * produto (ou compra):
 *
 *   - aparece pela primeira vez  → nova linha ABERTA (primeiro_em = agora)
 *   - continua na verificação    → mesma linha; ultimo_em e verificacoes sobem
 *   - some na verificação        → linha RESOLVIDA (resolvido_em = agora)
 *   - volta depois de resolvido  → nova ocorrência
 *
 * A deduplicação é garantida no banco (índice único em empresa + chave_aberta)
 * e a verificação roda numa transação com a empresa travada, então duas
 * consultas simultâneas não abrem o mesmo alerta duas vezes.
 *
 * A verificação acontece quando alguém consulta os alertas (sininho ou
 * central) ou pede POST /alertas/sincronizar. Agendamento é evolução: o
 * primeiro_em é o momento da primeira verificação que viu o problema.
 */

const { Op, fn, col } = require("sequelize");
const AppError = require("../utils/AppError");
const { sequelize, Alerta, Compra, Fornecedor, Empresa, Usuario } = require("../models");
const consulta = require("./estoqueConsultaService");
const sugestaoCompra = require("./sugestaoCompraService");
const auditoria = require("./auditoriaService");
const { validarDataISO } = require("../utils/datas");

const PERFIS_GESTAO = ["Administrador", "Gestor"];
// Tipos que só interessam a quem decide compra e corrige saldo.
const TIPOS_GESTAO = new Set(["COMPRA_SUGERIDA", "REPOSICAO_PROXIMA", "SALDO_DIVERGENTE"]);
const DIAS_ALERTA_REPOSICAO = 3;
const ORDEM = { ALTA: 0, MEDIA: 1, BAIXA: 2 };

const TIPOS = {
  SEM_ESTOQUE: { rotulo: "Sem estoque", link: "/app/estoque/controle?status=SEM_ESTOQUE" },
  ABAIXO_MINIMO: { rotulo: "Abaixo do mínimo", link: "/app/estoque/controle?status=ABAIXO_MINIMO" },
  ACIMA_MAXIMO: { rotulo: "Acima do máximo", link: "/app/estoque/controle?status=ACIMA_MAXIMO" },
  COMPRA_SUGERIDA: { rotulo: "Precisa de compra", link: "/app/estoque/sugestao-compra" },
  REPOSICAO_PROXIMA: { rotulo: "Reposição próxima", link: "/app/estoque/sugestao-compra" },
  SALDO_DIVERGENTE: { rotulo: "Saldo diferente do razão", link: "/app/estoque/controle?divergencia=1" },
  COMPRA_ATRASADA: { rotulo: "Compra atrasada", link: "/app/estoque/compras?status=ABERTA" },
};

/** "A, B, C e mais 2" com no máximo 3 nomes. */
function listaNomes(nomes) {
  const primeiros = nomes.slice(0, 3).join(", ");
  return nomes.length > 3 ? `${primeiros} e mais ${nomes.length - 3}` : primeiros;
}

const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
const produtos = (n) => plural(n, "produto", "produtos");
const dataBR = (iso) => String(iso).slice(0, 10).split("-").reverse().join("/");
const corta = (t, n) => (t && t.length > n ? `${t.slice(0, n - 1)}…` : t);

function deProduto(tipo, p, severidade, descricao, extra = {}) {
  return {
    tipo,
    severidade,
    referencia_tipo: "PRODUTO",
    referencia_id: p.id,
    titulo: corta(`${TIPOS[tipo].rotulo}: ${p.nome}`, 160),
    descricao: corta(descricao, 255),
    link: TIPOS[tipo].link,
    dados: { nome: p.nome, sku: p.sku, ...extra },
  };
}

const transitoTexto = (p) => (p.em_transito > 0 ? ` ${p.em_transito} em trânsito.` : "");

/** Regras atuais → lista de ocorrências (sem gravar nada). */
async function avaliar(empresaId, agora = new Date()) {
  const hoje = agora.toISOString().slice(0, 10);
  const [posicao, atrasadas] = await Promise.all([
    consulta.posicao(empresaId),
    Compra.findAll({
      attributes: ["id", "data_prevista"],
      where: { empresa_id: empresaId, status: ["PEDIDA", "PARCIAL"], data_prevista: { [Op.lt]: hoje } },
      include: [{ model: Fornecedor, as: "fornecedor", attributes: ["razao_social"] }],
      order: [["data_prevista", "ASC"]],
    }),
  ]);
  const sugestao = await sugestaoCompra.sugestoes(empresaId, agora, { itens: posicao });

  const ocorrencias = [];
  for (const p of posicao) {
    const fatos = { saldo: p.saldo, em_transito: p.em_transito };
    if (p.status === "SEM_ESTOQUE")
      ocorrencias.push(deProduto("SEM_ESTOQUE", p, "ALTA", `Saldo ${p.saldo}.${transitoTexto(p)}`, fatos));
    else if (p.status === "ABAIXO_MINIMO")
      ocorrencias.push(
        deProduto("ABAIXO_MINIMO", p, "MEDIA", `Saldo ${p.saldo}, mínimo ${p.regras_estoque.minimo?.valor ?? "—"}.${transitoTexto(p)}`, fatos),
      );
    else if (p.status === "ACIMA_MAXIMO")
      ocorrencias.push(
        deProduto("ACIMA_MAXIMO", p, "BAIXA", `Saldo ${p.saldo}, máximo ${p.regras_estoque.maximo?.valor ?? "—"}. Capital parado.`, fatos),
      );
    if (p.divergencia !== 0)
      ocorrencias.push(
        deProduto("SALDO_DIVERGENTE", p, "ALTA", `Cadastro ${p.saldo}, razão ${p.saldo_razao}. A sugestão ignora o produto até corrigir.`, {
          saldo: p.saldo,
          saldo_razao: p.saldo_razao,
        }),
      );
  }
  for (const i of sugestao.itens)
    ocorrencias.push(
      deProduto(
        "COMPRA_SUGERIDA",
        i.produto,
        i.prioridade === "ALTA" ? "ALTA" : "MEDIA",
        i.quantidade_sugerida ? `Sugestão de ${i.quantidade_sugerida} un. Prioridade ${i.prioridade.toLowerCase()}.` : `Prioridade ${i.prioridade.toLowerCase()}; defina o fornecedor para calcular a quantidade.`,
        { prioridade: i.prioridade },
      ),
    );
  for (const r of sugestao.proximas_reposicoes.filter((x) => x.dias_ate_pedido <= DIAS_ALERTA_REPOSICAO))
    ocorrencias.push(
      deProduto("REPOSICAO_PROXIMA", r.produto, "BAIXA", `Atinge o ponto de pedido em ${r.dias_ate_pedido} dia(s) (${dataBR(r.data_estimada)}).`, {
        dias_ate_pedido: r.dias_ate_pedido,
      }),
    );
  for (const c of atrasadas) {
    const fornecedor = c.fornecedor?.razao_social ?? "Fornecedor";
    ocorrencias.push({
      tipo: "COMPRA_ATRASADA",
      severidade: "MEDIA",
      referencia_tipo: "COMPRA",
      referencia_id: c.id,
      titulo: corta(`Compra #${c.id} atrasada`, 160),
      descricao: corta(`${fornecedor}. Prevista para ${dataBR(c.data_prevista)}.`, 255),
      link: TIPOS.COMPRA_ATRASADA.link,
      dados: { nome: fornecedor, data_prevista: c.data_prevista },
    });
  }
  return ocorrencias.map((o) => ({ ...o, chave: `${o.tipo}:${o.referencia_tipo}:${o.referencia_id}` }));
}

const mudou = (a, o) =>
  a.severidade !== o.severidade ||
  a.titulo !== o.titulo ||
  a.descricao !== o.descricao ||
  JSON.stringify(a.dados) !== JSON.stringify(o.dados);

/**
 * Grava o resultado da verificação: abre, mantém ou resolve ocorrências.
 * @returns {{ verificado_em, abertos, novos, mantidos, resolvidos }}
 */
async function sincronizar(empresaId, agora = new Date()) {
  const atuais = await avaliar(empresaId, agora);
  return sequelize.transaction(async (transaction) => {
    // Serializa verificações da mesma empresa (evita abrir o mesmo alerta duas vezes).
    await Empresa.findByPk(empresaId, { attributes: ["id"], lock: transaction.LOCK.UPDATE, transaction });
    const abertos = await Alerta.findAll({ where: { empresa_id: empresaId, status: "ABERTO" }, transaction });
    const porChave = new Map(abertos.map((a) => [a.chave, a]));
    const vistos = new Set();
    const semMudanca = [];
    let novos = 0;
    for (const o of atuais) {
      vistos.add(o.chave);
      const existente = porChave.get(o.chave);
      if (!existente) {
        await Alerta.create(
          { ...o, empresa_id: empresaId, chave_aberta: o.chave, status: "ABERTO", primeiro_em: agora, ultimo_em: agora, verificacoes: 1 },
          { transaction },
        );
        novos += 1;
      } else if (mudou(existente, o)) {
        await existente.update(
          {
            severidade: o.severidade,
            titulo: o.titulo,
            descricao: o.descricao,
            link: o.link,
            dados: o.dados,
            ultimo_em: agora,
            verificacoes: existente.verificacoes + 1,
          },
          { transaction },
        );
      } else semMudanca.push(existente.id);
    }
    if (semMudanca.length)
      await Alerta.update(
        { ultimo_em: agora, verificacoes: sequelize.literal("verificacoes + 1") },
        { where: { id: semMudanca }, transaction },
      );
    const resolver = abertos.filter((a) => !vistos.has(a.chave)).map((a) => a.id);
    if (resolver.length)
      await Alerta.update(
        { status: "RESOLVIDO", chave_aberta: null, resolvido_em: agora },
        { where: { id: resolver }, transaction },
      );
    return {
      verificado_em: agora.toISOString(),
      abertos: atuais.length,
      novos,
      mantidos: atuais.length - novos,
      resolvidos: resolver.length,
    };
  });
}

/** Agrupa as ocorrências abertas por tipo para o sininho. */
function agrupar(abertos) {
  const porTipo = new Map();
  for (const a of abertos) porTipo.set(a.tipo, [...(porTipo.get(a.tipo) || []), a]);
  const grupos = [];
  for (const [tipo, lista] of porTipo) {
    const n = lista.length;
    const nomes = listaNomes(lista.map((a) => a.dados?.nome ?? `#${a.referencia_id}`));
    const severidade = lista.map((a) => a.severidade).sort((x, y) => ORDEM[x] - ORDEM[y])[0];
    const comTransito = lista.filter((a) => a.dados?.em_transito > 0).length;
    const reconhecidos = lista.filter((a) => a.reconhecido_em).length;
    let titulo;
    let descricao = nomes;
    if (tipo === "SEM_ESTOQUE") titulo = `${produtos(n)} sem estoque`;
    else if (tipo === "ABAIXO_MINIMO") titulo = `${produtos(n)} abaixo do mínimo`;
    else if (tipo === "ACIMA_MAXIMO") {
      titulo = `${produtos(n)} acima do máximo`;
      descricao = `${nomes}. Capital parado em estoque.`;
    } else if (tipo === "COMPRA_SUGERIDA") {
      titulo = `${produtos(n)} ${n === 1 ? "precisa" : "precisam"} de compra`;
      descricao = `${nomes}. Veja a sugestão calculada.`;
    } else if (tipo === "REPOSICAO_PROXIMA")
      titulo = `${produtos(n)} ${n === 1 ? "atinge" : "atingem"} o ponto de pedido em até ${DIAS_ALERTA_REPOSICAO} dias`;
    else if (tipo === "SALDO_DIVERGENTE") {
      titulo = `${produtos(n)} com saldo diferente do razão`;
      descricao = `${nomes}. A sugestão de compra ignora esses produtos até a correção.`;
    } else if (tipo === "COMPRA_ATRASADA") {
      titulo = `${plural(n, "compra", "compras")} com entrega atrasada`;
      const maisAntiga = lista.map((a) => a.dados?.data_prevista).sort()[0];
      descricao = `${listaNomes([...new Set(lista.map((a) => a.dados?.nome))])}. A mais antiga era prevista para ${dataBR(maisAntiga)}.`;
    }
    if (comTransito && ["SEM_ESTOQUE", "ABAIXO_MINIMO"].includes(tipo)) {
      const quem = comTransito < n ? `${comTransito} já ${comTransito === 1 ? "tem" : "têm"}` : n === 1 ? "Já tem" : "Todos já têm";
      descricao = `${descricao}. ${quem} compra em trânsito.`;
    }
    if (reconhecidos) descricao = `${descricao} ${reconhecidos} já reconhecido(s) pela gestão.`;
    grupos.push({
      // Muda quando entra uma ocorrência nova: volta a aparecer como não lido.
      id: `${tipo}:${lista.map((a) => a.id).sort((x, y) => x - y).join(",")}`,
      tipo,
      quantidade: n,
      severidade,
      titulo,
      descricao,
      link: TIPOS[tipo].link,
      ocorrencias: lista.map((a) => a.id),
    });
  }
  return grupos.sort((a, b) => ORDEM[a.severidade] - ORDEM[b.severidade]);
}

/**
 * Sininho: verifica, grava e devolve os alertas abertos agrupados por tipo.
 * @param {string} perfil Operador não vê os alertas de compra e de saldo divergente.
 */
async function listar(empresaId, perfil, agora = new Date()) {
  const verificacao = await sincronizar(empresaId, agora);
  const abertos = await Alerta.findAll({ where: { empresa_id: empresaId, status: "ABERTO" }, order: [["id", "ASC"]] });
  const visiveis = PERFIS_GESTAO.includes(perfil) ? abertos : abertos.filter((a) => !TIPOS_GESTAO.has(a.tipo));
  return { gerado_em: verificacao.verificado_em, alertas: agrupar(visiveis) };
}

function inteiro(v, campo, min, max) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new AppError(400, `${campo} inválido.`);
  return n;
}

/** Central de alertas (Admin/Gestor): ocorrências com filtros e resumo do período. */
async function ocorrencias(empresaId, filtros = {}, agora = new Date()) {
  const verificacao = await sincronizar(empresaId, agora);
  const pagina = filtros.pagina ? inteiro(filtros.pagina, "pagina", 1, 100000) : 1;
  const porPagina = filtros.por_pagina ? inteiro(filtros.por_pagina, "por_pagina", 1, 100) : 25;
  const where = { empresa_id: empresaId };
  if (filtros.status) {
    if (!["ABERTO", "RESOLVIDO"].includes(filtros.status)) throw new AppError(400, "status deve ser ABERTO ou RESOLVIDO.");
    where.status = filtros.status;
  }
  if (filtros.tipo) {
    if (!TIPOS[filtros.tipo]) throw new AppError(400, "tipo inválido.");
    where.tipo = filtros.tipo;
  }
  if (filtros.reconhecido === "1") where.reconhecido_em = { [Op.ne]: null };
  if (filtros.reconhecido === "0") where.reconhecido_em = null;
  for (const campo of ["inicio", "fim"])
    if (filtros[campo]) validarDataISO(filtros[campo], campo);
  const periodo = {};
  if (filtros.inicio) periodo[Op.gte] = new Date(`${filtros.inicio}T00:00:00Z`);
  if (filtros.fim) periodo[Op.lt] = new Date(Date.parse(`${filtros.fim}T00:00:00Z`) + 86400000);
  if (filtros.inicio || filtros.fim) where.primeiro_em = periodo;

  const { rows, count } = await Alerta.findAndCountAll({
    where,
    include: [{ model: Usuario, as: "reconhecedor", attributes: ["id", "nome"] }],
    order: [
      ["status", "ASC"],
      [sequelize.literal("FIELD(severidade, 'ALTA', 'MEDIA', 'BAIXA')"), "ASC"],
      ["primeiro_em", "DESC"],
      ["id", "DESC"],
    ],
    limit: porPagina,
    offset: (pagina - 1) * porPagina,
  });

  const doPeriodo = { empresa_id: empresaId, ...(filtros.inicio || filtros.fim ? { primeiro_em: periodo } : {}) };
  const [porTipo, resolvidos] = await Promise.all([
    Alerta.findAll({
      attributes: ["tipo", [fn("COUNT", col("id")), "abertos"], [fn("SUM", sequelize.literal("reconhecido_em IS NOT NULL")), "reconhecidos"]],
      where: { empresa_id: empresaId, status: "ABERTO" },
      group: ["tipo"],
      raw: true,
    }),
    Alerta.findAll({
      attributes: [
        [fn("COUNT", col("id")), "ocorrencias"],
        [fn("SUM", sequelize.literal("status = 'RESOLVIDO'")), "resolvidos"],
        [fn("AVG", sequelize.literal("CASE WHEN status = 'RESOLVIDO' THEN TIMESTAMPDIFF(MINUTE, primeiro_em, resolvido_em) END")), "minutos"],
      ],
      where: doPeriodo,
      raw: true,
    }),
  ]);
  const r = resolvidos[0] || {};
  return {
    verificacao,
    pagina,
    por_pagina: porPagina,
    total: count,
    itens: rows.map((a) => ({
      id: a.id,
      tipo: a.tipo,
      rotulo_tipo: TIPOS[a.tipo]?.rotulo ?? a.tipo,
      severidade: a.severidade,
      status: a.status,
      referencia_tipo: a.referencia_tipo,
      referencia_id: a.referencia_id,
      titulo: a.titulo,
      descricao: a.descricao,
      link: a.link,
      dados: a.dados,
      primeiro_em: a.primeiro_em,
      ultimo_em: a.ultimo_em,
      verificacoes: a.verificacoes,
      resolvido_em: a.resolvido_em,
      reconhecido_em: a.reconhecido_em,
      reconhecido_por: a.reconhecedor ? { id: a.reconhecedor.id, nome: a.reconhecedor.nome } : null,
      observacao: a.observacao,
    })),
    resumo: {
      abertos: porTipo.reduce((t, x) => t + Number(x.abertos), 0),
      abertos_reconhecidos: porTipo.reduce((t, x) => t + Number(x.reconhecidos || 0), 0),
      abertos_por_tipo: porTipo
        .map((x) => ({ tipo: x.tipo, rotulo: TIPOS[x.tipo]?.rotulo ?? x.tipo, abertos: Number(x.abertos) }))
        .sort((a, b) => b.abertos - a.abertos),
      ocorrencias_periodo: Number(r.ocorrencias || 0),
      resolvidos_periodo: Number(r.resolvidos || 0),
      horas_ate_resolver_media: r.minutos === null || r.minutos === undefined ? null : Math.round((Number(r.minutos) / 60) * 10) / 10,
    },
    tipos: Object.entries(TIPOS).map(([valor, t]) => ({ valor, rotulo: t.rotulo })),
    limitacoes: [
      "Os alertas são verificados quando alguém abre o sininho ou a central (não há agendamento): o início registrado é a primeira verificação que viu o problema.",
      "Um problema resolvido e que volta depois abre uma nova ocorrência.",
      "Reconhecer não resolve: a ocorrência só fecha quando a regra deixa de valer.",
    ],
  };
}

/** Gestão registra que viu e está tratando a ocorrência (não fecha o alerta). */
async function reconhecer(auth, id, body = {}) {
  const alertaId = inteiro(id, "id", 1, Number.MAX_SAFE_INTEGER);
  const observacao = body.observacao === undefined || body.observacao === null ? null : String(body.observacao).trim();
  if (observacao && observacao.length > 255) throw new AppError(400, "observacao pode ter no máximo 255 caracteres.");
  return sequelize.transaction(async (transaction) => {
    const alerta = await Alerta.findOne({
      where: { id: alertaId, empresa_id: auth.empresaId },
      lock: transaction.LOCK.UPDATE,
      transaction,
    });
    if (!alerta) throw new AppError(404, "Alerta não encontrado nesta empresa.");
    if (alerta.status !== "ABERTO") throw new AppError(409, "Este alerta já foi resolvido.");
    if (alerta.reconhecido_em) throw new AppError(409, "Este alerta já foi reconhecido.");
    const agora = new Date();
    await alerta.update({ reconhecido_por: auth.usuarioId, reconhecido_em: agora, observacao: observacao || null }, { transaction });
    await auditoria.registrar(
      {
        empresaId: auth.empresaId,
        usuarioId: auth.usuarioId,
        acao: "ALERTA.RECONHECER",
        entidade: "ALERTA",
        entidadeId: alerta.id,
        descricao: `Reconheceu o alerta #${alerta.id} (${alerta.titulo}).`.slice(0, 255),
        dados: { tipo: alerta.tipo, chave: alerta.chave, observacao },
      },
      transaction,
    );
    return { id: alerta.id, reconhecido_em: agora, reconhecido_por: auth.usuarioId, observacao: observacao || null };
  });
}

module.exports = { listar, sincronizar, ocorrencias, reconhecer, listaNomes };
