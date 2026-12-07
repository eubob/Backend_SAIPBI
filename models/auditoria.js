"use strict";
const { Model, DataTypes } = require("sequelize");

module.exports = (sequelize) => {
  class Auditoria extends Model {
    static associate(models) {
      Auditoria.belongsTo(models.Empresa, { foreignKey: "empresa_id", as: "empresa" });
      Auditoria.belongsTo(models.Usuario, { foreignKey: "usuario_id", as: "usuario" });
    }
  }

  // Trilha de auditoria (append-only): sem updated_at.
  Auditoria.init(
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
      empresa_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      usuario_id: { type: DataTypes.INTEGER.UNSIGNED },
      acao: { type: DataTypes.STRING(60), allowNull: false },
      entidade: { type: DataTypes.STRING(40), allowNull: false },
      entidade_id: { type: DataTypes.BIGINT.UNSIGNED },
      descricao: { type: DataTypes.STRING(255), allowNull: false },
      dados: { type: DataTypes.JSON },
    },
    {
      sequelize,
      modelName: "Auditoria",
      tableName: "auditoria",
      underscored: true,
      timestamps: true,
      updatedAt: false,
    },
  );

  return Auditoria;
};
