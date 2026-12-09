"use strict";

/**
 * Previsão de demanda com avaliação temporal (FEAT 09) e alertas
 * persistidos e deduplicados (FEAT 14).
 *
 * Empresa F, horizonte 7 dias, índice 0 = D-70 (primeiro lançamento) e 69 = D-1:
 *   Q1 vende 2 por dia todo dia (D-70..D-1), inventário 1000; vende 100 HOJE
 *      (não entra: o dia está incompleto). Todos os métodos acertam: erro 0,
 *      empate → referência MEDIA_90; previsão 14; cobertura (760 ÷ 2) = 380 dias.
 *   Q2 vende 7 só quando índice % 7 = 3 (um dia da semana). No total do bloco
 *      todas as médias acertam (erro do total 0), mas no dia a dia só a sazonal:
 *      WAPE sazonal 0%; média de 90 dias prevê 1/dia → Σ|erro| 12 por semana ÷ 7 = 171,4%.
 *   Q3 vende 1 por dia até D-15 e 5 por dia de D-14 a D-1 (mudança de patamar).
 *      Média de 90 dias por bloco: 7 × 7 (0%), 7 × 35 (80%), 10,11 × 35 (71,1%) → 50,4%.
 *      A suavização exponencial reage mais rápido: 28,9% → recomendada.
 *   Q4 começa em D-20 (1 por dia): 20 dias < 28 + 7 → histórico insuficiente,
 *      média 1/dia sem erro medido e sem cobertura prevista.
 *   Q5 só inventário → sem demanda.
 */

const apoio = require("./apoio");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");

const { chamar, diasAtras } = apoio;
let db;
const F = {};
let A;
let B;

const dia = (n) => apoio.dataISO(diasAtras(n));
const meioDia = (n) => new Date(`${dia(n)}T12:00:00Z`);

async function criarEmpresaF() {
  const perfis = await db.Perfil.findAll();
  const marca = `PRV${Date.now().toString(36)}`;
  F.empresa = await db.Empresa.create({ razao_social: `Previsão ${marca}`, nome_fantasia: `Previsão ${marca}` });
  const empresa_id = F.empresa.id;
  F.usuarios = {};
  for (const perfil of perfis)
    F.usuarios[perfil.nome] = await db.Usuario.create({
      empresa_id,
      perfil_id: perfil.id,
      nome: `${perfil.nome} ${marca}`,
      email: `${perfil.nome.toLowerCase()}.${marca.toLowerCase()}@previsao.test`,
      senha: "nao-usada-o-token-e-assinado-no-teste",
    });
  await require("../../services/parametroService").garantirParametrosEmpresa(empresa_id);
  const categoria = await db.Categoria.create({ empresa_id, nome: `Categoria ${marca}` });
  const produto = (cod) =>
    db.Produto.create({ empresa_id, categoria_id: categoria.id, nome: `${cod} ${marca}`, sku: `${cod}-${marca}`, unidade: "un", preco_venda: 10, custo: 5, estoque_atual: 0 });

  const linhas = [];
  const saldos = new Map();
  const lancar = (p, tipo, quantidade, data, extra = {}) => {
    const saldo = (saldos.get(p.id) || 0) + quantidade;
    saldos.set(p.id, saldo);
    linhas.push({ empresa_id, produto_id: p.id, tipo, quantidade, saldo_apos: saldo, data_hora: data, ...extra });
  };
  // Uma venda por lançamento (item único por venda e produto).
  const vender = async (p, qtd, data) => {
    const venda = await db.Saida.create({ empresa_id, tipo: "VENDA", data_hora: data, status: "REGISTRADA" });
    const item = await db.ItemSaida.create({ saida_id: venda.id, produto_id: p.id, quantidade: qtd, preco_unitario: 10 });
    lancar(p, "SAIDA_VENDA", -qtd, data, { item_saida_id: item.id });
  };

  F.Q1 = await produto("Q1");
  F.Q2 = await produto("Q2");
  F.Q3 = await produto("Q3");
  F.Q4 = await produto("Q4");
  F.Q5 = await produto("Q5");
  for (const p of [F.Q1, F.Q2, F.Q3]) lancar(p, "INVENTARIO_INICIAL", 1000, new Date(`${dia(70)}T08:00:00Z`));
  lancar(F.Q4, "INVENTARIO_INICIAL", 1000, new Date(`${dia(20)}T08:00:00Z`));
  lancar(F.Q5, "INVENTARIO_INICIAL", 50, new Date(`${dia(70)}T08:00:00Z`));
  for (let i = 0; i < 70; i += 1) {
    const n = 70 - i;
    await vender(F.Q1, 2, meioDia(n));
    if (i % 7 === 3) await vender(F.Q2, 7, meioDia(n));
    await vender(F.Q3, n <= 14 ? 5 : 1, meioDia(n));
    if (n <= 20) await vender(F.Q4, 1, meioDia(n));
  }
  // Venda de hoje: não pode entrar na série (dia incompleto).
  await vender(F.Q1, 100, new Date(Math.max(Date.now() - 1000, Date.parse(`${dia(0)}T00:00:01Z`))));
  await db.MovimentacaoEstoque.bulkCreate(linhas);
  for (const p of [F.Q1, F.Q2, F.Q3, F.Q4, F.Q5]) await p.update({ estoque_atual: saldos.get(p.id) });
}

