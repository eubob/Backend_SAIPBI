"use strict";

/**
 * Visão executiva do estoque (FEAT 15): o fluxo de reposição de ponta a ponta
 * num período, com memória de cálculo em cada indicador (fórmula, numerador e
 * denominador) para ser confrontada com os dados gravados (FEAT 16, seção 9.2)
 * e um link de drill-down para a lista que explica o número.
 *
 * Somente leitura. Situação e sugestão refletem o instante da consulta; os
 * demais blocos (recomendações, decisões, compras, movimentos, IA) contam o
 * que aconteceu dentro do período.
 */

const { Op } = require("sequelize");
const {
  RecomendacaoReposicao,
  DecisaoReposicao,
  ExplicacaoRecomendacao,
  AvaliacaoExplicacao,
  Compra,
  Entrada,
  MovimentacaoEstoque,
  Auditoria,
} = require("../models");
const AppError = require("../utils/AppError");
const consulta = require("./estoqueConsultaService");
const sugestaoCompra = require("./sugestaoCompraService");
const { DIA_MS, FORMATO_DATA: DATA, isoDia } = require("../utils/datas");

const PERIODO_PADRAO_DIAS = 30;
const PERIODO_MAXIMO_DIAS = 366;
const CRITERIOS = ["aderencia", "correcao", "clareza", "sem_invencao", "utilidade"];
const MOTIVOS = require("./movimentacaoService").MOTIVOS;

const arred = (v, casas = 4) => (v === null ? null : Math.round(v * 10 ** casas) / 10 ** casas);
const razao = (n, d) => (d > 0 ? arred(n / d) : null);

function periodo(filtros = {}, agora = new Date()) {
  if (!filtros.inicio && !filtros.fim) {
    const fim = isoDia(agora);
    const inicio = isoDia(new Date(agora.getTime() - (PERIODO_PADRAO_DIAS - 1) * DIA_MS));
    return { inicio, fim };
  }
  if (!DATA.test(filtros.inicio || "") || !DATA.test(filtros.fim || "") || filtros.inicio > filtros.fim)
    throw new AppError(400, "Informe inicio e fim no formato YYYY-MM-DD, com inicio até fim.");
  const dias = (Date.parse(filtros.fim) - Date.parse(filtros.inicio)) / DIA_MS + 1;
  if (dias > PERIODO_MAXIMO_DIAS) throw new AppError(400, `O período pode ter no máximo ${PERIODO_MAXIMO_DIAS} dias.`);
  return { inicio: filtros.inicio, fim: filtros.fim };
}

/** Intervalo [início 00:00 UTC, fim + 1 dia) para colunas DATETIME. */
const intervalo = ({ inicio, fim }) => ({
  [Op.gte]: new Date(`${inicio}T00:00:00.000Z`),
  [Op.lt]: new Date(Date.parse(`${fim}T00:00:00.000Z`) + DIA_MS),
});

