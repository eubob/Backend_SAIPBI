"use strict";

/**
 * Curva ABC (FEAT 08).
 *
 * Ordena os produtos ativos pelo valor no período e classifica pela
 * participação acumulada:
 *
 *   valor do produto = RECEITA:    Σ quantidade × preço das vendas REGISTRADAS
 *                      QUANTIDADE: Σ unidades vendidas nas vendas REGISTRADAS
 *                      CUSTO:      Σ unidades vendidas × custo de referência atual
 *   participação     = valor ÷ total
 *   classe A         = acumulado ANTES do produto < limite A (padrão 80%)
 *   classe B         = acumulado antes < limite B (padrão 95%)
 *   classe C         = o resto, incluindo os produtos sem venda no período
 *
 * "Antes do produto" garante que o primeiro produto seja sempre A, mesmo que
 * sozinho passe do limite. Vendas estornadas (CANCELADAS) não entram.
 * Janela padrão: ANALYTICS.JANELA_HISTORICO_DIAS até hoje. Limites:
 * ANALYTICS.ABC_LIMITE_A e ANALYTICS.ABC_LIMITE_B (parâmetros da empresa).
 */

const { Op } = require("sequelize");
const AppError = require("../utils/AppError");
const { Produto, Categoria, Saida, ItemSaida, ParametroSistema } = require("../models");
const { posicao } = require("./estoqueConsultaService");
const { DEFINICOES } = require("../config/parametros");
const { DIA_MS, isoDia, diferencaDias, validarDataISO } = require("../utils/datas");
const { centavos } = require("../utils/valores");

const CRITERIOS = ["RECEITA", "QUANTIDADE", "CUSTO"];

async function parametros(empresaId) {
  const chaves = ["ANALYTICS.JANELA_HISTORICO_DIAS", "ANALYTICS.ABC_LIMITE_A", "ANALYTICS.ABC_LIMITE_B"];
  const linhas = await ParametroSistema.findAll({ where: { empresa_id: empresaId, chave: chaves } });
  const valor = (chave) => {
    const l = linhas.find((x) => x.chave === chave);
    const n = Number(l ? l.valor : DEFINICOES.get(chave).valor);
    return Number.isFinite(n) ? n : Number(DEFINICOES.get(chave).valor);
  };
  return {
    janela: valor("ANALYTICS.JANELA_HISTORICO_DIAS"),
    limiteA: valor("ANALYTICS.ABC_LIMITE_A"),
    limiteB: valor("ANALYTICS.ABC_LIMITE_B"),
  };
}

function periodo(filtros, janela, agora) {
  const fim = filtros.fim ? validarDataISO(filtros.fim, "fim") : isoDia(agora);
  const inicio = filtros.inicio ? validarDataISO(filtros.inicio, "inicio") : isoDia(new Date(Date.parse(`${fim}T00:00:00Z`) - (janela - 1) * DIA_MS));
  if (inicio > fim) throw new AppError(400, "inicio deve ser anterior ou igual a fim.");
  if (diferencaDias(inicio, fim) + 1 > 3660) throw new AppError(400, "O período pode ter no máximo 3660 dias.");
  return { inicio, fim };
}

