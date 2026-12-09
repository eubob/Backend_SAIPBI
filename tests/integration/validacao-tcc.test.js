"use strict";

/**
 * Validação do recorte mínimo do TCC (FEAT 16) com um DATASET CONTROLADO.
 *
 * Uma empresa "V" recebe produtos montados para cada cenário de reposição da
 * seção 9.2 do plano. Os valores esperados foram calculados à mão (memória de
 * cálculo nos comentários) e comparados com o que a API devolve. Depois o
 * fluxo completo é exercido (recomendação → explicação → avaliação humana →
 * decisão → compra → recebimento) e o painel executivo (FEAT 15) é conferido
 * contra os dados gravados, com SQL independente.
 *
 * Regras comuns a todos os produtos (fixadas no próprio produto):
 *   mínimo 20 · segurança 10 · cobertura 10 dias · sem máximo (salvo P6)
 *   fornecedor: prazo 5 dias · lote 1 · múltiplo 1 (salvo P5/P6)
 *   consumo: 90 un vendidas há 40 dias; 1ª movimentação há 100 dias
 *            → janela observada = min(90, 100) = 90 dias → 1 un/dia
 *   ponto de pedido = máx(20, 10 + 1×5)        = 20
 *   estoque alvo    = máx(20, 10 + 1×(5 + 10)) = 25
 *   necessidade     = ⌈25 − posição⌉, só se posição ≤ 20
 *
 *   npm run test:isolamento        (todos os testes de integração)
 *   npm run test:evidencias        (idem, gravando o relatório em docs/evidencias)
 */

const apoio = require("./apoio");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");

const { chamar } = apoio;
let db;
let ia;
const V = {};
const B = {};

// Cenários: saldo final, trânsito, fornecedor e o resultado esperado.
const CENARIOS = [
  // posição 8 ≤ 20 → 25 − 8 = 17; dura 8 d ≥ prazo 5 → MÉDIA (posição < 20)
  { cod: "P1", nome: "Abaixo do ponto", saldo: 8, esperado: { quantidade: 17, prioridade: "MEDIA" } },
  // posição 20 = ponto → 25 − 20 = 5; posição não < 20 → BAIXA
  { cod: "P2", nome: "No ponto de pedido", saldo: 20, esperado: { quantidade: 5, prioridade: "BAIXA" } },
  // posição 21 > 20 → não sugere
  { cod: "P3", nome: "Acima do ponto", saldo: 21, esperado: null },
  // sem vínculo → prazo 0: alvo = máx(20, 10 + 1×(0 + 10)) = 20 → 20 − 8 = 12, com aviso;
  // prioridade ALTA por ruptura exige fornecedor → MÉDIA (posição < 20)
  { cod: "P4", nome: "Sem fornecedor", saldo: 8, fornecedor: false, alvo: 20, esperado: { quantidade: 12, prioridade: "MEDIA", aviso: /Nenhum fornecedor/ } },
  // necessidade 17, lote 10, múltiplo 12 → ⌈máx(17,10) ÷ 12⌉ × 12 = 24
  { cod: "P5", nome: "Lote e múltiplo", saldo: 8, lote: 10, multiplo: 12, esperado: { quantidade: 24, prioridade: "MEDIA" } },
  // máximo 26: 24 levaria a 32 > 26; cabe ⌊(26 − 8) ÷ 12⌋ × 12 = 12 < lote 24 → mantém 24 e avisa o conflito
  { cod: "P6", nome: "Conflito com o máximo", saldo: 8, maximo: 26, lote: 24, multiplo: 12, esperado: { quantidade: 24, prioridade: "MEDIA", aviso: /passar do estoque máximo/ } },
  // saldo 4 + 10 de compra atrasada = 14 → 25 − 14 = 11; dura 4 d < prazo 5 → ALTA; avisa o trânsito ambíguo
  { cod: "P7", nome: "Trânsito ambíguo", saldo: 4, transitoAtrasado: 10, esperado: { quantidade: 11, prioridade: "ALTA", aviso: /entrega atrasada/ } },
  // razão 8, cadastro 12 → bloqueado, sem quantidade
  { cod: "P8", nome: "Saldo divergente", saldo: 8, cadastro: 12, esperado: "BLOQUEADO" },
  // saldo 0 → SEM_ESTOQUE, 25 − 0 = 25, ALTA
  { cod: "P9", nome: "Sem estoque", saldo: 0, esperado: { quantidade: 25, prioridade: "ALTA" } },
];

