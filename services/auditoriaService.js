"use strict";

/**
 * Trilha de auditoria (FEAT 06): ator, empresa, ação, data, entidade e dados
 * enviados, sem segredos.
 *
 * - Operações de estoque gravam a auditoria na mesma transação do lançamento.
 * - Escritas de cadastro são registradas pelo middleware `auditar` depois da
 *   resposta de sucesso (fora da transação da escrita).
 */

const { Op } = require("sequelize");
const { Auditoria, Usuario } = require("../models");
const AppError = require("../utils/AppError");

const SEGREDO = /senha|password|token|secret|api[_-]?key|authorization/i;
const MAX_LISTA = 20;
const MAX_TEXTO = 500;
const MAX_JSON = 8000;

/** Remove segredos, encurta textos e resume listas longas (ex.: importação). */
function sanitizar(valor, profundidade = 0) {
  if (valor === null || valor === undefined) return valor;
  if (profundidade > 4) return "[…]";
  if (typeof valor === "string") return valor.length > MAX_TEXTO ? `${valor.slice(0, MAX_TEXTO)}…` : valor;
  if (Array.isArray(valor))
    return valor.length > MAX_LISTA
      ? { itens: valor.length, amostra: valor.slice(0, 3).map((v) => sanitizar(v, profundidade + 1)) }
      : valor.map((v) => sanitizar(v, profundidade + 1));
  if (typeof valor === "object") {
    const saida = {};
    for (const [k, v] of Object.entries(valor))
      saida[k] = SEGREDO.test(k) ? "[omitido]" : sanitizar(v, profundidade + 1);
    return saida;
  }
  return valor;
}

function limitarTamanho(dados) {
  if (dados === undefined || dados === null) return null;
  const texto = JSON.stringify(dados);
  return texto.length > MAX_JSON ? { resumo: `${texto.slice(0, 300)}…`, tamanho: texto.length } : dados;
}

/**
 * @param {{ empresaId:number, usuarioId?:number, acao:string, entidade:string,
 *   entidadeId?:number, descricao:string, dados?:object }} registro
 * @param {object} [transaction]
 */
async function registrar(registro, transaction) {
  return Auditoria.create(
    {
      empresa_id: registro.empresaId,
      usuario_id: registro.usuarioId ?? null,
      acao: registro.acao,
      entidade: registro.entidade,
      entidade_id: registro.entidadeId ?? null,
      descricao: String(registro.descricao).slice(0, 255),
      dados: limitarTamanho(sanitizar(registro.dados)),
    },
    { transaction },
  );
}

const inteiro = (v, campo, min = 1, max = 2147483647) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new AppError(400, `${campo} inválido.`);
  return n;
};
const { FORMATO_DATA: DATA } = require("../utils/datas");

async function listar(empresaId, filtros = {}) {
  const pagina = filtros.pagina ? inteiro(filtros.pagina, "pagina") : 1;
  const porPagina = filtros.por_pagina ? inteiro(filtros.por_pagina, "por_pagina", 1, 100) : 25;
  const where = { empresa_id: empresaId };
  if (filtros.entidade) where.entidade = String(filtros.entidade).slice(0, 40);
  if (filtros.acao) where.acao = String(filtros.acao).slice(0, 60);
  if (filtros.usuario_id) where.usuario_id = inteiro(filtros.usuario_id, "usuario_id");
  if (filtros.entidade_id) where.entidade_id = inteiro(filtros.entidade_id, "entidade_id");
  if (filtros.inicio || filtros.fim) {
    if (!DATA.test(filtros.inicio || "") || !DATA.test(filtros.fim || "") || filtros.inicio > filtros.fim)
      throw new AppError(400, "Informe inicio e fim no formato YYYY-MM-DD.");
    where.createdAt = {
      [Op.gte]: new Date(`${filtros.inicio}T00:00:00.000Z`),
      [Op.lt]: new Date(new Date(`${filtros.fim}T00:00:00.000Z`).getTime() + 86400000),
    };
  }
  if (filtros.busca) where.descricao = { [Op.like]: `%${String(filtros.busca).slice(0, 100).replace(/[%_\\]/g, "\\$&")}%` };

  const { count, rows } = await Auditoria.findAndCountAll({
    where,
    include: [{ model: Usuario, as: "usuario", attributes: ["id", "nome"], paranoid: false }],
    order: [["createdAt", "DESC"], ["id", "DESC"]],
    limit: porPagina,
    offset: (pagina - 1) * porPagina,
  });
  return {
    pagina,
    por_pagina: porPagina,
    total: count,
    itens: rows.map((r) => ({
      id: r.id,
      data_hora: r.createdAt,
      usuario: r.usuario ? { id: r.usuario.id, nome: r.usuario.nome } : null,
      acao: r.acao,
      entidade: r.entidade,
      entidade_id: r.entidade_id,
      descricao: r.descricao,
      dados: r.dados,
    })),
  };
}

module.exports = { registrar, listar };
