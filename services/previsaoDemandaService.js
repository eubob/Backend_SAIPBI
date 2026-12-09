"use strict";

/**
 * Previsão de demanda (FEAT 09): estatística, determinística e avaliada.
 * Nenhuma parte usa IA: o mesmo histórico gera sempre o mesmo número.
 *
 * Demanda do dia = vendas − estornos do razão (dias UTC; dia sem venda = 0).
 * A série vai do primeiro lançamento do produto até ONTEM (hoje está incompleto),
 * limitada aos últimos HISTORICO_MAX_DIAS.
 *
 * Métodos (todos preveem a demanda diária dos próximos h dias):
 *   MEDIA_90        média dos últimos 90 dias. É a REFERÊNCIA: o mesmo consumo
 *                   médio usado pela sugestão de compra.
 *   MEDIA_MOVEL_28  média dos últimos 28 dias (reage mais rápido a mudanças).
 *   SAZONAL_SEMANAL para cada dia futuro, média do mesmo dia da semana nas
 *                   últimas 4 semanas (captura padrão semanal).
 *   SUAVIZACAO_EXP  suavização exponencial simples, α = 0,3 (nível que pesa
 *                   mais os dias recentes).
 *
 * Avaliação temporal (origem móvel, sem olhar o futuro): os últimos k blocos
 * de h dias são escondidos um de cada vez; cada método prevê o bloco usando só
 * os dias anteriores a ele, e o erro é medido contra o que de fato vendeu.
 *   MAE   = Σ|previsto − real| ÷ dias              (unidades por dia)
 *   WAPE  = Σ|previsto − real| ÷ Σ real            (erro dia a dia, em %)
 *   viés  = (Σ previsto − Σ real) ÷ Σ real         (+ superestima, − subestima)
 *   erro do total = |Σ previsto − Σ real| ÷ Σ real por bloco, média dos blocos
 *                   (o que importa para comprar: o total do período)
 * O método recomendado é o de menor erro do total; empate fica com a referência.
 *
 * Histórico insuficiente: menos de TREINO_MINIMO + h dias não permite nem um
 * bloco de teste. O produto recebe a média disponível marcada como "não
 * avaliada", e nenhuma cobertura prevista é calculada para ele.
 */

const { Op } = require("sequelize");
const AppError = require("../utils/AppError");
const { MovimentacaoEstoque, ParametroSistema } = require("../models");
const { posicao } = require("./estoqueConsultaService");
const { DEFINICOES } = require("../config/parametros");
const { isoDia, somarDias, diferencaDias } = require("../utils/datas");

const HISTORICO_MAX_DIAS = 365;
const TREINO_MINIMO = 28;
const BLOCOS = 3;
const HORIZONTE_MAX = 90;
const ALFA = 0.3;
const REFERENCIA = "MEDIA_90";

const arred = (v, casas = 2) => (v === null || v === undefined ? null : Math.round(v * 10 ** casas) / 10 ** casas);
const media = (lista) => (lista.length ? lista.reduce((t, v) => t + v, 0) / lista.length : 0);

// ----- Métodos: (treino: number[], h: number) → previsão diária number[h] -----

const mediaUltimos = (n) => (treino, h) => Array(h).fill(media(treino.slice(-n)));

function sazonalSemanal(treino, h) {
  const fora = [];
  for (let i = 0; i < h; i += 1) {
    const pos = treino.length + i;
    // Mesmo dia da semana: pos − 7, pos − 14, ... que já estejam no treino (até 4).
    const passo = Math.ceil((i + 1) / 7) * 7;
    const valores = [];
    for (let j = pos - passo; j >= 0 && valores.length < 4; j -= 7) valores.push(treino[j]);
    fora.push(media(valores));
  }
  return fora;
}