before(async () => {
  db = await apoio.iniciar();
  await criarEmpresaF();
  A = await apoio.criarEmpresa("A");
  B = await apoio.criarEmpresa("B");
});

after(() => apoio.encerrar());

// ---------------------------------------------------------------- FEAT 09

const porNome = (r) => Object.fromEntries(r.json.itens.map((i) => [i.produto.nome.split(" ")[0], i]));

test("previsão: série regular, venda de hoje fora, empate fica com a referência", async () => {
  const r = await chamar(F, "GET", `/estoque/previsao?horizonte=7&produto_id=${F.Q1.id}`, undefined, "Gestor");
  assert.equal(r.status, 200, r.texto);
  const p = r.json;
  assert.equal(p.usa_ia, false);
  assert.equal(p.status, "AVALIADO");
  assert.equal(p.dias_historico, 70);
  assert.equal(p.demanda_historico, 140, "a venda de 100 de hoje não entra");
  assert.equal(p.avaliacao.blocos, 3);
  for (const m of Object.values(p.avaliacao.metricas)) assert.deepEqual([m.erro_total, m.wape, m.vies, m.mae], [0, 0, 0, 0]);
  assert.equal(p.metodo_recomendado, "MEDIA_90");
  assert.equal(p.previsao_total, 14);
  assert.equal(p.saldo, 760);
  assert.deepEqual(p.cobertura, { dias: 380, data_ruptura: apoio.dataISO(new Date(Date.parse(`${dia(0)}T00:00:00Z`) + 380 * 86400000)) });
  assert.equal(p.futuro.length, 7);
  assert.equal(p.serie.length, 70);
  assert.equal(p.serie.at(-1).data, dia(1));
  assert.equal(p.avaliacao.por_bloco.MEDIA_90.at(-1).fim, dia(1));
});

test("previsão: padrão semanal, só a sazonal acerta o dia a dia", async () => {
  const r = await chamar(F, "GET", `/estoque/previsao?horizonte=7&produto_id=${F.Q2.id}`, undefined, "Gestor");
  assert.equal(r.status, 200, r.texto);
  const m = r.json.avaliacao.metricas;
  assert.deepEqual([m.SAZONAL_SEMANAL.wape, m.SAZONAL_SEMANAL.erro_total], [0, 0]);
  assert.deepEqual([m.MEDIA_90.wape, m.MEDIA_90.erro_total], [171.4, 0]);
  assert.equal(r.json.intermitente, true);
  // Os 7 dias futuros da sazonal repetem a semana: 7 no dia certo, 0 nos outros.
  assert.deepEqual(r.json.futuro.map((d) => d.SAZONAL_SEMANAL), [0, 0, 0, 7, 0, 0, 0]);
});

