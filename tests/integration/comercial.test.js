"use strict";

/**
 * Relatório comercial (GET /vendas/relatorio): números conferidos à mão contra
 * vendas criadas no teste, comparação com o período anterior, estornos à parte,
 * vendedor = usuário que registrou, permissão e isolamento entre empresas.
 */

const apoio = require("./apoio");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");

const { chamar, diasAtras } = apoio;
let db;
let C;
let B;

async function venda(e, { dias, usuario, status = "REGISTRADA", cliente = null, quantidade, preco }) {
  const s = await db.Saida.create({
    empresa_id: e.empresa.id,
    cliente_id: cliente,
    usuario_id: usuario ? usuario.id : null,
    tipo: "VENDA",
    data_hora: diasAtras(dias),
    status,
    cancelada_em: status === "CANCELADA" ? new Date() : null,
  });
  await db.ItemSaida.create({ saida_id: s.id, produto_id: e.produto.id, quantidade, preco_unitario: preco });
  return s;
}

before(async () => {
  db = await apoio.iniciar();
  C = await apoio.criarEmpresa("C");
  B = await apoio.criarEmpresa("B");
  // A empresa de teste já traz 1 venda de R$ 100 (10 × 10), com cliente e sem usuário, há 3 dias.
  await venda(C, { dias: 1, usuario: C.usuarios.Gestor, quantidade: 2, preco: 15 }); // R$ 30, sem cliente
  await venda(C, { dias: 2, usuario: C.usuarios.Operador, status: "CANCELADA", quantidade: 1, preco: 10 }); // estornada
  await venda(C, { dias: 40, usuario: C.usuarios.Gestor, quantidade: 5, preco: 10 }); // R$ 50, período anterior
});

after(() => apoio.encerrar());

test("relatório comercial: indicadores, período anterior, diário, vendedores e produtos", async () => {
  const r = await chamar(C, "GET", "/vendas/relatorio", undefined, "Gestor");
  assert.equal(r.status, 200, r.texto);
  const j = r.json;
  assert.equal(j.periodo.dias, 30);
  assert.deepEqual(
    { ...j.indicadores },
    {
      vendas: 2,
      faturamento: 130,
      ticket_medio: 65,
      clientes_identificados: 1,
      vendas_sem_cliente: 1,
      estornos: 1,
      valor_estornado: 10,
    },
  );
  assert.equal(j.anterior.faturamento, 50);
  assert.equal(j.anterior.vendas, 1);
  assert.equal(j.variacao.faturamento, 160, "(130 − 50) / 50");
  assert.equal(j.variacao.vendas, 100);

  assert.equal(j.diario.length, 30, "um ponto por dia, inclusive os sem venda");
  assert.equal(j.diario.reduce((t, d) => t + d.faturamento, 0), 130);

  const porNome = Object.fromEntries(j.vendedores.map((v) => [v.id, v]));
  assert.equal(porNome[C.usuarios.Gestor.id].faturamento, 30);
  assert.equal(porNome[C.usuarios.Gestor.id].participacao, 23.1);
  assert.equal(porNome[C.usuarios.Operador.id].vendas, 0);
  assert.equal(porNome[C.usuarios.Operador.id].estornos, 1);
  assert.equal(j.vendedores[0].faturamento, 100, "ordenado por faturamento");

  assert.equal(j.produtos.length, 1);
  assert.equal(j.produtos[0].quantidade, 12);
  assert.equal(j.produtos[0].faturamento, 130);
  assert.equal(j.produtos[0].participacao, 100);
  assert.equal(j.clientes[0].faturamento, 100);
  assert.equal(j.ultimas.length, 3, "inclui a estornada, marcada pelo status");
  assert.ok(j.ultimas.some((u) => u.status === "CANCELADA"));
});

test("relatório comercial: período informado, validação, permissão e isolamento", async () => {
  const r = await chamar(C, "GET", `/vendas/relatorio?inicio=${apoio.dataISO(diasAtras(45))}&fim=${apoio.dataISO(diasAtras(35))}`);
  assert.equal(r.status, 200, r.texto);
  assert.equal(r.json.indicadores.faturamento, 50);
  assert.equal(r.json.periodo.dias, 11);

  assert.equal((await chamar(C, "GET", "/vendas/relatorio?inicio=2026-13-01&fim=2026-12-31")).status, 400);
  assert.equal((await chamar(C, "GET", "/vendas/relatorio?inicio=2024-01-01&fim=2026-01-01")).status, 400, "máximo de 366 dias");
  assert.equal((await chamar(C, "GET", "/vendas/relatorio", undefined, "Operador")).status, 403);

  const rb = await chamar(B, "GET", "/vendas/relatorio");
  assert.equal(rb.json.indicadores.faturamento, 100, "B vê só a própria venda");
  assert.equal(rb.json.anterior.faturamento, 0);
  assert.equal(rb.json.variacao.faturamento, null, "sem base de comparação");
});

test("curva ABC comercial: produtos, clientes e vendedores; não identificados à parte", async () => {
  const periodo = `inicio=${apoio.dataISO(diasAtras(45))}&fim=${apoio.dataISO(new Date())}`;
  const prod = await chamar(C, "GET", `/vendas/abc?dimensao=PRODUTO&${periodo}`);
  assert.equal(prod.status, 200, prod.texto);
  assert.equal(prod.json.total, 180, "100 + 30 + 50; a estornada não entra");
  assert.equal(prod.json.itens.length, 1);
  assert.equal(prod.json.itens[0].quantidade, 17);
  assert.equal(prod.json.itens[0].vendas, 3);
  assert.equal(prod.json.itens[0].classe, "A");
  assert.equal(prod.json.nao_identificado, null);

  const cli = await chamar(C, "GET", `/vendas/abc?dimensao=CLIENTE&${periodo}`);
  assert.equal(cli.json.itens.length, 1);
  assert.equal(cli.json.itens[0].faturamento, 100);
  assert.deepEqual(cli.json.nao_identificado, { vendas: 2, faturamento: 80, participacao: 44.44 });

  const ven = await chamar(C, "GET", `/vendas/abc?dimensao=VENDEDOR&${periodo}`);
  assert.equal(ven.json.itens[0].id, C.usuarios.Gestor.id);
  assert.equal(ven.json.itens[0].faturamento, 80);
  assert.equal(ven.json.itens[0].ticket_medio, 40);
  assert.equal(ven.json.nao_identificado.faturamento, 100);

  assert.equal((await chamar(C, "GET", "/vendas/abc?dimensao=FORNECEDOR")).status, 400);
  assert.equal((await chamar(C, "GET", "/vendas/abc", undefined, "Operador")).status, 403);
});