function suavizacaoExponencial(treino, h) {
  if (!treino.length) return Array(h).fill(0);
  let nivel = media(treino.slice(0, 7));
  for (const v of treino) nivel = ALFA * v + (1 - ALFA) * nivel;
  return Array(h).fill(nivel);
}

const METODOS = {
  MEDIA_90: { rotulo: "Média de 90 dias (referência)", prever: mediaUltimos(90), formula: "Média da demanda diária dos últimos 90 dias × dias do horizonte. Mesmo consumo usado na sugestão de compra." },
  MEDIA_MOVEL_28: { rotulo: "Média móvel de 28 dias", prever: mediaUltimos(28), formula: "Média da demanda diária dos últimos 28 dias × dias do horizonte." },
  SAZONAL_SEMANAL: { rotulo: "Sazonal semanal", prever: sazonalSemanal, formula: "Cada dia futuro = média do mesmo dia da semana nas últimas 4 semanas." },
  SUAVIZACAO_EXP: { rotulo: "Suavização exponencial (α = 0,3)", prever: suavizacaoExponencial, formula: "Nível = 0,3 × demanda do dia + 0,7 × nível anterior; previsão diária = último nível." },
};

/**
 * Avaliação por origem móvel. `serie` é a demanda diária até ontem.
 * @returns {{ blocos:number, metodos:Object<string,{mae,wape,vies,erro_total,previsto,real}> } | null}
 */
function avaliar(serie, h) {
  const blocos = Math.min(BLOCOS, Math.floor((serie.length - TREINO_MINIMO) / h));
  if (blocos < 1) return null;
  const resultado = {};
  for (const [nome, m] of Object.entries(METODOS)) {
    let somaAbs = 0;
    let somaPrev = 0;
    let somaReal = 0;
    let dias = 0;
    const errosTotal = [];
    const detalhes = [];
    for (let b = blocos; b >= 1; b -= 1) {
      const inicio = serie.length - b * h;
      const treino = serie.slice(0, inicio);
      const real = serie.slice(inicio, inicio + h);
      const prev = m.prever(treino, h);
      const totalPrev = prev.reduce((t, v) => t + v, 0);
      const totalReal = real.reduce((t, v) => t + v, 0);
      real.forEach((r, i) => {
        somaAbs += Math.abs(prev[i] - r);
      });
      somaPrev += totalPrev;
      somaReal += totalReal;
      dias += h;
      if (totalReal > 0) errosTotal.push(Math.abs(totalPrev - totalReal) / totalReal);
      detalhes.push({ inicio_indice: inicio, previsto: arred(totalPrev), real: totalReal });
    }
    resultado[nome] = {
      mae: arred(somaAbs / dias, 3),
      wape: somaReal > 0 ? arred((somaAbs / somaReal) * 100, 1) : null,
      vies: somaReal > 0 ? arred(((somaPrev - somaReal) / somaReal) * 100, 1) : null,
      erro_total: errosTotal.length ? arred(media(errosTotal) * 100, 1) : null,
      previsto: arred(somaPrev),
      real: somaReal,
      blocos: detalhes,
      _abs: somaAbs,
      _real: somaReal,
    };
  }
  return { blocos, metodos: resultado };
}

/** Menor erro do total; sem base de comparação (sem venda nos blocos), fica a referência. */
function escolher(avaliacao) {
  if (!avaliacao) return REFERENCIA;
  let melhor = REFERENCIA;
  for (const [nome, r] of Object.entries(avaliacao.metodos)) {
    const atual = avaliacao.metodos[melhor].erro_total;
    if (r.erro_total !== null && (atual === null || r.erro_total < atual - 1e-9)) melhor = nome;
  }
  return melhor;
}

// ----- Dados -----

async function horizontePadrao(empresaId) {
  const chave = "ANALYTICS.PERIODO_PREVISAO_DIAS";
  const linha = await ParametroSistema.findOne({ where: { empresa_id: empresaId, chave } });
  const n = Number(linha ? linha.valor : DEFINICOES.get(chave).valor);
  return Number.isInteger(n) ? Math.min(Math.max(n, 1), HORIZONTE_MAX) : 30;
}

