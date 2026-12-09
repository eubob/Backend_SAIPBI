"use strict";

const { Router } = require("express");
const authorize = require("../middlewares/authorize");
const { validateId } = require("../middlewares/validateRequest");
const inventario = require("../services/inventarioService");

// Inventário por contagem: todos os perfis consultam e contam (contagem cega
// para o Operador); abrir, decidir, fechar e cancelar são da gestão.
// A auditoria é gravada pelo serviço.
const router = Router();
const gestao = authorize("Administrador", "Gestor");
const auth = (req) => ({ empresaId: req.auth.empresaId, usuarioId: req.auth.usuarioId, perfil: req.auth.perfil });
const responder = (fn, status = 200) => async (req, res, next) => {
  try {
    return res.status(status).json(await fn(req));
  } catch (error) {
    return next(error);
  }
};

router.param("id", validateId);

router.get("/", responder((req) => inventario.listar(auth(req), req.query)));
router.get("/:id", responder((req) => inventario.detalhe(auth(req), req.params.id)));
router.post("/", gestao, responder((req) => inventario.abrir(auth(req), req.body), 201));
router.post("/:id/contagens", responder((req) => inventario.contar(auth(req), req.params.id, req.body)));
router.post("/:id/decisoes", gestao, responder((req) => inventario.decidir(auth(req), req.params.id, req.body)));
router.post("/:id/fechar", gestao, responder((req) => inventario.fechar(auth(req), req.params.id, req.body)));
router.post("/:id/cancelar", gestao, responder((req) => inventario.cancelar(auth(req), req.params.id, req.body)));

module.exports = router;
