"use strict";

const { Router } = require("express");
const alertaService = require("../services/alertaService");

// Alertas do sininho (somente leitura, todos os perfis autenticados).
const router = Router();
router.get("/", async (req, res, next) => {
  try {
    return res.json(await alertaService.listar(req.auth.empresaId, req.auth.perfil));
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
