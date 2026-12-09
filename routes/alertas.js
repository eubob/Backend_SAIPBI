"use strict";

const { Router } = require("express");
const alertaService = require("../services/alertaService");
const authorize = require("../middlewares/authorize");

const router = Router();
const gestao = authorize("Administrador", "Gestor");
const executar = (fn, status = 200) => async (req, res, next) => {
  try {
    return res.status(status).json(await fn(req));
  } catch (error) {
    return next(error);
  }
};

// Sininho: todos os perfis (Operador não vê alertas de compra nem de saldo divergente).
router.get("/", executar((req) => alertaService.listar(req.auth.empresaId, req.auth.perfil)));
// Central de alertas (FEAT 14): ocorrências persistidas, reconhecimento e verificação manual.
router.get("/ocorrencias", gestao, executar((req) => alertaService.ocorrencias(req.auth.empresaId, req.query)));
router.post("/sincronizar", gestao, executar((req) => alertaService.sincronizar(req.auth.empresaId)));
router.post("/:id/reconhecer", gestao, executar((req) => alertaService.reconhecer(req.auth, req.params.id, req.body)));

module.exports = router;
