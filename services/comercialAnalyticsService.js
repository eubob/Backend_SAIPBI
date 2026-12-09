"use strict";

const AppError = require("../utils/AppError");
const { Saida, ItemSaida, Produto, Cliente, Usuario, Sequelize } = require("../models");

const { Op } = Sequelize;
const { DIA_MS, FORMATO_DATA, isoDia, somarDias, diferencaDias } = require("../utils/datas");
const { centavos } = require("../utils/valores");
const LIMITE_DIAS = 366;

/**
 * Valida um período fechado [inicio, fim] em datas UTC (YYYY-MM-DD) e devolve
 * o intervalo semiaberto [inicio, fimExclusivo) usado nas consultas.
 */
function validarPeriodo(inicio, fim) {
  if (!FORMATO_DATA.test(inicio || "") || !FORMATO_DATA.test(fim || "")) {
    throw new AppError(400, "Informe inicio e fim no formato YYYY-MM-DD.");
  }
  const a = new Date(`${inicio}T00:00:00.000Z`);
  const b = new Date(`${fim}T00:00:00.000Z`);
  if (
    Number.isNaN(a.getTime()) ||
    Number.isNaN(b.getTime()) ||
    a.toISOString().slice(0, 10) !== inicio ||
    b.toISOString().slice(0, 10) !== fim ||
    b < a ||
    (b - a) / DIA_MS > LIMITE_DIAS
  ) {
    throw new AppError(
      400,
      `Período inválido ou superior a ${LIMITE_DIAS} dias.`,
    );
  }
  return { inicio: a, fimExclusivo: new Date(b.getTime() + DIA_MS) };
}

const dinheiro = (centavos) => Math.round(centavos) / 100;

async function indicadoresComerciais(empresaId, inicio, fim) {
  const periodo = validarPeriodo(inicio, fim);
  const vendas = await Saida.findAll({
    where: {
      empresa_id: empresaId,
      tipo: "VENDA",
      status: "REGISTRADA",
      data_hora: { [Op.gte]: periodo.inicio, [Op.lt]: periodo.fimExclusivo },
    },
    attributes: ["id", "data_hora", "cliente_id"],
    include: [
      {
        model: ItemSaida,
        as: "itens",
        attributes: ["produto_id", "quantidade", "preco_unitario"],
        include: [
          {
            model: Produto,
            as: "produto",
            attributes: ["id", "nome"],
            required: true,
            where: { empresa_id: empresaId },
          },
        ],
      },
    ],
    order: [["data_hora", "ASC"]],
  });

  const porDia = new Map();
  const produtos = new Map();
  const clientes = new Set();
  let receitaCentavos = 0;
  let unidades = 0;

  for (const venda of vendas) {
    const dia = new Date(venda.data_hora).toISOString().slice(0, 10);
    if (venda.cliente_id) clientes.add(venda.cliente_id);
    for (const item of venda.itens) {
      const quantidade = Number(item.quantidade);
      const centavos = Math.round(Number(item.preco_unitario) * 100) * quantidade;
      receitaCentavos += centavos;
      unidades += quantidade;
      porDia.set(dia, (porDia.get(dia) || 0) + centavos);
      const p = produtos.get(item.produto_id) || {
        produto: item.produto.nome,
        unidades: 0,
        receitaCentavos: 0,
      };
      p.unidades += quantidade;
      p.receitaCentavos += centavos;
      produtos.set(item.produto_id, p);
    }
  }

  return {
    periodo: { inicio, fim },
    indicadores: {
      quantidadeVendas: vendas.length,
      faturamento: dinheiro(receitaCentavos),
      ticketMedio: vendas.length ? dinheiro(receitaCentavos / vendas.length) : 0,
      unidadesVendidas: unidades,
      clientesIdentificados: clientes.size,
    },
    faturamentoDiario: [...porDia].map(([data, centavos]) => ({
      data,
      valor: dinheiro(centavos),
    })),
    produtosMaisVendidos: [...produtos.values()]
      .sort((a, b) => b.receitaCentavos - a.receitaCentavos)
      .slice(0, 5)
      .map((p) => ({
        produto: p.produto,
        unidades: p.unidades,
        faturamento: dinheiro(p.receitaCentavos),
      })),
    limitacoes: [
      "Sem metas de venda: o esquema não define metas; o vendedor é o usuário que registrou a venda.",
      "Faturamento bruto (quantidade × preço unitário) de saídas REGISTRADAS; não considera impostos, descontos ou devoluções e não equivale a receita recebida.",
      "Clientes identificados não representam todos os clientes ativos.",
    ],
  };
}

