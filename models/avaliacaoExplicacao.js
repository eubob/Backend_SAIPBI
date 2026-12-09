"use strict";
const { Model, DataTypes } = require("sequelize");

module.exports = (sequelize) => {
  class AvaliacaoExplicacao extends Model {
    static associate(models) {
      AvaliacaoExplicacao.belongsTo(models.Empresa, { foreignKey: "empresa_id", as: "empresa" });
      AvaliacaoExplicacao.belongsTo(models.ExplicacaoRecomendacao, { foreignKey: "explicacao_id", as: "explicacao" });
      AvaliacaoExplicacao.belongsTo(models.Usuario, { foreignKey: "usuario_id", as: "usuario" });
    }
  }

  // Avaliação humana de uma explicação da IA (FEAT 16), notas de 1 a 5.
  // Um objeto por coluna: o Sequelize altera a definição recebida.
  const nota = () => ({ type: DataTypes.TINYINT.UNSIGNED, allowNull: false });
  AvaliacaoExplicacao.init(
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
      empresa_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      explicacao_id: { type: DataTypes.BIGINT.UNSIGNED, allowNull: false },
      usuario_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      aderencia: nota(),
      correcao: nota(),
      clareza: nota(),
      sem_invencao: nota(),
      utilidade: nota(),
      comentario: { type: DataTypes.STRING(500) },
    },
    {
      sequelize,
      modelName: "AvaliacaoExplicacao",
      tableName: "avaliacao_explicacao",
      underscored: true,
      timestamps: true,
      updatedAt: false,
    },
  );
  return AvaliacaoExplicacao;
};
