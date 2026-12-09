"use strict";

/**
 * Inventário por contagem (complemento da FEAT 03).
 *
 *   1. A gestão abre um inventário (todos os produtos ativos, uma categoria
 *      ou uma lista). Só um inventário aberto por empresa.
 *   2. Qualquer perfil conta. A contagem é cega para o Operador: enquanto o
 *      inventário está aberto ele não vê o saldo do sistema nem a diferença.
 *      Cada contagem guarda o saldo do sistema naquele momento.
 *   3. A gestão decide cada contagem: APROVAR lança a diferença no razão
 *      (ajuste com motivo CONTAGEM, idempotente por item), MANTER deixa o
 *      saldo como está e RECONTAR pede outra contagem.
 *   4. Fechar exige que toda contagem tenha decisão; o que não foi contado
 *      vira NAO_CONTADO. O resumo (acurácia e diferenças) fica gravado.
 *
 * A diferença aprovada é `contada − saldo na contagem`, aplicada sobre o
 * saldo atual: vendas e recebimentos feitos depois da contagem continuam
 * valendo.
 */

const { Op, Transaction, UniqueConstraintError } = require("sequelize");
const AppError = require("../utils/AppError");
const { sequelize, Inventario, ItemInventario, Produto, Categoria, Usuario } = require("../models");
const auditoria = require("./auditoriaService");
const { registrarAjuste } = require("./movimentacaoService");
const { centavos } = require("../utils/valores");

const ESCOPOS = ["TODOS", "CATEGORIA", "PRODUTOS"];
const DECISOES = { APROVAR: "APROVADO", MANTER: "MANTIDO", RECONTAR: "RECONTAR" };
const DECIDIDOS = ["APROVADO", "MANTIDO"];
const CONTAVEIS = ["PENDENTE", "RECONTAR", "CONTADO"];
const MAX_ITENS_POR_ENVIO = 500;
const MAX_PRODUTOS = 5000;

const objeto = (body) => {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new AppError(400, "Informe um objeto JSON.");
  return body;
};
const inteiro = (v, campo, min = 1, max = 2147483647) => {
  if (!Number.isInteger(v) || v < min || v > max) throw new AppError(400, `${campo} deve ser um número inteiro entre ${min} e ${max}.`);
  return v;
};
const texto = (v, campo, max, obrigatorio = false) => {
  const t = v == null ? "" : String(v).trim();
  if (obrigatorio && !t) throw new AppError(400, `Informe ${campo}.`);
  if (t.length > max) throw new AppError(400, `${campo} deve ter no máximo ${max} caracteres.`);
  return t || null;
};
const lista = (v, campo) => {
  if (!Array.isArray(v) || v.length === 0) throw new AppError(400, `Informe ${campo} (lista não vazia).`);
  if (v.length > MAX_ITENS_POR_ENVIO) throw new AppError(400, `Envie no máximo ${MAX_ITENS_POR_ENVIO} itens por vez.`);
  return v;
};
const gestao = (auth) => auth.perfil === "Administrador" || auth.perfil === "Gestor";

async function carregar(empresaId, id, transaction, lock = false) {
  const inv = await Inventario.findOne({
    where: { id: inteiro(Number(id), "id"), empresa_id: empresaId },
    transaction,
    ...(lock ? { lock: Transaction.LOCK.UPDATE } : {}),
  });
  if (!inv) throw new AppError(404, "Inventário não encontrado.");
  return inv;
}

function exigirAberto(inv) {
  if (inv.status !== "ABERTO") throw new AppError(409, `O inventário #${inv.id} está ${inv.status.toLowerCase()}.`);
}

// ------------------------------------------------------------------ resumo

/** Acurácia e diferenças das contagens (custo de referência atual). */
function resumir(itens) {
  const contados = itens.filter((i) => i.quantidade_contada !== null);
  let corretos = 0;
  let unidades = 0;
  let liquida = 0;
  let falta = 0;
  let sobra = 0;
  for (const i of contados) {
    const d = i.quantidade_contada - i.saldo_na_contagem;
    if (d === 0) corretos += 1;
    unidades += Math.abs(d);
    liquida += d;
    const valor = centavos(i.produto?.custo ?? 0) * d;
    if (valor < 0) falta += -valor;
    else sobra += valor;
  }
  const porStatus = Object.fromEntries(
    ["PENDENTE", "CONTADO", "RECONTAR", "APROVADO", "MANTIDO", "NAO_CONTADO"].map((s) => [s, itens.filter((i) => i.status === s).length]),
  );
  return {
    produtos: itens.length,
    contados: contados.length,
    pendentes: porStatus.PENDENTE + porStatus.RECONTAR,
    aguardando_decisao: porStatus.CONTADO,
    por_status: porStatus,
    corretos,
    divergentes: contados.length - corretos,
    // % de produtos contados cuja contagem bateu com o sistema.
    acuracia: contados.length ? Math.round((corretos / contados.length) * 10000) / 100 : null,
    diferenca_unidades: unidades,
    diferenca_liquida: liquida,
    valor_falta: falta / 100,
    valor_sobra: sobra / 100,
  };
}

