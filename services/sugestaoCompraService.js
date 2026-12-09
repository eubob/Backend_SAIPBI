"use strict";

/**
 * Sugestão de compra (recomendação de reposição).
 *
 * Cálculo determinístico e explicável, feito pelo servidor. A IA pode explicar
 * o resultado, mas não o altera; a compra só é gerada se o gestor confirmar.
 *
 *   consumo diário  = vendas líquidas (vendas − estornos) na janela ÷ dias
 *   posição         = saldo + em trânsito (pendente das compras PEDIDAS e PARCIAIS)
 *   ponto de pedido = máx(mínimo, segurança + consumo × prazo do fornecedor)
 *   estoque alvo    = máx(mínimo, segurança + consumo × (prazo + cobertura)),
 *                     limitado ao máximo quando houver
 *   necessidade     = alvo − posição (só quando posição ≤ ponto de pedido)
 *   quantidade      = necessidade respeitando lote mínimo e múltiplo de compra
 *
 * Mínimo, máximo, segurança e dias de cobertura seguem a herança
 * produto → categoria → empresa (regrasEstoqueService).
 */

const { Op, fn, col } = require("sequelize");
const { MovimentacaoEstoque, ProdutoFornecedor, Fornecedor } = require("../models");
const consulta = require("./estoqueConsultaService");

const JANELA_DIAS = 90;
// Produtos com histórico mais curto usam o período real, com este piso.
const JANELA_MINIMA_DIAS = 7;
const { DIA_MS } = require("../utils/datas");
const { centavos, reais } = require("../utils/valores");
const ORDEM_PRIORIDADE = { ALTA: 0, MEDIA: 1, BAIXA: 2 };

const arred = (v, casas = 2) => Math.round(v * 10 ** casas) / 10 ** casas;
const fmt = (v) => arred(v).toLocaleString("pt-BR");

/**
 * Consumo diário médio por produto: vendas líquidas na janela dividida pelos
 * dias observados (a janela, ou desde a primeira movimentação se for menor).
 */
async function consumoDiario(empresaId, agora = new Date()) {
  const inicio = new Date(agora.getTime() - JANELA_DIAS * DIA_MS);
  const [vendas, primeiras] = await Promise.all([
    MovimentacaoEstoque.findAll({
      attributes: ["produto_id", [fn("SUM", col("quantidade")), "total"]],
      where: {
        empresa_id: empresaId,
        tipo: ["SAIDA_VENDA", "ESTORNO_VENDA"],
        data_hora: { [Op.gte]: inicio, [Op.lte]: agora },
      },
      group: ["produto_id"],
      raw: true,
    }),
    MovimentacaoEstoque.findAll({
      attributes: ["produto_id", [fn("MIN", col("data_hora")), "primeira"]],
      where: { empresa_id: empresaId },
      group: ["produto_id"],
      raw: true,
    }),
  ]);

  const desde = new Map(primeiras.map((p) => [p.produto_id, new Date(p.primeira)]));
  const mapa = new Map();
  for (const v of vendas) {
    const vendido = Math.max(-Number(v.total), 0); // saídas são negativas no razão
    const primeira = desde.get(v.produto_id);
    const observados = primeira
      ? Math.min(JANELA_DIAS, Math.max(JANELA_MINIMA_DIAS, Math.ceil((agora - primeira) / DIA_MS)))
      : JANELA_DIAS;
    mapa.set(v.produto_id, { vendido, dias: observados, diario: vendido / observados });
  }
  return mapa;
}

