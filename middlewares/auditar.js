"use strict";

/**
 * Registra na auditoria as escritas bem-sucedidas (POST/PUT/PATCH/DELETE) de
 * um grupo de rotas, depois que a resposta é enviada.
 *
 *   routes.use("/categorias", auditar("CATEGORIA", "categoria"), categoriaRoutes);
 *
 * A ação vem do método e do sufixo da rota: POST / → CRIAR, PUT /:id →
 * ATUALIZAR, DELETE /:id → INATIVAR, POST /:id/receber → RECEBER etc.
 * Falha ao auditar não desfaz a escrita: é registrada no log do servidor.
 */

const auditoria = require("../services/auditoriaService");

const ACAO_POR_METODO = { POST: "CRIAR", PUT: "ATUALIZAR", PATCH: "ATUALIZAR", DELETE: "INATIVAR" };
const VERBO = {
  CRIAR: "criou",
  ATUALIZAR: "alterou",
  INATIVAR: "inativou",
  RECEBER: "recebeu",
  CANCELAR: "cancelou",
  IMPORTAR: "importou",
  STATUS: "alterou o status de",
  "DA-SUGESTAO": "gerou pela sugestão",
  FORNECEDORES: "alterou fornecedores de",
  SIMULAR: "iniciou acesso somente leitura como o",
};

const ROTULO = {
  CATEGORIA: "categoria",
  CLIENTE: "cliente",
  FORNECEDOR: "fornecedor",
  PRODUTO: "produto",
  USUARIO: "usuário",
  PARAMETRO: "parâmetros",
  EMPRESA: "dados da empresa",
  COMPRA: "compra",
};

/** "/12/receber" → { id: 12, sufixo: "RECEBER" }; "/importar" → { id: null, sufixo: "IMPORTAR" }. */
function analisarCaminho(caminho) {
  const partes = caminho.split("/").filter(Boolean);
  const id = partes.find((p) => /^\d+$/.test(p));
  const sufixo = partes.filter((p) => !/^\d+$/.test(p)).join("-").toUpperCase();
  return { id: id ? Number(id) : null, sufixo };
}

/** Id do registro criado, quando a resposta o traz (formatos usados pela API). */
function idDaResposta(corpo, chave) {
  if (!corpo || typeof corpo !== "object") return null;
  const registro = (chave && corpo[chave]) || corpo;
  return Number.isInteger(registro?.id) ? registro.id : null;
}

function auditar(entidade, chaveResposta) {
  return (req, res, next) => {
    if (!ACAO_POR_METODO[req.method]) return next();
    let corpoResposta;
    const json = res.json.bind(res);
    res.json = (corpo) => {
      corpoResposta = corpo;
      return json(corpo);
    };
    res.on("finish", () => {
      if (res.statusCode >= 400 || !req.auth) return;
      const { id, sufixo } = analisarCaminho(req.path);
      // Ação nomeada (ex.: /importar, /:id/receber) ou a do método HTTP.
      const acao = sufixo || ACAO_POR_METODO[req.method];
      const entidadeId = id ?? idDaResposta(corpoResposta, chaveResposta);
      const verbo = VERBO[acao] || acao.toLowerCase();
      auditoria
        .registrar({
          empresaId: req.auth.empresaId,
          usuarioId: req.auth.usuarioId,
          acao: `${entidade}.${acao}`,
          entidade,
          entidadeId,
          descricao: `${verbo[0].toUpperCase()}${verbo.slice(1)} ${ROTULO[entidade] || entidade.toLowerCase()}${entidadeId ? ` #${entidadeId}` : ""}.`,
          dados: { metodo: req.method, rota: req.originalUrl.split("?")[0], corpo: req.body },
        })
        .catch((erro) => console.error("[auditoria] falha ao registrar:", erro.message));
    });
    return next();
  };
}

module.exports = auditar;
module.exports.analisarCaminho = analisarCaminho;
