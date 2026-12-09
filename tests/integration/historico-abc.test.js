"use strict";

/**
 * Histórico diário (FEAT 07), curva ABC e homologação dos indicadores do
 * resumo de estoque (FEAT 08), com um dataset controlado e memória de cálculo.
 *
 * Empresa H, dias contados a partir de hoje (D0), todos ativos:
 *   P1 preço 10, custo 4: inventário 100 (D-10); venda 30 (D-5); ajuste +5 (D-3); venda 20 (D-2) → saldo 55
 *   P2 preço 5,  custo 2, mínimo 40: inventário 50 (D-10); venda 20 (D-4);
 *        venda 10 (D-3) estornada no mesmo dia → saldo 30 (abaixo do mínimo)
 *   P3 preço 2,  custo 1: inventário 10 (D-10); venda 10 (D-1) → saldo 0 (sem estoque)
 *   P4 preço 9,  custo 3: inventário 5 (D-10); sem vendas → saldo 5
 *
 * Curva ABC (vendas registradas; a estornada não entra):
 *   RECEITA:    P1 500, P2 100, P3 20, P4 0 → total 620
 *               acumulado antes: P1 0% (A), P2 80,65% (B), P3 96,77% (C), P4 sem venda (C)
 *   QUANTIDADE: P1 50, P2 20, P3 10 → total 80: P1 A, P2 antes 62,5% (A), P3 antes 87,5% (B), P4 C
 *   CUSTO:      P1 200, P2 40, P3 10 → total 250: P1 A, P2 antes 80% (não < 80 → B), P3 antes 96% (C)
 *
 * Histórico (11 dias × 4 produtos = 44 linhas): saldo médio de P1 =
 *   (5×100 + 2×70 + 75 + 3×55) ÷ 11 = 80; giro = 50 ÷ 80 = 0,63.
 */

const apoio = require("./apoio");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");

const { chamar, diasAtras } = apoio;
let db;
const H = {};
let B;

const dia = (n) => apoio.dataISO(diasAtras(n));

async function criarEmpresaH() {
  const perfis = await db.Perfil.findAll();
  const marca = `HIS${Date.now().toString(36)}`;
  H.empresa = await db.Empresa.create({ razao_social: `Histórico ${marca}`, nome_fantasia: `Histórico ${marca}` });
  const empresa_id = H.empresa.id;
  H.usuarios = {};
  for (const perfil of perfis)
    H.usuarios[perfil.nome] = await db.Usuario.create({
      empresa_id,
      perfil_id: perfil.id,
      nome: `${perfil.nome} ${marca}`,
      email: `${perfil.nome.toLowerCase()}.${marca.toLowerCase()}@historico.test`,
      senha: "nao-usada-o-token-e-assinado-no-teste",
    });
  await require("../../services/parametroService").garantirParametrosEmpresa(empresa_id);
  const categoria = await db.Categoria.create({ empresa_id, nome: `Categoria ${marca}` });

  const produto = (cod, preco, custo, extra = {}) =>
    db.Produto.create({
      empresa_id, categoria_id: categoria.id, nome: `${cod} ${marca}`, sku: `${cod}-${marca}`,
      unidade: "un", preco_venda: preco, custo, estoque_atual: 0, ...extra,
    });
  H.P1 = await produto("P1", 10, 4);
  H.P2 = await produto("P2", 5, 2, { estoque_minimo: 40 });
  H.P3 = await produto("P3", 2, 1);
  H.P4 = await produto("P4", 9, 3);

  const saldos = new Map();
  const lancar = async (p, tipo, quantidade, data, extra = {}) => {
    const saldo = (saldos.get(p.id) || 0) + quantidade;
    saldos.set(p.id, saldo);
    await db.MovimentacaoEstoque.create({
      empresa_id, produto_id: p.id, tipo, quantidade, saldo_apos: saldo, data_hora: data, ...extra,
    });
  };
  // Lançamentos ao meio-dia UTC de cada dia, para não depender da hora do teste.
  const meioDia = (n) => new Date(`${dia(n)}T12:00:00Z`);
  for (const [p, q] of [[H.P1, 100], [H.P2, 50], [H.P3, 10], [H.P4, 5]]) await lancar(p, "INVENTARIO_INICIAL", q, meioDia(10));
  const venderEm = async (p, qtd, preco, n, estornar) => {
    const data = meioDia(n);
    const venda = await db.Saida.create({
      empresa_id, tipo: "VENDA", data_hora: data, status: estornar ? "CANCELADA" : "REGISTRADA",
      cancelada_em: estornar ? data : null,
    });
    const item = await db.ItemSaida.create({ saida_id: venda.id, produto_id: p.id, quantidade: qtd, preco_unitario: preco });
    await lancar(p, "SAIDA_VENDA", -qtd, data, { item_saida_id: item.id });
    if (estornar) await lancar(p, "ESTORNO_VENDA", qtd, new Date(data.getTime() + 60000), { item_saida_id: item.id });
  };
  await venderEm(H.P1, 30, 10, 5);
  await lancar(H.P1, "AJUSTE", 5, meioDia(3), { motivo: "Bonificação recebida" });
  await venderEm(H.P1, 20, 10, 2);
  await venderEm(H.P2, 20, 5, 4);
  await venderEm(H.P2, 10, 5, 3, true);
  await venderEm(H.P3, 10, 2, 1);
  for (const p of [H.P1, H.P2, H.P3, H.P4]) await p.update({ estoque_atual: saldos.get(p.id) });
}

