"use strict";

/**
 * Recomendação registrada (snapshot), explicação por IA com fallback e decisão
 * humana (FEATs 11, 12 e 13), contra o MySQL de teste. O OpenRouter é
 * simulado: nenhuma chamada sai da máquina.
 *
 *   npm run test:isolamento
 */

const apoio = require("./apoio");
const { test, before, after, afterEach } = require("node:test");
const assert = require("node:assert/strict");

const { chamar } = apoio;
let db;
const A = {};
const B = {};

// ------------------------------------------------------------ provedor simulado

const fetchOriginal = globalThis.fetch;
let respostaIA = null;
let chamadasIA = 0;
globalThis.fetch = async (url, opcoes) => {
  if (String(url).startsWith("https://openrouter.ai/")) {
    chamadasIA += 1;
    const r = typeof respostaIA === "function" ? respostaIA(JSON.parse(opcoes.body)) : respostaIA;
    if (!r) throw new Error("provedor fora do ar");
    return new Response(JSON.stringify(r.corpo), { status: r.status ?? 200, headers: { "Content-Type": "application/json" } });
  }
  return fetchOriginal(url, opcoes);
};
const conteudoIA = (obj) => ({ corpo: { model: "simulado/teste", choices: [{ message: { content: JSON.stringify(obj) } }] } });

before(async () => {
  process.env.OPENROUTER_API_KEY = "chave-falsa-de-teste";
  db = await apoio.iniciar();
  Object.assign(A, await apoio.criarEmpresa("A"));
  Object.assign(B, await apoio.criarEmpresa("B"));
});

afterEach(() => {
  respostaIA = null;
});

after(async () => {
  globalThis.fetch = fetchOriginal;
  await apoio.encerrar();
});

const registrar = (empresa, produto, perfil = "Gestor") =>
  chamar(empresa, "POST", "/estoque/recomendacoes", { produto_id: produto.id }, perfil);
const decidir = (empresa, id, corpo, perfil = "Gestor") =>
  chamar(empresa, "POST", `/estoque/recomendacoes/${id}/decisao`, corpo, perfil);

// ------------------------------------------------------------ snapshot

test("registra o snapshot com entradas, fórmula e validade; reaproveita enquanto nada muda", async () => {
  const r = await registrar(A, A.produto);
  assert.equal(r.status, 201, r.texto);
  const rec = r.json.recomendacao;
  assert.equal(rec.produto.id, A.produto.id);
  assert.equal(rec.versao_formula, "SUG-2026.12");
  assert.equal(rec.dados.saldo, 20);
  assert.equal(rec.dados.em_transito, 5);
  assert.equal(rec.dados.fornecedor.id, A.fornecedor.id);
  assert.equal(rec.dados.regras.minimo.valor, 50);
  assert.ok(rec.quantidade_sugerida > 0);
  assert.ok(rec.dados.limitacoes.length > 0);
  const horas = (Date.parse(rec.valida_ate) - Date.parse(rec.gerada_em)) / 3600000;
  assert.equal(horas, 6);
  assert.equal(rec.decisao, null);

  const denovo = await registrar(A, A.produto);
  assert.equal(denovo.status, 200);
  assert.equal(denovo.json.reaproveitada, true);
  assert.equal(denovo.json.recomendacao.id, rec.id);
  A.rec = rec;
});

test("snapshot: perfis, outra empresa, produto sem necessidade e saldo divergente", async () => {
  assert.equal((await registrar(A, A.produto, "Operador")).status, 403);
  assert.equal((await registrar(A, B.produto)).status, 404);
  const semNecessidade = await registrar(A, A.produtoComum);
  assert.equal(semNecessidade.status, 409, semNecessidade.texto);

  await db.Produto.update({ estoque_atual: 99 }, { where: { id: A.produto.id } });
  try {
    const divergente = await registrar(A, A.produto);
    assert.equal(divergente.status, 409);
    assert.match(divergente.json.mensagem, /razão/);
  } finally {
    await db.Produto.update({ estoque_atual: 20 }, { where: { id: A.produto.id } });
  }
  assert.equal((await chamar(B, "GET", `/estoque/recomendacoes/${A.rec.id}`)).status, 404);
});

// ------------------------------------------------------------ explicação (FEAT 12)

