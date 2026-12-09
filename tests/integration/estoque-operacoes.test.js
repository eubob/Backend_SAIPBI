"use strict";

/**
 * Operações manuais de estoque (FEAT 03), divergência saldo × razão (F02-03)
 * e trilha de auditoria (FEAT 06), contra o MySQL de teste.
 *
 *   npm run test:isolamento
 */

const apoio = require("./apoio");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");

const { chamar, retrato } = apoio;
let db;
const A = {};
const B = {};

before(async () => {
  db = await apoio.iniciar();
  Object.assign(A, await apoio.criarEmpresa("A"));
  Object.assign(B, await apoio.criarEmpresa("B"));
  B.retratoInicial = await retrato(B);
});

after(apoio.encerrar);

const chave = () => randomUUID();
const ajuste = (empresa, corpo, perfil = "Gestor") =>
  chamar(empresa, "POST", "/estoque/ajustes", { chave_idempotencia: chave(), ...corpo }, perfil);
const saldo = async (produto) => (await db.Produto.findByPk(produto.id)).estoque_atual;
const razao = async (produto) =>
  Number((await db.MovimentacaoEstoque.sum("quantidade", { where: { produto_id: produto.id } })) || 0);
const auditorias = (empresa, acao) =>
  db.Auditoria.findAll({ where: { empresa_id: empresa.empresa.id, ...(acao ? { acao } : {}) }, order: [["id", "ASC"]] });

