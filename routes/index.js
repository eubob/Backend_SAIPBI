const { Router } = require("express");

const authMiddleware = require("../middlewares/auth");
const auditar = require("../middlewares/auditar");

const authRoutes = require("./login");
const userRoutes = require("./user");
const perfilRoutes = require("./perfil");
const empresaRoutes = require("./empresa");
const categoriaRoutes = require("./categorias");
const clienteRoutes = require("./clientes");
const fornecedorRoutes = require("./fornecedores");
const produtoRoutes = require("./produtos");
const parametroRoutes = require("./parametros");
const relatorioIARoutes = require("./relatorioIA");
const estoqueRoutes = require("./estoque");
const vendaRoutes = require("./vendas");
const inventarioRoutes = require("./inventarios");
const compraRoutes = require("./compras");
const alertaRoutes = require("./alertas");
const auditoriaRoutes = require("./auditoria");

const routes = Router();

routes.use("/auth", authRoutes);
routes.use(authMiddleware);
// Escritas de cadastro e compras entram na trilha de auditoria (FEAT 06).
// Estoque audita na própria transação (services/movimentacaoService.js).
routes.use("/usuarios", auditar("USUARIO"), userRoutes);
routes.use("/perfis", perfilRoutes);
routes.use("/empresa", auditar("EMPRESA"), empresaRoutes);
routes.use("/categorias", auditar("CATEGORIA", "categoria"), categoriaRoutes);
routes.use("/clientes", auditar("CLIENTE", "cliente"), clienteRoutes);
routes.use("/fornecedores", auditar("FORNECEDOR", "fornecedor"), fornecedorRoutes);
routes.use("/produtos", auditar("PRODUTO", "produto"), produtoRoutes);
routes.use("/parametros", auditar("PARAMETRO"), parametroRoutes);
routes.use("/estoque", estoqueRoutes);
routes.use("/vendas", vendaRoutes);
routes.use("/inventarios", inventarioRoutes);
routes.use("/compras", auditar("COMPRA"), compraRoutes);
routes.use("/alertas", alertaRoutes);
routes.use("/auditoria", auditoriaRoutes);
routes.use("/ia", relatorioIARoutes);

module.exports = routes;
