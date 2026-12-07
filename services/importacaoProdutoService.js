"use strict";

/**
 * Importação de produtos por planilha.
 *
 * O navegador lê o arquivo e envia as linhas já como objetos; toda validação
 * acontece aqui. Fluxo em duas etapas:
 *   1. confirmar = false → só valida e devolve o relatório linha a linha;
 *   2. confirmar = true  → valida de novo dentro da transação e grava somente
 *      as linhas válidas (as com erro são ignoradas e continuam no relatório).
 *
 * Regras:
 * - SKU identifica o produto: novo SKU cria; SKU existente atualiza.
 * - Em atualizações, célula vazia mantém o valor atual.
 * - Regras de estoque vazias em produto novo herdam da categoria/empresa.
 * - Categoria inexistente é criada (ativa, sem padrões próprios).
 * - saldo_inicial só vale para produto novo e entra no razão como
 *   INVENTARIO_INICIAL (o saldo nunca é escrito sem movimentação).
 */

const { Transaction } = require("sequelize");
const AppError = require("../utils/AppError");
const { sequelize, Produto, Categoria, MovimentacaoEstoque } = require("../models");
const regras = require("./regrasEstoqueService");

const MAX_LINHAS = 1000;
const MAX_DINHEIRO = 9999999999.99;
const INT_MAX = 2147483647;
const CAMPOS_REGRA = {
  estoque_minimo: { min: 0, max: INT_MAX, rotulo: "Estoque mínimo" },
  estoque_maximo: { min: 0, max: INT_MAX, rotulo: "Estoque máximo" },
  estoque_seguranca: { min: 0, max: INT_MAX, rotulo: "Estoque de segurança" },
  dias_cobertura: { min: 1, max: 365, rotulo: "Dias de cobertura" },
};

const vazio = (v) => v === undefined || v === null || String(v).trim() === "";
const normalizarNome = (v) => String(v).trim().replace(/\s+/g, " ");
const chaveNome = (v) => normalizarNome(v).toLocaleLowerCase("pt-BR");

