"use strict";

const { Router } = require("express");
const controller = require("../controllers/estoqueController");
const authorize = require("../middlewares/authorize");
const movimentacao = require("../services/movimentacaoService");
const recomendacao = require("../services/recomendacaoService");
const painelExecutivo = require("../services/painelExecutivoService");
const historico = require("../services/historicoEstoqueService");
const previsao = require("../services/previsaoDemandaService");
const curvaAbc = require("../services/curvaAbcService");

// Leituras: todos os perfis autenticados. Entradas e saídas são consultadas no
// razão (/movimentacoes?direcao=...). Ajustes (FEAT 03): Administrador e Gestor;
// reconciliação do saldo com o razão: só Administrador.
const router = Router();
router.get("/resumo", controller.resumo);
router.get("/posicao", controller.posicao);
router.get("/movimentacoes", controller.movimentacoes);
// Recomendação de reposição (somente leitura; gerar a compra fica em /compras).
// Administrador e Gestor: o Operador não decide reposição (plano, seção 4.3).
router.get("/sugestoes-compra", authorize("Administrador", "Gestor"), controller.sugestoesCompra);

const executar = (fn) => async (req, res, next) => {
  try {
    return res.json(await fn(req));
  } catch (error) {
    return next(error);
  }
};
router.get("/motivos-ajuste", (req, res) =>
  res.json(Object.entries(movimentacao.MOTIVOS).map(([valor, rotulo]) => ({ valor, rotulo }))),
);
// 201 no primeiro envio; 200 quando a mesma chave_idempotencia já foi lançada.
router.post("/ajustes", authorize("Administrador", "Gestor"), async (req, res, next) => {
  try {
    const r = await movimentacao.registrarAjuste(req.auth, req.body);
    return res.status(r.repetido ? 200 : 201).json(r);
  } catch (error) {
    return next(error);
  }
});
router.post(
  "/produtos/:id/reconciliar",
  authorize("Administrador"),
  executar((req) => movimentacao.reconciliar(req.auth, req.params.id, req.body)),
);

// Recomendação registrada, explicação e decisão (FEATs 11, 12 e 13): gestão.
const gestao = authorize("Administrador", "Gestor");
// Visão executiva (FEAT 15): indicadores com memória de cálculo e drill-down.
router.get("/painel-executivo", gestao, executar((req) => painelExecutivo.painel(req.auth.empresaId, req.query)));
// Histórico diário materializado a partir do razão (FEAT 07) e curva ABC (FEAT 08).
router.get("/historico/status", gestao, executar((req) => historico.status(req.auth.empresaId)));
router.get("/historico", gestao, executar((req) => historico.consultar(req.auth.empresaId, req.query)));
router.post("/historico/reprocessar", gestao, executar((req) => historico.reprocessar(req.auth, req.body)));
router.get("/abc", gestao, executar((req) => curvaAbc.curva(req.auth.empresaId, req.query)));
// FEAT 09: previsão estatística de demanda com avaliação temporal (sem IA).
router.get("/previsao", gestao, executar((req) => previsao.prever(req.auth.empresaId, req.query)));
router.get("/recomendacoes", gestao, executar((req) => recomendacao.listar(req.auth.empresaId, req.query)));
router.post("/recomendacoes", gestao, async (req, res, next) => {
  try {
    const r = await recomendacao.registrar(req.auth, req.body);
    return res.status(r.reaproveitada ? 200 : 201).json(r);
  } catch (error) {
    return next(error);
  }
});
router.get(
  "/recomendacoes/:id",
  gestao,
  executar((req) => recomendacao.carregar(req.auth.empresaId, req.params.id)),
);
router.post(
  "/recomendacoes/:id/explicacao",
  gestao,
  executar((req) => recomendacao.explicar(req.auth, req.params.id)),
);
router.post("/recomendacoes/explicacoes/:id/avaliacao", gestao, async (req, res, next) => {
  try {
    return res.status(201).json(await recomendacao.avaliar(req.auth, req.params.id, req.body));
  } catch (error) {
    return next(error);
  }
});
router.post(
  "/recomendacoes/:id/decisao",
  gestao,
  async (req, res, next) => {
    try {
      return res.status(201).json(await recomendacao.decidir(req.auth, req.params.id, req.body));
    } catch (error) {
      return next(error);
    }
  },
);

module.exports = router;
