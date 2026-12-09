"use strict";
const { Model, DataTypes } = require("sequelize");

/** Sessão de inventário por contagem (ABERTO → FECHADO ou CANCELADO). */
module.exports = (sequelize) => {
  class Inventario extends Model {
    static associate(models) {
      Inventario.belongsTo(models.Empresa, { foreignKey: "empresa_id", as: "empresa" });
      Inventario.belongsTo(models.Categoria, { foreignKey: "categoria_id", as: "categoria" });
      Inventario.belongsTo(models.Usuario, { foreignKey: "aberto_por", as: "abridor" });
      Inventario.belongsTo(models.Usuario, { foreignKey: "encerrado_por", as: "encerrador" });
      Inventario.hasMany(models.ItemInventario, { foreignKey: "inventario_id", as: "itens" });
    }
  }
  Inventario.init(
    {
      id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true },
      empresa_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      descricao: { type: DataTypes.STRING(120), allowNull: false },
      escopo: { type: DataTypes.ENUM("TODOS", "CATEGORIA", "PRODUTOS"), allowNull: false },
      categoria_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      status: { type: DataTypes.ENUM("ABERTO", "FECHADO", "CANCELADO"), allowNull: false, defaultValue: "ABERTO" },
      aberto: { type: DataTypes.TINYINT.UNSIGNED, allowNull: true, defaultValue: 1 },
      aberto_por: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      aberto_em: { type: DataTypes.DATE, allowNull: false },
      encerrado_por: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      encerrado_em: { type: DataTypes.DATE, allowNull: true },
      observacao: { type: DataTypes.STRING(255), allowNull: true },
      resumo: { type: DataTypes.JSON, allowNull: true },
    },
    { sequelize, modelName: "Inventario", tableName: "inventario", underscored: true, timestamps: true },
  );
  return Inventario;
};