before(async () => {
  db = await apoio.iniciar();
  await criarEmpresaH();
  B = await apoio.criarEmpresa("B");
});

after(() => apoio.encerrar());

const linhasDe = (produto) =>
  db.EstoqueDiario.findAll({ where: { produto_id: produto.id }, order: [["data", "ASC"]], raw: true });

// ---------------------------------------------------------------- FEAT 07

test("histórico: antes de processar, status indica que falta processar", async () => {
  const s = await chamar(H, "GET", "/estoque/historico/status", undefined, "Gestor");
  assert.equal(s.status, 200, s.texto);
  assert.equal(s.json.processado, false);
  assert.equal(s.json.defasado, true);
  assert.equal((await chamar(H, "GET", "/estoque/historico/status", undefined, "Operador")).status, 403);
  assert.equal((await chamar(H, "POST", "/estoque/historico/reprocessar", {}, "Operador")).status, 403);
});

test("histórico: reprocessar materializa um dia por produto e fecha com o razão", async (t) => {
  const r = await chamar(H, "POST", "/estoque/historico/reprocessar", {}, "Gestor");
  assert.equal(r.status, 200, r.texto);
  assert.equal(r.json.inicio, dia(10));
  assert.equal(r.json.fim, dia(0));
  assert.equal(r.json.dias, 11);
  assert.equal(r.json.produtos, 4);
  assert.equal(r.json.linhas, 44);

  const p1 = await linhasDe(H.P1);
  const porDia = new Map(p1.map((l) => [l.data, l]));
  assert.deepEqual(
    [dia(10), dia(5), dia(3), dia(2)].map((d) => {
      const l = porDia.get(d);
      return [l.inventario, l.vendas, l.ajustes, l.saldo_final];
    }),
    [[100, 0, 0, 100], [0, 30, 0, 70], [0, 0, 5, 75], [0, 20, 0, 55]],
  );
  const p2d3 = (await linhasDe(H.P2)).find((l) => l.data === dia(3));
  assert.deepEqual([p2d3.vendas, p2d3.estornos, p2d3.saldo_final], [10, 10, 30], "venda e estorno no mesmo dia");

  // O último dia de cada produto confere com o razão e com o saldo do cadastro.
  for (const p of [H.P1, H.P2, H.P3, H.P4]) {
    const ultimo = (await linhasDe(p)).at(-1);
    const razao = Number(await db.MovimentacaoEstoque.sum("quantidade", { where: { produto_id: p.id } }));
    const cadastro = Number((await db.Produto.findByPk(p.id)).estoque_atual);
    assert.equal(ultimo.saldo_final, razao, `${p.nome}: histórico × razão`);
    assert.equal(ultimo.saldo_final, cadastro, `${p.nome}: histórico × cadastro`);
  }
  assert.ok(await db.Auditoria.findOne({ where: { empresa_id: H.empresa.id, acao: "ESTOQUE.HISTORICO_REPROCESSAR" } }));
  const s = await chamar(H, "GET", "/estoque/historico/status", undefined, "Gestor");
  assert.equal(s.json.processado, true);
  assert.equal(s.json.defasado, false);
  t.diagnostic(`histórico: ${r.json.linhas} linhas de ${r.json.inicio} a ${r.json.fim}; último dia confere com razão e cadastro`);
});