/** Segunda-feira (UTC) da semana da data, como YYYY-MM-DD. */
function semanaDe(data) {
  const d = new Date(Date.UTC(data.getUTCFullYear(), data.getUTCMonth(), data.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return isoDia(d);
}

const ENTRADAS = ["INVENTARIO_INICIAL", "ENTRADA_COMPRA", "ESTORNO_VENDA"];

async function painel(empresaId, filtros = {}, agora = new Date()) {
  const p = periodo(filtros, agora);
  const noPeriodo = intervalo(p);
  const hoje = isoDia(agora);

  const itens = await consulta.posicao(empresaId);
  const [sugestao, recomendacoes, comprasCriadas, recebimentos, abertasAtrasadas, movimentos, ajustes, explicacoes, avaliacoes] =
    await Promise.all([
      sugestaoCompra.sugestoes(empresaId, agora, { itens }),
      RecomendacaoReposicao.findAll({
        where: { empresa_id: empresaId, gerada_em: noPeriodo },
        attributes: ["id", "quantidade_sugerida", "gerada_em", "valida_ate"],
        include: [{ model: DecisaoReposicao, as: "decisao", attributes: ["decisao", "quantidade_decidida", "compra_id", "createdAt"] }],
      }),
      Compra.count({ where: { empresa_id: empresaId, data_pedido: { [Op.between]: [p.inicio, p.fim] } } }),
      Entrada.findAll({
        where: { empresa_id: empresaId, data_recebimento: { [Op.between]: [p.inicio, p.fim] } },
        attributes: ["id", "data_recebimento"],
        include: [{ model: Compra, as: "compra", attributes: ["data_prevista"] }],
      }),
      Compra.count({ where: { empresa_id: empresaId, status: ["PEDIDA", "PARCIAL"], data_prevista: { [Op.lt]: hoje } } }),
      MovimentacaoEstoque.findAll({
        where: { empresa_id: empresaId, data_hora: noPeriodo },
        attributes: ["tipo", "quantidade", "data_hora"],
        raw: true,
      }),
      Auditoria.findAll({
        where: { empresa_id: empresaId, acao: "ESTOQUE.AJUSTE", createdAt: noPeriodo },
        attributes: ["dados"],
      }),
      ExplicacaoRecomendacao.findAll({
        where: { empresa_id: empresaId, createdAt: noPeriodo },
        attributes: ["fonte"],
        raw: true,
      }),
      AvaliacaoExplicacao.findAll({ where: { empresa_id: empresaId, createdAt: noPeriodo }, raw: true }),
    ]);

  // ---------------------------------------------------------- situação atual
  const ativos = itens.length;
  const contar = (f) => itens.filter(f).length;
  const situacao = {
    produtos_ativos: ativos,
    normal: contar((i) => i.status === "NORMAL"),
    abaixo_minimo: contar((i) => i.status === "ABAIXO_MINIMO"),
    sem_estoque: contar((i) => i.status === "SEM_ESTOQUE"),
    acima_maximo: contar((i) => i.status === "ACIMA_MAXIMO"),
    divergentes: contar((i) => i.divergencia !== 0),
    precisam_compra: sugestao.itens.length,
    sem_fornecedor: sugestao.resumo.sem_fornecedor,
    transito_atrasado: contar((i) => i.em_transito_atrasado > 0),
    compras_atrasadas: abertasAtrasadas,
  };

  // ---------------------------------------------------------- reposição no período
  const decididas = recomendacoes.filter((r) => r.decisao);
  const por = (tipo) => decididas.filter((r) => r.decisao.decisao === tipo);
  const aceitas = por("ACEITAR");
  const ajustadas = por("AJUSTAR");
  const rejeitadas = por("REJEITAR");
  const aprovadas = [...aceitas, ...ajustadas];
  const convertidas = aprovadas.filter((r) => r.decisao.compra_id);
  const horas = decididas.map((r) => (new Date(r.decisao.createdAt) - new Date(r.gerada_em)) / 3600000);
  const variacoes = ajustadas.map(
    (r) => (r.decisao.quantidade_decidida - r.quantidade_sugerida) / r.quantidade_sugerida,
  );
  const reposicao = {
    recomendacoes: recomendacoes.length,
    decididas: decididas.length,
    aceitas: aceitas.length,
    ajustadas: ajustadas.length,
    rejeitadas: rejeitadas.length,
    pendentes_validas: recomendacoes.filter((r) => !r.decisao && new Date(r.valida_ate) > agora).length,
    vencidas_sem_decisao: recomendacoes.filter((r) => !r.decisao && new Date(r.valida_ate) <= agora).length,
    viraram_compra: convertidas.length,
    horas_ate_decisao_media: horas.length ? arred(horas.reduce((t, h) => t + h, 0) / horas.length, 2) : null,
    variacao_media_ajuste: variacoes.length ? arred(variacoes.reduce((t, v) => t + v, 0) / variacoes.length) : null,
  };

  // ---------------------------------------------------------- compras no período
  const noPrazo = recebimentos.filter((e) => e.compra && e.data_recebimento <= e.compra.data_prevista).length;
  const compras = {
    criadas: comprasCriadas,
    recebidas: recebimentos.length,
    recebidas_no_prazo: noPrazo,
    abertas_atrasadas: abertasAtrasadas,
  };

  // ---------------------------------------------------------- movimentos no período
  const semanas = new Map();
  const porTipo = {};
  for (const m of movimentos) {
    porTipo[m.tipo] = (porTipo[m.tipo] || 0) + 1;
    const chave = semanaDe(new Date(m.data_hora));
    const s = semanas.get(chave) || { semana: chave, entradas: 0, saidas: 0, ajustes: 0 };
    if (m.tipo === "AJUSTE") s.ajustes += 1;
    else if (ENTRADAS.includes(m.tipo)) s.entradas += 1;
    else s.saidas += 1;
    semanas.set(chave, s);
  }
  const motivos = {};
  for (const a of ajustes) {
    const codigo = a.dados?.motivo;
    if (codigo) motivos[codigo] = (motivos[codigo] || 0) + 1;
  }
  const movimentacao = {
    lancamentos: movimentos.length,
    por_tipo: porTipo,
    ajustes_por_motivo: Object.entries(motivos)
      .map(([motivo, quantidade]) => ({ motivo, rotulo: MOTIVOS[motivo] || motivo, quantidade }))
      .sort((a, b) => b.quantidade - a.quantidade),
    // Contagem de lançamentos (não de unidades: produtos têm unidades diferentes).
    por_semana: [...semanas.values()].sort((a, b) => a.semana.localeCompare(b.semana)),
  };

  // ---------------------------------------------------------- IA e avaliação humana
  const porIA = explicacoes.filter((e) => e.fonte === "IA").length;
  const media = (c) =>
    avaliacoes.length ? arred(avaliacoes.reduce((t, a) => t + a[c], 0) / avaliacoes.length, 2) : null;
  const notaGeral = avaliacoes.length
    ? arred(avaliacoes.reduce((t, a) => t + CRITERIOS.reduce((u, c) => u + a[c], 0), 0) / (avaliacoes.length * CRITERIOS.length), 2)
    : null;
  const ia = {
    explicacoes: explicacoes.length,
    por_ia: porIA,
    por_regras: explicacoes.length - porIA,
    avaliacoes: avaliacoes.length,
    avaliadores: new Set(avaliacoes.map((a) => a.usuario_id)).size,
    medias: Object.fromEntries(CRITERIOS.map((c) => [c, media(c)])),
    nota_geral: notaGeral,
  };

  // ---------------------------------------------------------- indicadores
  const periodoUrl = `inicio=${p.inicio}&fim=${p.fim}`;
  const indicador = (chave, titulo, numerador, denominador, formula, link, extra = {}) => ({
    chave,
    titulo,
    valor: razao(numerador, denominador),
    formato: "percentual",
    numerador,
    denominador,
    formula,
    link,
    ...extra,
  });
  const indicadores = [
    indicador(
      "acuracia_saldo",
      "Acurácia do saldo",
      ativos - situacao.divergentes,
      ativos,
      "produtos ativos cujo saldo do cadastro = soma do razão ÷ produtos ativos",
      "/app/estoque/controle?divergencia=1",
      { momento: "atual" },
    ),
    indicador(
      "ruptura",
      "Produtos sem estoque",
      situacao.sem_estoque,
      ativos,
      "produtos ativos com saldo ≤ 0 ÷ produtos ativos",
      "/app/estoque/controle?status=SEM_ESTOQUE",
      { momento: "atual", menor_melhor: true },
    ),
    indicador(
      "abaixo_minimo",
      "Abaixo do mínimo",
      situacao.abaixo_minimo,
      ativos,
      "produtos ativos com saldo abaixo do mínimo efetivo (e > 0) ÷ produtos ativos",
      "/app/estoque/controle?status=ABAIXO_MINIMO",
      { momento: "atual", menor_melhor: true },
    ),
    indicador(
      "taxa_decisao",
      "Recomendações decididas",
      reposicao.decididas,
      reposicao.recomendacoes,
      "recomendações do período com decisão ÷ recomendações registradas no período",
      "/app/estoque/decisoes?situacao=PENDENTE",
    ),
    indicador(
      "aceite_integral",
      "Aceite sem ajuste",
      reposicao.aceitas,
      reposicao.decididas,
      "decisões ACEITAR ÷ decisões do período (aceitar + ajustar + rejeitar)",
      "/app/estoque/decisoes?situacao=AJUSTAR",
    ),
    indicador(
      "conversao_compra",
      "Aprovadas que viraram compra",
      reposicao.viraram_compra,
      aceitas.length + ajustadas.length,
      "decisões aceitar/ajustar ligadas a uma compra ÷ decisões aceitar/ajustar do período",
      "/app/estoque/compras",
    ),
    indicador(
      "pontualidade",
      "Recebimentos no prazo",
      compras.recebidas_no_prazo,
      compras.recebidas,
      "entradas com data de recebimento ≤ data prevista da compra ÷ entradas do período",
      "/app/estoque/compras?status=RECEBIDA",
    ),
    indicador(
      "fallback_ia",
      "Explicações pelas regras (IA indisponível)",
      ia.por_regras,
      ia.explicacoes,
      "explicações com fonte REGRAS ÷ explicações pedidas no período",
      "/app/estoque/decisoes",
      { menor_melhor: true },
    ),
    {
      chave: "nota_ia",
      titulo: "Nota média das explicações da IA",
      valor: ia.nota_geral,
      formato: "nota",
      numerador: null,
      denominador: ia.avaliacoes,
      formula: "média das notas (1 a 5) dos 5 critérios em todas as avaliações humanas do período",
      link: "/app/estoque/decisoes",
    },
  ];

  return {
    periodo: { ...p, dias: (Date.parse(p.fim) - Date.parse(p.inicio)) / DIA_MS + 1 },
    atualizado_em: agora.toISOString(),
    indicadores,
    situacao,
    reposicao,
    compras,
    movimentacao,
    ia,
    links: {
      movimentacoes_periodo: `/app/estoque/movimentacoes?${periodoUrl}`,
      ajustes_periodo: `/app/estoque/movimentacoes?tipo=AJUSTE&${periodoUrl}`,
      auditoria: "/app/auditoria",
    },
    limitacoes: [
      "Dados do ambiente de desenvolvimento são sintéticos (SKUs DEV-): os números ilustram o fluxo e não comprovam ganhos reais.",
      "Situação e sugestão refletem o momento da consulta; os demais blocos contam eventos do período (datas em UTC).",
      "O pendente de compra atrasada continua contando como em trânsito até ser recebido ou cancelado.",
      "Indicador com denominador zero aparece sem valor, em vez de 0% ou 100%.",
      "A nota da IA é uma avaliação humana por amostra, não uma medida automática de qualidade.",
    ],
  };
}

module.exports = { painel, periodo };