/** Demanda diária por produto, do primeiro lançamento (limitado) até ontem. */
async function demandas(empresaId, agora, produtoId) {
  const ontem = somarDias(isoDia(agora), -1);
  const limite = somarDias(ontem, -(HISTORICO_MAX_DIAS - 1));
  const where = { empresa_id: empresaId, data_hora: { [Op.lt]: new Date(`${isoDia(agora)}T00:00:00Z`) } };
  if (produtoId) where.produto_id = produtoId;
  const movs = await MovimentacaoEstoque.findAll({
    attributes: ["produto_id", "tipo", "quantidade", "data_hora"],
    where,
    order: [["data_hora", "ASC"]],
    raw: true,
  });
  const porProduto = new Map();
  for (const m of movs) {
    const dia = isoDia(new Date(m.data_hora));
    let p = porProduto.get(m.produto_id);
    if (!p) {
      p = { primeiro: dia, dias: new Map() };
      porProduto.set(m.produto_id, p);
    }
    if (m.tipo === "SAIDA_VENDA" || m.tipo === "ESTORNO_VENDA")
      // Venda grava quantidade negativa e estorno positiva: demanda = −Σ.
      p.dias.set(dia, (p.dias.get(dia) || 0) - Number(m.quantidade));
  }
  const series = new Map();
  for (const [id, p] of porProduto) {
    const inicio = p.primeiro > limite ? p.primeiro : limite;
    const n = diferencaDias(inicio, ontem) + 1;
    const valores = [];
    for (let i = 0; i < n; i += 1) valores.push(Math.max(p.dias.get(somarDias(inicio, i)) || 0, 0));
    series.set(id, { inicio, valores });
  }
  return { ontem, series };
}

/** Previsão e avaliação de uma série. */
function preverSerie(valores, h) {
  const totalHistorico = valores.reduce((t, v) => t + v, 0);
  const avaliacao = avaliar(valores, h);
  const metodo = escolher(avaliacao);
  const diaria = METODOS[metodo].prever(valores, h);
  const total = diaria.reduce((t, v) => t + v, 0);
  const zeros = valores.filter((v) => v === 0).length;
  let status = "AVALIADO";
  if (!valores.length || totalHistorico === 0) status = "SEM_DEMANDA";
  else if (!avaliacao) status = "HISTORICO_INSUFICIENTE";
  return {
    status,
    metodo,
    diaria,
    total,
    avaliacao,
    dias_historico: valores.length,
    demanda_historico: totalHistorico,
    pct_dias_sem_venda: valores.length ? arred((zeros / valores.length) * 100, 1) : null,
    intermitente: valores.length > 0 && zeros / valores.length > 0.5,
  };
}

function metricasPublicas(avaliacao) {
  if (!avaliacao) return null;
  return Object.fromEntries(
    Object.entries(avaliacao.metodos).map(([nome, r]) => [
      nome,
      { rotulo: METODOS[nome].rotulo, mae: r.mae, wape: r.wape, vies: r.vies, erro_total: r.erro_total, previsto: r.previsto, real: r.real },
    ]),
  );
}

function cobertura(p, prev, agora) {
  if (prev.status !== "AVALIADO") return { dias: null, data_ruptura: null };
  const porDia = prev.total / prev.diaria.length;
  if (porDia <= 0) return { dias: null, data_ruptura: null };
  const disponivel = Math.max(p.saldo, 0) + (p.em_transito || 0);
  const dias = Math.floor(disponivel / porDia);
  return { dias, data_ruptura: somarDias(isoDia(agora), dias) };
}

