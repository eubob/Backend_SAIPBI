"use strict";

/**
 * Compras: geração a partir da sugestão, consulta, recebimento e cancelamento.
 *
 * - Gerar: uma compra PEDIDA por fornecedor, após confirmação do gestor. Não
 *   altera saldo; os itens contam como "em trânsito".
 * - Criar (FEAT 05): pedido manual a um fornecedor, com os mesmos cuidados.
 * - Receber (FEAT 05): total ou parcial, por item. Cada recebimento cria uma
 *   entrada, os itens de entrada e um lançamento ENTRADA_COMPRA por item no
 *   razão e atualiza o saldo, numa transação. Nunca recebe mais que o
 *   pendente. A compra fica PARCIAL até não restar pendente; aí, RECEBIDA.
 * - Cancelar: compras PEDIDAS ou PARCIAIS. Não mexe em estoque; numa PARCIAL,
 *   o que já chegou continua no estoque e só o pendente deixa de ser esperado.
 *
 * Em trânsito = pendente de cada item das compras PEDIDAS e PARCIAIS.
 */

const AppError = require("../utils/AppError");
const recomendacoes = require("./recomendacaoService");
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
const { DIA_MS, FORMATO_DATA, isoDia } = require("../utils/datas");
const { centavos } = require("../utils/valores");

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
    // Opcional (FEAT 13): a decisão do gestor que esta linha executa.
    const recomendacaoId =
      item.recomendacao_id === undefined || item.recomendacao_id === null
        ? null
        : inteiro(item.recomendacao_id, `itens[${i}].recomendacao_id`);
    if (vistos.has(produtoId))
      throw new AppError(400, "O mesmo produto aparece mais de uma vez na compra.");
    vistos.add(produtoId);
    return { produtoId, fornecedorId, quantidade, recomendacaoId };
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
    // Linhas ligadas a uma decisão: precisam estar aceitas/ajustadas, dentro da
    // validade, com o mesmo produto e a quantidade decidida, e sem compra ainda.
    const agora = new Date();
    const decisoes = await recomendacoes.decisoesParaCompra(
      empresaId,
      entrada.itens.filter((i) => i.recomendacaoId).map((i) => i.recomendacaoId),
      transaction,
    );
    for (const item of entrada.itens.filter((i) => i.recomendacaoId)) {
      const d = decisoes.get(item.recomendacaoId);
      if (!d) throw new AppError(409, `A recomendação #${item.recomendacaoId} ainda não tem decisão.`);
      if (d.decisao === "REJEITAR") throw new AppError(409, `A recomendação #${item.recomendacaoId} foi rejeitada.`);
      if (d.compra_id) throw new AppError(409, `A recomendação #${item.recomendacaoId} já virou a compra #${d.compra_id}.`);
      if (Number(d.recomendacao.produto_id) !== item.produtoId)
        throw new AppError(400, `A recomendação #${item.recomendacaoId} é de outro produto.`);
      if (d.quantidade_decidida !== item.quantidade)
        throw new AppError(400, `A quantidade difere da decidida (${d.quantidade_decidida}) na recomendação #${item.recomendacaoId}.`);
      if (new Date(d.recomendacao.valida_ate) <= agora)
        throw new AppError(409, `A recomendação #${item.recomendacaoId} venceu: recalcule antes de comprar.`);
    }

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
      for (const i of grupo.itens.filter((x) => x.recomendacaoId))
        await decisoes.get(i.recomendacaoId).update({ compra_id: compra.id }, { transaction });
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

const STATUS = ["PEDIDA", "PARCIAL", "RECEBIDA", "CANCELADA"];
const ABERTAS = ["PEDIDA", "PARCIAL"];
const recebidoDoItem = (i) => (i.itens_entrada || []).reduce((t, e) => t + Number(e.quantidade_recebida), 0);

function resumoCompra(c, hoje) {
  const aberta = ABERTAS.includes(c.status);
  const itens = c.itens.map((i) => {
    const recebida = recebidoDoItem(i);
    return {
      id: i.id,
      produto: i.produto,
      quantidade: i.quantidade,
      quantidade_recebida: recebida,
      // Pendente só existe enquanto a compra está aberta (cancelada encerra).
      pendente: aberta ? Math.max(i.quantidade - recebida, 0) : 0,
      custo_unitario: Number(i.custo_unitario),
      subtotal: (centavos(i.custo_unitario) * i.quantidade) / 100,
    };
  });
  const entradas = [...(c.entradas || [])]
    .sort((a, b) => (a.data_recebimento < b.data_recebimento ? -1 : 1) || a.id - b.id)
    .map((e) => ({ id: e.id, data_recebimento: e.data_recebimento }));
  return {
    id: c.id,
    fornecedor: c.fornecedor,
    data_pedido: c.data_pedido,
    data_prevista: c.data_prevista,
    status: c.status,
    atrasada: aberta && c.data_prevista < hoje,
    observacao: c.observacao,
    // Último recebimento (o que completou a compra, quando RECEBIDA).
    data_recebimento: entradas.at(-1)?.data_recebimento ?? null,
    recebimentos: entradas,
    itens,
    valor: itens.reduce((t, i) => t + centavos(i.custo_unitario) * i.quantidade, 0) / 100,
  };
}

