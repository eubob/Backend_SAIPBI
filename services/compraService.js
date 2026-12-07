"use strict";

/**
 * Compras: geração a partir da sugestão, consulta, recebimento e cancelamento.
 *
 * - Gerar: uma compra PEDIDA por fornecedor, após confirmação do gestor. Não
 *   altera saldo; os itens contam como "em trânsito".
 * - Receber: recebimento total (o parcial é a F25). Cria a entrada, os itens
 *   de entrada e um lançamento ENTRADA_COMPRA por item no razão, atualiza o
 *   saldo do produto e marca a compra como RECEBIDA, tudo numa transação.
 * - Cancelar: só compras PEDIDAS; não mexe em estoque.
 */

const AppError = require("../utils/AppError");
const { Transaction } = require("sequelize");
const {
  sequelize,
  Compra,
  ItemCompra,
  ProdutoFornecedor,
  Fornecedor,
  Produto,
  Entrada,
  ItemEntrada,
  MovimentacaoEstoque,
} = require("../models");

const MAX_ITENS = 200;
const DIA_MS = 86400000;
const centavos = (v) => Math.round(Number(v) * 100);
const isoDia = (d) => d.toISOString().slice(0, 10);

function inteiro(valor, campo, min = 1, max = 2147483647) {
  if (!Number.isInteger(valor) || valor < min || valor > max)
    throw new AppError(400, `${campo} deve ser um inteiro entre ${min} e ${max}.`);
  return valor;
}

function validarEntrada(body = {}) {
  const { itens, observacao } = body || {};
  if (!Array.isArray(itens) || itens.length === 0)
    throw new AppError(400, "Informe ao menos um item para a compra.");
  if (itens.length > MAX_ITENS) throw new AppError(400, `No máximo ${MAX_ITENS} itens por vez.`);
  if (observacao !== undefined && observacao !== null && typeof observacao !== "string")
    throw new AppError(400, "observacao deve ser um texto.");
  if ((observacao || "").length > 400)
    throw new AppError(400, "observacao deve ter no máximo 400 caracteres.");

  const vistos = new Set();
  const normalizados = itens.map((item, i) => {
    if (!item || typeof item !== "object") throw new AppError(400, `Item ${i + 1} inválido.`);
    const produtoId = inteiro(item.produto_id, `itens[${i}].produto_id`);
    const fornecedorId = inteiro(item.fornecedor_id, `itens[${i}].fornecedor_id`);
    const quantidade = inteiro(item.quantidade, `itens[${i}].quantidade`, 1, 1000000);
    if (vistos.has(produtoId))
      throw new AppError(400, "O mesmo produto aparece mais de uma vez na compra.");
    vistos.add(produtoId);
    return { produtoId, fornecedorId, quantidade };
  });
  return { itens: normalizados, observacao: (observacao || "").trim() };
}