async function criarDatasetControlado() {
  const perfis = await db.Perfil.findAll();
  const marca = `VAL${Date.now().toString(36)}`;
  V.marca = marca;
  V.empresa = await db.Empresa.create({ razao_social: `Validação ${marca}`, nome_fantasia: `Validação ${marca}` });
  const empresa_id = V.empresa.id;
  V.usuarios = {};
  for (const perfil of perfis)
    V.usuarios[perfil.nome] = await db.Usuario.create({
      empresa_id,
      perfil_id: perfil.id,
      nome: `${perfil.nome} ${marca}`,
      email: `${perfil.nome.toLowerCase()}.${marca.toLowerCase()}@validacao.test`,
      senha: "nao-usada-o-token-e-assinado-no-teste",
    });
  await require("../../services/parametroService").garantirParametrosEmpresa(empresa_id);
  const categoria = await db.Categoria.create({ empresa_id, nome: `Categoria ${marca}` });
  V.fornecedor = await db.Fornecedor.create({ empresa_id, razao_social: `Fornecedor ${marca}`, documento: "11222333000181" });
  const cliente = await db.Cliente.create({ empresa_id, nome: `Cliente ${marca}` });
  const venda = await db.Saida.create({
    empresa_id, cliente_id: cliente.id, tipo: "VENDA", data_hora: apoio.diasAtras(40), status: "REGISTRADA",
  });

  V.produtos = {};
  for (const c of CENARIOS) {
    const produto = await db.Produto.create({
      empresa_id,
      categoria_id: categoria.id,
      nome: `${c.cod} ${c.nome} ${marca}`,
      sku: `${c.cod}-${marca}`,
      unidade: "un",
      preco_venda: 10,
      custo: 5,
      estoque_minimo: 20,
      estoque_seguranca: 10,
      estoque_maximo: c.maximo ?? null,
      dias_cobertura: 10,
      estoque_atual: c.cadastro ?? c.saldo,
    });
    V.produtos[c.cod] = produto;
    // Razão: inventário inicial há 100 dias e venda de 90 há 40 dias.
    await db.MovimentacaoEstoque.create({
      empresa_id, produto_id: produto.id, tipo: "INVENTARIO_INICIAL",
      quantidade: c.saldo + 90, saldo_apos: c.saldo + 90, data_hora: apoio.diasAtras(100),
    });
    const item = await db.ItemSaida.create({ saida_id: venda.id, produto_id: produto.id, quantidade: 90, preco_unitario: 10 });
    await db.MovimentacaoEstoque.create({
      empresa_id, produto_id: produto.id, tipo: "SAIDA_VENDA", quantidade: -90, saldo_apos: c.saldo,
      data_hora: apoio.diasAtras(40), item_saida_id: item.id,
    });
    if (c.fornecedor !== false)
      await db.ProdutoFornecedor.create({
        empresa_id, produto_id: produto.id, fornecedor_id: V.fornecedor.id, prazo_padrao_dias: 5,
        lote_minimo: c.lote ?? 1, multiplo_compra: c.multiplo ?? 1, custo: 5, principal: true,
      });
    if (c.transitoAtrasado) {
      const compra = await db.Compra.create({
        empresa_id, fornecedor_id: V.fornecedor.id, data_pedido: apoio.dataISO(apoio.diasAtras(20)),
        data_prevista: apoio.dataISO(apoio.diasAtras(5)), status: "PEDIDA",
      });
      await db.ItemCompra.create({ compra_id: compra.id, produto_id: produto.id, quantidade: c.transitoAtrasado, custo_unitario: 5 });
    }
  }
}

before(async () => {
  process.env.OPENROUTER_API_KEY = "chave-falsa-de-teste";
  ia = apoio.simularProvedorIA();
  db = await apoio.iniciar();
  await criarDatasetControlado();
  Object.assign(B, await apoio.criarEmpresa("B"));
});

after(async () => {
  ia.restaurar();
  await apoio.encerrar();
});

// ------------------------------------------------------------ reposição (9.2)