/** Aceita 12.5, "12,50", "1.234,56", "R$ 10". Devolve número com 2 casas ou NaN. */
function lerDinheiro(valor) {
  if (typeof valor === "number") return Number.isFinite(valor) ? Math.round(valor * 100) / 100 : NaN;
  let t = String(valor).replace(/R\$|\s/g, "");
  if (t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return NaN;
  return Number(t);
}

/** Inteiro sem sinal: 10, "10", "10,0". Devolve NaN quando inválido. */
function lerInteiro(valor) {
  if (typeof valor === "number") return Number.isInteger(valor) ? valor : NaN;
  const t = String(valor).trim().replace(/[.,]0+$/, "");
  return /^\d+$/.test(t) ? Number(t) : NaN;
}

function texto(linha, campo, rotulo, max, erros, obrigatorio) {
  if (vazio(linha[campo])) {
    if (obrigatorio) erros.push(`${rotulo} é obrigatório.`);
    return undefined;
  }
  const v = normalizarNome(linha[campo]);
  if (v.length > max) erros.push(`${rotulo} deve ter no máximo ${max} caracteres.`);
  return v;
}

/** Lê e valida uma linha isolada (sem consultar o banco). */
function lerLinha(linha, existe) {
  const erros = [];
  const dados = {};
  dados.sku = texto(linha, "sku", "SKU", 50, erros, true);
  dados.nome = texto(linha, "nome", "Nome", 150, erros, !existe);
  dados.categoria = texto(linha, "categoria", "Categoria", 100, erros, !existe);
  dados.unidade = texto(linha, "unidade", "Unidade", 10, erros, false);

  for (const [campo, rotulo] of [
    ["preco_venda", "Preço de venda"],
    ["custo", "Custo"],
  ]) {
    if (vazio(linha[campo])) {
      if (!existe) erros.push(`${rotulo} é obrigatório.`);
      continue;
    }
    const n = lerDinheiro(linha[campo]);
    if (Number.isNaN(n) || n <= 0 || n > MAX_DINHEIRO)
      erros.push(`${rotulo} inválido: use um valor maior que zero, como 12,50.`);
    else dados[campo] = n;
  }

  for (const [campo, def] of Object.entries(CAMPOS_REGRA)) {
    if (vazio(linha[campo])) continue;
    const n = lerInteiro(linha[campo]);
    if (Number.isNaN(n) || n < def.min || n > def.max)
      erros.push(`${def.rotulo} deve ser um inteiro entre ${def.min} e ${def.max === INT_MAX ? "o limite" : def.max}.`);
    else dados[campo] = n;
  }

  if (!vazio(linha.saldo_inicial)) {
    const n = lerInteiro(linha.saldo_inicial);
    if (Number.isNaN(n) || n > INT_MAX) erros.push("Saldo inicial deve ser um inteiro maior ou igual a zero.");
    else dados.saldo_inicial = n;
  }
  return { dados, erros };
}

function validarCorpo(body = {}) {
  const { linhas, confirmar } = body || {};
  if (!Array.isArray(linhas) || !linhas.length)
    throw new AppError(400, "A planilha não tem linhas de produtos.");
  if (linhas.length > MAX_LINHAS)
    throw new AppError(400, `Importe no máximo ${MAX_LINHAS} linhas por vez.`);
  if (linhas.some((l) => !l || typeof l !== "object" || Array.isArray(l)))
    throw new AppError(400, "Formato de linhas inválido.");
  return { linhas, confirmar: confirmar === true };
}

/**
 * Analisa todas as linhas contra o banco. Com `transaction`, bloqueia
 * categorias e produtos da empresa para gravar sem corrida.
 */
async function analisar(empresaId, linhas, transaction) {
  const lock = transaction ? { transaction, lock: Transaction.LOCK.UPDATE } : {};
  const [categorias, produtos, padroes] = await Promise.all([
    Categoria.findAll({ where: { empresa_id: empresaId }, ...lock }),
    Produto.findAll({ where: { empresa_id: empresaId }, ...lock }),
    regras.padroesEmpresa(empresaId, { transaction, lock: Boolean(transaction) }),
  ]);
  const categoriaPorNome = new Map(categorias.map((c) => [chaveNome(c.nome), c]));
  const produtoPorSku = new Map(produtos.map((p) => [p.sku.toLocaleLowerCase("pt-BR"), p]));

  const vistos = new Map();
  const categoriasNovas = new Map();
  const resultado = linhas.map((bruta, i) => {
    const numero = Number.isInteger(bruta.linha) ? bruta.linha : i + 2;
    const skuBruto = vazio(bruta.sku) ? "" : normalizarNome(bruta.sku);
    const existente = produtoPorSku.get(skuBruto.toLocaleLowerCase("pt-BR"));
    const { dados, erros } = lerLinha(bruta, Boolean(existente));
    const avisos = [];

    if (dados.sku) {
      const chave = dados.sku.toLocaleLowerCase("pt-BR");
      if (vistos.has(chave)) erros.push(`SKU repetido na planilha (já aparece na linha ${vistos.get(chave)}).`);
      else vistos.set(chave, numero);
    }

    let categoria = existente
      ? categorias.find((c) => c.id === existente.categoria_id) ?? null
      : null;
    if (dados.categoria) {
      const encontrada = categoriaPorNome.get(chaveNome(dados.categoria));
      if (encontrada && !encontrada.ativo) erros.push(`A categoria "${encontrada.nome}" está inativa.`);
      else if (encontrada) categoria = encontrada;
      else {
        categoria = null;
        categoriasNovas.set(chaveNome(dados.categoria), dados.categoria);
        avisos.push(CATEGORIA_NOVA(dados.categoria));
      }
    }

    if (existente && dados.saldo_inicial !== undefined) {
      avisos.push("Saldo inicial ignorado: o produto já existe e o saldo só muda por movimentação.");
      delete dados.saldo_inicial;
    }

    // Regras efetivas após a importação precisam ser coerentes (máximo ≥ mínimo e segurança).
    const candidato = {};
    for (const campo of Object.keys(CAMPOS_REGRA))
      candidato[campo] = dados[campo] !== undefined ? dados[campo] : existente ? existente[campo] : null;
    const conflito = regras.conflitoRegras(regras.resolverRegras(candidato, categoria, padroes));
    if (conflito) erros.push(conflito);

    let acao = existente ? "ATUALIZAR" : "CRIAR";
    if (existente && !erros.length) {
      const atual = (campo) =>
        campo === "preco_venda" || campo === "custo" ? Number(existente[campo]) : existente[campo];
      const mudou =
        ["nome", "unidade", "preco_venda", "custo", ...Object.keys(CAMPOS_REGRA)].some(
          (campo) => dados[campo] !== undefined && dados[campo] !== atual(campo),
        ) || (dados.categoria !== undefined && (!categoria || categoria.id !== existente.categoria_id));
      if (!mudou) acao = "SEM_ALTERACAO";
    }
    if (erros.length) {
      acao = "ERRO";
      // Linha com erro não é gravada, então também não cria categoria.
      const i = dados.categoria ? avisos.indexOf(CATEGORIA_NOVA(dados.categoria)) : -1;
      if (i >= 0) avisos.splice(i, 1);
    }

    return { linha: numero, sku: dados.sku ?? skuBruto, nome: dados.nome ?? existente?.nome ?? null, acao, erros, avisos, dados, existente };
  });

  return { resultado, categoriasNovas };
}

const CATEGORIA_NOVA = (nome) => `A categoria "${nome}" não existe e será criada.`;

/** Categorias novas citadas por linhas válidas: só essas são criadas. */
function categoriasCriadas(resultado, categoriasNovas) {
  const usadas = new Set(
    resultado
      .filter((r) => (r.acao === "CRIAR" || r.acao === "ATUALIZAR") && r.dados.categoria)
      .map((r) => chaveNome(r.dados.categoria)),
  );
  return [...categoriasNovas].filter(([chave]) => usadas.has(chave));
}

function relatorio(resultado, categoriasNovas, importado) {
  const contar = (acao) => resultado.filter((r) => r.acao === acao).length;
  return {
    importado,
    resumo: {
      total: resultado.length,
      criar: contar("CRIAR"),
      atualizar: contar("ATUALIZAR"),
      sem_alteracao: contar("SEM_ALTERACAO"),
      erros: contar("ERRO"),
      categorias_novas: categoriasCriadas(resultado, categoriasNovas).map(([, nome]) => nome),
    },
    linhas: resultado.map(({ linha, sku, nome, acao, erros, avisos }) => ({ linha, sku, nome, acao, erros, avisos })),
  };
}

async function gravar(empresaId, resultado, categoriasNovas, transaction) {
  const validas = resultado.filter((r) => r.acao === "CRIAR" || r.acao === "ATUALIZAR");
  const criadas = new Map();
  for (const [chave, nome] of categoriasCriadas(resultado, categoriasNovas))
    criadas.set(chave, await Categoria.create({ empresa_id: empresaId, nome, ativo: true }, { transaction }));
  const categoriaDe = async (nome) =>
    criadas.get(chaveNome(nome)) ??
    (await Categoria.findOne({ where: { empresa_id: empresaId, nome: normalizarNome(nome) }, transaction }));

  const agora = new Date();
  for (const r of validas) {
    const d = r.dados;
    const campos = {};
    for (const c of ["nome", "unidade", "preco_venda", "custo", ...Object.keys(CAMPOS_REGRA)])
      if (d[c] !== undefined) campos[c] = d[c];
    if (d.categoria) campos.categoria_id = (await categoriaDe(d.categoria)).id;

    if (r.existente) {
      await r.existente.update(campos, { transaction });
      continue;
    }
    const saldo = d.saldo_inicial ?? 0;
    const produto = await Produto.create(
      {
        empresa_id: empresaId,
        sku: d.sku,
        unidade: "un",
        ativo: true,
        ...campos,
        estoque_atual: saldo,
      },
      { transaction },
    );
    if (saldo > 0)
      await MovimentacaoEstoque.create(
        {
          empresa_id: empresaId,
          produto_id: produto.id,
          tipo: "INVENTARIO_INICIAL",
          quantidade: saldo,
          saldo_apos: saldo,
          data_hora: agora,
          motivo: "Saldo inicial importado por planilha.",
        },
        { transaction },
      );
  }
}

async function importar(empresaId, body) {
  const { linhas, confirmar } = validarCorpo(body);
  if (!confirmar) {
    const { resultado, categoriasNovas } = await analisar(empresaId, linhas);
    return relatorio(resultado, categoriasNovas, false);
  }
  return sequelize.transaction(async (transaction) => {
    const { resultado, categoriasNovas } = await analisar(empresaId, linhas, transaction);
    await gravar(empresaId, resultado, categoriasNovas, transaction);
    return relatorio(resultado, categoriasNovas, true);
  });
}

module.exports = { importar, lerDinheiro, lerInteiro, lerLinha, MAX_LINHAS };
