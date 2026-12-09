"use strict";

/**
 * Histórico diário do estoque (FEAT 07).
 *
 * Materializa, por produto e dia (UTC), o saldo inicial, os movimentos por
 * natureza e o saldo final, a partir do razão de movimentações. É derivado:
 * reprocessar um período apaga e recalcula só aquele período, e o resultado
 * é sempre o mesmo para o mesmo razão. O razão continua sendo a fonte da
 * verdade; este histórico serve para séries, dias sem estoque e giro.
 *
 *   saldo_inicial(d) = soma do razão antes de d
 *   saldo_final(d)   = saldo_inicial + inventário + compras − vendas + estornos + ajustes
 *
 * Cada produto entra a partir do dia do primeiro lançamento. Valor do dia =
 * máx(saldo_final, 0) × custo de referência ATUAL do produto (não há custo
 * histórico no cadastro).
 */

const { Op, fn, col } = require("sequelize");
const AppError = require("../utils/AppError");
const auditoria = require("./auditoriaService");
const { DIA_MS, isoDia, somarDias, diferencaDias, validarDataISO: validarData } = require("../utils/datas");
const { centavos } = require("../utils/valores");
const { sequelize, EstoqueDiario, MovimentacaoEstoque, Produto, Categoria } = require("../models");

const MAX_DIAS = 3660;
const CONSULTA_PADRAO_DIAS = 90;
const LOTE = 1000;

// Quantidade de dias do período, contando o primeiro e o último.
const diasEntre = (a, b) => diferencaDias(a, b) + 1;

const CAMPO_POR_TIPO = {
  INVENTARIO_INICIAL: "inventario",
  ENTRADA_COMPRA: "compras",
  SAIDA_VENDA: "vendas",
  ESTORNO_VENDA: "estornos",
  AJUSTE: "ajustes",
};

async function primeiraData(empresaId, transaction) {
  const r = await MovimentacaoEstoque.findOne({
    attributes: [[fn("MIN", col("data_hora")), "primeira"]],
    where: { empresa_id: empresaId },
    raw: true,
    transaction,
  });
  return r?.primeira ? isoDia(new Date(r.primeira)) : null;
}

/**
 * Recalcula o histórico da empresa no período (padrão: do primeiro lançamento
 * até hoje). Apaga as linhas do período e grava de novo, numa transação.
 */
