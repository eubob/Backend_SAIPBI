"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { extrairJSON, modelosConfigurados } = require("../../services/openRouterService");

test("OpenRouter: lê JSON puro, entre cercas ```json ou cercado de texto", () => {
  assert.deepEqual(extrairJSON('{"a":1}'), { a: 1 });
  assert.deepEqual(extrairJSON('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extrairJSON('Segue a resposta: {"a":{"b":2}} — fim.'), { a: { b: 2 } });
  assert.throws(() => extrairJSON("sem nada estruturado"));
});

test("OpenRouter: OPENROUTER_MODEL aceita lista separada por vírgulas", () => {
  const anterior = process.env.OPENROUTER_MODEL;
  try {
    process.env.OPENROUTER_MODEL = " a/x:free , b/y:free ,";
    assert.deepEqual(modelosConfigurados(), ["a/x:free", "b/y:free"]);
    delete process.env.OPENROUTER_MODEL;
    assert.equal(modelosConfigurados().length, 1);
  } finally {
    if (anterior === undefined) delete process.env.OPENROUTER_MODEL;
    else process.env.OPENROUTER_MODEL = anterior;
  }
});
