"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  calcularItem,
  previsaoPedido,
  ajustarAoFornecedor,
} = require("../../services/sugestaoCompraService");
const { validarEntrada } = require("../../services/compraService");

const regra = (valor, origem = "PRODUTO") => ({ valor, origem });

function produto(extra = {}) {
  return {
    id: 1,
    nome: "Água 500ml",
    sku: "AGU-500",
    unidade: "un",
    categoria: { id: 1, nome: "Águas" },
    saldo: 10,
    em_transito: 0,
    regras_estoque: {
      minimo: regra(20),
      maximo: regra(null, null),
      seguranca: regra(10),
      cobertura: regra(15, "EMPRESA"),
    },
    ...extra,
  };
}

const fornecedor = (extra = {}) => ({
  id: 7,
  razao_social: "Distribuidora X",
  prazo_dias: 5,
  lote_minimo: 12,
  multiplo_compra: 12,
  custo: 2.5,
  ...extra,
});

const consumo = (diario) => ({ vendido: diario * 90, dias: 90, diario });

test("sugestão: calcula ponto de pedido, alvo e arredonda pelo fornecedor", () => {
  // ponto = máx(20, 10 + 2×5) = 20; alvo = máx(20, 10 + 2×(5+15)) = 50
  // necessidade = 50 − 10 = 40 → múltiplo de 12 → 48
  const item = calcularItem(produto(), consumo(2), fornecedor());
  assert.equal(item.ponto_pedido, 20);
  assert.equal(item.estoque_alvo, 50);
  assert.equal(item.necessidade, 40);
  assert.equal(item.quantidade_sugerida, 48);
  assert.equal(item.custo_estimado, 120);
  assert.equal(item.dias_restantes, 5);
  assert.ok(item.motivos.length >= 3);
});

test("sugestão: compras em trânsito entram na posição e evitam pedido duplicado", () => {
  assert.equal(calcularItem(produto({ em_transito: 40 }), consumo(2), fornecedor()), null);
});

test("sugestão: sem necessidade não gera item", () => {
  assert.equal(calcularItem(produto({ saldo: 100 }), consumo(2), fornecedor()), null);
});

test("sugestão: respeita o estoque máximo ajustando para um múltiplo que caiba", () => {
  const p = produto({
    regras_estoque: { ...produto().regras_estoque, maximo: regra(40) },
  });
  // alvo limitado a 40 → necessidade 30 → 36 passaria do máximo (46) → 24 cabe
  const item = calcularItem(p, consumo(2), fornecedor());
  assert.equal(item.estoque_alvo, 40);
  assert.equal(item.quantidade_sugerida, 24);
  assert.deepEqual(item.avisos, []);
});

test("sugestão: avisa quando o lote mínimo obriga a passar do máximo", () => {
  const p = produto({ regras_estoque: { ...produto().regras_estoque, maximo: regra(25) } });
  const item = calcularItem(p, consumo(2), fornecedor({ lote_minimo: 24, multiplo_compra: 24 }));
  assert.equal(item.quantidade_sugerida, 24);
  assert.match(item.avisos.join(" "), /máximo/);
});

test("sugestão: sem fornecedor sugere a necessidade e avisa", () => {
  const item = calcularItem(produto(), consumo(2), null);
  assert.equal(item.fornecedor, null);
  assert.equal(item.custo_estimado, null);
  // sem prazo: alvo = 10 + 2×15 = 40 → necessidade 30
  assert.equal(item.quantidade_sugerida, 30);
  assert.match(item.avisos.join(" "), /fornecedor/);
});

test("sugestão: prioridade alta sem estoque ou quando o saldo acaba antes da entrega", () => {
  assert.equal(calcularItem(produto({ saldo: 0 }), consumo(2), fornecedor()).prioridade, "ALTA");
  // 10 un ÷ 4/dia = 2 dias < prazo de 5
  assert.equal(calcularItem(produto(), consumo(4), fornecedor()).prioridade, "ALTA");
  // sem consumo, abaixo do mínimo: média
  assert.equal(calcularItem(produto(), consumo(0), fornecedor()).prioridade, "MEDIA");
});