test("histórico: reprocessar é idempotente e pode refazer só um trecho", async () => {
  const semData = (ls) => ls.map(({ id: _id, processado_em: _p, ...resto }) => resto);
  const antes = semData(await db.EstoqueDiario.findAll({ where: { empresa_id: H.empresa.id }, order: [["produto_id", "ASC"], ["data", "ASC"]], raw: true }));
  const parcial = await chamar(H, "POST", "/estoque/historico/reprocessar", { inicio: dia(3) }, "Gestor");
  assert.equal(parcial.status, 200, parcial.texto);
  assert.equal(parcial.json.linhas, 16, "4 dias × 4 produtos");
  assert.equal(parcial.json.linhas_substituidas, 16);
  const depois = semData(await db.EstoqueDiario.findAll({ where: { empresa_id: H.empresa.id }, order: [["produto_id", "ASC"], ["data", "ASC"]], raw: true }));
  assert.deepEqual(depois, antes);

  assert.equal((await chamar(H, "POST", "/estoque/historico/reprocessar", { fim: "2999-01-01" }, "Gestor")).status, 400);
  assert.equal((await chamar(H, "POST", "/estoque/historico/reprocessar", { inicio: "ontem" }, "Gestor")).status, 400);
});

test("histórico: série do produto com dias sem estoque, saldo médio e giro", async (t) => {
  const r = await chamar(H, "GET", `/estoque/historico?produto_id=${H.P1.id}`, undefined, "Gestor");
  assert.equal(r.status, 200, r.texto);
  assert.equal(r.json.serie.length, 11);
  assert.deepEqual(
    { ...r.json.resumo },
    { dias: 11, dias_sem_estoque: 0, saldo_medio: 80, vendas_liquidas: 50, compras: 0, ajustes: 5, giro: 0.63 },
  );
  const p3 = await chamar(H, "GET", `/estoque/historico?produto_id=${H.P3.id}`, undefined, "Gestor");
  assert.equal(p3.json.resumo.dias_sem_estoque, 2, "D-1 e hoje");
  assert.equal((await chamar(H, "GET", `/estoque/historico?produto_id=${B.produto.id}`, undefined, "Gestor")).status, 404);
  t.diagnostic(`P1: saldo médio ${r.json.resumo.saldo_medio}, giro ${r.json.resumo.giro}; P3: ${p3.json.resumo.dias_sem_estoque} dias sem estoque`);
});

test("histórico: totais da empresa por dia", async () => {
  const r = await chamar(H, "GET", "/estoque/historico", undefined, "Administrador");
  const hoje = r.json.serie.at(-1);
  assert.equal(hoje.data, dia(0));
  // 55×4 + 30×2 + 0×1 + 5×3
  assert.equal(hoje.valor_estoque, 295);
  assert.equal(hoje.produtos_sem_estoque, 1);
  const d5 = r.json.serie.find((d) => d.data === dia(5));
  assert.equal(d5.vendas, 30);
});

test("histórico: lançamento novo deixa o status defasado; B não foi tocada", async () => {
  const aj = await chamar(H, "POST", "/estoque/ajustes", {
    produto_id: H.P4.id, operacao: "ENTRADA", quantidade: 1, motivo: "BONIFICACAO", chave_idempotencia: `hist-${Date.now()}`,
  }, "Gestor");
  assert.equal(aj.status, 201, aj.texto);
  const s = await chamar(H, "GET", "/estoque/historico/status", undefined, "Gestor");
  assert.equal(s.json.defasado, true);
  assert.equal(await db.EstoqueDiario.count({ where: { empresa_id: B.empresa.id } }), 0);
  // Desfaz para não mexer nas contas abaixo.
  await chamar(H, "POST", "/estoque/ajustes", {
    produto_id: H.P4.id, operacao: "SAIDA", quantidade: 1, motivo: "CORRECAO", chave_idempotencia: `hist-${Date.now()}-2`,
  }, "Gestor");
});

// ---------------------------------------------------------------- FEAT 08

const classesDe = (r) => Object.fromEntries(r.json.itens.map((i) => [i.produto.nome.split(" ")[0], i.classe]));

test("curva ABC por receita bate com a memória de cálculo", async (t) => {
  const r = await chamar(H, "GET", "/estoque/abc", undefined, "Gestor");
  assert.equal(r.status, 200, r.texto);
  assert.equal(r.json.criterio, "RECEITA");
  assert.equal(r.json.total, 620);
  assert.deepEqual(classesDe(r), { P1: "A", P2: "B", P3: "C", P4: "C" });
  assert.deepEqual(r.json.itens.map((i) => i.valor), [500, 100, 20, 0]);
  assert.deepEqual(r.json.itens.map((i) => i.acumulado), [80.65, 96.77, 100, 100]);
  assert.equal(r.json.itens.find((i) => i.produto.id === H.P4.id).sem_venda, true);
  assert.deepEqual(
    { A: r.json.classes.A.pct_valor, B: r.json.classes.B.pct_valor, C: r.json.classes.C.pct_valor },
    { A: 80.65, B: 16.13, C: 3.23 },
  );
  assert.equal(r.json.classes.C.sem_estoque, 1, "P3 está sem estoque");
  assert.equal((await chamar(H, "GET", "/estoque/abc", undefined, "Operador")).status, 403);
  t.diagnostic(`ABC receita: ${JSON.stringify(classesDe(r))}, total R$ ${r.json.total}`);
});

