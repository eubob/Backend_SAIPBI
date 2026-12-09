"use strict";

/**
 * Operações manuais de estoque (FEAT 03) com auditoria na mesma transação (FEAT 06).
 *
 * - Ajuste: entrada (+), saída (−) ou contagem (informa o saldo contado e o
 *   sistema lança a diferença). Sempre com motivo; vira um lançamento AJUSTE.
 * - Saldo inicial: só para produto sem nenhuma movimentação (INVENTARIO_INICIAL).
 * - Reconciliação: o razão é a fonte da verdade; acerta produto.estoque_atual
 *   para a soma das movimentações quando os dois divergem (F02-03).
 *
 * Regras comuns: produto ativo da empresa, travado (FOR UPDATE) durante a
 * operação; saldo negativo só se ESTOQUE.PERMITIR_SALDO_NEGATIVO = true; ajuste
 * bloqueado enquanto o saldo divergir do razão; `chave_idempotencia` impede
 * lançar duas vezes o mesmo pedido (clique duplo, reenvio após falha de rede).
 */

const { Transaction, UniqueConstraintError, fn, col } = require("sequelize");
const { sequelize, Produto, MovimentacaoEstoque, ParametroSistema } = require("../models");
const AppError = require("../utils/AppError");
const auditoria = require("./auditoriaService");

const MOTIVOS = {
  AVARIA: "Avaria ou perda",
  VENCIMENTO: "Produto vencido",
  CONTAGEM: "Contagem de inventário",
  CORRECAO: "Correção de lançamento",
  CONSUMO_INTERNO: "Consumo interno",
  DEVOLUCAO_FORNECEDOR: "Devolução ao fornecedor",
  BONIFICACAO: "Bonificação recebida",
  OUTRO: "Outro",
};
const OPERACOES = ["ENTRADA", "SAIDA", "CONTAGEM", "SALDO_INICIAL"];
const MAX_QUANTIDADE = 1000000;
const CHAVE = /^[A-Za-z0-9_-]{8,64}$/;

function inteiro(valor, campo, min, max = MAX_QUANTIDADE) {
  const n = typeof valor === "string" && valor.trim() !== "" ? Number(valor) : valor;
  if (!Number.isInteger(n) || n < min || n > max)
    throw new AppError(400, `${campo} deve ser um número inteiro entre ${min} e ${max}.`);
  return n;
}

/** Valida e normaliza o pedido de ajuste/saldo inicial (sem tocar no banco). */
function validarAjuste(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new AppError(400, "Informe um objeto JSON.");
  const operacao = body.operacao;
  if (!OPERACOES.includes(operacao))
    throw new AppError(400, `operacao deve ser uma de: ${OPERACOES.join(", ")}.`);
  const produtoId = inteiro(body.produto_id, "produto_id", 1, 2147483647);
  const quantidade = inteiro(body.quantidade, "quantidade", operacao === "CONTAGEM" ? 0 : 1);
  if (typeof body.chave_idempotencia !== "string" || !CHAVE.test(body.chave_idempotencia))
    throw new AppError(400, "chave_idempotencia inválida (8 a 64 letras, números, - ou _).");

  const observacao = body.observacao == null ? "" : String(body.observacao).trim();
  if (observacao.length > 200) throw new AppError(400, "observacao deve ter no máximo 200 caracteres.");
  let motivo = null;
  if (operacao !== "SALDO_INICIAL") {
    if (!MOTIVOS[body.motivo]) throw new AppError(400, "Informe o motivo do ajuste.");
    if (body.motivo === "OUTRO" && !observacao) throw new AppError(400, "Descreva o motivo na observação.");
    motivo = body.motivo;
  }
  return { operacao, produtoId, quantidade, motivo, observacao, chave: body.chave_idempotencia };
}

const textoMotivo = (motivo, observacao) =>
  [motivo ? MOTIVOS[motivo] : "Saldo inicial informado manualmente", observacao].filter(Boolean).join(": ").slice(0, 255);