test("previsão: mudança de patamar, avaliação escolhe o método que erra menos", async () => {
  const r = await chamar(F, "GET", `/estoque/previsao?horizonte=7&produto_id=${F.Q3.id}`, undefined, "Gestor");
  assert.equal(r.status, 200, r.texto);
  const m = r.json.avaliacao.metricas;
  assert.equal(m.MEDIA_90.erro_total, 50.4);
  assert.deepEqual(r.json.avaliacao.por_bloco.MEDIA_90.map((b) => [b.previsto, b.real]), [[7, 7], [7, 35], [10.11, 35]]);
  assert.equal(m.SUAVIZACAO_EXP.erro_total, 28.9);
  assert.equal(r.json.metodo_recomendado, "SUAVIZACAO_EXP");
  assert.ok(m.MEDIA_90.vies < 0, "a média longa subestima depois do aumento");
});

test("previsão: histórico insuficiente e sem demanda não ganham cobertura", async () => {
  const r = await chamar(F, "GET", "/estoque/previsao?horizonte=7", undefined, "Administrador");
  assert.equal(r.status, 200, r.texto);
  const i = porNome(r);
  assert.equal(i.Q4.status, "HISTORICO_INSUFICIENTE");
  assert.equal(i.Q4.previsao_total, 7);
  assert.equal(i.Q4.erro_total, null);
  assert.deepEqual(i.Q4.cobertura, { dias: null, data_ruptura: null });
  assert.equal(i.Q5.status, "SEM_DEMANDA");
  assert.equal(i.Q5.previsao_total, 0);
  assert.deepEqual(r.json.resumo, {
    produtos: 5, avaliados: 3, historico_insuficiente: 1, sem_demanda: 1, intermitentes: 2, ruptura_no_horizonte: 0,
  });
  // Comparação na empresa: a referência aparece e conta onde foi recomendada (Q1 e Q2).
  const ref = r.json.comparacao.find((c) => c.metodo === "MEDIA_90");
  assert.equal(ref.recomendado_em, 2);
  assert.equal(r.json.comparacao.reduce((t, c) => t + c.recomendado_em, 0), 3);
});

test("previsão: horizonte padrão do parâmetro, validações, perfis e isolamento", async () => {
  const padrao = await chamar(F, "GET", "/estoque/previsao", undefined, "Gestor");
  assert.equal(padrao.status, 200, padrao.texto);
  assert.equal(padrao.json.horizonte, 30);
  // Com 30 dias: 70 − 28 = 42 → um bloco só.
  const q1 = await chamar(F, "GET", `/estoque/previsao?produto_id=${F.Q1.id}`, undefined, "Gestor");
  assert.equal(q1.json.avaliacao.blocos, 1);
  assert.equal(q1.json.previsao_total, 60);
  for (const h of ["0", "91", "abc", "1.5"])
    assert.equal((await chamar(F, "GET", `/estoque/previsao?horizonte=${h}`, undefined, "Gestor")).status, 400, h);
  assert.equal((await chamar(F, "GET", "/estoque/previsao?produto_id=x", undefined, "Gestor")).status, 400);
  assert.equal((await chamar(F, "GET", "/estoque/previsao", undefined, "Operador")).status, 403);
  assert.equal((await chamar(B, "GET", `/estoque/previsao?produto_id=${F.Q1.id}`, undefined, "Gestor")).status, 404);
});

// ---------------------------------------------------------------- FEAT 14

const ocorrenciasDe = (e, where = {}) => db.Alerta.findAll({ where: { empresa_id: e.empresa.id, ...where }, order: [["id", "ASC"]] });
const ajuste = (e, corpo) =>
  chamar(e, "POST", "/estoque/ajustes", { chave_idempotencia: `prv-${Date.now()}-${Math.floor(Math.random() * 1e9)}`, ...corpo }, "Gestor");

