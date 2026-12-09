"use strict";

/**
 * Apoio dos testes de integração: banco MySQL só de teste, empresas de
 * exemplo completas e chamadas autenticadas à API.
 *
 * O banco (`<DB_NAME>_test` ou DB_NAME_TEST) é APAGADO e recriado pelas
 * migrations em `iniciar()`. Este módulo troca DB_NAME antes de carregar os
 * models, por isso precisa ser o primeiro require do arquivo de teste.
 */

// Sem as dicas do dotenv no relatório de evidências.
process.env.DOTENV_CONFIG_QUIET ||= "true";
require("dotenv").config();

const BANCO_PRINCIPAL = process.env.DB_NAME;
const BANCO = process.env.DB_NAME_TEST || `${BANCO_PRINCIPAL}_test`;
if (!BANCO || !/_test$/.test(BANCO) || BANCO === BANCO_PRINCIPAL)
  throw new Error(`Banco de teste inválido (${BANCO}): o nome precisa terminar em _test.`);
process.env.DB_NAME = BANCO;
process.env.NODE_ENV = "test";
process.env.JWT_SECRET ||= "saipbi-integracao-tests-only";

const path = require("node:path");
const { execFileSync } = require("node:child_process");
const mysql = require("mysql2/promise");
const jwt = require("jsonwebtoken");

const RAIZ = path.resolve(__dirname, "../..");
const estado = { db: null, server: null, base: null, perfis: null };

async function recriarBanco() {
  const conexao = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
  });
  await conexao.query(`DROP DATABASE IF EXISTS \`${BANCO}\``);
  await conexao.query(`CREATE DATABASE \`${BANCO}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await conexao.end();
  execFileSync(process.execPath, [require.resolve("sequelize-cli/lib/sequelize"), "db:migrate"], {
    cwd: RAIZ,
    env: { ...process.env, DB_NAME: BANCO, NODE_ENV: "test" },
    stdio: "pipe",
  });
}

/** Recria o banco, cria os perfis e sobe a API numa porta livre. Devolve os models. */
async function iniciar() {
  await recriarBanco();
  estado.db = require("../../models");
  estado.perfis = await estado.db.Perfil.bulkCreate(
    ["Administrador", "Gestor", "Operador"].map((nome) => ({ nome, descricao: nome })),
  );
  estado.server = require("../../app").listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    estado.server.once("listening", resolve);
    estado.server.once("error", reject);
  });
  estado.base = `http://127.0.0.1:${estado.server.address().port}`;
  return estado.db;
}

async function encerrar() {
  if (estado.server) await new Promise((resolve) => estado.server.close(resolve));
  // A auditoria das rotas de cadastro grava depois da resposta: dá tempo de terminar.
  await new Promise((resolve) => setTimeout(resolve, 200));
  if (estado.db) await estado.db.sequelize.close();
}

const diasAtras = (n) => new Date(Date.now() - n * 86400000);
const dataISO = (d) => d.toISOString().slice(0, 10);

/**
 * Empresa completa: um usuário por perfil, parâmetros, categoria, fornecedor,
 * cliente, produto abaixo do mínimo com compra atrasada, produto de SKU comum,
 * saldo inicial e uma venda. Todo nome leva a `marca` única da empresa.
 */
