const jwt = require("jsonwebtoken");
const { Usuario, Perfil, Empresa } = require("../models");
const authConfig = require("../config/auth");

module.exports = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader) {
      return res
        .status(401)
        .json({ mensagem: "Token não fornecido. Faça login." });
    }

    const [scheme, token, extra] = authHeader.split(" ");
    if (scheme !== "Bearer" || !token || extra !== undefined) {
      return res.status(401).json({ mensagem: "Formato de token inválido." });
    }

    const decoded = jwt.verify(token, authConfig.jwt.secret);
    const usuario = await Usuario.findOne({
      where: { id: decoded.id, ativo: true },
      include: [
        { model: Perfil, as: "perfil", attributes: ["id", "nome"] },
        {
          model: Empresa,
          as: "empresa",
          attributes: ["id", "razao_social", "nome_fantasia", "ativo"],
        },
      ],
    });

    if (!usuario) {
      return res.status(401).json({ mensagem: "Usuário inválido ou inativo." });
    }

    if (!usuario.empresa || !usuario.empresa.ativo) {
      return res
        .status(403)
        .json({ mensagem: "Empresa inativa ou não encontrada." });
    }

    req.auth = {
      usuarioId: usuario.id,
      empresaId: usuario.empresa_id,
      perfilId: usuario.perfil_id,
      perfil: usuario.perfil.nome,
    };

    // Simulação: um Administrador vê o sistema como outro usuário, só leitura.
    if (decoded.simulacao) {
      const admin = await Usuario.findOne({
        where: { id: decoded.simulacao.por, empresa_id: usuario.empresa_id, ativo: true },
        attributes: ["id", "nome"],
        include: [{ model: Perfil, as: "perfil", attributes: ["nome"] }],
      });
      if (!admin || admin.perfil?.nome !== "Administrador")
        return res.status(401).json({ mensagem: "Simulação encerrada: o administrador não tem mais acesso." });
      req.auth.simulacao = { porUsuarioId: admin.id, porNome: admin.nome, expiraEm: new Date(decoded.exp * 1000) };
      if (!["GET", "HEAD", "OPTIONS"].includes(req.method))
        return res.status(403).json({
          mensagem: "Modo de simulação: somente leitura. Volte para a sua conta para fazer alterações.",
          simulacao: true,
        });
    }

    return next();
  } catch (error) {
    if (
      error.name === "JsonWebTokenError" ||
      error.name === "TokenExpiredError" ||
      error.name === "NotBeforeError"
    ) {
      return res.status(401).json({ mensagem: "Token inválido ou expirado." });
    }

    return next(error);
  }
};
