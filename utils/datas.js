"use strict";

/**
 * Datas de calendário no formato YYYY-MM-DD, em UTC (convenção de todo o
 * sistema: os dias do razão, do histórico e dos períodos são dias UTC).
 */

const AppError = require("./AppError");

const DIA_MS = 86400000;
const FORMATO_DATA = /^\d{4}-\d{2}-\d{2}$/;

/** Date → "YYYY-MM-DD" (UTC). */
const isoDia = (d) => d.toISOString().slice(0, 10);

/** Meia-noite UTC do dia ISO, em milissegundos. */
const msDoDia = (iso) => Date.parse(`${iso}T00:00:00Z`);

/** "YYYY-MM-DD" + n dias. */
const somarDias = (iso, n) => isoDia(new Date(msDoDia(iso) + n * DIA_MS));

/** Dias de a até b (b − a; 0 quando iguais). */
const diferencaDias = (a, b) => Math.round((msDoDia(b) - msDoDia(a)) / DIA_MS);

/** Valida "YYYY-MM-DD" vindo da requisição; 400 com o nome do campo. */
function validarDataISO(valor, campo) {
  if (typeof valor !== "string" || !FORMATO_DATA.test(valor) || Number.isNaN(msDoDia(valor)))
    throw new AppError(400, `${campo} deve estar no formato YYYY-MM-DD.`);
  return valor;
}

module.exports = { DIA_MS, FORMATO_DATA, isoDia, msDoDia, somarDias, diferencaDias, validarDataISO };