const FORMULAS = [
  "Demanda do dia = vendas − estornos do razão; dia sem venda conta como 0. Hoje não entra (está incompleto).",
  `Avaliação: os últimos ${BLOCOS} blocos de h dias são previstos só com os dias anteriores a cada bloco e comparados com o real.`,
  "Erro do total = |previsto − real| ÷ real no bloco (média dos blocos). WAPE = Σ|erro diário| ÷ Σ real. Viés = (Σ previsto − Σ real) ÷ Σ real.",
  "Método recomendado = menor erro do total; empate ou sem venda nos blocos fica com a referência (média de 90 dias).",
  "Cobertura prevista = (saldo + em trânsito) ÷ previsão diária, só para produtos avaliados.",
];
const LIMITACOES = [
  "Dias sem estoque aparecem como demanda zero: a venda perdida não é observada e a previsão tende a subestimar produtos que faltaram.",
  "Métodos simples, sem promoções, preço, feriados ou tendência longa. Servem como linha de base auditável, não como previsão definitiva.",
  `Produtos com menos de ${TREINO_MINIMO} dias + o horizonte de histórico não são avaliados; a média exibida para eles não tem erro medido.`,
  "Demanda intermitente (mais da metade dos dias sem venda) costuma ter erro diário alto; prefira olhar o total do período.",
  "A sugestão de compra continua usando a média de 90 dias; a previsão não altera a recomendação registrada.",
  "Dias em UTC, como o restante do sistema.",
];

function lerHorizonte(valor, padrao) {
  if (valor === undefined || valor === "") return padrao;
  const n = Number(valor);
  if (!Number.isInteger(n) || n < 1 || n > HORIZONTE_MAX) throw new AppError(400, `horizonte deve ser um inteiro de 1 a ${HORIZONTE_MAX}.`);
  return n;
}

/**
 * Sem produto_id: lista dos produtos ativos com previsão, método e erro, mais a
 * comparação dos métodos na empresa. Com produto_id: série, previsão diária e
 * avaliação por bloco do produto.
 */
