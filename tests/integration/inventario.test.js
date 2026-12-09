"use strict";

/**
 * Inventário por contagem: abertura pela gestão, contagem cega pelo Operador,
 * diferença aplicada sobre o saldo atual, decisão, fechamento com acurácia,
 * recontagem, cancelamento e isolamento entre empresas.
 */

const apoio = require("./apoio");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");

const { chamar } = apoio;
let db;
let A;
let B;
let inv;

const saldo = async (p) => Number((await db.Produto.findByPk(p.id)).estoque_atual);
const chave = (n) => `${n}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9)}`;

before(async () => {
  db = await apoio.iniciar();
  A = await apoio.criarEmpresa("A");
  B = await apoio.criarEmpresa("B");
});

after(() => apoio.encerrar());

test("inventário: abrir é da gestão; só um aberto por empresa", async () => {
  const corpo = { escopo: "PRODUTOS", produto_ids: [A.produto.id, A.produtoComum.id], descricao: "Contagem do teste" };
  assert.equal((await chamar(A, "POST", "/inventarios", corpo, "Operador")).status, 403);
  const r = await chamar(A, "POST", "/inventarios", corpo, "Gestor");
  assert.equal(r.status, 201, r.texto);
  inv = r.json;
  assert.equal(inv.status, "ABERTO");
  assert.equal(inv.itens.length, 2);
  assert.equal((await chamar(A, "POST", "/inventarios", { escopo: "TODOS" }, "Gestor")).status, 409);
  assert.equal((await chamar(A, "POST", "/inventarios", { escopo: "PRODUTOS", produto_ids: [B.produto.id] })).status, 400, "produto de outra empresa");
});

test("inventário: contagem cega para o Operador; a gestão vê a diferença", async () => {
  const r = await chamar(
    A,
    "POST",
    `/inventarios/${inv.id}/contagens`,
    { itens: [{ produto_id: A.produto.id, quantidade: 18 }, { produto_id: A.produtoComum.id, quantidade: 0 }] },
    "Operador",
  );
  assert.equal(r.status, 200, r.texto);
  assert.equal(r.json.contagem_cega, true);
  const item = r.json.itens.find((i) => i.produto.id === A.produto.id);
  assert.equal(item.quantidade_contada, 18);
  assert.equal(item.saldo_na_contagem, undefined, "Operador não vê o saldo do sistema");
  assert.equal(item.diferenca, undefined);
  assert.equal(r.json.resumo.acuracia, undefined);

  const g = await chamar(A, "GET", `/inventarios/${inv.id}`, undefined, "Gestor");
  const gi = g.json.itens.find((i) => i.produto.id === A.produto.id);
  assert.equal(gi.saldo_na_contagem, 20);
  assert.equal(gi.diferenca, -2);
  assert.equal(gi.valor_diferenca, -10, "2 un × custo 5");
  assert.equal(g.json.resumo.acuracia, 50);
  assert.equal(g.json.resumo.aguardando_decisao, 2);

  assert.equal((await chamar(A, "POST", `/inventarios/${inv.id}/contagens`, { itens: [{ produto_id: B.produto.id, quantidade: 1 }] })).status, 400);
  assert.equal((await chamar(B, "GET", `/inventarios/${inv.id}`)).status, 404, "outra empresa não vê");
});

