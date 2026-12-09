"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { METODOS, avaliar, escolher, preverSerie, TREINO_MINIMO } = require("../../services/previsaoDemandaService");

test("previsão: sazonal semanal usa o mesmo dia da semana já observado", () => {
  // Semana 1..7 repetida 4 vezes: o dia futuro i repete o valor de (i % 7) + 1.
  const serie = Array.from({ length: 28 }, (_, i) => (i % 7) + 1);
  assert.deepEqual(METODOS.SAZONAL_SEMANAL.prever(serie, 10), [1, 2, 3, 4, 5, 6, 7, 1, 2, 3]);
});

test("previsão: médias usam só a janela pedida e a suavização pesa o recente", () => {
  const serie = [...Array(62).fill(0), ...Array(28).fill(3)];
  assert.deepEqual(METODOS.MEDIA_MOVEL_28.prever(serie, 2), [3, 3]);
  assert.ok(Math.abs(METODOS.MEDIA_90.prever(serie, 1)[0] - (28 * 3) / 90) < 1e-9);
  const nivel = METODOS.SUAVIZACAO_EXP.prever(serie, 1)[0];
  assert.ok(nivel > 2.9 && nivel <= 3);
});

test("previsão: sem dias suficientes não há avaliação; empate fica com a referência", () => {
  assert.equal(avaliar(Array(TREINO_MINIMO + 6).fill(1), 7), null);
  assert.equal(escolher(null), "MEDIA_90");
  const constante = preverSerie(Array(60).fill(4), 7);
  assert.equal(constante.metodo, "MEDIA_90");
  assert.equal(constante.total, 28);
  assert.equal(preverSerie(Array(60).fill(0), 7).status, "SEM_DEMANDA");
});
