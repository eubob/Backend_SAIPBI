"use strict";

/**
 * Simular acesso (Administrador vê o sistema como outro usuário, somente
 * leitura): quem pode, o que o token permite e o registro na auditoria.
 */

const apoio = require("./apoio");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");

const { chamar, chamarComToken } = apoio;
let db;
let A;
let B;

before(async () => {
  db = await apoio.iniciar();
  A = await apoio.criarEmpresa("A");
  B = await apoio.criarEmpresa("B");
});

after(() => apoio.encerrar());

test("simular: Administrador entra como Operador; leitura funciona, escrita é recusada", async () => {
  const r = await chamar(A, "POST", `/usuarios/${A.usuarios.Operador.id}/simular`, {});
  assert.equal(r.status, 200, r.texto);
  const tk = r.json.token;

  const me = await chamarComToken(tk, "GET", "/auth/me");
  assert.equal(me.json.usuario.id, A.usuarios.Operador.id);
  assert.equal(me.json.perfil.nome, "Operador");
  assert.equal(me.json.simulacao.por.id, A.usuarios.Administrador.id);
  assert.equal(me.json.simulacao.somente_leitura, true);

  assert.equal((await chamarComToken(tk, "GET", "/estoque/posicao")).status, 200, "lê como o Operador");
  assert.equal((await chamarComToken(tk, "GET", "/vendas/relatorio")).status, 403, "e com as restrições do Operador");

  const saldo = Number((await db.Produto.findByPk(A.produto.id)).estoque_atual);
  const venda = await chamarComToken(tk, "POST", "/vendas", {
    itens: [{ produto_id: A.produto.id, quantidade: 1 }],
    chave_idempotencia: `sim-${Date.now()}`,
  });
  assert.equal(venda.status, 403);
  assert.equal(venda.json.simulacao, true);
  assert.equal(Number((await db.Produto.findByPk(A.produto.id)).estoque_atual), saldo, "nada mudou");
  assert.equal((await chamarComToken(tk, "POST", `/usuarios/${A.usuarios.Gestor.id}/simular`, {})).status, 403);

  const registro = await db.Auditoria.findOne({ where: { empresa_id: A.empresa.id, acao: "USUARIO.SIMULAR" } });
  assert.ok(registro, "início da simulação auditado");
  assert.equal(registro.usuario_id, A.usuarios.Administrador.id);
  assert.equal(registro.entidade_id, A.usuarios.Operador.id);
});

test("simular: só Administrador, só outro usuário ativo, não-admin e da mesma empresa", async () => {
  assert.equal((await chamar(A, "POST", `/usuarios/${A.usuarios.Operador.id}/simular`, {}, "Gestor")).status, 403);
  assert.equal((await chamar(A, "POST", `/usuarios/${A.usuarios.Administrador.id}/simular`, {})).status, 409, "a si mesmo");
  assert.equal((await chamar(A, "POST", `/usuarios/${B.usuarios.Operador.id}/simular`, {})).status, 404, "outra empresa");

  const outroAdmin = await db.Usuario.create({
    empresa_id: A.empresa.id,
    perfil_id: A.usuarios.Administrador.perfil_id,
    nome: "Outro Admin",
    email: `outro-admin-${Date.now()}@teste.local`,
    senha: "x",
    ativo: true,
  });
  assert.equal((await chamar(A, "POST", `/usuarios/${outroAdmin.id}/simular`, {})).status, 409, "outro Administrador");

  await A.usuarios.Gestor.update({ ativo: false });
  assert.equal((await chamar(A, "POST", `/usuarios/${A.usuarios.Gestor.id}/simular`, {})).status, 409, "inativo");
  await A.usuarios.Gestor.update({ ativo: true });
});

test("simular: token deixa de valer se o administrador perde o acesso", async () => {
  const r = await chamar(A, "POST", `/usuarios/${A.usuarios.Gestor.id}/simular`, {});
  await A.usuarios.Administrador.update({ ativo: false });
  try {
    assert.equal((await chamarComToken(r.json.token, "GET", "/auth/me")).status, 401);
  } finally {
    await A.usuarios.Administrador.update({ ativo: true });
  }
});