test("explicação da IA validada e registrada; contexto só com o snapshot", async () => {
  let enviado;
  respostaIA = (corpo) => {
    enviado = corpo;
    return conteudoIA({
      resumo: "Comprar para voltar ao estoque alvo.",
      quantidade_citada: A.rec.quantidade_sugerida,
      justificativa: [`Posição 25 abaixo do ponto de pedido ${A.rec.dados.ponto_pedido}.`],
      pontos_de_revisao: ["Conferir a compra atrasada."],
      limitacoes: ["Sem previsão sazonal."],
    });
  };
  const r = await chamar(A, "POST", `/estoque/recomendacoes/${A.rec.id}/explicacao`, {});
  assert.equal(r.status, 200, r.texto);
  assert.equal(r.json.explicacao.fonte, "IA");
  assert.equal(r.json.explicacao.modelo, "simulado/teste");
  assert.equal(r.json.explicacao.resumo, "Comprar para voltar ao estoque alvo.");

  const contexto = enviado.messages.map((m) => m.content).join("\n");
  assert.match(contexto, new RegExp(`"recomendacao_id":${A.rec.id}`));
  assert.doesNotMatch(contexto, /@isolamento\.test|usuario_id/);
  assert.doesNotMatch(contexto, new RegExp(B.marca));

  const trilha = await db.ExplicacaoRecomendacao.findAll({ where: { recomendacao_id: A.rec.id } });
  assert.equal(trilha.length, 1);
  assert.equal(trilha[0].usuario_id, A.usuarios.Administrador.id);
});

test("falhas do provedor caem na explicação por regras, marcada e registrada", async () => {
  const casos = [
    ["quantidade trocada", () => conteudoIA({ resumo: "x", quantidade_citada: 9999, justificativa: ["y"] })],
    ["JSON inválido", () => ({ corpo: { choices: [{ message: { content: "não é json" } }] } })],
    ["erro HTTP", () => ({ status: 500, corpo: {} })],
    ["rede", () => null],
  ];
  for (const [nome, resposta] of casos) {
    respostaIA = resposta;
    const r = await chamar(A, "POST", `/estoque/recomendacoes/${A.rec.id}/explicacao`, {});
    assert.equal(r.status, 200, `${nome}: ${r.texto}`);
    assert.equal(r.json.explicacao.fonte, "REGRAS", nome);
    assert.ok(r.json.explicacao.erro, nome);
    assert.deepEqual(r.json.explicacao.justificativa, A.rec.dados.motivos, nome);
  }

  const chave = process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  const antes = chamadasIA;
  try {
    const r = await chamar(A, "POST", `/estoque/recomendacoes/${A.rec.id}/explicacao`, {});
    assert.equal(r.json.explicacao.fonte, "REGRAS");
    assert.match(r.json.explicacao.erro, /não configurado/);
    assert.equal(chamadasIA, antes, "sem chave o provedor não é chamado");
  } finally {
    process.env.OPENROUTER_API_KEY = chave;
  }
  const fallbacks = await db.ExplicacaoRecomendacao.count({ where: { recomendacao_id: A.rec.id, fonte: "REGRAS" } });
  assert.equal(fallbacks, 5);

  const detalhe = await chamar(A, "GET", `/estoque/recomendacoes/${A.rec.id}`);
  assert.equal(detalhe.json.explicacao.fonte, "REGRAS", "a última explicação acompanha o snapshot");
});

test("Operador não pede explicação", async () => {
  const r = await chamar(A, "POST", `/estoque/recomendacoes/${A.rec.id}/explicacao`, {}, "Operador");
  assert.equal(r.status, 403);
});

// ------------------------------------------------------------ decisão (FEAT 13)

test("validações da decisão", async () => {
  const q = A.rec.quantidade_sugerida;
  const casos = [
    [{ decisao: "TALVEZ" }, 400],
    [{ decisao: "AJUSTAR", quantidade: q + 2 }, 400],
    [{ decisao: "AJUSTAR", quantidade: q, motivo: "Mesmo valor" }, 400],
    [{ decisao: "AJUSTAR", quantidade: 0, motivo: "Zero" }, 400],
    [{ decisao: "REJEITAR" }, 400],
  ];
  for (const [corpo, esperado] of casos) {
    const r = await decidir(A, A.rec.id, corpo);
    assert.equal(r.status, esperado, `${JSON.stringify(corpo)} → ${r.texto}`);
  }
  assert.equal((await decidir(A, A.rec.id, { decisao: "ACEITAR" }, "Operador")).status, 403);
  assert.equal((await decidir(B, A.rec.id, { decisao: "ACEITAR" })).status, 404);
  assert.equal(await db.DecisaoReposicao.count(), 0);
});