test("cenários de reposição batem com a memória de cálculo", async (t) => {
  const r = await chamar(V, "GET", "/estoque/sugestoes-compra", undefined, "Gestor");
  assert.equal(r.status, 200, r.texto);
  const linhas = [];
  for (const c of CENARIOS) {
    const id = V.produtos[c.cod].id;
    const item = r.json.itens.find((i) => i.produto.id === id);
    const bloqueado = r.json.bloqueados.find((b) => b.produto.id === id);
    if (c.esperado === null) assert.equal(item, undefined, `${c.cod} não deveria ser sugerido`);
    else if (c.esperado === "BLOQUEADO") {
      assert.equal(item, undefined, `${c.cod} não pode ter quantidade`);
      assert.ok(bloqueado, `${c.cod} deveria estar bloqueado`);
    } else {
      assert.ok(item, `${c.cod} deveria ser sugerido`);
      assert.equal(item.ponto_pedido, 20, c.cod);
      assert.equal(item.estoque_alvo, c.alvo ?? 25, c.cod);
      assert.equal(item.quantidade_sugerida, c.esperado.quantidade, c.cod);
      assert.equal(item.prioridade, c.esperado.prioridade, c.cod);
      if (c.esperado.aviso) assert.ok(item.avisos.some((a) => c.esperado.aviso.test(a)), `${c.cod}: ${item.avisos.join(" | ")}`);
      if (c.fornecedor === false) assert.equal(item.fornecedor, null);
    }
    const obtido = item ? `${item.quantidade_sugerida} un, ${item.prioridade}` : bloqueado ? "bloqueado" : "não sugere";
    linhas.push(`${c.cod} ${c.nome}: ${obtido}`);
  }
  t.diagnostic(`Reposição — ${linhas.join("; ")}`);
});

// ------------------------------------------------------------ fluxo completo

test("fluxo: recomendação, explicação, avaliação humana, decisão e compra", async () => {
  const reg = async (cod) => (await chamar(V, "POST", "/estoque/recomendacoes", { produto_id: V.produtos[cod].id }, "Gestor")).json.recomendacao;
  V.rec = { P1: await reg("P1"), P2: await reg("P2"), P5: await reg("P5") };

  // Explicação da IA (simulada) para P1 e fallback por regras para P2.
  ia.resposta = ia.conteudo({
    resumo: "Repor P1 até o estoque alvo.",
    quantidade_citada: 17,
    justificativa: ["Posição 8 abaixo do ponto de pedido 20; alvo 25."],
    pontos_de_revisao: [],
    limitacoes: [],
  });
  const explicacao = await chamar(V, "POST", `/estoque/recomendacoes/${V.rec.P1.id}/explicacao`, {}, "Gestor");
  assert.equal(explicacao.json.explicacao.fonte, "IA");
  ia.resposta = null;
  const fallback = await chamar(V, "POST", `/estoque/recomendacoes/${V.rec.P2.id}/explicacao`, {}, "Gestor");
  assert.equal(fallback.json.explicacao.fonte, "REGRAS");

  // Avaliação humana com os 5 critérios (1 a 5).
  const notas = { aderencia: 5, correcao: 4, clareza: 5, sem_invencao: 5, utilidade: 4, comentario: "Cita os números certos." };
  const url = (e) => `/estoque/recomendacoes/explicacoes/${e.json.explicacao.id}/avaliacao`;
  const primeira = await chamar(V, "POST", url(explicacao), notas, "Gestor");
  assert.equal(primeira.status, 201, primeira.texto);
  assert.equal((await chamar(V, "POST", url(explicacao), notas, "Gestor")).status, 409, "uma avaliação por avaliador");
  assert.equal((await chamar(V, "POST", url(explicacao), { ...notas, clareza: 6 }, "Administrador")).status, 400);
  assert.equal((await chamar(V, "POST", url(explicacao), notas, "Operador")).status, 403);
  assert.equal((await chamar(V, "POST", url(fallback), notas, "Gestor")).status, 409, "fallback não é avaliado");
  assert.equal((await chamar(B, "POST", url(explicacao), notas, "Gestor")).status, 404, "outra empresa");
  const detalhe = await chamar(V, "GET", `/estoque/recomendacoes/${V.rec.P1.id}`, undefined, "Gestor");
  assert.equal(detalhe.json.explicacao.avaliacoes, 1);
  assert.equal(detalhe.json.explicacao.nota_media, 4.6);

  // Decisões: aceitar P1, ajustar P2 de 5 para 10, rejeitar P5.
  const decidir = (cod, corpo) => chamar(V, "POST", `/estoque/recomendacoes/${V.rec[cod].id}/decisao`, corpo, "Gestor");
  assert.equal((await decidir("P1", { decisao: "ACEITAR" })).status, 201);
  assert.equal((await decidir("P2", { decisao: "AJUSTAR", quantidade: 10, motivo: "Campanha prevista" })).status, 201);
  assert.equal((await decidir("P5", { decisao: "REJEITAR", motivo: "Produto em revisão" })).status, 201);

  // Só P1 vira compra, recebida no mesmo dia (no prazo).
  const compra = await chamar(V, "POST", "/compras/da-sugestao", {
    itens: [{ produto_id: V.produtos.P1.id, fornecedor_id: V.fornecedor.id, quantidade: 17, recomendacao_id: V.rec.P1.id }],
  }, "Gestor");
  assert.equal(compra.status, 201, compra.texto);
  const recebida = await chamar(V, "POST", `/compras/${compra.json.compras[0].id}/receber`, {}, "Gestor");
  assert.equal(recebida.status, 200, recebida.texto);
});