test("inventário: aprovar aplica a diferença sobre o saldo atual, uma vez só", async () => {
  // Entrada depois da contagem: continua valendo.
  const aj = await chamar(A, "POST", "/estoque/ajustes", {
    produto_id: A.produto.id, operacao: "ENTRADA", quantidade: 5, motivo: "BONIFICACAO", chave_idempotencia: chave("aj"),
  }, "Gestor");
  assert.equal(aj.status, 201, aj.texto);
  assert.equal(await saldo(A.produto), 25);

  assert.equal((await chamar(A, "POST", `/inventarios/${inv.id}/decisoes`, { itens: [{ produto_id: A.produto.id, decisao: "APROVAR" }] }, "Operador")).status, 403);
  const r = await chamar(A, "POST", `/inventarios/${inv.id}/decisoes`, { itens: [{ produto_id: A.produto.id, decisao: "APROVAR", observacao: "Quebra na prateleira" }] }, "Gestor");
  assert.equal(r.status, 200, r.texto);
  assert.deepEqual(r.json.erros, []);
  assert.equal(await saldo(A.produto), 23, "25 − 2");
  const item = r.json.inventario.itens.find((i) => i.produto.id === A.produto.id);
  assert.equal(item.status, "APROVADO");
  const mov = await db.MovimentacaoEstoque.findByPk(item.movimentacao_id);
  assert.equal(mov.quantidade, -2);
  assert.equal(mov.usuario_id, A.usuarios.Gestor.id);
  assert.match(mov.motivo, /Contagem de inventário: Inventário #\d+ — Quebra na prateleira/);

  const repetida = await chamar(A, "POST", `/inventarios/${inv.id}/decisoes`, { itens: [{ produto_id: A.produto.id, decisao: "APROVAR" }] }, "Gestor");
  assert.equal(repetida.json.erros.length, 1, "já decidido");
  assert.equal(await saldo(A.produto), 23, "não lança de novo");
  assert.equal((await chamar(A, "POST", `/inventarios/${inv.id}/contagens`, { itens: [{ produto_id: A.produto.id, quantidade: 1 }] }, "Operador")).status, 409, "decidido não reconta");
});

test("inventário: fechar exige decisão e grava a acurácia", async () => {
  assert.equal((await chamar(A, "POST", `/inventarios/${inv.id}/fechar`, {}, "Gestor")).status, 409, "produtoComum sem decisão");
  assert.equal((await chamar(A, "POST", `/inventarios/${inv.id}/cancelar`, {}, "Gestor")).status, 409, "já lançou ajuste");
  await chamar(A, "POST", `/inventarios/${inv.id}/decisoes`, { itens: [{ produto_id: A.produtoComum.id, decisao: "MANTER" }] }, "Gestor");
  const r = await chamar(A, "POST", `/inventarios/${inv.id}/fechar`, {}, "Gestor");
  assert.equal(r.status, 200, r.texto);
  assert.equal(r.json.status, "FECHADO");
  assert.equal(r.json.contagem_cega, false, "fechado: todos veem o resultado");
  assert.equal(r.json.resumo.acuracia, 50);
  assert.equal(r.json.resumo.diferenca_unidades, 2);
  assert.equal(r.json.resumo.valor_falta, 10);

  const lista = await chamar(A, "GET", "/inventarios", undefined, "Operador");
  assert.equal(lista.json[0].acuracia, 50);
  assert.equal((await chamar(A, "POST", `/inventarios/${inv.id}/contagens`, { itens: [{ produto_id: A.produto.id, quantidade: 1 }] }, "Operador")).status, 409);
  const auditado = await db.Auditoria.findOne({ where: { empresa_id: A.empresa.id, acao: "INVENTARIO.FECHAR" } });
  assert.ok(auditado);
});

test("inventário: recontagem e cancelamento sem ajustes", async () => {
  const r = await chamar(A, "POST", "/inventarios", { escopo: "CATEGORIA", categoria_id: A.produto.categoria_id }, "Gestor");
  assert.equal(r.status, 201, r.texto);
  const id = r.json.id;
  await chamar(A, "POST", `/inventarios/${id}/contagens`, { itens: [{ produto_id: A.produto.id, quantidade: 7 }] }, "Operador");
  const d = await chamar(A, "POST", `/inventarios/${id}/decisoes`, { itens: [{ produto_id: A.produto.id, decisao: "RECONTAR" }] }, "Gestor");
  assert.equal(d.json.inventario.itens.find((i) => i.produto.id === A.produto.id).status, "RECONTAR");
  const c = await chamar(A, "POST", `/inventarios/${id}/contagens`, { itens: [{ produto_id: A.produto.id, quantidade: 23 }] }, "Operador");
  const item = c.json.itens.find((i) => i.produto.id === A.produto.id);
  assert.equal(item.contagens, 2);
  assert.equal(item.status, "CONTADO");

  const x = await chamar(A, "POST", `/inventarios/${id}/cancelar`, { observacao: "Teste" }, "Gestor");
  assert.equal(x.status, 200, x.texto);
  assert.equal(x.json.status, "CANCELADO");
  assert.equal(await saldo(A.produto), 23, "cancelar não mexe no estoque");
  assert.equal((await chamar(A, "POST", "/inventarios", { escopo: "TODOS" }, "Gestor")).status, 201, "pode abrir outro");
});
