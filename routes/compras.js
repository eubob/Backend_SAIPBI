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
router.get("/:id", responder((req) => compraService.detalhe(req.auth.empresaId, Number(req.params.id))));
// Pedido manual (FEAT 05).
router.post("/", somenteGestao, responder((req) => compraService.criar(req.auth.empresaId, req.body), 201));
// Recebimento total ou parcial (itens: [{ item_compra_id, quantidade }]): lança a entrada no estoque.
// Todos os perfis: é rotina de quem confere a mercadoria (o Operador). A gestão pede e cancela;
// quem recebe fica gravado no razão e na auditoria.
router.post(
  "/:id/receber",
  responder((req) => compraService.receber(req.auth.empresaId, Number(req.params.id), req.body, req.auth.usuarioId)),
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