test("sugestão: previsão de pedido em dias para quem ainda não precisa comprar", () => {
  // posição 40, ponto 20, consumo 2/dia → 10 dias
  assert.equal(previsaoPedido(produto({ saldo: 40 }), consumo(2), fornecedor()).dias, 10);
  assert.equal(previsaoPedido(produto({ saldo: 40 }), consumo(0), fornecedor()), null);
});

test("sugestão: ajuste ao fornecedor usa lote mínimo e múltiplo", () => {
  assert.equal(ajustarAoFornecedor(5, 12, 12), 12);
  assert.equal(ajustarAoFornecedor(13, 12, 12), 24);
  assert.equal(ajustarAoFornecedor(7, 1, 1), 7);
});

test("compra da sugestão: valida itens antes de abrir transação", () => {
  assert.throws(() => validarEntrada({ itens: [] }), /ao menos um item/);
  assert.throws(
    () => validarEntrada({ itens: [{ produto_id: 1, fornecedor_id: 2, quantidade: 0 }] }),
    /quantidade/,
  );
  assert.throws(
    () =>
      validarEntrada({
        itens: [
          { produto_id: 1, fornecedor_id: 2, quantidade: 6 },
          { produto_id: 1, fornecedor_id: 3, quantidade: 6 },
        ],
      }),
    /mais de uma vez/,
  );
  const ok = validarEntrada({ itens: [{ produto_id: 1, fornecedor_id: 2, quantidade: 6 }] });
  assert.equal(ok.itens[0].quantidade, 6);
});

test("alertas: lista no máximo três nomes", () => {
  const { listaNomes } = require("../../services/alertaService");
  assert.equal(listaNomes(["A", "B"]), "A, B");
  assert.equal(listaNomes(["A", "B", "C", "D", "E"]), "A, B, C e mais 2");
});

test("compras: recebimento valida data antes de abrir transação", async () => {
  const { receber, listar } = require("../../services/compraService");
  await assert.rejects(() => receber(10, 1, { data_recebimento: "07/12/2026" }), /YYYY-MM-DD/);
  await assert.rejects(() => receber(10, 1, { data_recebimento: "2999-01-01" }), /futura/);
  await assert.rejects(() => receber(10, 1, { observacao: 5 }), /texto/);
  await assert.rejects(() => listar(10, { status: "ENTREGUE" }), /Status de compra inválido/);
});

test("importação: lê valores no formato brasileiro e valida a linha", () => {
  const { lerDinheiro, lerInteiro, lerLinha } = require("../../services/importacaoProdutoService");
  assert.equal(lerDinheiro("1.234,56"), 1234.56);
  assert.equal(lerDinheiro("R$ 12,5"), 12.5);
  assert.equal(lerDinheiro(7.899), 7.9);
  assert.ok(Number.isNaN(lerDinheiro("doze")));
  assert.equal(lerInteiro("10"), 10);
  assert.equal(lerInteiro("10,0"), 10);
  assert.ok(Number.isNaN(lerInteiro("-3")));

  const novo = lerLinha({ sku: "A1", nome: "Água", categoria: "Bebidas", preco_venda: "2,50", custo: "1,20", saldo_inicial: "30" }, false);
  assert.deepEqual(novo.erros, []);
  assert.equal(novo.dados.saldo_inicial, 30);

  const faltando = lerLinha({ sku: "A2" }, false);
  assert.equal(faltando.erros.length, 4); // nome, categoria, preço e custo
  // Produto existente: só o SKU é obrigatório; vazio mantém o valor atual.
  assert.deepEqual(lerLinha({ sku: "A2", custo: "3,00" }, true).erros, []);
  assert.match(lerLinha({ sku: "A3", nome: "X", categoria: "C", preco_venda: "1", custo: "1", dias_cobertura: "0" }, false).erros[0], /cobertura/);
});
