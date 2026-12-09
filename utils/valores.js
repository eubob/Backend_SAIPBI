"use strict";

/** Dinheiro em centavos inteiros para somar sem erro de ponto flutuante. */
const centavos = (v) => Math.round(Number(v) * 100);
const reais = (c) => Math.round(c) / 100;

module.exports = { centavos, reais };