// ------------------------------------------------------------------ consultas

async function itensDe(inventarioId, transaction) {
  return ItemInventario.findAll({
    where: { inventario_id: inventarioId },
    include: [
      {
        model: Produto,
        as: "produto",
        attributes: ["id", "nome", "sku", "unidade", "custo", "estoque_atual"],
        include: [{ model: Categoria, as: "categoria", attributes: ["id", "nome"] }],
      },
      { model: Usuario, as: "contador", attributes: ["id", "nome"] },
      { model: Usuario, as: "decisor", attributes: ["id", "nome"] },
    ],
    order: [[{ model: Produto, as: "produto" }, "nome", "ASC"]],
    transaction,
  });
}

/** Detalhe do inventário. Para o Operador, com o inventário aberto, a contagem é cega. */
async function detalhe(auth, id, transaction) {
  const inv = await Inventario.findOne({
    where: { id: inteiro(Number(id), "id"), empresa_id: auth.empresaId },
    include: [
      { model: Categoria, as: "categoria", attributes: ["id", "nome"] },
      { model: Usuario, as: "abridor", attributes: ["id", "nome"] },
      { model: Usuario, as: "encerrador", attributes: ["id", "nome"] },
    ],
    transaction,
  });
  if (!inv) throw new AppError(404, "Inventário não encontrado.");
  const itens = await itensDe(inv.id, transaction);
  const cega = inv.status === "ABERTO" && !gestao(auth);
  const resumo = resumir(itens);

  return {
    id: inv.id,
    descricao: inv.descricao,
    escopo: inv.escopo,
    categoria: inv.categoria,
    status: inv.status,
    aberto_por: inv.abridor,
    aberto_em: inv.aberto_em,
    encerrado_por: inv.encerrador,
    encerrado_em: inv.encerrado_em,
    observacao: inv.observacao,
    contagem_cega: cega,
    resumo: cega
      ? { produtos: resumo.produtos, contados: resumo.contados, pendentes: resumo.pendentes, aguardando_decisao: resumo.aguardando_decisao }
      : inv.resumo ?? resumo,
    itens: itens.map((i) => {
      const diferenca = i.quantidade_contada === null ? null : i.quantidade_contada - i.saldo_na_contagem;
      return {
        id: i.id,
        produto: {
          id: i.produto.id,
          nome: i.produto.nome,
          sku: i.produto.sku,
          unidade: i.produto.unidade,
          categoria: i.produto.categoria?.nome ?? null,
        },
        status: i.status,
        quantidade_contada: i.quantidade_contada,
        contagens: i.contagens,
        contado_por: i.contador,
        contado_em: i.contado_em,
        observacao: i.observacao,
        ...(cega
          ? {}
          : {
              saldo_na_contagem: i.saldo_na_contagem,
              saldo_atual: i.produto.estoque_atual,
              diferenca,
              valor_diferenca: diferenca === null ? null : (centavos(i.produto.custo) * diferenca) / 100,
              decidido_por: i.decisor,
              decidido_em: i.decidido_em,
              movimentacao_id: i.movimentacao_id,
            }),
      };
    }),
  };
}

