"use strict";

/**
 * Vendas com baixa de estoque (FEAT 04), reaproveitando Saida/ItemSaida.
 *
 * - Registrar: numa transação, trava os produtos (FOR UPDATE, em ordem de id),
 *   confere empresa, produto ativo, saldo igual ao razão e saldo suficiente;
 *   grava a venda, os itens e um lançamento SAIDA_VENDA por item no razão,
 *   atualiza o saldo e registra a auditoria. `chave_idempotencia` impede
 *   lançar duas vezes a mesma venda (clique duplo, reenvio após falha de rede).
 * - Estornar: venda REGISTRADA inteira, com motivo; lança ESTORNO_VENDA por
 *   item, devolve o saldo e marca a venda como CANCELADA. Não apaga nada.
 *
 * O preço padrão é o preco_venda do produto; pode ser informado por item.
 * Valores são brutos (sem impostos, descontos ou pagamento).
 */

const { Transaction, UniqueConstraintError, fn, col } = require("sequelize");
const AppError = require("../utils/AppError");
const auditoria = require("./auditoriaService");
const { permiteNegativo, CHAVE } = require("./movimentacaoService");
const {
  sequelize,
  Saida,
  ItemSaida,
  Cliente,
  Produto,
  Usuario,
  MovimentacaoEstoque,
} = require("../models");

const MAX_ITENS = 100;
const MAX_QUANTIDADE = 1000000;
const MAX_PRECO = 9999999999.99;
const { centavos } = require("../utils/valores");

function inteiro(valor, campo, min = 1, max = 2147483647) {
  if (!Number.isInteger(valor) || valor < min || valor > max)
    throw new AppError(400, `${campo} deve ser um inteiro entre ${min} e ${max}.`);
  return valor;
}

function textoOpcional(valor, campo, max) {
  if (valor === undefined || valor === null) return null;
  if (typeof valor !== "string") throw new AppError(400, `${campo} deve ser um texto.`);
  const t = valor.trim();
  if (t.length > max) throw new AppError(400, `${campo} deve ter no máximo ${max} caracteres.`);
  return t || null;
}

/** Valida e normaliza o pedido de venda (sem tocar no banco). */
function validarVenda(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new AppError(400, "Informe um objeto JSON.");
  const { itens } = body;
  if (!Array.isArray(itens) || itens.length === 0) throw new AppError(400, "Informe ao menos um item na venda.");
  if (itens.length > MAX_ITENS) throw new AppError(400, `No máximo ${MAX_ITENS} itens por venda.`);
  if (typeof body.chave_idempotencia !== "string" || !CHAVE.test(body.chave_idempotencia))
    throw new AppError(400, "chave_idempotencia inválida (8 a 64 letras, números, - ou _).");
  const clienteId =
    body.cliente_id === undefined || body.cliente_id === null ? null : inteiro(body.cliente_id, "cliente_id");

  const vistos = new Set();
  const normalizados = itens.map((item, i) => {
    if (!item || typeof item !== "object") throw new AppError(400, `Item ${i + 1} inválido.`);
    const produtoId = inteiro(item.produto_id, `itens[${i}].produto_id`);
    if (vistos.has(produtoId)) throw new AppError(400, "O mesmo produto aparece mais de uma vez na venda.");
    vistos.add(produtoId);
    const quantidade = inteiro(item.quantidade, `itens[${i}].quantidade`, 1, MAX_QUANTIDADE);
    let preco = null;
    if (item.preco_unitario !== undefined && item.preco_unitario !== null) {
      preco = item.preco_unitario;
      if (typeof preco !== "number" || !Number.isFinite(preco) || preco < 0.01 || preco > MAX_PRECO)
        throw new AppError(400, `itens[${i}].preco_unitario deve ser um valor maior que zero.`);
      if (Math.abs(preco * 100 - Math.round(preco * 100)) > 1e-6)
        throw new AppError(400, `itens[${i}].preco_unitario deve ter no máximo duas casas decimais.`);
    }
    return { produtoId, quantidade, preco };
  });

  return {
    clienteId,
    itens: normalizados,
    observacao: textoOpcional(body.observacao, "observacao", 500),
    chave: body.chave_idempotencia,
  };
}

const INCLUDES = [
  { model: Cliente, as: "cliente", attributes: ["id", "nome"] },
  { model: Usuario, as: "usuario", attributes: ["id", "nome"] },
  { model: Usuario, as: "cancelador", attributes: ["id", "nome"] },
  {
    model: ItemSaida,
    as: "itens",
    attributes: ["id", "quantidade", "preco_unitario"],
    include: [{ model: Produto, as: "produto", attributes: ["id", "nome", "sku", "unidade"] }],
  },
];