async function prever(empresaId, filtros = {}, agora = new Date()) {
  const h = lerHorizonte(filtros.horizonte, await horizontePadrao(empresaId));
  const produtoId = filtros.produto_id !== undefined && filtros.produto_id !== "" ? Number(filtros.produto_id) : null;
  if (produtoId !== null && (!Number.isInteger(produtoId) || produtoId < 1)) throw new AppError(400, "produto_id inválido.");

  const [itens, { ontem, series }] = await Promise.all([posicao(empresaId), demandas(empresaId, agora, produtoId)]);
  const base = { horizonte: h, gerado_em: agora.toISOString(), historico_ate: ontem, referencia: REFERENCIA, formulas: FORMULAS, limitacoes: LIMITACOES, usa_ia: false };
  const metodos = Object.entries(METODOS).map(([valor, m]) => ({ valor, rotulo: m.rotulo, formula: m.formula }));

  if (produtoId !== null) {
    const p = itens.find((i) => i.id === produtoId);
    if (!p) throw new AppError(404, "Produto não encontrado nesta empresa.");
    const s = series.get(produtoId) || { inicio: null, valores: [] };
    const prev = preverSerie(s.valores, h);
    const todas = Object.fromEntries(Object.entries(METODOS).map(([n, m]) => [n, m.prever(s.valores, h)]));
    const recentes = Math.min(s.valores.length, 120);
    const offset = s.valores.length - recentes;
    return {
      ...base,
      metodos,
      produto: { id: p.id, nome: p.nome, sku: p.sku, unidade: p.unidade, categoria: p.categoria },
      saldo: p.saldo,
      em_transito: p.em_transito,
      status: prev.status,
      metodo_recomendado: prev.metodo,
      previsao_total: arred(prev.total),
      previsao_diaria: arred(prev.total / h, 3),
      cobertura: cobertura(p, prev, agora),
      dias_historico: prev.dias_historico,
      demanda_historico: prev.demanda_historico,
      pct_dias_sem_venda: prev.pct_dias_sem_venda,
      intermitente: prev.intermitente,
      avaliacao: prev.avaliacao
        ? {
            blocos: prev.avaliacao.blocos,
            metricas: metricasPublicas(prev.avaliacao),
            por_bloco: Object.fromEntries(
              Object.entries(prev.avaliacao.metodos).map(([n, r]) => [
                n,
                r.blocos.map((b) => ({
                  inicio: somarDias(s.inicio, b.inicio_indice),
                  fim: somarDias(s.inicio, b.inicio_indice + h - 1),
                  previsto: b.previsto,
                  real: b.real,
                })),
              ]),
            ),
          }
        : null,
      // Últimos 120 dias reais + próximos h dias previstos (cada método).
      serie: s.valores.slice(offset).map((v, i) => ({ data: somarDias(s.inicio, offset + i), real: v })),
      futuro: Array.from({ length: h }, (_, i) => ({
        data: somarDias(ontem, i + 1),
        ...Object.fromEntries(Object.entries(todas).map(([n, v]) => [n, arred(v[i], 3)])),
      })),
    };
  }

  const lista = [];
  const acumulado = Object.fromEntries(Object.keys(METODOS).map((n) => [n, { abs: 0, real: 0, erros: [] }]));
  for (const p of itens.filter((i) => i.ativo !== false)) {
    const s = series.get(p.id) || { valores: [] };
    const prev = preverSerie(s.valores, h);
    if (prev.avaliacao)
      for (const [n, r] of Object.entries(prev.avaliacao.metodos)) {
        acumulado[n].abs += r._abs;
        acumulado[n].real += r._real;
        if (r.erro_total !== null) acumulado[n].erros.push(r.erro_total);
      }
    const m = prev.avaliacao?.metodos;
    lista.push({
      produto: { id: p.id, nome: p.nome, sku: p.sku, unidade: p.unidade, categoria: p.categoria },
      status: prev.status,
      metodo_recomendado: prev.metodo,
      previsao_total: arred(prev.total),
      previsao_diaria: arred(prev.total / h, 3),
      erro_total: m ? m[prev.metodo].erro_total : null,
      erro_total_referencia: m ? m[REFERENCIA].erro_total : null,
      saldo: p.saldo,
      em_transito: p.em_transito,
      cobertura: cobertura(p, prev, agora),
      dias_historico: prev.dias_historico,
      intermitente: prev.intermitente,
    });
  }
  lista.sort(
    (a, b) =>
      (a.cobertura.dias ?? Infinity) - (b.cobertura.dias ?? Infinity) || b.previsao_total - a.previsao_total || a.produto.nome.localeCompare(b.produto.nome),
  );
  const avaliados = lista.filter((i) => i.status === "AVALIADO").length;
  return {
    ...base,
    metodos,
    resumo: {
      produtos: lista.length,
      avaliados,
      historico_insuficiente: lista.filter((i) => i.status === "HISTORICO_INSUFICIENTE").length,
      sem_demanda: lista.filter((i) => i.status === "SEM_DEMANDA").length,
      intermitentes: lista.filter((i) => i.intermitente).length,
      ruptura_no_horizonte: lista.filter((i) => i.cobertura.dias !== null && i.cobertura.dias < h).length,
    },
    // Comparação dos métodos somando todos os produtos avaliados.
    comparacao: Object.entries(acumulado).map(([n, a]) => ({
      metodo: n,
      rotulo: METODOS[n].rotulo,
      wape: a.real > 0 ? arred((a.abs / a.real) * 100, 1) : null,
      erro_total_medio: a.erros.length ? arred(media(a.erros), 1) : null,
      recomendado_em: lista.filter((i) => i.status === "AVALIADO" && i.metodo_recomendado === n).length,
    })),
    itens: lista,
  };
}

module.exports = { prever, avaliar, escolher, preverSerie, METODOS, TREINO_MINIMO };