// ---------------------------------------------------------------------------
// Relatório comercial (Visão Geral, Vendas por Período, Desempenho por Vendedor)
// ---------------------------------------------------------------------------

const valorVenda = (venda) =>
  venda.itens.reduce((t, i) => t + centavos(i.preco_unitario) * Number(i.quantidade), 0);
const variacao = (atual, anterior) => (anterior > 0 ? Math.round(((atual - anterior) / anterior) * 1000) / 10 : null);
const participacao = (parte, total) => (total > 0 ? Math.round((parte / total) * 1000) / 10 : 0);

function resumir(vendas) {
  const registradas = vendas.filter((v) => v.status === "REGISTRADA");
  const faturamento = registradas.reduce((t, v) => t + v._valor, 0);
  return {
    vendas: registradas.length,
    faturamento,
    ticket: registradas.length ? faturamento / registradas.length : 0,
  };
}

/**
 * Indicadores do período e comparação com o período anterior de mesmo tamanho.
 * Faturamento = soma de quantidade × preço das vendas REGISTRADAS (estornadas
 * ficam fora e aparecem à parte). A venda conta no dia em que foi registrada.
 */
async function relatorio(empresaId, filtros = {}, agora = new Date()) {
  let { inicio, fim } = filtros;
  if (!inicio && !fim) {
    fim = isoDia(agora);
    inicio = somarDias(fim, -29);
  }
  const periodo = validarPeriodo(inicio, fim);
  const dias = diferencaDias(inicio, fim) + 1;
  const inicioAnterior = somarDias(inicio, -dias);
  const fimAnterior = somarDias(inicio, -1);

  const todas = await Saida.findAll({
    where: {
      empresa_id: empresaId,
      tipo: "VENDA",
      data_hora: { [Op.gte]: new Date(`${inicioAnterior}T00:00:00Z`), [Op.lt]: periodo.fimExclusivo },
    },
    attributes: ["id", "data_hora", "status", "cliente_id", "usuario_id"],
    include: [
      { model: Cliente, as: "cliente", attributes: ["id", "nome"] },
      { model: Usuario, as: "usuario", attributes: ["id", "nome"] },
      {
        model: ItemSaida,
        as: "itens",
        attributes: ["produto_id", "quantidade", "preco_unitario"],
        include: [{ model: Produto, as: "produto", attributes: ["id", "nome", "unidade"] }],
      },
    ],
    order: [
      ["data_hora", "DESC"],
      ["id", "DESC"],
    ],
  });
  for (const v of todas) {
    v._valor = valorVenda(v);
    v._dia = isoDia(new Date(v.data_hora));
  }
  const atuais = todas.filter((v) => v._dia >= inicio);
  const anteriores = todas.filter((v) => v._dia < inicio);
  const registradas = atuais.filter((v) => v.status === "REGISTRADA");
  const estornadas = atuais.filter((v) => v.status === "CANCELADA");
  const atual = resumir(atuais);
  const anterior = resumir(anteriores);

  const diario = new Map();
  for (let i = 0; i < dias; i++) diario.set(somarDias(inicio, i), { faturamento: 0, vendas: 0 });
  const vendedores = new Map();
  const produtos = new Map();
  const clientes = new Map();
  for (const v of atuais) {
    const vendedor = vendedores.get(v.usuario_id) || {
      id: v.usuario_id,
      nome: v.usuario?.nome ?? "Sem usuário registrado",
      vendas: 0,
      faturamento: 0,
      estornos: 0,
    };
    vendedores.set(v.usuario_id, vendedor);
    if (v.status !== "REGISTRADA") {
      vendedor.estornos += 1;
      continue;
    }
    vendedor.vendas += 1;
    vendedor.faturamento += v._valor;
    const d = diario.get(v._dia);
    d.faturamento += v._valor;
    d.vendas += 1;
    if (v.cliente) {
      const c = clientes.get(v.cliente.id) || { id: v.cliente.id, nome: v.cliente.nome, vendas: 0, faturamento: 0 };
      c.vendas += 1;
      c.faturamento += v._valor;
      clientes.set(c.id, c);
    }
    for (const item of v.itens) {
      const p = produtos.get(item.produto_id) || {
        id: item.produto_id,
        nome: item.produto?.nome,
        unidade: item.produto?.unidade,
        quantidade: 0,
        faturamento: 0,
      };
      p.quantidade += Number(item.quantidade);
      p.faturamento += centavos(item.preco_unitario) * Number(item.quantidade);
      produtos.set(p.id, p);
    }
  }

  const fat = atual.faturamento;
  const emReais = (lista, limite) =>
    lista
      .sort((a, b) => b.faturamento - a.faturamento)
      .slice(0, limite)
      .map((x) => ({ ...x, faturamento: dinheiro(x.faturamento), participacao: participacao(x.faturamento, fat) }));

  return {
    periodo: { inicio, fim, dias },
    periodo_anterior: { inicio: inicioAnterior, fim: fimAnterior },
    indicadores: {
      vendas: atual.vendas,
      faturamento: dinheiro(atual.faturamento),
      ticket_medio: dinheiro(atual.ticket),
      clientes_identificados: new Set(registradas.filter((v) => v.cliente_id).map((v) => v.cliente_id)).size,
      vendas_sem_cliente: registradas.filter((v) => !v.cliente_id).length,
      estornos: estornadas.length,
      valor_estornado: dinheiro(estornadas.reduce((t, v) => t + v._valor, 0)),
    },
    anterior: {
      vendas: anterior.vendas,
      faturamento: dinheiro(anterior.faturamento),
      ticket_medio: dinheiro(anterior.ticket),
    },
    variacao: {
      vendas: variacao(atual.vendas, anterior.vendas),
      faturamento: variacao(atual.faturamento, anterior.faturamento),
      ticket_medio: variacao(atual.ticket, anterior.ticket),
    },
    diario: [...diario].map(([data, d]) => ({ data, faturamento: dinheiro(d.faturamento), vendas: d.vendas })),
    vendedores: [...vendedores.values()]
      .sort((a, b) => b.faturamento - a.faturamento)
      .map((x) => ({
        ...x,
        ticket_medio: x.vendas ? dinheiro(x.faturamento / x.vendas) : 0,
        faturamento: dinheiro(x.faturamento),
        participacao: participacao(x.faturamento, fat),
      })),
    produtos: emReais([...produtos.values()], 10),
    clientes: emReais([...clientes.values()], 5),
    ultimas: atuais.slice(0, 8).map((v) => ({
      id: v.id,
      data_hora: v.data_hora,
      status: v.status,
      cliente: v.cliente?.nome ?? null,
      vendedor: v.usuario?.nome ?? null,
      valor: dinheiro(v._valor),
    })),
    notas: [
      "Faturamento bruto (quantidade × preço) das vendas registradas; não desconta impostos nem descontos e não é o valor recebido.",
      "Vendas estornadas ficam fora do faturamento e aparecem à parte, no dia em que a venda foi registrada.",
      "Vendedor é o usuário que registrou a venda. Não há metas de venda cadastradas.",
      "Os dias são contados em UTC.",
    ],
  };
}

module.exports = { validarPeriodo, indicadoresComerciais, relatorio };
