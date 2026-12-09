"use strict";
const { Model, DataTypes } = require("sequelize");

/** Ocorrência de alerta operacional, deduplicada por chave aberta (FEAT 14). */
module.exports = (sequelize) => {
  class Alerta extends Model {
    static associate(models) {
      Alerta.belongsTo(models.Empresa, { foreignKey: "empresa_id", as: "empresa" });
      Alerta.belongsTo(models.Usuario, { foreignKey: "reconhecido_por", as: "reconhecedor" });
    }
  }
  Alerta.init(
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
      empresa_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      tipo: { type: DataTypes.STRING(40), allowNull: false },
      severidade: { type: DataTypes.ENUM("ALTA", "MEDIA", "BAIXA"), allowNull: false },
      referencia_tipo: { type: DataTypes.ENUM("PRODUTO", "COMPRA"), allowNull: false },
      referencia_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      chave: { type: DataTypes.STRING(80), allowNull: false },
      chave_aberta: { type: DataTypes.STRING(80), allowNull: true },
      status: { type: DataTypes.ENUM("ABERTO", "RESOLVIDO"), allowNull: false, defaultValue: "ABERTO" },
      titulo: { type: DataTypes.STRING(160), allowNull: false },
      descricao: { type: DataTypes.STRING(255), allowNull: true },
      link: { type: DataTypes.STRING(160), allowNull: true },
      dados: { type: DataTypes.JSON, allowNull: true },
      primeiro_em: { type: DataTypes.DATE, allowNull: false },
      ultimo_em: { type: DataTypes.DATE, allowNull: false },
      verificacoes: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 1 },
      resolvido_em: { type: DataTypes.DATE, allowNull: true },
      reconhecido_por: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      reconhecido_em: { type: DataTypes.DATE, allowNull: true },
      observacao: { type: DataTypes.STRING(255), allowNull: true },
    },
    { sequelize, modelName: "Alerta", tableName: "alerta", underscored: true, timestamps: true },
  );
  return Alerta;
};