/** Fornecedor usado na sugestão: o principal; senão o de menor prazo e custo. */
async function fornecedoresPreferidos(empresaId) {
  const vinculos = await ProdutoFornecedor.findAll({
    where: { empresa_id: empresaId },
    include: [
      {
        model: Fornecedor,
        as: "fornecedor",
        attributes: ["id", "razao_social"],
        where: { ativo: true },
        required: true,
      },
    ],
  });
  const melhor = new Map();
  const preferir = (a, b) =>
    Number(b.principal) - Number(a.principal) ||
    a.prazo_padrao_dias - b.prazo_padrao_dias ||
    Number(a.custo) - Number(b.custo);
  for (const v of vinculos) {
    const atual = melhor.get(v.produto_id);
    if (!atual || preferir(v, atual) < 0) melhor.set(v.produto_id, v);
  }
  return melhor;
}

/** Arredonda para cima respeitando lote mínimo e múltiplo de compra. */
function ajustarAoFornecedor(necessidade, loteMinimo, multiplo) {
  const base = Math.max(necessidade, loteMinimo);
  return Math.ceil(base / multiplo) * multiplo;
}

/**
 * Calcula a sugestão de um produto. Função pura (testável sem banco).
 * Retorna null quando o produto não precisa de reposição.
 */
function calcularItem(produto, consumo, fornecedor) {
  const r = produto.regras_estoque;
  const minimo = r.minimo.valor ?? 0;
  const seguranca = r.seguranca.valor ?? 0;
  const maximo = r.maximo.valor;
  const cobertura = r.cobertura?.valor ?? 0;
  const diario = consumo?.diario ?? 0;
  const prazo = fornecedor?.prazo_dias ?? 0;

  const posicao = produto.saldo + produto.em_transito;
  const pontoPedido = Math.max(minimo, seguranca + diario * prazo);
  if (posicao > pontoPedido) return null;

  let alvo = Math.max(minimo, seguranca + diario * (prazo + cobertura));
  if (maximo !== null) alvo = Math.min(alvo, maximo);
  const necessidade = Math.ceil(alvo - posicao);
  if (necessidade <= 0) return null;

  const avisos = [];
  let quantidade = necessidade;
  if (fornecedor) {
    quantidade = ajustarAoFornecedor(necessidade, fornecedor.lote_minimo, fornecedor.multiplo_compra);
    if (maximo !== null && posicao + quantidade > maximo) {
      // Tenta caber no máximo sem quebrar lote mínimo e múltiplo.
      const cabe = Math.floor((maximo - posicao) / fornecedor.multiplo_compra) * fornecedor.multiplo_compra;
      if (cabe > 0 && cabe >= fornecedor.lote_minimo) quantidade = cabe;
      else avisos.push("O lote mínimo ou o múltiplo do fornecedor faz a compra passar do estoque máximo.");
    }
  } else {
    avisos.push("Nenhum fornecedor ativo vinculado: defina um fornecedor para gerar a compra.");
  }
  // Trânsito ambíguo (contrato da recomendação, item 4): compra atrasada pode ter
  // chegado em parte. Continua contando como a caminho, mas o gestor é avisado.
  if (produto.em_transito_atrasado > 0)
    avisos.push(
      `${fmt(produto.em_transito_atrasado)} ${produto.unidade} em trânsito são de compra com entrega atrasada e foram considerados a caminho. ` +
        "Confirme o recebimento ou cancele a compra antes de decidir.",
    );
  if (!consumo || consumo.vendido === 0)
    avisos.push(`Sem vendas nos últimos ${JANELA_DIAS} dias: a sugestão usa apenas mínimo e segurança.`);

  const diasRestantes = diario > 0 ? Math.floor(Math.max(produto.saldo, 0) / diario) : null;
  let prioridade = "BAIXA";
  if (produto.saldo <= 0 || (diasRestantes !== null && fornecedor && diasRestantes < prazo))
    prioridade = "ALTA";
  else if (posicao < Math.max(minimo, seguranca)) prioridade = "MEDIA";

  const un = produto.unidade;
  const motivos = [];
  if (produto.saldo <= 0) motivos.push("Produto sem estoque.");
  motivos.push(
    `Posição ${fmt(posicao)} ${un} (saldo ${fmt(produto.saldo)} + ${fmt(produto.em_transito)} em trânsito) ` +
      `está no ponto de pedido ou abaixo dele (${fmt(pontoPedido)} ${un}).`,
  );
  if (diario > 0)
    motivos.push(
      `Consumo médio de ${fmt(diario)} ${un}/dia; ${fornecedor ? `prazo de entrega de ${prazo} dia(s)` : "sem prazo de fornecedor"} ` +
        `e cobertura de ${cobertura} dia(s).`,
    );
  if (diasRestantes !== null)
    motivos.push(
      fornecedor && diasRestantes < prazo
        ? `O saldo dura cerca de ${diasRestantes} dia(s), menos que o prazo de entrega: risco de ruptura.`
        : `O saldo dura cerca de ${diasRestantes} dia(s).`,
    );
  motivos.push(`Estoque alvo de ${fmt(alvo)} ${un}; faltam ${fmt(necessidade)} ${un}.`);
  if (fornecedor && quantidade !== necessidade)
    motivos.push(
      `Quantidade ajustada para ${fmt(quantidade)} ${un} pelo lote mínimo (${fornecedor.lote_minimo}) ` +
        `e múltiplo de compra (${fornecedor.multiplo_compra}) do fornecedor.`,
    );

  return {
    produto: {
      id: produto.id,
      nome: produto.nome,
      sku: produto.sku,
      unidade: un,
      categoria: produto.categoria?.nome ?? null,
    },
    saldo: produto.saldo,
    em_transito: produto.em_transito,
    em_transito_atrasado: produto.em_transito_atrasado ?? 0,
    consumo_diario: arred(diario),
    dias_restantes: diasRestantes,
    regras: {
      minimo: r.minimo,
      maximo: r.maximo,
      seguranca: r.seguranca,
      cobertura: r.cobertura ?? { valor: null, origem: null },
    },
    ponto_pedido: arred(pontoPedido),
    estoque_alvo: arred(alvo),
    necessidade,
    quantidade_sugerida: quantidade,
    fornecedor,
    custo_estimado: fornecedor ? reais(centavos(fornecedor.custo) * quantidade) : null,
    prioridade,
    motivos,
    avisos,
  };
}