/** A auditoria dos cadastros é gravada logo depois da resposta. */
async function esperarAuditoria(empresa, acao) {
  for (let i = 0; i < 20; i++) {
    const linhas = await auditorias(empresa, acao);
    if (linhas.length) return linhas;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return [];
}

// ------------------------------------------------------------ ajustes

test("motivos de ajuste ficam disponíveis a todos os perfis", async () => {
  const r = await chamar(A, "GET", "/estoque/motivos-ajuste", undefined, "Operador");
  assert.equal(r.status, 200, r.texto);
  assert.ok(r.json.some((m) => m.valor === "AVARIA"));
});

test("entrada, saída e contagem lançam AJUSTE com motivo, autor e auditoria", async () => {
  const entrada = await ajuste(A, { produto_id: A.produto.id, operacao: "ENTRADA", quantidade: 5, motivo: "BONIFICACAO" });
  assert.equal(entrada.status, 201, entrada.texto);
  assert.deepEqual([entrada.json.saldo_anterior, entrada.json.saldo_apos], [20, 25]);

  const saida = await ajuste(A, { produto_id: A.produto.id, operacao: "SAIDA", quantidade: 3, motivo: "AVARIA", observacao: "Caixa molhada" });
  assert.equal(saida.status, 201, saida.texto);
  assert.equal(saida.json.saldo_apos, 22);

  const contagem = await ajuste(A, { produto_id: A.produto.id, operacao: "CONTAGEM", quantidade: 18, motivo: "CONTAGEM" });
  assert.equal(contagem.status, 201, contagem.texto);
  assert.equal(contagem.json.movimentacao.quantidade, -4);
  assert.equal(contagem.json.saldo_apos, 18);

  assert.equal(await saldo(A.produto), 18);
  assert.equal(await razao(A.produto), 18);

  const mov = await db.MovimentacaoEstoque.findByPk(saida.json.movimentacao.id);
  assert.equal(mov.tipo, "AJUSTE");
  assert.equal(mov.usuario_id, A.usuarios.Gestor.id);
  assert.match(mov.motivo, /Avaria.*Caixa molhada/);

  const trilha = await auditorias(A, "ESTOQUE.AJUSTE");
  assert.equal(trilha.length, 3);
  assert.ok(trilha.every((t) => t.usuario_id === A.usuarios.Gestor.id && t.entidade_id === A.produto.id));
  assert.equal(trilha[1].dados.motivo, "AVARIA");
  assert.equal(trilha[1].dados.movimentacao_id, saida.json.movimentacao.id);

  // Autor aparece na consulta do razão.
  const lista = await chamar(A, "GET", `/estoque/movimentacoes?produto_id=${A.produto.id}`);
  assert.equal(lista.status, 200, lista.texto);
  const itens = lista.json.itens || lista.json.movimentacoes || lista.json;
  assert.ok(itens.some((m) => m.usuario?.id === A.usuarios.Gestor.id), lista.texto.slice(0, 300));
});

test("mesma chave não lança duas vezes; chave de outro produto é recusada", async () => {
  const corpo = { produto_id: A.produto.id, operacao: "ENTRADA", quantidade: 2, motivo: "CORRECAO", chave_idempotencia: chave() };
  const antes = await saldo(A.produto);
  const [r1, r2] = await Promise.all([
    chamar(A, "POST", "/estoque/ajustes", corpo, "Gestor"),
    chamar(A, "POST", "/estoque/ajustes", corpo, "Gestor"),
  ]);
  assert.deepEqual([r1.status, r2.status].sort(), [200, 201], `${r1.texto} | ${r2.texto}`);
  assert.equal(r1.json.movimentacao.id, r2.json.movimentacao.id);
  assert.equal(await saldo(A.produto), antes + 2);

  const repetido = await chamar(A, "POST", "/estoque/ajustes", corpo, "Gestor");
  assert.equal(repetido.status, 200);
  assert.equal(repetido.json.repetido, true);

  const outro = await chamar(A, "POST", "/estoque/ajustes", { ...corpo, produto_id: A.produtoComum.id }, "Gestor");
  assert.equal(outro.status, 409, outro.texto);
  assert.equal(await saldo(A.produto), antes + 2);
});

test("validações: motivo obrigatório, OUTRO exige observação, sem saldo negativo, sem diferença", async () => {
  const id = A.produto.id;
  const atual = await saldo(A.produto);
  const casos = [
    [{ produto_id: id, operacao: "SAIDA", quantidade: 1 }, 400],
    [{ produto_id: id, operacao: "SAIDA", quantidade: 1, motivo: "OUTRO" }, 400],
    [{ produto_id: id, operacao: "SAIDA", quantidade: 0, motivo: "AVARIA" }, 400],
    [{ produto_id: id, operacao: "SAIDA", quantidade: 1.5, motivo: "AVARIA" }, 400],
    [{ produto_id: id, operacao: "TRANSFERIR", quantidade: 1, motivo: "AVARIA" }, 400],
    [{ produto_id: id, operacao: "SAIDA", quantidade: atual + 1, motivo: "AVARIA" }, 409],
    [{ produto_id: id, operacao: "CONTAGEM", quantidade: atual, motivo: "CONTAGEM" }, 409],
    [{ produto_id: id, operacao: "SALDO_INICIAL", quantidade: 10 }, 409],
  ];
  for (const [corpo, esperado] of casos) {
    const r = await ajuste(A, corpo);
    assert.equal(r.status, esperado, `${JSON.stringify(corpo)} → ${r.texto}`);
  }
  const semChave = await chamar(A, "POST", "/estoque/ajustes", { produto_id: id, operacao: "ENTRADA", quantidade: 1, motivo: "AVARIA" }, "Gestor");
  assert.equal(semChave.status, 400);
  assert.equal(await saldo(A.produto), atual);
});

test("saldo inicial só em produto sem movimentações", async () => {
  const r = await ajuste(A, { produto_id: A.produtoComum.id, operacao: "SALDO_INICIAL", quantidade: 12 });
  assert.equal(r.status, 201, r.texto);
  assert.equal(r.json.movimentacao.tipo, "INVENTARIO_INICIAL");
  assert.equal(await saldo(A.produtoComum), 12);
  assert.equal((await auditorias(A, "ESTOQUE.SALDO_INICIAL")).length, 1);

  const segunda = await ajuste(A, { produto_id: A.produtoComum.id, operacao: "SALDO_INICIAL", quantidade: 3 });
  assert.equal(segunda.status, 409);
});

test("saldo inicial resolve cadastro antigo com saldo digitado e sem razão", async () => {
  const legado = await db.Produto.create({
    empresa_id: A.empresa.id, categoria_id: A.categoria.id, nome: `Legado ${A.marca}`, sku: `LEG-${A.marca}`, unidade: "un", preco_venda: 1, custo: 1, estoque_atual: 7,
  });
  const entrada = await ajuste(A, { produto_id: legado.id, operacao: "ENTRADA", quantidade: 1, motivo: "CORRECAO" });
  assert.equal(entrada.status, 409, "ajuste comum fica bloqueado pela divergência");

  const inicial = await ajuste(A, { produto_id: legado.id, operacao: "SALDO_INICIAL", quantidade: 9 });
  assert.equal(inicial.status, 201, inicial.texto);
  assert.equal(await saldo(legado), 9);
  assert.equal(await razao(legado), 9);
});

test("permissões: Operador não ajusta; produto de outra empresa é 404", async () => {
  const operador = await ajuste(A, { produto_id: A.produto.id, operacao: "ENTRADA", quantidade: 1, motivo: "AVARIA" }, "Operador");
  assert.equal(operador.status, 403);
  const admin = await ajuste(A, { produto_id: A.produto.id, operacao: "ENTRADA", quantidade: 1, motivo: "AVARIA" }, "Administrador");
  assert.equal(admin.status, 201, admin.texto);
  const cruzado = await ajuste(A, { produto_id: B.produto.id, operacao: "ENTRADA", quantidade: 1, motivo: "AVARIA" });
  assert.equal(cruzado.status, 404);
});

test("produto inativo não recebe ajuste", async () => {
  const inativo = await db.Produto.create({
    empresa_id: A.empresa.id, categoria_id: A.categoria.id, nome: `Inativo ${A.marca}`, sku: `INA-${A.marca}`, unidade: "un", preco_venda: 1, custo: 1, estoque_atual: 0, ativo: false,
  });
  const r = await ajuste(A, { produto_id: inativo.id, operacao: "ENTRADA", quantidade: 1, motivo: "AVARIA" });
  assert.equal(r.status, 409, r.texto);
});

// ------------------------------------------------------------ divergência

test("divergência: aparece na posição, bloqueia ajuste e sugestão; só Administrador reconcilia", async () => {
  const certo = await razao(A.produto);
  await db.Produto.update({ estoque_atual: certo + 7 }, { where: { id: A.produto.id } });

  const posicao = await chamar(A, "GET", "/estoque/posicao");
  const linha = posicao.json.find((p) => p.id === A.produto.id);
  assert.deepEqual([linha.saldo, linha.saldo_razao, linha.divergencia], [certo + 7, certo, 7]);

  const resumo = await chamar(A, "GET", "/estoque/resumo");
  assert.equal(resumo.json.divergentes, 1, resumo.texto);

  assert.equal((await chamar(A, "GET", "/estoque/sugestoes-compra", undefined, "Operador")).status, 403, "reposição é da gestão");
  const sugestao = await chamar(A, "GET", "/estoque/sugestoes-compra");
  assert.equal(sugestao.status, 200, sugestao.texto);
  assert.ok(sugestao.json.bloqueados.some((b) => b.produto.id === A.produto.id));
  assert.ok(!sugestao.json.itens.some((i) => (i.produto?.id ?? i.produto_id) === A.produto.id));

  const alertas = await chamar(A, "GET", "/alertas");
  assert.match(alertas.texto, /SALDO_DIVERGENTE/);

  const bloqueado = await ajuste(A, { produto_id: A.produto.id, operacao: "ENTRADA", quantidade: 1, motivo: "AVARIA" });
  assert.equal(bloqueado.status, 409);

  const gestor = await chamar(A, "POST", `/estoque/produtos/${A.produto.id}/reconciliar`, {}, "Gestor");
  assert.equal(gestor.status, 403);
  const cruzado = await chamar(A, "POST", `/estoque/produtos/${B.produto.id}/reconciliar`, {});
  assert.equal(cruzado.status, 404);

  const r = await chamar(A, "POST", `/estoque/produtos/${A.produto.id}/reconciliar`, { observacao: "Teste" });
  assert.equal(r.status, 200, r.texto);
  assert.deepEqual([r.json.saldo_anterior, r.json.saldo_apos], [certo + 7, certo]);
  assert.equal(await saldo(A.produto), certo);
  assert.equal((await auditorias(A, "ESTOQUE.RECONCILIAR")).length, 1);

  const denovo = await chamar(A, "POST", `/estoque/produtos/${A.produto.id}/reconciliar`, {});
  assert.equal(denovo.status, 409);
});

// ------------------------------------------------------------ auditoria

test("escritas de cadastro entram na auditoria sem a senha", async () => {
  const categoria = await chamar(A, "POST", "/categorias", { nome: `Auditada ${A.marca}` });
  assert.equal(categoria.status, 201, categoria.texto);
  const [criada] = await esperarAuditoria(A, "CATEGORIA.CRIAR");
  assert.ok(criada, "auditoria da categoria não registrada");
  assert.equal(criada.entidade_id, categoria.json.categoria.id);
  assert.equal(criada.usuario_id, A.usuarios.Administrador.id);

  const usuario = await chamar(A, "POST", "/usuarios", {
    nome: "Auditado",
    email: `auditado.${A.marca.toLowerCase()}@isolamento.test`,
    senha: "Senha@12345",
    perfil_id: A.usuarios.Operador.perfil_id,
  });
  assert.equal(usuario.status, 201, usuario.texto);
  const [registro] = await esperarAuditoria(A, "USUARIO.CRIAR");
  assert.ok(registro);
  assert.equal(registro.dados.corpo.senha, "[omitido]");
  assert.doesNotMatch(JSON.stringify(registro.dados), /Senha@12345/);

  // Falha não é auditada.
  const invalida = await chamar(A, "POST", "/categorias", {});
  assert.equal(invalida.status, 400);
  assert.equal((await auditorias(A, "CATEGORIA.CRIAR")).length, 1);
});

test("consulta da auditoria: Administrador e Gestor, só da própria empresa, com filtros", async () => {
  const operador = await chamar(A, "GET", "/auditoria", undefined, "Operador");
  assert.equal(operador.status, 403);

  const gestor = await chamar(A, "GET", "/auditoria?entidade=PRODUTO&por_pagina=5", undefined, "Gestor");
  assert.equal(gestor.status, 200, gestor.texto);
  assert.equal(gestor.json.por_pagina, 5);
  assert.ok(gestor.json.total >= 5);
  assert.ok(gestor.json.itens.every((i) => i.entidade === "PRODUTO"));
  assert.ok(gestor.json.itens[0].usuario?.nome);
  assert.ok(!Number.isNaN(Date.parse(gestor.json.itens[0].data_hora)), "data_hora ausente");

  const hoje = apoio.dataISO(new Date());
  const doDia = await chamar(A, "GET", `/auditoria?inicio=${hoje}&fim=${hoje}&acao=ESTOQUE.RECONCILIAR`);
  assert.equal(doDia.status, 200, doDia.texto);
  assert.equal(doDia.json.total, 1);
  const ontem = apoio.dataISO(apoio.diasAtras(1));
  const antes = await chamar(A, "GET", `/auditoria?inicio=${ontem}&fim=${ontem}`);
  assert.equal(antes.json.total, 0);

  const deB = await chamar(B, "GET", "/auditoria");
  assert.equal(deB.status, 200);
  assert.equal(deB.json.total, 0, "B não pode ver a trilha de A");

  const invalido = await chamar(A, "GET", "/auditoria?inicio=2026-13-01&fim=2026-01-01");
  assert.equal(invalido.status, 400);
});

test("nada disso alterou a empresa B", async () => {
  assert.equal(await retrato(B), B.retratoInicial);
});
