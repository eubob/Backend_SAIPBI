"use strict";
const { Model, DataTypes } = require("sequelize");

module.exports = (sequelize) => {
  class RecomendacaoReposicao extends Model {
    static associate(models) {
      RecomendacaoReposicao.belongsTo(models.Empresa, { foreignKey: "empresa_id", as: "empresa" });
      RecomendacaoReposicao.belongsTo(models.Produto, { foreignKey: "produto_id", as: "produto" });
      RecomendacaoReposicao.belongsTo(models.Fornecedor, { foreignKey: "fornecedor_id", as: "fornecedor" });
      RecomendacaoReposicao.belongsTo(models.Usuario, { foreignKey: "usuario_id", as: "usuario" });
      RecomendacaoReposicao.hasOne(models.DecisaoReposicao, { foreignKey: "recomendacao_id", as: "decisao" });
      RecomendacaoReposicao.hasMany(models.ExplicacaoRecomendacao, { foreignKey: "recomendacao_id", as: "explicacoes" });
    }
  }

  // Snapshot imutável da sugestão de um produto (FEAT 11/13): sem updated_at.
  RecomendacaoReposicao.init(
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
      empresa_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      produto_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      fornecedor_id: { type: DataTypes.INTEGER.UNSIGNED },
      usuario_id: { type: DataTypes.INTEGER.UNSIGNED },
      versao_formula: { type: DataTypes.STRING(20), allowNull: false },
      quantidade_sugerida: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      prioridade: { type: DataTypes.STRING(10), allowNull: false },
      dados: { type: DataTypes.JSON, allowNull: false },
      hash_dados: { type: DataTypes.CHAR(64), allowNull: false },
      gerada_em: { type: DataTypes.DATE, allowNull: false },
      valida_ate: { type: DataTypes.DATE, allowNull: false },
    },
    {
      sequelize,
      modelName: "RecomendacaoReposicao",
      tableName: "recomendacao_reposicao",
      underscored: true,
      timestamps: true,
      updatedAt: false,
    },
  );
  return RecomendacaoReposicao;
};