/**
 * Para produtos que ainda não precisam de compra: em quantos dias a posição
 * atinge o ponto de pedido, mantido o consumo médio. Null sem consumo.
 */
function previsaoPedido(produto, consumo, fornecedor) {
  const diario = consumo?.diario ?? 0;
  if (diario <= 0) return null;
  const r = produto.regras_estoque;
  const prazo = fornecedor?.prazo_dias ?? 0;
  const pontoPedido = Math.max(r.minimo.valor ?? 0, (r.seguranca.valor ?? 0) + diario * prazo);
  const posicao = produto.saldo + produto.em_transito;
  if (posicao <= pontoPedido) return null;
  return {
    dias: Math.floor((posicao - pontoPedido) / diario),
    pontoPedido,
    posicao,
    diario,
  };
}

/** `opcoes.itens` reaproveita uma posição já consultada (evita repetir a leitura). */
async function sugestoes(empresaId, agora = new Date(), opcoes = {}) {
  const [itens, consumos, fornecedores] = await Promise.all([
    opcoes.itens ?? consulta.posicao(empresaId),
    consumoDiario(empresaId, agora),
    fornecedoresPreferidos(empresaId),
  ]);

  const resultado = [];
  const proximas = [];
  const bloqueados = [];
  for (const produto of itens) {
    // Saldo que não bate com o razão: não recomenda quantidade (F02-03).
    if (produto.divergencia) {
      bloqueados.push({
        produto: { id: produto.id, nome: produto.nome, sku: produto.sku, unidade: produto.unidade },
        saldo: produto.saldo,
        saldo_razao: produto.saldo_razao,
        motivo: `Saldo do cadastro (${produto.saldo}) difere do razão de movimentações (${produto.saldo_razao}). Corrija antes de comprar.`,
      });
      continue;
    }
    const v = fornecedores.get(produto.id);
    const fornecedor = v
      ? {
          id: v.fornecedor.id,
          razao_social: v.fornecedor.razao_social,
          prazo_dias: v.prazo_padrao_dias,
          lote_minimo: v.lote_minimo,
          multiplo_compra: v.multiplo_compra,
          custo: Number(v.custo),
        }
      : null;
    const consumo = consumos.get(produto.id);
    const item = calcularItem(produto, consumo, fornecedor);
    if (item) {
      resultado.push(item);
      continue;
    }
    // Antecipação: atinge o ponto de pedido dentro da cobertura configurada.
    const previsao = previsaoPedido(produto, consumo, fornecedor);
    const cobertura = produto.regras_estoque.cobertura?.valor ?? 0;
    if (previsao && previsao.dias <= cobertura)
      proximas.push({
        produto: {
          id: produto.id,
          nome: produto.nome,
          sku: produto.sku,
          unidade: produto.unidade,
          categoria: produto.categoria?.nome ?? null,
        },
        posicao: previsao.posicao,
        ponto_pedido: arred(previsao.pontoPedido),
        consumo_diario: arred(previsao.diario),
        dias_ate_pedido: previsao.dias,
        data_estimada: new Date(agora.getTime() + previsao.dias * DIA_MS).toISOString().slice(0, 10),
        fornecedor: fornecedor ? { id: fornecedor.id, razao_social: fornecedor.razao_social } : null,
      });
  }
  proximas.sort((a, b) => a.dias_ate_pedido - b.dias_ate_pedido);
  resultado.sort(
    (a, b) =>
      ORDEM_PRIORIDADE[a.prioridade] - ORDEM_PRIORIDADE[b.prioridade] ||
      (a.dias_restantes ?? Infinity) - (b.dias_restantes ?? Infinity) ||
      a.produto.nome.localeCompare(b.produto.nome),
  );

  const porFornecedor = new Map();
  for (const i of resultado.filter((x) => x.fornecedor)) {
    const f = porFornecedor.get(i.fornecedor.id) || {
      fornecedor: { id: i.fornecedor.id, razao_social: i.fornecedor.razao_social },
      itens: 0,
      valorCentavos: 0,
    };
    f.itens += 1;
    f.valorCentavos += centavos(i.custo_estimado);
    porFornecedor.set(i.fornecedor.id, f);
  }

  return {
    gerado_em: agora.toISOString(),
    janela_consumo_dias: JANELA_DIAS,
    itens: resultado,
    proximas_reposicoes: proximas,
    bloqueados,
    resumo: {
      bloqueados: bloqueados.length,
      itens: resultado.length,
      alta: resultado.filter((i) => i.prioridade === "ALTA").length,
      sem_fornecedor: resultado.filter((i) => !i.fornecedor).length,
      valor_estimado: reais([...porFornecedor.values()].reduce((t, f) => t + f.valorCentavos, 0)),
      por_fornecedor: [...porFornecedor.values()].map((f) => ({
        fornecedor: f.fornecedor,
        itens: f.itens,
        valor: reais(f.valorCentavos),
      })),
    },
    premissas: [
      `Consumo médio = vendas líquidas (vendas − estornos) dos últimos ${JANELA_DIAS} dias, ou desde a primeira movimentação do produto.`,
      "Posição = saldo atual + o que falta receber das compras PEDIDAS e PARCIAIS (em trânsito).",
      "Fornecedor: o principal do produto; sem principal, o de menor prazo e custo.",
      "Próximas reposições: produtos que, mantido o consumo médio, atingem o ponto de pedido dentro dos dias de cobertura.",
      "Valores estimados pelo custo cadastrado no vínculo produto × fornecedor.",
      "É uma recomendação: nada é comprado sem a confirmação do gestor.",
    ],
  };
}

module.exports = { sugestoes, calcularItem, previsaoPedido, ajustarAoFornecedor };
