"use strict";

const express = require("express");
const cors = require("cors");
const config = require("./config/app");
const routes = require("./routes");
const errorHandler = require("./middlewares/errorHandler");

const app = express();
app.use(cors(config.cors));
// A importação de produtos envia até 1000 linhas; as demais rotas mantêm 100 kB.
const jsonPadrao = express.json({ limit: "100kb" });
const jsonImportacao = express.json({ limit: "1mb" });
app.use((req, res, next) =>
  /\/produtos\/importar\/?$/.test(req.path) ? jsonImportacao(req, res, next) : jsonPadrao(req, res, next),
);
app.use("/api/v1", routes);
app.use("/", routes);
app.use((req, res) =>
  res.status(404).json({ mensagem: "Rota não encontrada." }),
);
app.use(errorHandler);

module.exports = app;