function formatar(v) {
  const itens = (v.itens || []).map((i) => ({
    id: i.id,
    produto: i.produto,
    quantidade: i.quantidade,
    preco_unitario: Number(i.preco_unitario),
    subtotal: (centavos(i.preco_unitario) * i.quantidade) / 100,
  }));
  return {
    id: v.id,
    data_hora: v.data_hora,
    status: v.status,
    cliente: v.cliente ?? null,
    usuario: v.usuario ?? null,
    observacao: v.observacao,
    cancelada_em: v.cancelada_em,
    cancelada_por: v.cancelador ?? null,
    motivo_cancelamento: v.motivo_cancelamento,
    itens,
    valor: itens.reduce((t, i) => t + centavos(i.preco_unitario) * i.quantidade, 0) / 100,
  };
}

async function detalhe(empresaId, id, transaction) {
  const venda = await Saida.findOne({ where: { id, empresa_id: empresaId }, include: INCLUDES, transaction });
  if (!venda) throw new AppError(404, "Venda não encontrada nesta empresa.");
  return formatar(venda);
}

/** Venda já lançada com esta chave: devolve a original (ou recusa se mudou). */
async function jaLancada(auth, dados) {
  const venda = await Saida.findOne({
    where: { empresa_id: auth.empresaId, chave_idempotencia: dados.chave },
    include: INCLUDES,
  });
  if (!venda) return null;
  const produtos = venda.itens.map((i) => i.produto.id).sort((a, b) => a - b).join(",");
  const pedidos = dados.itens.map((i) => i.produtoId).sort((a, b) => a - b).join(",");
  if (produtos !== pedidos)
    throw new AppError(409, "Esta chave já foi usada em outra venda. Recarregue a tela e tente de novo.");
  return { repetida: true, venda: formatar(venda) };
}

/** Soma do razão por produto, para conferir com o saldo do cadastro. */
async function saldosNoRazao(empresaId, produtoIds, transaction) {
  const linhas = await MovimentacaoEstoque.findAll({
    attributes: ["produto_id", [fn("SUM", col("quantidade")), "total"]],
    where: { empresa_id: empresaId, produto_id: produtoIds },
    group: ["produto_id"],
    raw: true,
    transaction,
  });
  return new Map(linhas.map((l) => [Number(l.produto_id), Number(l.total)]));
}

/**
 * @param {{ empresaId:number, usuarioId:number }} auth
 * @param {object} body { cliente_id?, itens:[{produto_id, quantidade, preco_unitario?}], observacao?, chave_idempotencia }
 */
async function registrar(auth, body, agora = new Date()) {
  const dados = validarVenda(body);
  const repetida = await jaLancada(auth, dados);
  if (repetida) return repetida;

  try {
    return await sequelize.transaction(async (transaction) => {
      if (dados.clienteId) {
        const cliente = await Cliente.findOne({
          where: { id: dados.clienteId, empresa_id: auth.empresaId },
          transaction,
        });
        if (!cliente) throw new AppError(400, "Cliente não encontrado nesta empresa.");
        if (!cliente.ativo) throw new AppError(409, "Cliente inativo não recebe venda.");
      }

      const ids = dados.itens.map((i) => i.produtoId);
      const produtos = await Produto.findAll({
        where: { id: ids, empresa_id: auth.empresaId },
        order: [["id", "ASC"]],
        lock: Transaction.LOCK.UPDATE,
        transaction,
      });
      const porId = new Map(produtos.map((p) => [p.id, p]));
      const razao = await saldosNoRazao(auth.empresaId, ids, transaction);
      const negativo = await permiteNegativo(auth.empresaId, transaction);

      for (const item of dados.itens) {
        const p = porId.get(item.produtoId);
        if (!p) throw new AppError(400, `Produto ${item.produtoId} não encontrado nesta empresa.`);
        if (!p.ativo) throw new AppError(409, `${p.nome} está inativo e não pode ser vendido.`);
        const saldo = Number(p.estoque_atual);
        if ((razao.get(p.id) ?? 0) !== saldo)
          throw new AppError(
            409,
            `O saldo de ${p.nome} (${saldo}) difere do razão de movimentações. Um administrador precisa reconciliar antes da venda.`,
          );
        if (saldo - item.quantidade < 0 && !negativo)
          throw new AppError(409, `Saldo insuficiente de ${p.nome}: há ${saldo} ${p.unidade} e a venda pede ${item.quantidade}.`);
        if (item.preco === null && !(Number(p.preco_venda) > 0))
          throw new AppError(400, `${p.nome} não tem preço de venda cadastrado; informe o preço.`);
      }

      const venda = await Saida.create(
        {
          empresa_id: auth.empresaId,
          cliente_id: dados.clienteId,
          tipo: "VENDA",
          data_hora: agora,
          status: "REGISTRADA",
          observacao: dados.observacao,
          usuario_id: auth.usuarioId,
          chave_idempotencia: dados.chave,
        },
        { transaction },
      );

      const lancamentos = [];
      for (const item of dados.itens) {
        const p = porId.get(item.produtoId);
        const preco = item.preco ?? Number(p.preco_venda);
        const itemSaida = await ItemSaida.create(
          { saida_id: venda.id, produto_id: p.id, quantidade: item.quantidade, preco_unitario: preco },
          { transaction },
        );
        const saldoApos = Number(p.estoque_atual) - item.quantidade;
        await MovimentacaoEstoque.create(
          {
            empresa_id: auth.empresaId,
            produto_id: p.id,
            tipo: "SAIDA_VENDA",
            quantidade: -item.quantidade,
            saldo_apos: saldoApos,
            data_hora: agora,
            item_saida_id: itemSaida.id,
            usuario_id: auth.usuarioId,
          },
          { transaction },
        );
        lancamentos.push({ produto_id: p.id, quantidade: item.quantidade, saldo_anterior: Number(p.estoque_atual), saldo_apos: saldoApos });
        p.estoque_atual = saldoApos;
        await p.save({ transaction });
      }

      const resultado = await detalhe(auth.empresaId, venda.id, transaction);
      await auditoria.registrar(
        {
          empresaId: auth.empresaId,
          usuarioId: auth.usuarioId,
          acao: "VENDA.REGISTRAR",
          entidade: "VENDA",
          entidadeId: venda.id,
          descricao: `Registrou a venda #${venda.id} com ${resultado.itens.length} item(ns), total R$ ${resultado.valor.toFixed(2)}.`,
          dados: { cliente_id: dados.clienteId, valor: resultado.valor, lancamentos },
        },
        transaction,
      );
      return { repetida: false, venda: resultado };
    });
  } catch (erro) {
    // Duas requisições simultâneas com a mesma chave: a segunda vê a primeira.
    if (erro instanceof UniqueConstraintError) {
      const existente = await jaLancada(auth, dados);
      if (existente) return existente;
    }
    throw erro;
  }
}

