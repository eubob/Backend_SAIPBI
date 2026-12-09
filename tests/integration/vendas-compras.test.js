"use strict";

/**
 * Venda e estorno transacionais (FEAT 04) e compra com recebimento parcial
 * (FEAT 05), contra o MySQL de teste. Cada operação confere o saldo do
 * cadastro, o razão de movimentações e a auditoria, e a empresa B não muda.
 */

const apoio = require("./apoio");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");

const { chamar } = apoio;
let db;
let A;
let B;
let retratoB;

const saldo = async (produto) => Number((await db.Produto.findByPk(produto.id)).estoque_atual);
const razao = async (produto) =>
  Number((await db.MovimentacaoEstoque.sum("quantidade", { where: { produto_id: produto.id } })) || 0);
const chave = (nome) => `${nome}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const transito = async (e, produto) => {
  const r = await chamar(e, "GET", "/estoque/posicao");
  return r.json.find((p) => p.id === produto.id).em_transito;
};

before(async () => {
  db = await apoio.iniciar();
  A = await apoio.criarEmpresa("A");
  B = await apoio.criarEmpresa("B");
  retratoB = await apoio.retrato(B);
});

after(() => apoio.encerrar());

// ---------------------------------------------------------------- vendas

test("venda: baixa o saldo, lança SAIDA_VENDA com autor e audita; Operador pode vender", async () => {
  const antes = await saldo(A.produto);
  const r = await chamar(
    A,
    "POST",
    "/vendas",
    { cliente_id: A.cliente.id, itens: [{ produto_id: A.produto.id, quantidade: 3 }], chave_idempotencia: chave("v1") },
    "Operador",
  );
  assert.equal(r.status, 201, r.texto);
  const v = r.json.venda;
  assert.equal(v.status, "REGISTRADA");
  assert.equal(v.itens[0].preco_unitario, 10, "preço padrão = preco_venda");
  assert.equal(v.valor, 30);
  assert.equal(v.usuario.id, A.usuarios.Operador.id);
  assert.equal(await saldo(A.produto), antes - 3);
  assert.equal(await razao(A.produto), antes - 3, "razão e cadastro continuam iguais");

  const mov = await db.MovimentacaoEstoque.findOne({ where: { item_saida_id: v.itens[0].id } });
  assert.equal(mov.tipo, "SAIDA_VENDA");
  assert.equal(mov.quantidade, -3);
  assert.equal(mov.saldo_apos, antes - 3);
  assert.equal(mov.usuario_id, A.usuarios.Operador.id);
  const aud = await db.Auditoria.findOne({ where: { empresa_id: A.empresa.id, acao: "VENDA.REGISTRAR", entidade_id: v.id } });
  assert.ok(aud, "auditoria gravada na mesma transação");

  const detalhe = await chamar(A, "GET", `/vendas/${v.id}`, undefined, "Operador");
  assert.equal(detalhe.status, 200);
  assert.equal(detalhe.json.itens[0].quantidade, 3);
});

test("venda: mesma chave não lança duas vezes; chave reaproveitada com outros itens é recusada", async () => {
  const k = chave("dup");
  const corpo = { itens: [{ produto_id: A.produto.id, quantidade: 1, preco_unitario: 12.5 }], chave_idempotencia: k };
  const r1 = await chamar(A, "POST", "/vendas", corpo);
  assert.equal(r1.status, 201, r1.texto);
  const depois = await saldo(A.produto);
  const r2 = await chamar(A, "POST", "/vendas", corpo);
  assert.equal(r2.status, 200);
  assert.equal(r2.json.repetida, true);
  assert.equal(r2.json.venda.id, r1.json.venda.id);
  assert.equal(await saldo(A.produto), depois, "reenvio não baixa de novo");
  assert.equal(r1.json.venda.itens[0].preco_unitario, 12.5);

  const r3 = await chamar(A, "POST", "/vendas", { ...corpo, itens: [{ produto_id: A.produtoComum.id, quantidade: 1 }] });
  assert.equal(r3.status, 409);
});

test("venda: validações não gravam nada", async () => {
  const antes = await apoio.retrato(A);
  const casos = [
    [{ itens: [], chave_idempotencia: chave("x") }, 400, "sem itens"],
    [{ itens: [{ produto_id: A.produto.id, quantidade: 1 }], chave_idempotencia: "curta" }, 400, "chave inválida"],
    [{ itens: [{ produto_id: A.produto.id, quantidade: 1 }, { produto_id: A.produto.id, quantidade: 2 }], chave_idempotencia: chave("x") }, 400, "produto repetido"],
    [{ itens: [{ produto_id: A.produto.id, quantidade: 0 }], chave_idempotencia: chave("x") }, 400, "quantidade zero"],
    [{ itens: [{ produto_id: A.produto.id, quantidade: 1, preco_unitario: 1.234 }], chave_idempotencia: chave("x") }, 400, "preço com 3 casas"],
    [{ itens: [{ produto_id: A.produto.id, quantidade: 1000 }], chave_idempotencia: chave("x") }, 409, "saldo insuficiente"],
    [{ itens: [{ produto_id: A.produtoComum.id, quantidade: 1 }], chave_idempotencia: chave("x") }, 409, "produto sem saldo"],
    [{ itens: [{ produto_id: B.produto.id, quantidade: 1 }], chave_idempotencia: chave("x") }, 400, "produto de B"],
    [{ cliente_id: B.cliente.id, itens: [{ produto_id: A.produto.id, quantidade: 1 }], chave_idempotencia: chave("x") }, 400, "cliente de B"],
  ];
  for (const [corpo, status, nome] of casos) {
    const r = await chamar(A, "POST", "/vendas", corpo);
    assert.equal(r.status, status, `${nome}: ${r.texto}`);
  }
  assert.equal(await apoio.retrato(A), antes, "nenhuma recusa gravou dados");
});

test("venda: produto inativo ou com saldo divergente do razão é recusado", async () => {
  const p = await db.Produto.create({
    empresa_id: A.empresa.id, categoria_id: A.categoria.id, nome: "Divergente", sku: chave("DIV"),
    unidade: "un", preco_venda: 5, custo: 2, estoque_atual: 9,
  });
  const r = await chamar(A, "POST", "/vendas", { itens: [{ produto_id: p.id, quantidade: 1 }], chave_idempotencia: chave("d") });
  assert.equal(r.status, 409);
  assert.match(r.json.mensagem, /reconciliar/);
  await p.update({ ativo: false });
  const r2 = await chamar(A, "POST", "/vendas", { itens: [{ produto_id: p.id, quantidade: 1 }], chave_idempotencia: chave("d") });
  assert.equal(r2.status, 409);
  assert.match(r2.json.mensagem, /inativo/);
});

test("estorno: só Administrador/Gestor, com motivo; devolve o saldo uma única vez", async () => {
  const r = await chamar(A, "POST", "/vendas", { itens: [{ produto_id: A.produto.id, quantidade: 2 }], chave_idempotencia: chave("e") });
  const venda = r.json.venda;
  const aposVenda = await saldo(A.produto);

  assert.equal((await chamar(A, "POST", `/vendas/${venda.id}/estornar`, { motivo: "x" }, "Operador")).status, 403);
  assert.equal((await chamar(A, "POST", `/vendas/${venda.id}/estornar`, {}, "Gestor")).status, 400);
  assert.equal((await chamar(B, "POST", `/vendas/${venda.id}/estornar`, { motivo: "x" })).status, 404, "venda de outra empresa");

  const e = await chamar(A, "POST", `/vendas/${venda.id}/estornar`, { motivo: "Cliente desistiu" }, "Gestor");
  assert.equal(e.status, 200, e.texto);
  assert.equal(e.json.status, "CANCELADA");
  assert.equal(e.json.motivo_cancelamento, "Cliente desistiu");
  assert.equal(e.json.cancelada_por.id, A.usuarios.Gestor.id);
  assert.equal(await saldo(A.produto), aposVenda + 2);
  assert.equal(await razao(A.produto), aposVenda + 2);
  const mov = await db.MovimentacaoEstoque.findOne({ where: { item_saida_id: venda.itens[0].id, tipo: "ESTORNO_VENDA" } });
  assert.equal(mov.quantidade, 2);
  assert.ok(await db.Auditoria.findOne({ where: { empresa_id: A.empresa.id, acao: "VENDA.ESTORNAR", entidade_id: venda.id } }));

  const de_novo = await chamar(A, "POST", `/vendas/${venda.id}/estornar`, { motivo: "outra vez" }, "Gestor");
  assert.equal(de_novo.status, 409);
  assert.equal(await saldo(A.produto), aposVenda + 2, "segundo estorno não devolve de novo");

  const lista = await chamar(A, "GET", "/vendas?status=CANCELADA");
  assert.ok(lista.json.vendas.some((v) => v.id === venda.id && v.motivo_cancelamento === "Cliente desistiu"));
  assert.equal((await chamar(B, "GET", `/vendas/${venda.id}`)).status, 404);
});

// ---------------------------------------------------------------- compras

test("pedido manual: Admin/Gestor; custo e prazo do vínculo; sem vínculo exige custo", async () => {
  const corpo = { fornecedor_id: A.fornecedor.id, itens: [{ produto_id: A.produto.id, quantidade: 10 }] };
  assert.equal((await chamar(A, "POST", "/compras", corpo, "Operador")).status, 403);

  const r = await chamar(A, "POST", "/compras", corpo, "Gestor");
  assert.equal(r.status, 201, r.texto);
  assert.equal(r.json.status, "PEDIDA");
  assert.equal(r.json.itens[0].custo_unitario, 5, "custo do vínculo");
  assert.equal(r.json.itens[0].pendente, 10);
  const esperado = apoio.dataISO(new Date(Date.parse(`${apoio.dataISO(new Date())}T00:00:00Z`) + 5 * 86400000));
  assert.equal(r.json.data_prevista, esperado, "hoje + prazo do vínculo");

  const semCusto = await chamar(A, "POST", "/compras", { fornecedor_id: A.fornecedor.id, itens: [{ produto_id: A.produtoComum.id, quantidade: 4 }] });
  assert.equal(semCusto.status, 400);
  assert.match(semCusto.json.mensagem, /custo/);
  const comCusto = await chamar(A, "POST", "/compras", {
    fornecedor_id: A.fornecedor.id,
    itens: [{ produto_id: A.produtoComum.id, quantidade: 4, custo_unitario: 3.5 }],
  });
  assert.equal(comCusto.status, 201, comCusto.texto);

  await A.vinculo.update({ multiplo_compra: 6 });
  const multiplo = await chamar(A, "POST", "/compras", corpo);
  assert.equal(multiplo.status, 400);
  await A.vinculo.update({ multiplo_compra: 1 });

  assert.equal((await chamar(A, "POST", "/compras", { ...corpo, fornecedor_id: B.fornecedor.id })).status, 400, "fornecedor de B");
  assert.equal((await chamar(A, "POST", "/compras", { ...corpo, data_prevista: "2000-01-01" })).status, 400, "data no passado");
});

test("recebimento parcial: PARCIAL até zerar o pendente; trânsito conta só o que falta", async () => {
  const transitoAntes = await transito(A, A.produto);
  const criada = await chamar(A, "POST", "/compras", {
    fornecedor_id: A.fornecedor.id,
    itens: [
      { produto_id: A.produto.id, quantidade: 10 },
      { produto_id: A.produtoComum.id, quantidade: 4, custo_unitario: 4 },
    ],
  });
  const compra = criada.json;
  const [itemP, itemC] = compra.itens.sort((a, b) => (a.produto.id === A.produto.id ? -1 : 1));
  assert.equal(await transito(A, A.produto), transitoAntes + 10);

  const saldoP = await saldo(A.produto);
  // Quem confere a mercadoria (Operador) recebe; o autor fica no razão.
  const parcial = await chamar(A, "POST", `/compras/${compra.id}/receber`, { itens: [{ item_compra_id: itemP.id, quantidade: 4 }] }, "Operador");
  assert.equal(parcial.status, 200, parcial.texto);
  const movRecebido = await db.MovimentacaoEstoque.findOne({ where: { tipo: "ENTRADA_COMPRA", produto_id: A.produto.id }, order: [["id", "DESC"]] });
  assert.equal(movRecebido.usuario_id, A.usuarios.Operador.id);
  assert.equal((await chamar(A, "POST", `/compras/${compra.id}/cancelar`, {}, "Operador")).status, 403, "cancelar é da gestão");
  assert.equal(parcial.json.status, "PARCIAL");
  assert.equal(parcial.json.pendente_total, 10);
  assert.equal(await saldo(A.produto), saldoP + 4);
  assert.equal(await razao(A.produto), saldoP + 4);
  assert.equal(await transito(A, A.produto), transitoAntes + 6, "trânsito = pendente do item");

  const acima = await chamar(A, "POST", `/compras/${compra.id}/receber`, { itens: [{ item_compra_id: itemP.id, quantidade: 7 }] });
  assert.equal(acima.status, 409, "não recebe mais que o pendente");
  const outro = await chamar(A, "POST", `/compras/${compra.id}/receber`, { itens: [{ item_compra_id: 999999, quantidade: 1 }] });
  assert.equal(outro.status, 400);
  assert.equal((await chamar(A, "POST", `/compras/${compra.id}/receber`, { itens: [{ item_compra_id: itemC.id, quantidade: 0 }] })).status, 400);

  const resto = await chamar(A, "POST", `/compras/${compra.id}/receber`, {});
  assert.equal(resto.status, 200, resto.texto);
  assert.equal(resto.json.status, "RECEBIDA");
  assert.deepEqual(resto.json.movimentos.map((m) => m.quantidade).sort(), [4, 6]);
  assert.equal(await saldo(A.produto), saldoP + 10);
  assert.equal(await transito(A, A.produto), transitoAntes);

  const detalhe = await chamar(A, "GET", `/compras/${compra.id}`, undefined, "Operador");
  assert.equal(detalhe.json.recebimentos.length, 2);
  assert.ok(detalhe.json.itens.every((i) => i.pendente === 0 && i.quantidade_recebida === i.quantidade));
  assert.equal((await chamar(A, "POST", `/compras/${compra.id}/receber`, {})).status, 409, "compra já recebida");
});

test("cancelar compra PARCIAL: o recebido fica, o pendente deixa de ser esperado", async () => {
  const transitoAntes = await transito(A, A.produto);
  const compra = (await chamar(A, "POST", "/compras", { fornecedor_id: A.fornecedor.id, itens: [{ produto_id: A.produto.id, quantidade: 8 }] })).json;
  await chamar(A, "POST", `/compras/${compra.id}/receber`, { itens: [{ item_compra_id: compra.itens[0].id, quantidade: 3 }] });
  const saldoDepois = await saldo(A.produto);

  const abertas = await chamar(A, "GET", "/compras?status=ABERTA");
  assert.ok(abertas.json.some((c) => c.id === compra.id && c.status === "PARCIAL"));

  const c = await chamar(A, "POST", `/compras/${compra.id}/cancelar`, { motivo: "Fornecedor sem estoque" }, "Gestor");
  assert.equal(c.status, 200, c.texto);
  assert.equal(c.json.recebida_em_parte, true);
  assert.equal(await saldo(A.produto), saldoDepois, "cancelar não mexe no estoque");
  assert.equal(await transito(A, A.produto), transitoAntes);
  const d = (await chamar(A, "GET", `/compras/${compra.id}`)).json;
  assert.equal(d.status, "CANCELADA");
  assert.equal(d.itens[0].quantidade_recebida, 3);
  assert.equal(d.itens[0].pendente, 0);
  assert.match(d.observacao, /Pendente cancelado/);
});

test("nada disso alterou a empresa B", async () => {
  assert.equal(await apoio.retrato(B), retratoB);
});