async function saldoNoRazao(empresaId, produtoId, transaction) {
  const linha = await MovimentacaoEstoque.findOne({
    attributes: [[fn("COALESCE", fn("SUM", col("quantidade")), 0), "total"], [fn("COUNT", col("id")), "lancamentos"]],
    where: { empresa_id: empresaId, produto_id: produtoId },
    raw: true,
    transaction,
  });
  return { total: Number(linha.total), lancamentos: Number(linha.lancamentos) };
}

async function permiteNegativo(empresaId, transaction) {
  const p = await ParametroSistema.findOne({
    where: { empresa_id: empresaId, chave: "ESTOQUE.PERMITIR_SALDO_NEGATIVO" },
    transaction,
  });
  return p?.valor === "true";
}

function resposta(produto, mov, saldoAnterior, repetido = false) {
  return {
    repetido,
    produto: { id: produto.id, nome: produto.nome, sku: produto.sku, unidade: produto.unidade },
    movimentacao: {
      id: mov.id,
      tipo: mov.tipo,
      quantidade: mov.quantidade,
      saldo_apos: mov.saldo_apos,
      data_hora: mov.data_hora,
      motivo: mov.motivo,
    },
    saldo_anterior: saldoAnterior,
    saldo_apos: mov.saldo_apos,
  };
}

/** Pedido repetido com a mesma chave: devolve o lançamento original ou recusa se o conteúdo mudou. */
async function jaLancado(auth, dados) {
  const mov = await MovimentacaoEstoque.findOne({
    where: { empresa_id: auth.empresaId, chave_idempotencia: dados.chave },
    include: [{ model: Produto, as: "produto", attributes: ["id", "nome", "sku", "unidade"] }],
  });
  if (!mov) return null;
  if (mov.produto_id !== dados.produtoId)
    throw new AppError(409, "Esta chave já foi usada em outro lançamento. Recarregue a tela e tente de novo.");
  return resposta(mov.produto, mov, mov.saldo_apos - mov.quantidade, true);
}

/**
 * @param {{ empresaId:number, usuarioId:number }} auth
 * @param {object} body { produto_id, operacao, quantidade, motivo, observacao, chave_idempotencia }
 */
