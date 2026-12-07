"use strict";

const { Router } = require("express");
const authorize = require("../middlewares/authorize");
const { validateId } = require("../middlewares/validateRequest");
const compraService = require("../services/compraService");

const router = Router();
const somenteGestao = authorize("Administrador", "Gestor");

const responder = (fn, status = 200) => async (req, res, next) => {
  try {
    return res.status(status).json(await fn(req));
  } catch (error) {
    return next(error);
  }
};

router.param("id", validateId);

// Consulta: todos os perfis (o operador acompanha o que vai chegar).
router.get("/", responder((req) => compraService.listar(req.auth.empresaId, req.query)));
// Recebimento total: lança a entrada no estoque.
router.post(
  "/:id/receber",
  somenteGestao,
  responder((req) => compraService.receber(req.auth.empresaId, Number(req.params.id), req.body)),
);
router.post(
  "/:id/cancelar",
  somenteGestao,
  responder((req) => compraService.cancelar(req.auth.empresaId, Number(req.params.id), req.body)),
);

// Gera compras PEDIDAS a partir da sugestão, após confirmação do gestor.
router.post("/da-sugestao", somenteGestao, async (req, res, next) => {
  try {
    return res.status(201).json(await compraService.gerarDaSugestao(req.auth.empresaId, req.body));
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