test("rejeitar com motivo: decisão única, auditada e sem compra", async () => {
  const comprasAntes = await db.Compra.count({ where: { empresa_id: A.empresa.id } });
  const r = await decidir(A, A.rec.id, { decisao: "REJEITAR", motivo: "Fornecedor em greve" });
  assert.equal(r.status, 201, r.texto);
  const d = r.json.recomendacao.decisao;
  assert.equal(d.decisao, "REJEITAR");
  assert.equal(d.quantidade_decidida, null);
  assert.equal(d.usuario.id, A.usuarios.Gestor.id);
  assert.equal(await db.Compra.count({ where: { empresa_id: A.empresa.id } }), comprasAntes, "decidir não compra");

  const trilha = await db.Auditoria.findAll({ where: { empresa_id: A.empresa.id, acao: "REPOSICAO.REJEITAR" } });
  assert.equal(trilha.length, 1);
  assert.equal(Number(trilha[0].entidade_id), A.rec.id);
  assert.equal(trilha[0].dados.motivo, "Fornecedor em greve");

  assert.equal((await decidir(A, A.rec.id, { decisao: "ACEITAR" })).status, 409);
});

test("recomendação vencida não aceita decisão", async () => {
  const nova = (await registrar(A, A.produto)).json.recomendacao;
  assert.notEqual(nova.id, A.rec.id, "decidida não é reaproveitada");
  await db.RecomendacaoReposicao.update({ valida_ate: apoio.diasAtras(1) }, { where: { id: nova.id } });
  const r = await decidir(A, nova.id, { decisao: "ACEITAR" });
  assert.equal(r.status, 409);
  assert.match(r.json.mensagem, /venceu/);
});

test("ajustar e só então gerar a compra ligada à decisão", async () => {
  const rec = (await registrar(A, A.produto)).json.recomendacao;
  const quantidade = rec.quantidade_sugerida + 5;
  const r = await decidir(A, rec.id, { decisao: "AJUSTAR", quantidade, motivo: "Promoção na próxima semana" });
  assert.equal(r.status, 201, r.texto);
  assert.equal(r.json.recomendacao.decisao.quantidade_decidida, quantidade);

  const item = { produto_id: A.produto.id, fornecedor_id: A.fornecedor.id };
  const rejeitada = await chamar(A, "POST", "/compras/da-sugestao", { itens: [{ ...item, quantidade: A.rec.quantidade_sugerida, recomendacao_id: A.rec.id }] }, "Gestor");
  assert.equal(rejeitada.status, 409, rejeitada.texto);
  const outraQuantidade = await chamar(A, "POST", "/compras/da-sugestao", { itens: [{ ...item, quantidade: quantidade + 1, recomendacao_id: rec.id }] }, "Gestor");
  assert.equal(outraQuantidade.status, 400, outraQuantidade.texto);
  const deB = await chamar(B, "POST", "/compras/da-sugestao", { itens: [{ produto_id: B.produto.id, fornecedor_id: B.fornecedor.id, quantidade, recomendacao_id: rec.id }] }, "Gestor");
  assert.equal(deB.status, 409, "decisão de outra empresa não existe para B");

  const compra = await chamar(A, "POST", "/compras/da-sugestao", { itens: [{ ...item, quantidade, recomendacao_id: rec.id }] }, "Gestor");
  assert.equal(compra.status, 201, compra.texto);
  const compraId = compra.json.compras[0].id;
  const decisao = await db.DecisaoReposicao.findOne({ where: { recomendacao_id: rec.id } });
  assert.equal(decisao.compra_id, compraId);

  const repetida = await chamar(A, "POST", "/compras/da-sugestao", { itens: [{ ...item, quantidade, recomendacao_id: rec.id }] }, "Gestor");
  assert.equal(repetida.status, 409, "a mesma decisão não vira duas compras");
});

test("histórico de recomendações por situação, só da própria empresa", async () => {
  const todas = await chamar(A, "GET", "/estoque/recomendacoes");
  assert.equal(todas.status, 200, todas.texto);
  assert.equal(todas.json.total, 3);

  const rejeitadas = await chamar(A, "GET", "/estoque/recomendacoes?situacao=REJEITAR");
  assert.equal(rejeitadas.json.total, 1);
  assert.equal(rejeitadas.json.itens[0].explicacao.fonte, "REGRAS");

  const pendentes = await chamar(A, "GET", "/estoque/recomendacoes?situacao=PENDENTE");
  assert.equal(pendentes.json.total, 1, pendentes.texto);
  assert.equal(pendentes.json.itens[0].vencida, true);

  assert.equal((await chamar(A, "GET", "/estoque/recomendacoes?situacao=OUTRA")).status, 400);
  assert.equal((await chamar(A, "GET", "/estoque/recomendacoes", undefined, "Operador")).status, 403);
  assert.equal((await chamar(B, "GET", "/estoque/recomendacoes")).json.total, 0);
});