test("alertas: consulta grava ocorrências e a repetição não duplica", async () => {
  const r1 = await chamar(A, "GET", "/alertas", undefined, "Gestor");
  assert.equal(r1.status, 200, r1.texto);
  const tipos = r1.json.alertas.map((a) => a.tipo).sort();
  // Produto abaixo do mínimo com compra atrasada, e o "Comum" com saldo 0.
  assert.deepEqual(tipos, ["ABAIXO_MINIMO", "COMPRA_ATRASADA", "COMPRA_SUGERIDA", "SEM_ESTOQUE"]);
  const antes = await ocorrenciasDe(A);
  assert.equal(antes.length, 4);
  assert.ok(antes.every((a) => a.status === "ABERTO" && a.chave_aberta === a.chave && a.verificacoes === 1));

  const r2 = await chamar(A, "GET", "/alertas", undefined, "Gestor");
  assert.deepEqual(r2.json.alertas.map((a) => a.id), r1.json.alertas.map((a) => a.id), "mesmo id: continua lido");
  const depois = await ocorrenciasDe(A);
  assert.equal(depois.length, 4);
  assert.ok(depois.every((a) => a.verificacoes === 2));
  assert.ok(depois.every((a) => a.primeiro_em.getTime() === antes.find((x) => x.id === a.id).primeiro_em.getTime()));
});

test("alertas: consultas simultâneas não abrem o mesmo alerta duas vezes", async () => {
  const respostas = await Promise.all(Array.from({ length: 6 }, () => chamar(A, "GET", "/alertas", undefined, "Gestor")));
  assert.ok(respostas.every((r) => r.status === 200), respostas.map((r) => r.texto).join(" | "));
  const abertos = await ocorrenciasDe(A, { status: "ABERTO" });
  assert.equal(abertos.length, new Set(abertos.map((a) => a.chave)).size);
  assert.equal(abertos.length, 4);
});

test("alertas: Operador não vê compra sugerida", async () => {
  const r = await chamar(A, "GET", "/alertas", undefined, "Operador");
  assert.equal(r.status, 200, r.texto);
  assert.deepEqual(r.json.alertas.map((a) => a.tipo).sort(), ["ABAIXO_MINIMO", "COMPRA_ATRASADA", "SEM_ESTOQUE"]);
  assert.equal((await chamar(A, "GET", "/alertas/ocorrencias", undefined, "Operador")).status, 403);
});

test("alertas: problema resolvido fecha a ocorrência e, se voltar, abre outra", async () => {
  const [original] = await ocorrenciasDe(A, { tipo: "ABAIXO_MINIMO" });
  // Saldo 20 + 40 = 60, acima do mínimo 50.
  const entrada = await ajuste(A, { produto_id: A.produto.id, operacao: "ENTRADA", quantidade: 40, motivo: "BONIFICACAO" });
  assert.equal(entrada.status, 201, entrada.texto);
  const r = await chamar(A, "GET", "/alertas", undefined, "Gestor");
  assert.ok(!r.json.alertas.some((a) => a.tipo === "ABAIXO_MINIMO"));
  await original.reload();
  assert.equal(original.status, "RESOLVIDO");
  assert.equal(original.chave_aberta, null);
  assert.ok(original.resolvido_em);

  const saida = await ajuste(A, { produto_id: A.produto.id, operacao: "SAIDA", quantidade: 40, motivo: "AVARIA" });
  assert.equal(saida.status, 201, saida.texto);
  await chamar(A, "GET", "/alertas", undefined, "Gestor");
  const todas = await ocorrenciasDe(A, { tipo: "ABAIXO_MINIMO" });
  assert.deepEqual(todas.map((a) => a.status), ["RESOLVIDO", "ABERTO"]);
  assert.equal(todas[0].chave, todas[1].chave);
  assert.notEqual(todas[0].id, todas[1].id);
});