async function listar(auth, filtros = {}) {
  const where = { empresa_id: auth.empresaId };
  if (filtros.status) {
    if (!["ABERTO", "FECHADO", "CANCELADO"].includes(filtros.status)) throw new AppError(400, "status inválido.");
    where.status = filtros.status;
  }
  const inventarios = await Inventario.findAll({
    where,
    include: [
      { model: Categoria, as: "categoria", attributes: ["id", "nome"] },
      { model: Usuario, as: "abridor", attributes: ["id", "nome"] },
    ],
    order: [["id", "DESC"]],
    limit: 200,
  });
  const ids = inventarios.map((i) => i.id);
  const contagens = ids.length
    ? await ItemInventario.findAll({
        attributes: [
          "inventario_id",
          [sequelize.fn("COUNT", sequelize.col("id")), "produtos"],
          [sequelize.fn("SUM", sequelize.literal("quantidade_contada IS NOT NULL")), "contados"],
          [sequelize.fn("SUM", sequelize.literal("status = 'CONTADO'")), "aguardando_decisao"],
        ],
        where: { inventario_id: { [Op.in]: ids } },
        group: ["inventario_id"],
        raw: true,
      })
    : [];
  const porId = new Map(contagens.map((c) => [c.inventario_id, c]));
  return inventarios.map((inv) => {
    const c = porId.get(inv.id) || {};
    return {
      id: inv.id,
      descricao: inv.descricao,
      escopo: inv.escopo,
      categoria: inv.categoria,
      status: inv.status,
      aberto_por: inv.abridor,
      aberto_em: inv.aberto_em,
      encerrado_em: inv.encerrado_em,
      produtos: Number(c.produtos || 0),
      contados: Number(c.contados || 0),
      aguardando_decisao: Number(c.aguardando_decisao || 0),
      // A acurácia só aparece depois do fechamento (contagem cega até lá).
      acuracia: inv.status === "FECHADO" ? inv.resumo?.acuracia ?? null : null,
    };
  });
}

// ------------------------------------------------------------------ escritas

