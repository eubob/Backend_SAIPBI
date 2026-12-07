const { validateRequest, validateId } = require("../middlewares/validateRequest");
const express = require("express");
const produtoController = require("../controllers/produtoController");
const pf = require("../controllers/produtoFornecedorController");
const authorize = require("../middlewares/authorize");
const importacao = require("../services/importacaoProdutoService");
const router = express.Router();
router.param("id", validateId);
router.param("vinculoId", validateId);
router.get("/", produtoController.listarProdutos);
// Importação por planilha: valida (confirmar=false) e grava (confirmar=true).
router.post("/importar", authorize("Administrador", "Gestor"), async (req, res, next) => {
  try {
    return res.json(await importacao.importar(req.auth.empresaId, req.body));
  } catch (error) {
    return next(error);
  }
});
router.get("/:id/fornecedores", pf.listarFornecedoresDoProduto);
router.post(
  "/:id/fornecedores",
  authorize("Administrador", "Gestor"),
  validateRequest("produtoFornecedor"),
  pf.vincularFornecedor,
);
router.put(
  "/:id/fornecedores/:vinculoId",
  authorize("Administrador", "Gestor"),
  validateRequest("produtoFornecedor"),
  pf.atualizarVinculo,
);
router.delete(
  "/:id/fornecedores/:vinculoId",
  authorize("Administrador", "Gestor"),
  pf.removerVinculo,
);
router.get("/:id", produtoController.buscarProdutoPorId);
router.post(
  "/",
  authorize("Administrador", "Gestor"),
  validateRequest("produto"),
  produtoController.criarProduto,
);
router.put(
  "/:id",
  authorize("Administrador", "Gestor"),
  validateRequest("produto"),
  produtoController.atualizarProduto,
);
router.delete(
  "/:id",
  authorize("Administrador", "Gestor"),
  produtoController.deletarProduto,
);
module.exports = router;