test("alertas: reconhecer registra autor e auditoria, uma vez só, sem fechar o alerta", async () => {
  const [aberto] = await ocorrenciasDe(A, { tipo: "COMPRA_ATRASADA", status: "ABERTO" });
  assert.equal((await chamar(A, "POST", `/alertas/${aberto.id}/reconhecer`, {}, "Operador")).status, 403);
  assert.equal((await chamar(B, "POST", `/alertas/${aberto.id}/reconhecer`, {}, "Gestor")).status, 404);
  assert.equal((await chamar(A, "POST", `/alertas/${aberto.id}/reconhecer`, { observacao: "x".repeat(256) }, "Gestor")).status, 400);

  const ok = await chamar(A, "POST", `/alertas/${aberto.id}/reconhecer`, { observacao: "Cobrando o fornecedor" }, "Gestor");
  assert.equal(ok.status, 200, ok.texto);
  await aberto.reload();
  assert.equal(aberto.status, "ABERTO");
  assert.equal(aberto.reconhecido_por, A.usuarios.Gestor.id);
  assert.equal(aberto.observacao, "Cobrando o fornecedor");
  const aud = await db.Auditoria.findAll({ where: { empresa_id: A.empresa.id, acao: "ALERTA.RECONHECER" } });
  assert.equal(aud.length, 1);
  assert.equal(aud[0].entidade_id, aberto.id);
  assert.equal((await chamar(A, "POST", `/alertas/${aberto.id}/reconhecer`, {}, "Gestor")).status, 409);

  const [resolvido] = await ocorrenciasDe(A, { status: "RESOLVIDO" });
  assert.equal((await chamar(A, "POST", `/alertas/${resolvido.id}/reconhecer`, {}, "Gestor")).status, 409);

  const sino = await chamar(A, "GET", "/alertas", undefined, "Gestor");
  assert.match(sino.json.alertas.find((a) => a.tipo === "COMPRA_ATRASADA").descricao, /1 já reconhecido/);
});

test("alertas: central filtra, resume e isola as empresas", async () => {
  const r = await chamar(A, "GET", "/alertas/ocorrencias", undefined, "Gestor");
  assert.equal(r.status, 200, r.texto);
  // A entrada de 40 também tirou o produto da compra sugerida: 2 resolvidos e 2 reabertos.
  assert.equal(r.json.total, 6);
  assert.equal(r.json.resumo.abertos, 4);
  assert.equal(r.json.resumo.abertos_reconhecidos, 1);
  assert.equal(r.json.resumo.ocorrencias_periodo, 6);
  assert.equal(r.json.resumo.resolvidos_periodo, 2);
  assert.equal(typeof r.json.resumo.horas_ate_resolver_media, "number");
  assert.equal(r.json.itens[0].status, "ABERTO");

  const resolvidos = await chamar(A, "GET", "/alertas/ocorrencias?status=RESOLVIDO", undefined, "Gestor");
  assert.deepEqual(resolvidos.json.itens.map((i) => i.tipo).sort(), ["ABAIXO_MINIMO", "COMPRA_SUGERIDA"]);
  const reconhecidos = await chamar(A, "GET", "/alertas/ocorrencias?reconhecido=1", undefined, "Administrador");
  assert.equal(reconhecidos.json.itens.length, 1);
  assert.equal(reconhecidos.json.itens[0].reconhecido_por.id, A.usuarios.Gestor.id);
  const doTipo = await chamar(A, "GET", "/alertas/ocorrencias?tipo=COMPRA_SUGERIDA&status=ABERTO", undefined, "Gestor");
  assert.equal(doTipo.json.total, 1);
  assert.equal(doTipo.json.itens[0].status, "ABERTO");
  const futuro = await chamar(A, "GET", `/alertas/ocorrencias?inicio=${apoio.dataISO(new Date(Date.now() + 2 * 86400000))}`, undefined, "Gestor");
  assert.equal(futuro.json.total, 0);

  for (const q of ["status=X", "tipo=NADA", "inicio=09/12/2026", "por_pagina=500"])
    assert.equal((await chamar(A, "GET", `/alertas/ocorrencias?${q}`, undefined, "Gestor")).status, 400, q);

  // B tem os próprios alertas e nenhum da A.
  const deB = await chamar(B, "GET", "/alertas/ocorrencias", undefined, "Gestor");
  assert.equal(deB.status, 200, deB.texto);
  const idsA = new Set((await ocorrenciasDe(A)).map((a) => a.id));
  assert.ok(deB.json.itens.every((i) => !idsA.has(i.id)));
  assert.ok((await ocorrenciasDe(B)).every((a) => a.empresa_id === B.empresa.id));

  const sync = await chamar(A, "POST", "/alertas/sincronizar", {}, "Gestor");
  assert.equal(sync.status, 200, sync.texto);
  assert.deepEqual([sync.json.abertos, sync.json.novos, sync.json.resolvidos], [4, 0, 0]);
});