/** Estorna a venda inteira: devolve o estoque e marca a venda como CANCELADA. */
async function estornar(auth, id, body = {}, agora = new Date()) {
  const motivo = textoOpcional(body?.motivo, "motivo", 255);
  if (!motivo) throw new AppError(400, "Informe o motivo do estorno.");

  return sequelize.transaction(async (transaction) => {
    const venda = await Saida.findOne({
      where: { id, empresa_id: auth.empresaId },
      lock: Transaction.LOCK.UPDATE,
      transaction,
    });
    if (!venda) throw new AppError(404, "Venda não encontrada nesta empresa.");
    if (venda.status !== "REGISTRADA") throw new AppError(409, `A venda #${venda.id} já foi estornada.`);

    const itens = await ItemSaida.findAll({ where: { saida_id: venda.id }, transaction });
    const produtos = await Produto.findAll({
      where: { id: itens.map((i) => i.produto_id), empresa_id: auth.empresaId },
      order: [["id", "ASC"]],
      lock: Transaction.LOCK.UPDATE,
      transaction,
    });
    const porId = new Map(produtos.map((p) => [p.id, p]));

    const lancamentos = [];
    for (const item of itens) {
      const p = porId.get(item.produto_id);
      if (!p) throw new AppError(409, `Produto ${item.produto_id} não pertence a esta empresa.`);
      const saldoApos = Number(p.estoque_atual) + item.quantidade;
      await MovimentacaoEstoque.create(
        {
          empresa_id: auth.empresaId,
          produto_id: p.id,
          tipo: "ESTORNO_VENDA",
          quantidade: item.quantidade,
          saldo_apos: saldoApos,
          data_hora: agora,
          item_saida_id: item.id,
          usuario_id: auth.usuarioId,
          motivo: motivo.slice(0, 255),
        },
        { transaction },
      );
      lancamentos.push({ produto_id: p.id, quantidade: item.quantidade, saldo_anterior: Number(p.estoque_atual), saldo_apos: saldoApos });
      p.estoque_atual = saldoApos;
      await p.save({ transaction });
    }

    venda.status = "CANCELADA";
    venda.cancelada_em = agora;
    venda.cancelada_por = auth.usuarioId;
    venda.motivo_cancelamento = motivo;
    await venda.save({ transaction });

    await auditoria.registrar(
      {
        empresaId: auth.empresaId,
        usuarioId: auth.usuarioId,
        acao: "VENDA.ESTORNAR",
        entidade: "VENDA",
        entidadeId: venda.id,
        descricao: `Estornou a venda #${venda.id}: ${motivo}`,
        dados: { motivo, lancamentos },
      },
      transaction,
    );
    return detalhe(auth.empresaId, venda.id, transaction);
  });
}

module.exports = { registrar, estornar, detalhe };