const INCLUDES_COMPRA = [
  { model: Fornecedor, as: "fornecedor", attributes: ["id", "razao_social"] },
  {
    model: ItemCompra,
    as: "itens",
    attributes: ["id", "quantidade", "custo_unitario"],
    include: [
      { model: Produto, as: "produto", attributes: ["id", "nome", "sku", "unidade"] },
      { model: ItemEntrada, as: "itens_entrada", attributes: ["quantidade_recebida"] },
    ],
  },
  { model: Entrada, as: "entradas", attributes: ["id", "data_recebimento"] },
];

async function detalhe(empresaId, compraId, transaction) {
  const compra = await Compra.findOne({
    where: { id: compraId, empresa_id: empresaId },
    include: INCLUDES_COMPRA,
    transaction,
  });
  if (!compra) throw new AppError(404, "Compra não encontrada nesta empresa.");
  return resumoCompra(compra, isoDia(new Date()));
}

/** Compras da empresa, mais recentes primeiro. Filtro opcional por status (ou ABERTA). */
async function listar(empresaId, filtros = {}) {
  const where = { empresa_id: empresaId };
  if (filtros.status !== undefined && filtros.status !== "") {
    // ABERTA = PEDIDA ou PARCIAL (ainda há o que receber).
    if (filtros.status === "ABERTA") where.status = ABERTAS;
    else if (!STATUS.includes(filtros.status)) throw new AppError(400, "Status de compra inválido.");
    else where.status = filtros.status;
  }
  const compras = await Compra.findAll({
    where,
    include: INCLUDES_COMPRA,
    order: [
      ["data_pedido", "DESC"],
      ["id", "DESC"],
    ],
    limit: 300,
  });
  const hoje = isoDia(new Date());
  return compras.map((c) => resumoCompra(c, hoje));
}

/** Busca e bloqueia a compra da empresa; só segue se estiver PEDIDA ou PARCIAL. */
async function compraAberta(empresaId, compraId, transaction) {
  const compra = await Compra.findOne({
    where: { id: compraId, empresa_id: empresaId },
    transaction,
    lock: Transaction.LOCK.UPDATE,
  });
  if (!compra) throw new AppError(404, "Compra não encontrada nesta empresa.");
  if (!ABERTAS.includes(compra.status))
    throw new AppError(409, `A compra #${compra.id} já está ${compra.status === "RECEBIDA" ? "recebida" : "cancelada"}.`);
  return compra;
}

/** Itens a receber: todos os pendentes, ou só os informados (sem passar do pendente). */
function validarItensRecebimento(itensBody, pendentes) {
  if (itensBody === undefined || itensBody === null)
    return [...pendentes].filter(([, p]) => p.pendente > 0).map(([, p]) => ({ item: p.item, quantidade: p.pendente }));
  if (!Array.isArray(itensBody) || itensBody.length === 0)
    throw new AppError(400, "Informe ao menos um item a receber.");
  const vistos = new Set();
  const escolhidos = [];
  itensBody.forEach((linha, i) => {
    if (!linha || typeof linha !== "object") throw new AppError(400, `Item ${i + 1} inválido.`);
    const id = inteiro(linha.item_compra_id, `itens[${i}].item_compra_id`);
    const quantidade = inteiro(linha.quantidade, `itens[${i}].quantidade`, 0, 1000000);
    if (vistos.has(id)) throw new AppError(400, "O mesmo item aparece mais de uma vez.");
    vistos.add(id);
    const p = pendentes.get(id);
    if (!p) throw new AppError(400, `O item ${id} não pertence a esta compra.`);
    if (quantidade > p.pendente)
      throw new AppError(409, `A quantidade do item ${id} passa do pendente (${p.pendente}).`);
    if (quantidade > 0) escolhidos.push({ item: p.item, quantidade });
  });
  if (!escolhidos.length) throw new AppError(400, "Informe uma quantidade maior que zero em ao menos um item.");
  return escolhidos;
}

function textoOpcional(valor, campo, max) {
  if (valor === undefined || valor === null) return null;
  if (typeof valor !== "string") throw new AppError(400, `${campo} deve ser um texto.`);
  if (valor.length > max) throw new AppError(400, `${campo} deve ter no máximo ${max} caracteres.`);
  return valor.trim() || null;
}