test("curva ABC por quantidade e por custo", async () => {
  const q = await chamar(H, "GET", "/estoque/abc?criterio=quantidade", undefined, "Gestor");
  assert.equal(q.json.total, 80);
  assert.deepEqual(classesDe(q), { P1: "A", P2: "A", P3: "B", P4: "C" });
  const c = await chamar(H, "GET", "/estoque/abc?criterio=CUSTO", undefined, "Gestor");
  assert.equal(c.json.total, 250);
  assert.deepEqual(classesDe(c), { P1: "A", P2: "B", P3: "C", P4: "C" });
  assert.equal((await chamar(H, "GET", "/estoque/abc?criterio=MARGEM", undefined, "Gestor")).status, 400);
});

test("curva ABC respeita a janela e os limites dos parâmetros", async () => {
  // De D-2 a hoje: P1 vendeu 20 (D-2) e P3 10 (D-1) → receita 200 e 20.
  // P3: acumulado antes = 200 ÷ 220 = 90,9% < 95% → B; P2 e P4 sem venda → C.
  const janela = await chamar(H, "GET", `/estoque/abc?inicio=${dia(2)}&fim=${dia(0)}`, undefined, "Gestor");
  assert.equal(janela.json.total, 220);
  assert.deepEqual(classesDe(janela), { P1: "A", P2: "C", P3: "B", P4: "C" });

  const recusa = await chamar(H, "PUT", "/parametros", {
    parametros: [{ chave: "ANALYTICS.ABC_LIMITE_A", valor: 96 }],
  }, "Administrador");
  assert.equal(recusa.status, 400, "A precisa ser menor que B (95)");
  const ok = await chamar(H, "PUT", "/parametros", {
    parametros: [{ chave: "ANALYTICS.ABC_LIMITE_A", valor: 85 }],
  }, "Administrador");
  assert.equal(ok.status, 200, ok.texto);
  const r = await chamar(H, "GET", "/estoque/abc", undefined, "Gestor");
  assert.deepEqual(r.json.limites, { A: 85, B: 95 });
  // P2: acumulado antes 80,65% < 85% → A; P3: 96,77% ≥ 95% → continua C.
  assert.deepEqual(classesDe(r), { P1: "A", P2: "A", P3: "C", P4: "C" });
});

test("homologação: resumo de estoque confere com SQL independente", async (t) => {
  const r = await chamar(H, "GET", "/estoque/resumo", undefined, "Operador");
  assert.equal(r.status, 200, r.texto);
  const q = async (sql) => (await db.sequelize.query(sql, { replacements: [H.empresa.id], type: db.Sequelize.QueryTypes.SELECT }))[0];
  const valor = await q("SELECT SUM(GREATEST(estoque_atual, 0) * custo) AS v FROM produto WHERE empresa_id = ? AND ativo = 1");
  const sem = await q("SELECT COUNT(*) AS n FROM produto WHERE empresa_id = ? AND ativo = 1 AND estoque_atual <= 0");
  const inicioMes = `${new Date().toISOString().slice(0, 7)}-01 00:00:00`;
  const [vendasMes] = await db.sequelize.query(
    "SELECT COUNT(*) AS n FROM saida WHERE empresa_id = ? AND status = 'REGISTRADA' AND data_hora >= ?",
    { replacements: [H.empresa.id, inicioMes], type: db.Sequelize.QueryTypes.SELECT },
  );
  assert.equal(r.json.valor_estoque_custo, Number(valor.v));
  assert.equal(r.json.valor_estoque_custo, 295);
  assert.equal(r.json.sem_estoque, Number(sem.n));
  assert.equal(r.json.abaixo_minimo, 1, "P2: saldo 30 < mínimo 40");
  assert.equal(r.json.produtos_ativos, 4);
  assert.equal(r.json.mes.vendas, Number(vendasMes.n));
  t.diagnostic(`resumo: valor R$ ${r.json.valor_estoque_custo}, sem estoque ${r.json.sem_estoque}, abaixo do mínimo ${r.json.abaixo_minimo}, vendas no mês ${r.json.mes.vendas}`);
});