async function registrarAjuste(auth, body, agora = new Date()) {
  const dados = validarAjuste(body);
  const repetido = await jaLancado(auth, dados);
  if (repetido) return repetido;

  try {
    return await sequelize.transaction(async (transaction) => {
      const produto = await Produto.findOne({
        where: { id: dados.produtoId, empresa_id: auth.empresaId },
        lock: Transaction.LOCK.UPDATE,
        transaction,
      });
      if (!produto) throw new AppError(404, "Produto não encontrado.");
      if (!produto.ativo) throw new AppError(409, "Produto inativo não recebe ajuste. Reative-o antes.");

      const saldo = Number(produto.estoque_atual);
      const razao = await saldoNoRazao(auth.empresaId, produto.id, transaction);
      // Produto sem nenhum lançamento (cadastro antigo com saldo digitado): o saldo
      // inicial informado passa a ser a primeira linha do razão e resolve a divergência.
      const semLancamentos = razao.lancamentos === 0;
      if (razao.total !== saldo && !(dados.operacao === "SALDO_INICIAL" && semLancamentos))
        throw new AppError(
          409,
          `O saldo do produto (${saldo}) difere do razão de movimentações (${razao.total}). Um administrador precisa reconciliar antes do ajuste.`,
        );

      let tipo = "AJUSTE";
      let delta;
      if (dados.operacao === "SALDO_INICIAL") {
        if (!semLancamentos)
          throw new AppError(409, "Saldo inicial só vale para produto sem movimentações. Use um ajuste.");
        tipo = "INVENTARIO_INICIAL";
        delta = dados.quantidade;
      } else if (dados.operacao === "ENTRADA") delta = dados.quantidade;
      else if (dados.operacao === "SAIDA") delta = -dados.quantidade;
      else delta = dados.quantidade - saldo;

      if (delta === 0) throw new AppError(409, `O saldo já é ${saldo}; não há diferença para ajustar.`);
      // Saldo inicial: o razão começa no valor informado, mesmo que o cadastro
      // trouxesse outro número digitado (que nunca passou pelo razão).
      const saldoApos = tipo === "INVENTARIO_INICIAL" ? delta : saldo + delta;
      if (saldoApos < 0 && !(await permiteNegativo(auth.empresaId, transaction)))
        throw new AppError(409, `A saída deixaria o saldo negativo (${saldoApos}). Saldo atual: ${saldo}.`);

      const motivo = textoMotivo(dados.motivo, dados.observacao);
      const mov = await MovimentacaoEstoque.create(
        {
          empresa_id: auth.empresaId,
          produto_id: produto.id,
          tipo,
          quantidade: delta,
          saldo_apos: saldoApos,
          data_hora: agora,
          motivo,
          usuario_id: auth.usuarioId,
          chave_idempotencia: dados.chave,
        },
        { transaction },
      );
      produto.estoque_atual = saldoApos;
      await produto.save({ transaction });

      const sinal = delta > 0 ? "+" : "";
      await auditoria.registrar(
        {
          empresaId: auth.empresaId,
          usuarioId: auth.usuarioId,
          acao: tipo === "AJUSTE" ? "ESTOQUE.AJUSTE" : "ESTOQUE.SALDO_INICIAL",
          entidade: "PRODUTO",
          entidadeId: produto.id,
          descricao: `${tipo === "AJUSTE" ? "Ajuste" : "Saldo inicial"} de ${sinal}${delta} ${produto.unidade} em ${produto.nome} (saldo ${saldo} → ${saldoApos}).`,
          dados: {
            operacao: dados.operacao,
            quantidade_informada: dados.quantidade,
            variacao: delta,
            saldo_anterior: saldo,
            saldo_apos: saldoApos,
            motivo: dados.motivo,
            observacao: dados.observacao || null,
            movimentacao_id: mov.id,
          },
        },
        transaction,
      );
      return resposta(produto, mov, saldo);
    });
  } catch (erro) {
    // Duas requisições simultâneas com a mesma chave: a segunda vê a primeira.
    if (erro instanceof UniqueConstraintError) {
      const existente = await jaLancado(auth, dados);
      if (existente) return existente;
    }
    throw erro;
  }
}

/** Acerta produto.estoque_atual para a soma do razão (somente Administrador). */
async function reconciliar(auth, produtoId, body = {}) {
  const id = inteiro(produtoId, "id", 1, 2147483647);
  const observacao = body?.observacao == null ? "" : String(body.observacao).trim().slice(0, 200);
  return sequelize.transaction(async (transaction) => {
    const produto = await Produto.findOne({
      where: { id, empresa_id: auth.empresaId },
      lock: Transaction.LOCK.UPDATE,
      transaction,
    });
    if (!produto) throw new AppError(404, "Produto não encontrado.");
    const antes = Number(produto.estoque_atual);
    const { total } = await saldoNoRazao(auth.empresaId, produto.id, transaction);
    if (antes === total) throw new AppError(409, "O saldo já confere com o razão.");
    produto.estoque_atual = total;
    await produto.save({ transaction });
    await auditoria.registrar(
      {
        empresaId: auth.empresaId,
        usuarioId: auth.usuarioId,
        acao: "ESTOQUE.RECONCILIAR",
        entidade: "PRODUTO",
        entidadeId: produto.id,
        descricao: `Saldo de ${produto.nome} reconciliado com o razão (${antes} → ${total}).`,
        dados: { saldo_anterior: antes, saldo_razao: total, observacao: observacao || null },
      },
      transaction,
    );
    return { produto: { id: produto.id, nome: produto.nome }, saldo_anterior: antes, saldo_apos: total };
  });
}

module.exports = { registrarAjuste, reconciliar, MOTIVOS, permiteNegativo, CHAVE };
