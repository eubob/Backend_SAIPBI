"use strict";

const { Router } = require("express");
const controller = require("../controllers/estoqueController");
const authorize = require("../middlewares/authorize");
const movimentacao = require("../services/movimentacaoService");

// Leituras: todos os perfis autenticados. Entradas e saídas são consultadas no
// razão (/movimentacoes?direcao=...). Ajustes (FEAT 03): Administrador e Gestor;
// reconciliação do saldo com o razão: só Administrador.
const router = Router();
router.get("/resumo", controller.resumo);
router.get("/posicao", controller.posicao);
router.get("/movimentacoes", controller.movimentacoes);
// Recomendação de reposição (somente leitura; gerar a compra fica em /compras).
router.get("/sugestoes-compra", controller.sugestoesCompra);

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

module.exports = router;