async function curva(empresaId, filtros = {}, agora = new Date()) {
  const criterio = (filtros.criterio || "RECEITA").toUpperCase();
  if (!CRITERIOS.includes(criterio)) throw new AppError(400, `criterio deve ser um de: ${CRITERIOS.join(", ")}.`);
  const p = await parametros(empresaId);
  if (!(p.limiteA < p.limiteB))
    throw new AppError(409, "Os limites da curva ABC estão inválidos: o limite A deve ser menor que o B (Parâmetros).");
  const per = periodo(filtros, p.janela, agora);

  const [produtos, itens, situacao] = await Promise.all([
    Produto.findAll({
      where: { empresa_id: empresaId, ativo: true },
      attributes: ["id", "nome", "sku", "unidade", "custo"],
      include: [{ model: Categoria, as: "categoria", attributes: ["id", "nome"] }],
    }),
    ItemSaida.findAll({
      attributes: ["produto_id", "quantidade", "preco_unitario"],
      include: [
        {
          model: Saida,
          as: "saida",
          attributes: [],
          required: true,
          where: {
            empresa_id: empresaId,
            status: "REGISTRADA",
            data_hora: {
              [Op.gte]: new Date(`${per.inicio}T00:00:00Z`),
              [Op.lt]: new Date(Date.parse(`${per.fim}T00:00:00Z`) + DIA_MS),
            },
          },
        },
      ],
      raw: true,
    }),
    posicao(empresaId),
  ]);

  const vendas = new Map();
  for (const i of itens) {
    const v = vendas.get(i.produto_id) || { quantidade: 0, receita: 0 };
    v.quantidade += Number(i.quantidade);
    v.receita += centavos(i.preco_unitario) * Number(i.quantidade);
    vendas.set(i.produto_id, v);
  }
  const statusDe = new Map(situacao.map((s) => [s.id, s]));

  const linhas = produtos.map((prod) => {
    const v = vendas.get(prod.id) || { quantidade: 0, receita: 0 };
    // Valor em centavos (RECEITA/CUSTO) ou unidades (QUANTIDADE).
    const valor =
      criterio === "RECEITA" ? v.receita : criterio === "CUSTO" ? centavos(prod.custo) * v.quantidade : v.quantidade;
    return { prod, quantidade: v.quantidade, receita: v.receita, valor };
  });
  linhas.sort((a, b) => b.valor - a.valor || a.prod.nome.localeCompare(b.prod.nome));
  const total = linhas.reduce((t, l) => t + l.valor, 0);

  let acumulado = 0;
  const emDinheiro = criterio !== "QUANTIDADE";
  const resultado = linhas.map((l) => {
    const antes = total ? (acumulado / total) * 100 : 0;
    acumulado += l.valor;
    const classe = l.valor === 0 ? "C" : antes < p.limiteA ? "A" : antes < p.limiteB ? "B" : "C";
    const s = statusDe.get(l.prod.id);
    return {
      produto: {
        id: l.prod.id,
        nome: l.prod.nome,
        sku: l.prod.sku,
        unidade: l.prod.unidade,
        categoria: l.prod.categoria ? { id: l.prod.categoria.id, nome: l.prod.categoria.nome } : null,
      },
      quantidade_vendida: l.quantidade,
      receita: l.receita / 100,
      valor: emDinheiro ? l.valor / 100 : l.valor,
      participacao: total ? Math.round((l.valor / total) * 10000) / 100 : 0,
      acumulado: total ? Math.round((acumulado / total) * 10000) / 100 : 0,
      classe,
      sem_venda: l.quantidade === 0,
      saldo: s?.saldo ?? null,
      status: s?.status ?? null,
    };
  });

  const classes = Object.fromEntries(
    ["A", "B", "C"].map((c) => {
      const doGrupo = resultado.filter((r) => r.classe === c);
      const valorC = linhas.filter((_, i) => resultado[i].classe === c).reduce((t, l) => t + l.valor, 0);
      return [
        c,
        {
          produtos: doGrupo.length,
          pct_produtos: resultado.length ? Math.round((doGrupo.length / resultado.length) * 10000) / 100 : 0,
          valor: emDinheiro ? valorC / 100 : valorC,
          pct_valor: total ? Math.round((valorC / total) * 10000) / 100 : 0,
          sem_estoque: doGrupo.filter((r) => r.status === "SEM_ESTOQUE").length,
        },
      ];
    }),
  );

  return {
    periodo: per,
    criterio,
    limites: { A: p.limiteA, B: p.limiteB },
    total: emDinheiro ? total / 100 : total,
    unidade_valor: emDinheiro ? "BRL" : "unidades",
    classes,
    itens: resultado,
    formula: [
      criterio === "RECEITA"
        ? "Valor = Σ quantidade × preço unitário das vendas registradas no período (estornadas não entram)."
        : criterio === "CUSTO"
          ? "Valor = unidades vendidas no período × custo de referência atual do produto."
          : "Valor = unidades vendidas no período (sem converter unidades diferentes).",
      `Produtos ordenados do maior para o menor valor. Classe A enquanto o acumulado antes do produto for menor que ${p.limiteA}%, B enquanto for menor que ${p.limiteB}%, e C no restante.`,
      "Produtos ativos sem venda no período ficam na classe C.",
    ],
    limitacoes: [
      criterio === "QUANTIDADE"
        ? "Somar unidades de produtos diferentes (un, cx, pct) só faz sentido se forem comparáveis."
        : "Valores brutos, sem impostos, descontos nem margem.",
      "A classificação depende da janela: períodos curtos ou atípicos mudam a curva.",
      "Produtos inativos não entram; o saldo e a situação mostrados são os de agora.",
    ],
  };
}

module.exports = { curva, CRITERIOS };
