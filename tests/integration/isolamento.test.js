"use strict";

/**
 * Testes de isolamento entre empresas (multi-tenant).
 *
 * Roda contra um MySQL de verdade, num banco só de teste (`<DB_NAME>_test` ou
 * DB_NAME_TEST), que é APAGADO e recriado pelas migrations a cada execução.
 * Duas empresas (A e B) recebem os mesmos tipos de cadastro e movimento; os
 * testes autenticam como usuários de A e tentam ler, alterar ou referenciar os
 * dados de B. Todo nome de B leva uma marca única, procurada em cada resposta.
 *
 *   npm run test:isolamento
 */

const apoio = require("./apoio");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");

const { chamar, retrato, diasAtras, dataISO } = apoio;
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


// ------------------------------------------------------------ leitura

const CONSULTAS = [
  ["/categorias", true],
  ["/clientes", true],
  ["/fornecedores", true],
  ["/produtos", true],
  ["/usuarios", true],
  ["/empresa", true],
  ["/parametros", false],
  ["/compras", true],
  ["/estoque/resumo", false],
  ["/estoque/posicao", true],
  ["/estoque/movimentacoes", true],
  ["/estoque/sugestoes-compra", true],
  ["/vendas", true],
  ["/vendas/indicadores", false],
  ["/alertas", true],
  [`/ia/comercial/contexto?inicio=${dataISO(diasAtras(30))}&fim=${dataISO(new Date())}`, true],
  ["/ia/estoque/contexto", true],
];

test("consultas da empresa A não trazem nenhum dado da empresa B", async (t) => {
  for (const [url, deveTrazerA] of CONSULTAS)
    await t.test(url, async () => {
      const r = await chamar(A, "GET", url);
      assert.equal(r.status, 200, r.texto);
      assert.ok(!r.texto.includes(B.marca), `${url} vazou dado da empresa B`);
      // Garante que o teste não passa por resposta vazia.
      if (deveTrazerA) assert.ok(r.texto.includes(A.marca), `${url} não trouxe os dados da própria empresa`);
    });
});

test("consultas da empresa B também não trazem dados da empresa A", async () => {
  for (const [url] of CONSULTAS) {
    const r = await chamar(B, "GET", url);
    assert.equal(r.status, 200, `${url}: ${r.texto}`);
    assert.ok(!r.texto.includes(A.marca), `${url} vazou dado da empresa A`);
  }
});

test("filtros com id de outra empresa não trazem nada", async () => {
  const r = await chamar(A, "GET", `/estoque/movimentacoes?produto_id=${B.produto.id}`);
  assert.equal(r.status, 200, r.texto);
  assert.ok(!r.texto.includes(B.marca));
  const lista = Array.isArray(r.json) ? r.json : r.json.itens ?? r.json.dados ?? r.json.movimentacoes;
  assert.ok(Array.isArray(lista), `formato inesperado: ${r.texto.slice(0, 200)}`);
  assert.equal(lista.length, 0);
});

test("buscar por id um registro de outra empresa responde 404", async () => {
  const urls = [
    `/categorias/${B.categoria.id}`,
    `/clientes/${B.cliente.id}`,
    `/fornecedores/${B.fornecedor.id}`,
    `/produtos/${B.produto.id}`,
    `/produtos/${B.produto.id}/fornecedores`,
    `/usuarios/${B.usuarios.Operador.id}`,
  ];
  for (const url of urls) {
    const r = await chamar(A, "GET", url);
    assert.equal(r.status, 404, `${url}: ${r.status} ${r.texto}`);
    assert.ok(!r.texto.includes(B.marca));
  }
});

// ------------------------------------------------------------ escrita

test("alterar, excluir ou movimentar registros de outra empresa responde 404 e não muda nada", async () => {
  const tentativas = [
    ["PUT", `/categorias/${B.categoria.id}`, { nome: "Invadida" }],
    ["DELETE", `/categorias/${B.categoria.id}`],
    ["PUT", `/clientes/${B.cliente.id}`, { nome: "Invadido" }],
    ["DELETE", `/clientes/${B.cliente.id}`],
    ["PUT", `/fornecedores/${B.fornecedor.id}`, { razao_social: "Invadido" }],
    ["DELETE", `/fornecedores/${B.fornecedor.id}`],
    ["PUT", `/produtos/${B.produto.id}`, { nome: "Invadido", preco_venda: "1.00" }],
    ["DELETE", `/produtos/${B.produto.id}`],
    ["POST", `/produtos/${B.produto.id}/fornecedores`, { fornecedor_id: A.fornecedor.id, prazo_padrao_dias: 1, custo: "1.00" }],
    ["PUT", `/produtos/${B.produto.id}/fornecedores/${B.vinculo.id}`, { fornecedor_id: B.fornecedor.id, prazo_padrao_dias: 1, custo: "1.00" }],
    ["PUT", `/produtos/${A.produto.id}/fornecedores/${B.vinculo.id}`, { fornecedor_id: A.fornecedor.id, prazo_padrao_dias: 1, custo: "1.00" }],
    ["DELETE", `/produtos/${A.produto.id}/fornecedores/${B.vinculo.id}`],
    ["PUT", `/usuarios/${B.usuarios.Operador.id}`, { nome: "Invadido" }],
    ["PUT", `/usuarios/${B.usuarios.Operador.id}/status`, { ativo: false }],
    ["POST", `/compras/${B.compra.id}/receber`, {}],
    ["POST", `/compras/${B.compra.id}/cancelar`, { motivo: "invasão" }],
  ];
  for (const [metodo, url, body] of tentativas) {
    const r = await chamar(A, metodo, url, body);
    assert.equal(r.status, 404, `${metodo} ${url}: ${r.status} ${r.texto}`);
  }
  assert.equal(await retrato(B), B.retratoInicial, "algum dado da empresa B foi alterado");
});