async function criarEmpresa(rotulo) {
  const db = estado.db;
  const marca = `ISO${rotulo}${Date.now().toString(36)}`;
  const e = { rotulo, marca };
  e.empresa = await db.Empresa.create({ razao_social: `Empresa ${marca}`, nome_fantasia: `Empresa ${marca}` });
  const empresa_id = e.empresa.id;

  e.usuarios = {};
  for (const perfil of estado.perfis)
    e.usuarios[perfil.nome] = await db.Usuario.create({
      empresa_id,
      perfil_id: perfil.id,
      nome: `${perfil.nome} ${marca}`,
      email: `${perfil.nome.toLowerCase()}.${marca.toLowerCase()}@isolamento.test`,
      senha: "nao-usada-o-token-e-assinado-no-teste",
    });
  await require("../../services/parametroService").garantirParametrosEmpresa(empresa_id);

  e.categoria = await db.Categoria.create({ empresa_id, nome: `Categoria ${marca}` });
  e.fornecedor = await db.Fornecedor.create({ empresa_id, razao_social: `Fornecedor ${marca}`, documento: "11222333000181" });
  e.cliente = await db.Cliente.create({ empresa_id, nome: `Cliente ${marca}` });
  // Abaixo do mínimo e com compra atrasada: gera alertas e sugestão de compra.
  e.produto = await db.Produto.create({
    empresa_id,
    categoria_id: e.categoria.id,
    nome: `Produto ${marca}`,
    sku: `SKU-${marca}`,
    unidade: "un",
    preco_venda: 10,
    custo: 5,
    estoque_minimo: 50,
    estoque_maximo: 200,
    estoque_seguranca: 10,
    estoque_atual: 20,
  });
  // Mesmo SKU nas duas empresas: a unicidade é por empresa.
  e.produtoComum = await db.Produto.create({
    empresa_id,
    categoria_id: e.categoria.id,
    nome: `Comum ${marca}`,
    sku: "SKU-COMUM",
    unidade: "un",
    preco_venda: 8,
    custo: 4,
    estoque_atual: 0,
  });
  e.vinculo = await db.ProdutoFornecedor.create({
    empresa_id,
    produto_id: e.produto.id,
    fornecedor_id: e.fornecedor.id,
    prazo_padrao_dias: 5,
    lote_minimo: 1,
    multiplo_compra: 1,
    custo: 5,
    principal: true,
  });
  e.compra = await db.Compra.create({
    empresa_id,
    fornecedor_id: e.fornecedor.id,
    data_pedido: dataISO(diasAtras(10)),
    data_prevista: dataISO(diasAtras(2)),
    status: "PEDIDA",
    observacao: `Compra ${marca}`,
  });
  await db.ItemCompra.create({ compra_id: e.compra.id, produto_id: e.produto.id, quantidade: 5, custo_unitario: 5 });

  await db.MovimentacaoEstoque.create({
    empresa_id,
    produto_id: e.produto.id,
    tipo: "INVENTARIO_INICIAL",
    quantidade: 30,
    saldo_apos: 30,
    data_hora: diasAtras(30),
  });
  e.venda = await db.Saida.create({
    empresa_id,
    cliente_id: e.cliente.id,
    tipo: "VENDA",
    data_hora: diasAtras(3),
    status: "REGISTRADA",
    observacao: `Venda ${marca}`,
  });
  const item = await db.ItemSaida.create({ saida_id: e.venda.id, produto_id: e.produto.id, quantidade: 10, preco_unitario: 10 });
  await db.MovimentacaoEstoque.create({
    empresa_id,
    produto_id: e.produto.id,
    tipo: "SAIDA_VENDA",
    quantidade: -10,
    saldo_apos: 20,
    data_hora: diasAtras(3),
    item_saida_id: item.id,
  });
  return e;
}

/** Retrato de todas as linhas da empresa, para provar que nada mudou. */
async function retrato(e) {
  const db = estado.db;
  const id = e.empresa.id;
  const tabelas = [
    "categoria", "cliente", "fornecedor", "produto", "produto_fornecedor", "compra", "saida",
    "entrada", "movimentacao_estoque", "parametro_sistema", "usuario", "auditoria",
  ];
  const out = {};
  for (const t of tabelas)
    [out[t]] = await db.sequelize.query(`SELECT * FROM \`${t}\` WHERE empresa_id = ? ORDER BY id`, { replacements: [id] });
  [out.item_compra] = await db.sequelize.query(
    "SELECT ic.* FROM item_compra ic JOIN compra c ON c.id = ic.compra_id WHERE c.empresa_id = ? ORDER BY ic.id",
    { replacements: [id] },
  );
  [out.empresa] = await db.sequelize.query("SELECT * FROM empresa WHERE id = ?", { replacements: [id] });
  return JSON.stringify(out);
}

const token = (usuario) => jwt.sign({ id: usuario.id }, require("../../config/auth").jwt.secret, { expiresIn: "10m" });

async function chamar(empresa, metodo, url, body, perfil = "Administrador") {
  return chamarComToken(token(empresa.usuarios[perfil]), metodo, url, body);
}

/** Chamada com um token pronto (ex.: o de simulação de acesso). */
async function chamarComToken(tokenJwt, metodo, url, body) {
  const resposta = await fetch(`${estado.base}/api/v1${url}`, {
    method: metodo,
    headers: {
      Authorization: `Bearer ${tokenJwt}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const texto = await resposta.text();
  return { status: resposta.status, texto, json: texto ? JSON.parse(texto) : null };
}

/**
 * Simula o OpenRouter: chamadas a openrouter.ai recebem `ctrl.resposta`
 * ({ corpo, status } ou função do corpo enviado; null = falha de rede). As
 * demais requisições seguem normalmente. Nada sai da máquina.
 */
function simularProvedorIA() {
  const original = globalThis.fetch;
  const ctrl = { resposta: null, chamadas: 0, enviados: [] };
  globalThis.fetch = async (url, opcoes) => {
    if (!String(url).startsWith("https://openrouter.ai/")) return original(url, opcoes);
    ctrl.chamadas += 1;
    const corpo = JSON.parse(opcoes.body);
    ctrl.enviados.push(corpo);
    const r = typeof ctrl.resposta === "function" ? ctrl.resposta(corpo) : ctrl.resposta;
    if (!r) throw new Error("provedor fora do ar");
    return new Response(JSON.stringify(r.corpo), { status: r.status ?? 200, headers: { "Content-Type": "application/json" } });
  };
  ctrl.conteudo = (obj) => ({ corpo: { model: "simulado/teste", choices: [{ message: { content: JSON.stringify(obj) } }] } });
  ctrl.restaurar = () => {
    globalThis.fetch = original;
  };
  return ctrl;
}

module.exports = { simularProvedorIA, iniciar, encerrar, criarEmpresa, retrato, chamar, chamarComToken, token, diasAtras, dataISO };