async function abrir(auth, body, agora = new Date()) {
  objeto(body);
  const escopo = body.escopo;
  if (!ESCOPOS.includes(escopo)) throw new AppError(400, `escopo deve ser um de: ${ESCOPOS.join(", ")}.`);
  const descricao =
    texto(body.descricao, "descricao", 120) || `Inventário de ${agora.toLocaleDateString("pt-BR", { timeZone: "UTC" })}`;
  const observacao = texto(body.observacao, "observacao", 255);

  const where = { empresa_id: auth.empresaId, ativo: true };
  let categoriaId = null;
  let pedidos = null;
  if (escopo === "CATEGORIA") {
    categoriaId = inteiro(body.categoria_id, "categoria_id");
    const categoria = await Categoria.findOne({ where: { id: categoriaId, empresa_id: auth.empresaId } });
    if (!categoria) throw new AppError(404, "Categoria não encontrada.");
    where.categoria_id = categoriaId;
  } else if (escopo === "PRODUTOS") {
    if (!Array.isArray(body.produto_ids) || body.produto_ids.length === 0)
      throw new AppError(400, "Informe produto_ids (lista não vazia).");
    pedidos = [...new Set(body.produto_ids.map((v) => inteiro(v, "produto_ids")))];
    where.id = { [Op.in]: pedidos };
  }

  try {
    const id = await sequelize.transaction(async (transaction) => {
      const produtos = await Produto.findAll({ where, attributes: ["id"], transaction });
      if (pedidos && produtos.length !== pedidos.length)
        throw new AppError(400, `${pedidos.length - produtos.length} produto(s) da lista não existem ou estão inativos.`);
      if (produtos.length === 0) throw new AppError(409, "Não há produtos ativos para inventariar nesse escopo.");
      if (produtos.length > MAX_PRODUTOS)
        throw new AppError(409, `O inventário pode ter no máximo ${MAX_PRODUTOS} produtos. Divida por categoria.`);

      const inv = await Inventario.create(
        {
          empresa_id: auth.empresaId,
          descricao,
          escopo,
          categoria_id: categoriaId,
          status: "ABERTO",
          aberto: 1,
          aberto_por: auth.usuarioId,
          aberto_em: agora,
          observacao,
        },
        { transaction },
      );
      await ItemInventario.bulkCreate(
        produtos.map((p) => ({ inventario_id: inv.id, produto_id: p.id })),
        { transaction },
      );
      await auditoria.registrar(
        {
          empresaId: auth.empresaId,
          usuarioId: auth.usuarioId,
          acao: "INVENTARIO.ABRIR",
          entidade: "INVENTARIO",
          entidadeId: inv.id,
          descricao: `Abriu o inventário #${inv.id} (${descricao}) com ${produtos.length} produto(s).`,
          dados: { escopo, categoria_id: categoriaId, produtos: produtos.length },
        },
        transaction,
      );
      return inv.id;
    });
    return detalhe(auth, id);
  } catch (erro) {
    if (erro instanceof UniqueConstraintError) {
      const aberto = await Inventario.findOne({ where: { empresa_id: auth.empresaId, status: "ABERTO" } });
      throw new AppError(409, `Já existe um inventário aberto${aberto ? ` (#${aberto.id})` : ""}. Feche ou cancele antes de abrir outro.`);
    }
    throw erro;
  }
}

/** Registra contagens: [{ produto_id, quantidade }]. Todos os perfis. */
async function contar(auth, id, body, agora = new Date()) {
  const itensPedidos = lista(objeto(body).itens, "itens").map((x) => ({
    produtoId: inteiro(x?.produto_id, "produto_id"),
    quantidade: inteiro(x?.quantidade, "quantidade", 0, 1000000),
  }));
  await sequelize.transaction(async (transaction) => {
    const inv = await carregar(auth.empresaId, id, transaction, true);
    exigirAberto(inv);
    const itens = await ItemInventario.findAll({
      where: { inventario_id: inv.id, produto_id: { [Op.in]: itensPedidos.map((x) => x.produtoId) } },
      include: [{ model: Produto, as: "produto", attributes: ["id", "nome", "estoque_atual"] }],
      lock: Transaction.LOCK.UPDATE,
      transaction,
    });
    const porProduto = new Map(itens.map((i) => [i.produto_id, i]));
    for (const pedido of itensPedidos) {
      const item = porProduto.get(pedido.produtoId);
      if (!item) throw new AppError(400, `O produto #${pedido.produtoId} não faz parte deste inventário.`);
      if (!CONTAVEIS.includes(item.status))
        throw new AppError(409, `${item.produto.nome} já foi decidido pela gestão e não pode ser recontado.`);
      await item.update(
        {
          quantidade_contada: pedido.quantidade,
          saldo_na_contagem: Number(item.produto.estoque_atual),
          contagens: item.contagens + 1,
          contado_por: auth.usuarioId,
          contado_em: agora,
          status: "CONTADO",
        },
        { transaction },
      );
    }
    await auditoria.registrar(
      {
        empresaId: auth.empresaId,
        usuarioId: auth.usuarioId,
        acao: "INVENTARIO.CONTAR",
        entidade: "INVENTARIO",
        entidadeId: inv.id,
        descricao: `Registrou ${itensPedidos.length} contagem(ns) no inventário #${inv.id}.`,
        dados: { itens: itensPedidos.map((x) => ({ produto_id: x.produtoId, quantidade: x.quantidade })) },
      },
      transaction,
    );
  });
  return detalhe(auth, id);
}

/**
 * Decisões da gestão: [{ produto_id, decisao: APROVAR | MANTER | RECONTAR, observacao? }].
 * Cada item é tratado sozinho: um erro (ex.: saldo divergente do razão) não
 * impede os demais e volta em `erros`.
 */
async function decidir(auth, id, body, agora = new Date()) {
  const pedidos = lista(objeto(body).itens, "itens").map((x) => {
    if (!DECISOES[x?.decisao]) throw new AppError(400, "decisao deve ser APROVAR, MANTER ou RECONTAR.");
    return {
      produtoId: inteiro(x?.produto_id, "produto_id"),
      decisao: x.decisao,
      observacao: texto(x?.observacao, "observacao", 200),
    };
  });
  const inv = await carregar(auth.empresaId, id);
  exigirAberto(inv);

  const erros = [];
  const feitos = { APROVAR: 0, MANTER: 0, RECONTAR: 0, ajustes: 0 };
  for (const p of pedidos) {
    try {
      const item = await ItemInventario.findOne({
        where: { inventario_id: inv.id, produto_id: p.produtoId },
        include: [{ model: Produto, as: "produto", attributes: ["id", "nome"] }],
      });
      if (!item) throw new AppError(400, `O produto #${p.produtoId} não faz parte deste inventário.`);
      if (item.status !== "CONTADO") throw new AppError(409, `${item.produto.nome}: só contagens aguardando decisão podem ser decididas.`);

      let movimentacaoId = null;
      const diferenca = item.quantidade_contada - item.saldo_na_contagem;
      if (p.decisao === "APROVAR" && diferenca !== 0) {
        // Chave fixa por item: repetir a aprovação não lança duas vezes.
        const r = await registrarAjuste(
          auth,
          {
            produto_id: item.produto_id,
            operacao: diferenca > 0 ? "ENTRADA" : "SAIDA",
            quantidade: Math.abs(diferenca),
            motivo: "CONTAGEM",
            observacao: `Inventário #${inv.id}${p.observacao ? ` — ${p.observacao}` : ""}`.slice(0, 200),
            chave_idempotencia: `inventario-${inv.id}-${item.id}`,
          },
          agora,
        );
        movimentacaoId = r.movimentacao.id;
        feitos.ajustes += 1;
      }
      await sequelize.transaction(async (transaction) => {
        const atual = await carregar(auth.empresaId, inv.id, transaction, true);
        exigirAberto(atual);
        await item.update(
          p.decisao === "RECONTAR"
            ? { status: "RECONTAR", observacao: p.observacao }
            : {
                status: DECISOES[p.decisao],
                decidido_por: auth.usuarioId,
                decidido_em: agora,
                observacao: p.observacao,
                movimentacao_id: movimentacaoId,
              },
          { transaction },
        );
      });
      feitos[p.decisao] += 1;
    } catch (erro) {
      if (!(erro instanceof AppError)) throw erro;
      erros.push({ produto_id: p.produtoId, mensagem: erro.message });
    }
  }

  if (feitos.APROVAR + feitos.MANTER + feitos.RECONTAR > 0)
    await auditoria.registrar({
      empresaId: auth.empresaId,
      usuarioId: auth.usuarioId,
      acao: "INVENTARIO.DECIDIR",
      entidade: "INVENTARIO",
      entidadeId: inv.id,
      descricao: `Inventário #${inv.id}: ${feitos.APROVAR} aprovada(s) (${feitos.ajustes} ajuste(s) no estoque), ${feitos.MANTER} mantida(s), ${feitos.RECONTAR} para recontar.`,
      dados: { ...feitos, erros: erros.length },
    });
  return { inventario: await detalhe(auth, inv.id), erros };
}

async function encerrar(auth, id, body = {}, cancelar, agora = new Date()) {
  const observacao = texto(objeto(body ?? {}).observacao, "observacao", 255);
  await sequelize.transaction(async (transaction) => {
    const inv = await carregar(auth.empresaId, id, transaction, true);
    exigirAberto(inv);
    const itens = await itensDe(inv.id, transaction);
    let resumo = null;
    if (cancelar) {
      if (itens.some((i) => i.status === "APROVADO"))
        throw new AppError(409, "Este inventário já lançou ajustes no estoque: feche-o em vez de cancelar.");
    } else {
      const aguardando = itens.filter((i) => i.status === "CONTADO").length;
      if (aguardando) throw new AppError(409, `${aguardando} contagem(ns) aguardando decisão. Aprove, mantenha ou peça recontagem antes de fechar.`);
      if (!itens.some((i) => i.quantidade_contada !== null))
        throw new AppError(409, "Nenhum produto foi contado. Cancele o inventário em vez de fechar.");
      await ItemInventario.update(
        { status: "NAO_CONTADO" },
        { where: { inventario_id: inv.id, status: { [Op.in]: ["PENDENTE", "RECONTAR"] } }, transaction },
      );
      // Itens sem contagem válida não entram na acurácia.
      resumo = resumir(
        itens.map((i) => ({
          ...i.get({ plain: true }),
          produto: i.produto,
          status: ["PENDENTE", "RECONTAR"].includes(i.status) ? "NAO_CONTADO" : i.status,
          quantidade_contada: DECIDIDOS.includes(i.status) ? i.quantidade_contada : null,
        })),
      );
    }
    await inv.update(
      {
        status: cancelar ? "CANCELADO" : "FECHADO",
        aberto: null,
        encerrado_por: auth.usuarioId,
        encerrado_em: agora,
        observacao: observacao ?? inv.observacao,
        resumo,
      },
      { transaction },
    );
    await auditoria.registrar(
      {
        empresaId: auth.empresaId,
        usuarioId: auth.usuarioId,
        acao: cancelar ? "INVENTARIO.CANCELAR" : "INVENTARIO.FECHAR",
        entidade: "INVENTARIO",
        entidadeId: inv.id,
        descricao: cancelar
          ? `Cancelou o inventário #${inv.id}.`
          : `Fechou o inventário #${inv.id}: ${resumo.contados} contado(s), acurácia ${String(resumo.acuracia).replace(".", ",")}%.`,
        dados: resumo,
      },
      transaction,
    );
  });
  return detalhe(auth, id);
}

module.exports = {
  listar,
  detalhe,
  abrir,
  contar,
  decidir,
  fechar: (auth, id, body, agora) => encerrar(auth, id, body, false, agora),
  cancelar: (auth, id, body, agora) => encerrar(auth, id, body, true, agora),
  resumir,
};