test("cadastros de A não aceitam referências a registros de B", async () => {
  const tentativas = [
    ["POST", "/produtos", { categoria_id: B.categoria.id, nome: "Ref cruzada", sku: "REF-CRUZADA", preco_venda: "10.00", custo: "5.00" }],
    ["PUT", `/produtos/${A.produto.id}`, { categoria_id: B.categoria.id }],
    ["POST", `/produtos/${A.produto.id}/fornecedores`, { fornecedor_id: B.fornecedor.id, prazo_padrao_dias: 3, custo: "4.00" }],
    ["POST", "/compras/da-sugestao", { itens: [{ produto_id: B.produto.id, fornecedor_id: B.fornecedor.id, quantidade: 5 }] }],
    ["POST", "/compras/da-sugestao", { itens: [{ produto_id: A.produto.id, fornecedor_id: B.fornecedor.id, quantidade: 5 }] }],
  ];
  for (const [metodo, url, body] of tentativas) {
    const r = await chamar(A, metodo, url, body);
    assert.ok(r.status >= 400 && r.status < 500, `${metodo} ${url} deveria falhar: ${r.status} ${r.texto}`);
    assert.ok(!r.texto.includes(B.marca), `${metodo} ${url} expôs dado de B`);
  }
  assert.equal(await db.Produto.count({ where: { sku: "REF-CRUZADA" } }), 0);
  assert.equal((await db.Produto.findByPk(A.produto.id)).categoria_id, A.categoria.id);
  assert.equal(await db.Compra.count({ where: { empresa_id: A.empresa.id } }), 1);
  assert.equal(await retrato(B), B.retratoInicial);
});

test("empresa_id enviado no corpo é ignorado: o registro fica na empresa do usuário", async () => {
  const categoria = await chamar(A, "POST", "/categorias", { nome: "Massa categoria", empresa_id: B.empresa.id });
  assert.equal(categoria.status, 201, categoria.texto);
  assert.equal((await db.Categoria.findByPk(categoria.json.categoria.id)).empresa_id, A.empresa.id);

  const usuario = await chamar(A, "POST", "/usuarios", {
    nome: "Massa usuário",
    email: `massa.${A.marca.toLowerCase()}@isolamento.test`,
    senha: "Senha@12345",
    perfil_id: A.usuarios.Operador.perfil_id,
    empresa_id: B.empresa.id,
  });
  assert.equal(usuario.status, 201, usuario.texto);
  assert.equal((await db.Usuario.findByPk(usuario.json.id)).empresa_id, A.empresa.id);

  const produto = await chamar(A, "PUT", `/produtos/${A.produtoComum.id}`, { empresa_id: B.empresa.id, nome: `Comum ${A.marca} editado` });
  assert.equal(produto.status, 200, produto.texto);
  assert.equal((await db.Produto.findByPk(A.produtoComum.id)).empresa_id, A.empresa.id);

  assert.equal(await retrato(B), B.retratoInicial);
});

test("importação por planilha só enxerga SKUs e categorias da própria empresa", async () => {
  const r = await chamar(A, "POST", "/produtos/importar", {
    confirmar: false,
    linhas: [
      // SKU e categoria que só existem em B: para A é produto novo e categoria nova.
      { linha: 2, sku: B.produto.sku, nome: "Novo em A", categoria: B.categoria.nome, preco_venda: "10,00", custo: "5,00" },
      // SKU que existe nas duas: atualiza o de A.
      { linha: 3, sku: "SKU-COMUM", preco_venda: "9,00" },
    ],
  });
  assert.equal(r.status, 200, r.texto);
  const [novo, comum] = r.json.linhas;
  assert.equal(novo.acao, "CRIAR", JSON.stringify(novo));
  assert.deepEqual(r.json.resumo.categorias_novas, [B.categoria.nome]);
  assert.equal(comum.acao, "ATUALIZAR", JSON.stringify(comum));
  assert.equal(comum.nome, `Comum ${A.marca} editado`);
});

test("o mesmo SKU pode existir em empresas diferentes", async () => {
  const comuns = await db.Produto.findAll({ where: { sku: "SKU-COMUM" } });
  assert.deepEqual(comuns.map((p) => p.empresa_id).sort(), [A.empresa.id, B.empresa.id].sort());
});

test("usuário de empresa inativa perde o acesso", async () => {
  await B.empresa.update({ ativo: false });
  try {
    const r = await chamar(B, "GET", "/produtos");
    assert.equal(r.status, 403, r.texto);
  } finally {
    await B.empresa.update({ ativo: true });
  }
});
