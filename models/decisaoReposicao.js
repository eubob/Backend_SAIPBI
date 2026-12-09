"use strict";
const { Model, DataTypes } = require("sequelize");

module.exports = (sequelize) => {
  class DecisaoReposicao extends Model {
    static associate(models) {
      DecisaoReposicao.belongsTo(models.Empresa, { foreignKey: "empresa_id", as: "empresa" });
      DecisaoReposicao.belongsTo(models.RecomendacaoReposicao, { foreignKey: "recomendacao_id", as: "recomendacao" });
      DecisaoReposicao.belongsTo(models.Usuario, { foreignKey: "usuario_id", as: "usuario" });
      DecisaoReposicao.belongsTo(models.Compra, { foreignKey: "compra_id", as: "compra" });
    }
  }

  // Decisão humana sobre uma recomendação (FEAT 13). Só compra_id muda depois.
  DecisaoReposicao.init(
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
      empresa_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      recomendacao_id: { type: DataTypes.BIGINT.UNSIGNED, allowNull: false },
      usuario_id: { type: DataTypes.INTEGER.UNSIGNED },
      decisao: { type: DataTypes.ENUM("ACEITAR", "AJUSTAR", "REJEITAR"), allowNull: false },
      quantidade_decidida: { type: DataTypes.INTEGER.UNSIGNED },
      motivo: { type: DataTypes.STRING(255) },
      compra_id: { type: DataTypes.INTEGER.UNSIGNED },
    },
    {
      sequelize,
      modelName: "DecisaoReposicao",
      tableName: "decisao_reposicao",
      underscored: true,
      timestamps: true,
      updatedAt: false,
    },
  );
  return DecisaoReposicao;
};
