"use strict";

const { Router } = require("express");
const authorize = require("../middlewares/authorize");
const auditoria = require("../services/auditoriaService");

// Consulta da trilha (FEAT 06): quem administra ou gerencia a empresa.
const router = Router();
router.get("/", authorize("Administrador", "Gestor"), async (req, res, next) => {
  try {
    return res.json(await auditoria.listar(req.auth.empresaId, req.query));
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