async function gerarDaSugestao(empresaId, body) {
  const entrada = validarEntrada(body);

  return sequelize.transaction(async (transaction) => {
    const vinculos = await ProdutoFornecedor.findAll({
      where: {
        empresa_id: empresaId,
        produto_id: entrada.itens.map((i) => i.produtoId),
      },
      include: [
        {
          model: Fornecedor,
          as: "fornecedor",
          attributes: ["id", "razao_social"],
          where: { ativo: true, empresa_id: empresaId },
          required: true,
        },
        {
          model: Produto,
          as: "produto",
          attributes: ["id", "nome", "sku"],
          where: { ativo: true, empresa_id: empresaId },
          required: true,
        },
      ],
      transaction,
    });
    const chave = (p, f) => `${p}:${f}`;
    const porPar = new Map(vinculos.map((v) => [chave(v.produto_id, v.fornecedor_id), v]));

    const grupos = new Map();
    for (const item of entrada.itens) {
      const v = porPar.get(chave(item.produtoId, item.fornecedorId));
      if (!v)
        throw new AppError(
          400,
          `Produto ${item.produtoId} não está vinculado ao fornecedor ${item.fornecedorId} nesta empresa, ou um deles está inativo.`,
        );
      if (item.quantidade < v.lote_minimo || item.quantidade % v.multiplo_compra !== 0)
        throw new AppError(
          400,
          `Quantidade de ${v.produto.sku} deve ser no mínimo ${v.lote_minimo} e múltipla de ${v.multiplo_compra}.`,
        );
      const grupo = grupos.get(item.fornecedorId) || { fornecedor: v.fornecedor, prazo: 0, itens: [] };
      grupo.prazo = Math.max(grupo.prazo, v.prazo_padrao_dias);
      grupo.itens.push({ ...item, custo: v.custo });
      grupos.set(item.fornecedorId, grupo);
    }

    const hoje = new Date();
    const observacao = ["Gerada pela sugestão de compra.", entrada.observacao].filter(Boolean).join(" ");
    const criadas = [];
    for (const [fornecedorId, grupo] of grupos) {
      const compra = await Compra.create(
        {
          empresa_id: empresaId,
          fornecedor_id: fornecedorId,
          data_pedido: isoDia(hoje),
          data_prevista: isoDia(new Date(hoje.getTime() + grupo.prazo * DIA_MS)),
          status: "PEDIDA",
          observacao,
        },
        { transaction },
      );
      await ItemCompra.bulkCreate(
        grupo.itens.map((i) => ({
          compra_id: compra.id,
          produto_id: i.produtoId,
          quantidade: i.quantidade,
          custo_unitario: i.custo,
        })),
        { transaction },
      );
      criadas.push({
        id: compra.id,
        fornecedor: { id: grupo.fornecedor.id, razao_social: grupo.fornecedor.razao_social },
        data_prevista: compra.data_prevista,
        itens: grupo.itens.length,
        valor: grupo.itens.reduce((t, i) => t + centavos(i.custo) * i.quantidade, 0) / 100,
      });
    }
    return { compras: criadas };
  });
}

const STATUS = ["PEDIDA", "RECEBIDA", "CANCELADA"];
const FORMATO_DATA = /^\d{4}-\d{2}-\d{2}$/;

function resumoCompra(c, hoje) {
  const itens = c.itens.map((i) => ({
    id: i.id,
    produto: i.produto,
    quantidade: i.quantidade,
    custo_unitario: Number(i.custo_unitario),
    subtotal: (centavos(i.custo_unitario) * i.quantidade) / 100,
  }));
  const entrada = c.entradas?.[0] ?? null;
  return {
    id: c.id,
    fornecedor: c.fornecedor,
    data_pedido: c.data_pedido,
    data_prevista: c.data_prevista,
    status: c.status,
    atrasada: c.status === "PEDIDA" && c.data_prevista < hoje,
    observacao: c.observacao,
    data_recebimento: entrada?.data_recebimento ?? null,
    itens,
    valor: itens.reduce((t, i) => t + centavos(i.custo_unitario) * i.quantidade, 0) / 100,
  };
}

/** Compras da empresa, mais recentes primeiro. Filtro opcional por status. */
async function listar(empresaId, filtros = {}) {
  const where = { empresa_id: empresaId };
  if (filtros.status !== undefined && filtros.status !== "") {
    if (!STATUS.includes(filtros.status)) throw new AppError(400, "Status de compra inválido.");
    where.status = filtros.status;
  }
  const compras = await Compra.findAll({
    where,
    include: [
      { model: Fornecedor, as: "fornecedor", attributes: ["id", "razao_social"] },
      {
        model: ItemCompra,
        as: "itens",
        attributes: ["id", "quantidade", "custo_unitario"],
        include: [{ model: Produto, as: "produto", attributes: ["id", "nome", "sku", "unidade"] }],
      },
      { model: Entrada, as: "entradas", attributes: ["id", "data_recebimento"] },
    ],
    order: [
      ["data_pedido", "DESC"],
      ["id", "DESC"],
    ],
    limit: 300,
  });
  const hoje = isoDia(new Date());
  return compras.map((c) => resumoCompra(c, hoje));
}

/** Busca e bloqueia a compra da empresa; só segue se estiver PEDIDA. */
async function compraPedida(empresaId, compraId, transaction) {
  const compra = await Compra.findOne({
    where: { id: compraId, empresa_id: empresaId },
    transaction,
    lock: Transaction.LOCK.UPDATE,
  });
  if (!compra) throw new AppError(404, "Compra não encontrada nesta empresa.");
  if (compra.status !== "PEDIDA")
    throw new AppError(409, `A compra #${compra.id} já está ${compra.status === "RECEBIDA" ? "recebida" : "cancelada"}.`);
  return compra;
}