async function receber(empresaId, compraId, body = {}, usuarioId = null) {
  const hoje = isoDia(new Date());
  const data = body?.data_recebimento ?? hoje;
  if (!FORMATO_DATA.test(data) || Number.isNaN(Date.parse(`${data}T00:00:00Z`)))
    throw new AppError(400, "data_recebimento deve estar no formato YYYY-MM-DD.");
  if (data > hoje) throw new AppError(400, "A data de recebimento não pode ser futura.");
  const observacao = textoOpcional(body?.observacao, "observacao", 500);

  return sequelize.transaction(async (transaction) => {
    const compra = await compraAberta(empresaId, compraId, transaction);
    if (data < compra.data_pedido)
      throw new AppError(400, "A data de recebimento não pode ser anterior à data do pedido.");

    const itens = await ItemCompra.findAll({
      where: { compra_id: compra.id },
      include: [{ model: ItemEntrada, as: "itens_entrada", attributes: ["quantidade_recebida"] }],
      transaction,
    });
    if (!itens.length) throw new AppError(409, "A compra não possui itens para receber.");
    const pendentes = new Map(
      itens.map((i) => [i.id, { item: i, pendente: Math.max(i.quantidade - recebidoDoItem(i), 0) }]),
    );
    const aReceber = validarItensRecebimento(body?.itens, pendentes);
    if (!aReceber.length) throw new AppError(409, "Não há quantidade pendente nesta compra.");

    // Bloqueia os produtos em ordem fixa para atualizar o saldo sem corrida.
    const produtos = await Produto.findAll({
      where: { id: aReceber.map((r) => r.item.produto_id), empresa_id: empresaId },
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
    for (const { item, quantidade } of aReceber) {
      const produto = porId.get(item.produto_id);
      if (!produto) throw new AppError(409, `Produto ${item.produto_id} não pertence a esta empresa.`);
      const itemEntrada = await ItemEntrada.create(
        {
          entrada_id: entrada.id,
          item_compra_id: item.id,
          produto_id: item.produto_id,
          quantidade_recebida: quantidade,
        },
        { transaction },
      );
      const saldoApos = Number(produto.estoque_atual) + quantidade;
      await MovimentacaoEstoque.create(
        {
          empresa_id: empresaId,
          produto_id: produto.id,
          tipo: "ENTRADA_COMPRA",
          quantidade,
          saldo_apos: saldoApos,
          data_hora: dataHora,
          item_entrada_id: itemEntrada.id,
          usuario_id: usuarioId,
        },
        { transaction },
      );
      produto.estoque_atual = saldoApos;
      await produto.save({ transaction });
      pendentes.get(item.id).pendente -= quantidade;
      movimentos.push({
        item_compra_id: item.id,
        produto: produto.nome,
        quantidade,
        saldo_apos: saldoApos,
        pendente: pendentes.get(item.id).pendente,
      });
    }

    const restante = [...pendentes.values()].reduce((t, p) => t + p.pendente, 0);
    compra.status = restante === 0 ? "RECEBIDA" : "PARCIAL";
    await compra.save({ transaction });
    return {
      compra_id: compra.id,
      entrada_id: entrada.id,
      status: compra.status,
      data_recebimento: data,
      no_prazo: data <= compra.data_prevista,
      pendente_total: restante,
      movimentos,
    };
  });
}


/**
 * Pedido manual (FEAT 05): um fornecedor, itens com quantidade e, quando o
 * produto não tem vínculo com o fornecedor, o custo unitário. Com vínculo,
 * valem o custo, o lote mínimo e o múltiplo cadastrados (como na sugestão).
 * A data prevista padrão é hoje + o maior prazo dos vínculos.
 */
async function criar(empresaId, body = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new AppError(400, "Informe um objeto JSON.");
  const fornecedorId = inteiro(body.fornecedor_id, "fornecedor_id");
  const observacao = textoOpcional(body.observacao, "observacao", 500);
  const { itens } = body;
  if (!Array.isArray(itens) || itens.length === 0) throw new AppError(400, "Informe ao menos um item para a compra.");
  if (itens.length > MAX_ITENS) throw new AppError(400, `No máximo ${MAX_ITENS} itens por vez.`);
  const vistos = new Set();
  const linhas = itens.map((item, i) => {
    if (!item || typeof item !== "object") throw new AppError(400, `Item ${i + 1} inválido.`);
    const produtoId = inteiro(item.produto_id, `itens[${i}].produto_id`);
    if (vistos.has(produtoId)) throw new AppError(400, "O mesmo produto aparece mais de uma vez na compra.");
    vistos.add(produtoId);
    const quantidade = inteiro(item.quantidade, `itens[${i}].quantidade`, 1, 1000000);
    let custo = null;
    if (item.custo_unitario !== undefined && item.custo_unitario !== null) {
      custo = item.custo_unitario;
      if (typeof custo !== "number" || !Number.isFinite(custo) || custo < 0.01 || custo > 9999999999.99)
        throw new AppError(400, `itens[${i}].custo_unitario deve ser um valor maior que zero.`);
      if (Math.abs(custo * 100 - Math.round(custo * 100)) > 1e-6)
        throw new AppError(400, `itens[${i}].custo_unitario deve ter no máximo duas casas decimais.`);
    }
    return { produtoId, quantidade, custo };
  });
  const hoje = isoDia(new Date());
  let dataPrevista = null;
  if (body.data_prevista !== undefined && body.data_prevista !== null) {
    if (typeof body.data_prevista !== "string" || !FORMATO_DATA.test(body.data_prevista) || Number.isNaN(Date.parse(`${body.data_prevista}T00:00:00Z`)))
      throw new AppError(400, "data_prevista deve estar no formato YYYY-MM-DD.");
    if (body.data_prevista < hoje) throw new AppError(400, "A data prevista não pode ser anterior a hoje.");
    dataPrevista = body.data_prevista;
  }

  return sequelize.transaction(async (transaction) => {
    const fornecedor = await Fornecedor.findOne({ where: { id: fornecedorId, empresa_id: empresaId }, transaction });
    if (!fornecedor) throw new AppError(400, "Fornecedor não encontrado nesta empresa.");
    if (!fornecedor.ativo) throw new AppError(409, "Fornecedor inativo não recebe pedido.");
    const ids = linhas.map((l) => l.produtoId);
    const produtos = await Produto.findAll({ where: { id: ids, empresa_id: empresaId }, transaction });
    const porId = new Map(produtos.map((p) => [p.id, p]));
    const vinculos = await ProdutoFornecedor.findAll({
      where: { empresa_id: empresaId, fornecedor_id: fornecedorId, produto_id: ids },
      transaction,
    });
    const vinculoDe = new Map(vinculos.map((v) => [v.produto_id, v]));

    let prazo = 0;
    const itensCompra = linhas.map((l) => {
      const p = porId.get(l.produtoId);
      if (!p) throw new AppError(400, `Produto ${l.produtoId} não encontrado nesta empresa.`);
      if (!p.ativo) throw new AppError(409, `${p.nome} está inativo e não pode ser comprado.`);
      const v = vinculoDe.get(l.produtoId);
      if (v) {
        if (l.quantidade < v.lote_minimo || l.quantidade % v.multiplo_compra !== 0)
          throw new AppError(400, `Quantidade de ${p.sku} deve ser no mínimo ${v.lote_minimo} e múltipla de ${v.multiplo_compra}.`);
        prazo = Math.max(prazo, v.prazo_padrao_dias);
      }
      const custo = l.custo ?? (v ? Number(v.custo) : null);
      if (!(custo > 0))
        throw new AppError(400, `${p.nome} não tem custo cadastrado com este fornecedor; informe o custo unitário.`);
      return { produto_id: p.id, quantidade: l.quantidade, custo_unitario: custo };
    });

    const compra = await Compra.create(
      {
        empresa_id: empresaId,
        fornecedor_id: fornecedorId,
        data_pedido: hoje,
        data_prevista: dataPrevista ?? isoDia(new Date(Date.parse(`${hoje}T00:00:00Z`) + prazo * DIA_MS)),
        status: "PEDIDA",
        observacao,
      },
      { transaction },
    );
    await ItemCompra.bulkCreate(
      itensCompra.map((i) => ({ ...i, compra_id: compra.id })),
      { transaction },
    );
    return detalhe(empresaId, compra.id, transaction);
  });
}

async function cancelar(empresaId, compraId, body = {}) {
  const motivo = textoOpcional(body?.motivo, "motivo", 200);
  return sequelize.transaction(async (transaction) => {
    const compra = await compraAberta(empresaId, compraId, transaction);
    const parcial = compra.status === "PARCIAL";
    compra.status = "CANCELADA";
    const nota = parcial ? "Pendente cancelado (parte já recebida)" : "Cancelada";
    compra.observacao = [compra.observacao, motivo ? `${nota}: ${motivo}` : parcial ? `${nota}.` : null]
      .filter(Boolean)
      .join(" ")
      .slice(0, 500) || null;
    await compra.save({ transaction });
    return { compra_id: compra.id, status: compra.status, recebida_em_parte: parcial };
  });
}

module.exports = { gerarDaSugestao, validarEntrada, listar, detalhe, criar, receber, cancelar };
