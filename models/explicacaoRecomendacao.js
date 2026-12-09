"use strict";
const { Model, DataTypes } = require("sequelize");

module.exports = (sequelize) => {
  class ExplicacaoRecomendacao extends Model {
    static associate(models) {
      ExplicacaoRecomendacao.belongsTo(models.Empresa, { foreignKey: "empresa_id", as: "empresa" });
      ExplicacaoRecomendacao.belongsTo(models.RecomendacaoReposicao, { foreignKey: "recomendacao_id", as: "recomendacao" });
      ExplicacaoRecomendacao.belongsTo(models.Usuario, { foreignKey: "usuario_id", as: "usuario" });
      ExplicacaoRecomendacao.hasMany(models.AvaliacaoExplicacao, { foreignKey: "explicacao_id", as: "avaliacoes" });
    }
  }

  // Trilha das explicações (FEAT 12): resposta da IA validada ou fallback por regras.
  ExplicacaoRecomendacao.init(
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
      empresa_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      recomendacao_id: { type: DataTypes.BIGINT.UNSIGNED, allowNull: false },
      usuario_id: { type: DataTypes.INTEGER.UNSIGNED },
      fonte: { type: DataTypes.ENUM("IA", "REGRAS"), allowNull: false },
      modelo: { type: DataTypes.STRING(100) },
      conteudo: { type: DataTypes.JSON, allowNull: false },
      erro: { type: DataTypes.STRING(255) },
      duracao_ms: { type: DataTypes.INTEGER.UNSIGNED },
    },
    {
      sequelize,
      modelName: "ExplicacaoRecomendacao",
      tableName: "explicacao_recomendacao",
      underscored: true,
      timestamps: true,
      updatedAt: false,
    },
  );
  return ExplicacaoRecomendacao;
};
