"use strict";

const { Router } = require("express");
const authorize = require("../middlewares/authorize");
const controller = require("../controllers/relatorioIAController");

const router = Router();
// IA é apoio à decisão gerencial: Operador não acessa (matriz do plano, seção 4.1).
router.use(authorize("Administrador", "Gestor"));
router.get("/comercial/contexto", controller.contexto);
router.post("/comercial/relatorio", controller.relatorio);
// Assistente de estoque: snapshot somente leitura + pergunta à IA.
router.get("/estoque/contexto", controller.contextoEstoque);
router.post("/estoque/perguntar", controller.perguntarEstoque);

module.exports = router;
