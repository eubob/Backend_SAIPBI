"use strict";

const { Router } = require("express");
const authorize = require("../middlewares/authorize");
const { validateId } = require("../middlewares/validateRequest");
const controller = require("../controllers/vendaController");
const vendaService = require("../services/vendaService");
const comercial = require("../services/comercialAnalyticsService");
const curvaAbc = require("../services/curvaAbcService");

// FEAT 04: consulta e registro por todos os perfis (rotina operacional);
// estorno somente Administrador e Gestor. A auditoria é gravada pelo serviço,
// na mesma transação da baixa de estoque.
const router = Router();
const auth = (req) => ({ empresaId: req.auth.empresaId, usuarioId: req.auth.usuarioId });
const responder = (fn, status = 200) => async (req, res, next) => {
  try {
    return res.status(status).json(await fn(req));
  } catch (error) {
    return next(error);
  }
};

router.param("id", validateId);

router.get("/", controller.listarVendas);
router.get("/indicadores", controller.indicadores);
// Relatório comercial do período (Visão Geral e relatórios): gestão.
router.get(
  "/relatorio",
  authorize("Administrador", "Gestor"),
  responder((req) => comercial.relatorio(req.auth.empresaId, { inicio: req.query.inicio, fim: req.query.fim })),
);
// Curva ABC comercial (dimensao = PRODUTO, CLIENTE ou VENDEDOR): gestão.
router.get(
  "/abc",
  authorize("Administrador", "Gestor"),
  responder((req) => curvaAbc.curvaComercial(req.auth.empresaId, req.query)),
);
router.get("/:id", responder((req) => vendaService.detalhe(req.auth.empresaId, Number(req.params.id))));
router.post("/", async (req, res, next) => {
  try {
    const r = await vendaService.registrar(auth(req), req.body);
    return res.status(r.repetida ? 200 : 201).json(r);
  } catch (error) {
    return next(error);
  }
});
router.post(
  "/:id/estornar",
  authorize("Administrador", "Gestor"),
  responder((req) => vendaService.estornar(auth(req), Number(req.params.id), req.body)),
);

module.exports = router;