async function reprocessar(auth, body = {}, agora = new Date()) {
  const hoje = isoDia(agora);
  const inicioPedido = body?.inicio == null ? null : validarData(body.inicio, "inicio");
  const fim = body?.fim == null ? hoje : validarData(body.fim, "fim");
  if (fim > hoje) throw new AppError(400, "fim não pode ser futuro.");
  const t0 = Date.now();

  return sequelize.transaction(async (transaction) => {
    const primeira = await primeiraData(auth.empresaId, transaction);
    if (!primeira) throw new AppError(409, "A empresa ainda não tem movimentações de estoque para gerar histórico.");
    const inicio = inicioPedido && inicioPedido > primeira ? inicioPedido : primeira;
    if (inicio > fim) throw new AppError(400, "inicio deve ser anterior ou igual a fim.");
    if (diasEntre(inicio, fim) > MAX_DIAS) throw new AppError(400, `O período pode ter no máximo ${MAX_DIAS} dias.`);

    const limiteInicio = new Date(`${inicio}T00:00:00Z`);
    const limiteFim = new Date(Date.parse(`${fim}T00:00:00Z`) + DIA_MS);

    const [produtos, anteriores, movimentos] = await Promise.all([
      Produto.findAll({ where: { empresa_id: auth.empresaId }, attributes: ["id", "custo"], transaction }),
      MovimentacaoEstoque.findAll({
        attributes: ["produto_id", [fn("SUM", col("quantidade")), "total"]],
        where: { empresa_id: auth.empresaId, data_hora: { [Op.lt]: limiteInicio } },
        group: ["produto_id"],
        raw: true,
        transaction,
      }),
      MovimentacaoEstoque.findAll({
        attributes: ["produto_id", "tipo", "quantidade", "data_hora"],
        where: { empresa_id: auth.empresaId, data_hora: { [Op.gte]: limiteInicio, [Op.lt]: limiteFim } },
        order: [["data_hora", "ASC"], ["id", "ASC"]],
        raw: true,
        transaction,
      }),
    ]);

    // produto → dia → totais do dia
    const porProduto = new Map();
    for (const m of movimentos) {
      const dia = isoDia(new Date(m.data_hora));
      const dias = porProduto.get(m.produto_id) || new Map();
      const t = dias.get(dia) || { inventario: 0, compras: 0, vendas: 0, estornos: 0, ajustes: 0 };
      const campo = CAMPO_POR_TIPO[m.tipo];
      // Vendas são guardadas como unidades positivas; o razão as tem negativas.
      t[campo] += campo === "vendas" ? -Number(m.quantidade) : Number(m.quantidade);
      dias.set(dia, t);
      porProduto.set(m.produto_id, dias);
    }
    const saldoAntes = new Map(anteriores.map((a) => [Number(a.produto_id), Number(a.total)]));

    const processadoEm = new Date();
    const linhas = [];
    let produtosComHistorico = 0;
    for (const p of produtos) {
      const dias = porProduto.get(p.id);
      const temAntes = saldoAntes.has(p.id);
      if (!dias && !temAntes) continue; // sem nenhum lançamento até o fim do período
      produtosComHistorico += 1;
      let saldo = saldoAntes.get(p.id) || 0;
      const comeco = temAntes ? inicio : [...dias.keys()].sort()[0];
      const custo = Number(p.custo);
      for (let dia = comeco; dia <= fim; dia = somarDias(dia, 1)) {
        const t = dias?.get(dia) || { inventario: 0, compras: 0, vendas: 0, estornos: 0, ajustes: 0 };
        const final = saldo + t.inventario + t.compras - t.vendas + t.estornos + t.ajustes;
        linhas.push({
          empresa_id: auth.empresaId,
          produto_id: p.id,
          data: dia,
          saldo_inicial: saldo,
          ...t,
          saldo_final: final,
          custo_referencia: custo,
          valor_final: (centavos(custo) * Math.max(final, 0)) / 100,
          processado_em: processadoEm,
        });
        saldo = final;
      }
    }

    const apagadas = await EstoqueDiario.destroy({
      where: { empresa_id: auth.empresaId, data: { [Op.between]: [inicio, fim] } },
      transaction,
    });
    for (let i = 0; i < linhas.length; i += LOTE)
      await EstoqueDiario.bulkCreate(linhas.slice(i, i + LOTE), { transaction });

    const resultado = {
      inicio,
      fim,
      produtos: produtosComHistorico,
      dias: diasEntre(inicio, fim),
      linhas: linhas.length,
      linhas_substituidas: apagadas,
      movimentos_lidos: movimentos.length,
      duracao_ms: Date.now() - t0,
    };
    await auditoria.registrar(
      {
        empresaId: auth.empresaId,
        usuarioId: auth.usuarioId,
        acao: "ESTOQUE.HISTORICO_REPROCESSAR",
        entidade: "ESTOQUE_DIARIO",
        descricao: `Reprocessou o histórico diário de ${inicio} a ${fim} (${linhas.length} linhas).`,
        dados: resultado,
      },
      transaction,
    );
    return resultado;
  });
}

/** Situação da materialização: período coberto, data do processamento e defasagem. */
async function status(empresaId, agora = new Date()) {
  const [r] = await EstoqueDiario.findAll({
    attributes: [
      [fn("MIN", col("data")), "primeira"],
      [fn("MAX", col("data")), "ultima"],
      [fn("COUNT", col("id")), "linhas"],
      [fn("COUNT", fn("DISTINCT", col("produto_id"))), "produtos"],
    ],
    where: { empresa_id: empresaId },
    raw: true,
  });
  // Datas lidas pelo modelo (Date em UTC), não como texto agregado.
  const [ultimaLinha, ultimoLancamento] = await Promise.all([
    EstoqueDiario.findOne({ where: { empresa_id: empresaId }, attributes: ["processado_em"], order: [["processado_em", "DESC"]] }),
    MovimentacaoEstoque.findOne({ where: { empresa_id: empresaId }, attributes: ["data_hora"], order: [["data_hora", "DESC"]] }),
  ]);
  const hoje = isoDia(agora);
  const linhas = Number(r?.linhas || 0);
  const processadoEm = ultimaLinha?.processado_em ?? null;
  const ultimo = ultimoLancamento?.data_hora ?? null;
  return {
    processado: linhas > 0,
    primeira_data: r?.primeira ?? null,
    ultima_data: r?.ultima ?? null,
    linhas,
    produtos: Number(r?.produtos || 0),
    processado_em: processadoEm,
    hoje,
    // Defasado: não chega até hoje ou houve lançamento depois do processamento
    // (>=: processado_em não guarda milissegundos; na dúvida, pede reprocessar).
    defasado:
      linhas === 0 || r.ultima < hoje || (ultimo !== null && processadoEm !== null && ultimo >= processadoEm),
    ultimo_lancamento: ultimo,
  };
}