function textoOpcional(valor, campo, max) {
  if (valor === undefined || valor === null) return null;
  if (typeof valor !== "string") throw new AppError(400, `${campo} deve ser um texto.`);
  if (valor.length > max) throw new AppError(400, `${campo} deve ter no máximo ${max} caracteres.`);
  return valor.trim() || null;
}

async function receber(empresaId, compraId, body = {}) {
  const hoje = isoDia(new Date());
  const data = body?.data_recebimento ?? hoje;
  if (!FORMATO_DATA.test(data) || Number.isNaN(Date.parse(`${data}T00:00:00Z`)))
    throw new AppError(400, "data_recebimento deve estar no formato YYYY-MM-DD.");
  if (data > hoje) throw new AppError(400, "A data de recebimento não pode ser futura.");
  const observacao = textoOpcional(body?.observacao, "observacao", 500);

  return sequelize.transaction(async (transaction) => {
    const compra = await compraPedida(empresaId, compraId, transaction);
    if (data < compra.data_pedido)
      throw new AppError(400, "A data de recebimento não pode ser anterior à data do pedido.");

    const itens = await ItemCompra.findAll({ where: { compra_id: compra.id }, transaction });
    if (!itens.length) throw new AppError(409, "A compra não possui itens para receber.");

    // Bloqueia os produtos em ordem fixa para atualizar o saldo sem corrida.
    const produtos = await Produto.findAll({
      where: { id: itens.map((i) => i.produto_id), empresa_id: empresaId },
      order: [["id", "ASC"]],
      transaction,
      lock: Transaction.LOCK.UPDATE,
    });
    const porId = new Map(produtos.map((p) => [p.id, p]));

    const entrada = await Entrada.create(
      { empresa_id: empresaId, compra_id: compra.id, data_recebimento: data, observacao },
      { transaction },
    );
    // Recebimento de hoje usa a hora atual; datas passadas, o meio-dia (UTC).
    const dataHora = data === hoje ? new Date() : new Date(`${data}T12:00:00Z`);
    const movimentos = [];
    for (const item of itens) {
      const produto = porId.get(item.produto_id);
      if (!produto) throw new AppError(409, `Produto ${item.produto_id} não pertence a esta empresa.`);
      const itemEntrada = await ItemEntrada.create(
        {
          entrada_id: entrada.id,
          item_compra_id: item.id,
          produto_id: item.produto_id,
          quantidade_recebida: item.quantidade,
        },
        { transaction },
      );
      const saldoApos = Number(produto.estoque_atual) + item.quantidade;
      await MovimentacaoEstoque.create(
        {
          empresa_id: empresaId,
          produto_id: produto.id,
          tipo: "ENTRADA_COMPRA",
          quantidade: item.quantidade,
          saldo_apos: saldoApos,
          data_hora: dataHora,
          item_entrada_id: itemEntrada.id,
        },
        { transaction },
      );
      produto.estoque_atual = saldoApos;
      await produto.save({ transaction });
      movimentos.push({ produto: produto.nome, quantidade: item.quantidade, saldo_apos: saldoApos });
    }

    compra.status = "RECEBIDA";
    await compra.save({ transaction });
    return {
      compra_id: compra.id,
      entrada_id: entrada.id,
      data_recebimento: data,
      no_prazo: data <= compra.data_prevista,
      movimentos,
    };
  });
}

async function cancelar(empresaId, compraId, body = {}) {
  const motivo = textoOpcional(body?.motivo, "motivo", 200);
  return sequelize.transaction(async (transaction) => {
    const compra = await compraPedida(empresaId, compraId, transaction);
    compra.status = "CANCELADA";
    if (motivo) compra.observacao = [compra.observacao, `Cancelada: ${motivo}`].filter(Boolean).join(" ").slice(0, 500);
    await compra.save({ transaction });
    return { compra_id: compra.id, status: compra.status };
  });
}

module.exports = { gerarDaSugestao, validarEntrada, listar, receber, cancelar };