// ------------------------------------------------------------ painel executivo (FEAT 15)

test("painel executivo confere com os dados gravados (SQL independente)", async (t) => {
  const r = await chamar(V, "GET", "/estoque/painel-executivo", undefined, "Gestor");
  assert.equal(r.status, 200, r.texto);
  const p = r.json;
  const sql = async (q) => Number(Object.values((await db.sequelize.query(q, { replacements: [V.empresa.id], plain: true })))[0]);

  // Situação atual × banco.
  assert.equal(p.situacao.produtos_ativos, await sql("SELECT COUNT(*) FROM produto WHERE empresa_id = ? AND ativo = 1"));
  assert.equal(p.situacao.sem_estoque, await sql("SELECT COUNT(*) FROM produto WHERE empresa_id = ? AND ativo = 1 AND estoque_atual <= 0"));
  assert.equal(
    p.situacao.divergentes,
    await sql(`SELECT COUNT(*) FROM produto p LEFT JOIN (SELECT produto_id, SUM(quantidade) s FROM movimentacao_estoque GROUP BY produto_id) m
               ON m.produto_id = p.id WHERE p.empresa_id = ? AND p.ativo = 1 AND p.estoque_atual <> COALESCE(m.s, 0)`),
  );
  assert.equal(p.situacao.divergentes, 1);
  assert.equal(p.situacao.transito_atrasado, 1);
  assert.equal(p.situacao.compras_atrasadas, 1);

  // Fluxo de reposição × banco.
  assert.equal(p.reposicao.recomendacoes, await sql("SELECT COUNT(*) FROM recomendacao_reposicao WHERE empresa_id = ?"));
  assert.deepEqual(
    [p.reposicao.decididas, p.reposicao.aceitas, p.reposicao.ajustadas, p.reposicao.rejeitadas, p.reposicao.viraram_compra],
    [3, 1, 1, 1, 1],
  );
  assert.equal(p.reposicao.variacao_media_ajuste, 1, "(10 − 5) ÷ 5");
  assert.equal(p.compras.recebidas, 1);
  assert.equal(p.compras.recebidas_no_prazo, 1);
  assert.equal(p.compras.criadas, 2, "compra atrasada de P7 (há 20 dias) + a gerada para P1");
  assert.equal(p.movimentacao.lancamentos, 1, "só a entrada do recebimento cai no período");

  const ind = Object.fromEntries(p.indicadores.map((i) => [i.chave, i]));
  assert.deepEqual([ind.taxa_decisao.numerador, ind.taxa_decisao.denominador, ind.taxa_decisao.valor], [3, 3, 1]);
  assert.deepEqual([ind.conversao_compra.numerador, ind.conversao_compra.denominador, ind.conversao_compra.valor], [1, 2, 0.5]);
  assert.deepEqual([ind.fallback_ia.numerador, ind.fallback_ia.denominador], [1, 2]);
  assert.equal(ind.acuracia_saldo.valor, Math.round((8 / 9) * 10000) / 10000);
  assert.equal(ind.nota_ia.valor, 4.6);
  assert.equal(p.ia.medias.correcao, 4);
  assert.ok(p.indicadores.every((i) => i.formula && i.link?.startsWith("/app/")), "toda métrica tem fórmula e drill-down");

  t.diagnostic(
    `Painel — ${p.indicadores.map((i) => `${i.titulo}: ${i.numerador ?? "—"}/${i.denominador} = ${i.valor ?? "—"}`).join("; ")}`,
  );
});

test("painel: perfis, período e isolamento", async () => {
  assert.equal((await chamar(V, "GET", "/estoque/painel-executivo", undefined, "Operador")).status, 403);
  assert.equal((await chamar(V, "GET", "/estoque/painel-executivo?inicio=2026-01-10&fim=2026-01-01")).status, 400);
  assert.equal((await chamar(V, "GET", "/estoque/painel-executivo?inicio=2024-01-01&fim=2026-01-01")).status, 400);
  const antigo = await chamar(V, "GET", "/estoque/painel-executivo?inicio=2020-01-01&fim=2020-01-31");
  assert.equal(antigo.status, 200);
  assert.equal(antigo.json.reposicao.recomendacoes, 0);
  assert.equal(antigo.json.indicadores.find((i) => i.chave === "taxa_decisao").valor, null, "denominador zero não vira 0%");

  const deB = await chamar(B, "GET", "/estoque/painel-executivo");
  assert.equal(deB.status, 200);
  assert.equal(deB.json.reposicao.recomendacoes, 0);
  assert.doesNotMatch(deB.texto, new RegExp(V.marca));
});