function periodoConsulta(filtros, agora) {
  const fim = filtros.fim ? validarData(filtros.fim, "fim") : isoDia(agora);
  const inicio = filtros.inicio ? validarData(filtros.inicio, "inicio") : somarDias(fim, -(CONSULTA_PADRAO_DIAS - 1));
  if (inicio > fim) throw new AppError(400, "inicio deve ser anterior ou igual a fim.");
  if (diasEntre(inicio, fim) > MAX_DIAS) throw new AppError(400, `O período pode ter no máximo ${MAX_DIAS} dias.`);
  return { inicio, fim };
}

/**
 * Série do histórico no período. Com produto_id: dias do produto e resumo
 * (dias sem estoque, saldo médio, giro). Sem: totais da empresa por dia.
 */
async function consultar(empresaId, filtros = {}, agora = new Date()) {
  const periodo = periodoConsulta(filtros, agora);
  const where = { empresa_id: empresaId, data: { [Op.between]: [periodo.inicio, periodo.fim] } };
  const situacao = await status(empresaId, agora);

  if (filtros.produto_id !== undefined && filtros.produto_id !== "") {
    const id = Number(filtros.produto_id);
    if (!Number.isInteger(id) || id < 1) throw new AppError(400, "produto_id inválido.");
    const produto = await Produto.findOne({
      where: { id, empresa_id: empresaId },
      attributes: ["id", "nome", "sku", "unidade"],
      include: [{ model: Categoria, as: "categoria", attributes: ["id", "nome"] }],
    });
    if (!produto) throw new AppError(404, "Produto não encontrado nesta empresa.");
    const dias = await EstoqueDiario.findAll({
      where: { ...where, produto_id: id },
      attributes: ["data", "saldo_inicial", "inventario", "compras", "vendas", "estornos", "ajustes", "saldo_final", "valor_final"],
      order: [["data", "ASC"]],
      raw: true,
    });
    const serie = dias.map((d) => ({ ...d, valor_final: Number(d.valor_final) }));
    const vendasLiquidas = serie.reduce((t, d) => t + d.vendas - d.estornos, 0);
    const saldoMedio = serie.length ? serie.reduce((t, d) => t + Math.max(d.saldo_final, 0), 0) / serie.length : null;
    return {
      periodo,
      status: situacao,
      produto,
      serie,
      resumo: {
        dias: serie.length,
        dias_sem_estoque: serie.filter((d) => d.saldo_final <= 0).length,
        saldo_medio: saldoMedio === null ? null : Math.round(saldoMedio * 100) / 100,
        vendas_liquidas: vendasLiquidas,
        compras: serie.reduce((t, d) => t + d.compras, 0),
        ajustes: serie.reduce((t, d) => t + d.ajustes, 0),
        // Giro no período = vendas líquidas ÷ saldo médio (null sem saldo médio).
        giro: saldoMedio ? Math.round((vendasLiquidas / saldoMedio) * 100) / 100 : null,
      },
      formulas: {
        dias_sem_estoque: "Dias do período com saldo final ≤ 0.",
        saldo_medio: "Média do saldo final diário (negativos contam como 0).",
        giro: "Vendas líquidas (vendas − estornos) ÷ saldo médio, no período.",
      },
    };
  }

  const linhas = await EstoqueDiario.findAll({
    where,
    attributes: [
      "data",
      [fn("SUM", col("valor_final")), "valor"],
      [fn("SUM", sequelize.literal("CASE WHEN saldo_final <= 0 THEN 1 ELSE 0 END")), "sem_estoque"],
      [fn("COUNT", col("id")), "produtos"],
      [fn("SUM", col("vendas")), "vendas"],
      [fn("SUM", col("estornos")), "estornos"],
      [fn("SUM", col("compras")), "compras"],
      [fn("SUM", col("ajustes")), "ajustes"],
    ],
    group: ["data"],
    order: [["data", "ASC"]],
    raw: true,
  });
  return {
    periodo,
    status: situacao,
    serie: linhas.map((l) => ({
      data: l.data,
      valor_estoque: Number(l.valor),
      produtos: Number(l.produtos),
      produtos_sem_estoque: Number(l.sem_estoque),
      vendas: Number(l.vendas),
      estornos: Number(l.estornos),
      compras: Number(l.compras),
      ajustes: Number(l.ajustes),
    })),
    formulas: {
      valor_estoque: "Soma de máx(saldo final, 0) × custo de referência atual de cada produto no dia.",
      produtos_sem_estoque: "Produtos com saldo final ≤ 0 no dia (entre os que já tinham lançamento).",
    },
    limitacoes: [
      "Derivado do razão: reprocesse depois de lançamentos retroativos ou importações.",
      "O valor usa o custo de referência atual do produto, não o custo da época.",
      "Dias em UTC, como o restante do sistema.",
    ],
  };
}

module.exports = { reprocessar, status, consultar };
