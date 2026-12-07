"use strict";
const { Model, DataTypes } = require("sequelize");

module.exports = (sequelize) => {
  class MovimentacaoEstoque extends Model {
    static associate(models) {
      MovimentacaoEstoque.belongsTo(models.Empresa, {
        foreignKey: "empresa_id",
        as: "empresa",
      });
      MovimentacaoEstoque.belongsTo(models.Produto, {
        foreignKey: "produto_id",
        as: "produto",
      });
      MovimentacaoEstoque.belongsTo(models.ItemEntrada, {
        foreignKey: "item_entrada_id",
        as: "item_entrada",
      });
      MovimentacaoEstoque.belongsTo(models.ItemSaida, {
        foreignKey: "item_saida_id",
        as: "item_saida",
      });
      MovimentacaoEstoque.belongsTo(models.Usuario, {
        foreignKey: "usuario_id",
        as: "usuario",
      });
    }
  }

  // Razão do estoque (append-only): sem updated_at. Entradas > 0, saídas < 0.
  MovimentacaoEstoque.init(
    {
      id: {
        type: DataTypes.BIGINT.UNSIGNED,
        primaryKey: true,
        autoIncrement: true,
      },
      empresa_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      produto_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      tipo: {
        type: DataTypes.ENUM(
          "INVENTARIO_INICIAL",
          "ENTRADA_COMPRA",
          "SAIDA_VENDA",
          "ESTORNO_VENDA",
          "AJUSTE",
        ),
        allowNull: false,
      },
      quantidade: { type: DataTypes.INTEGER, allowNull: false },
      saldo_apos: { type: DataTypes.INTEGER, allowNull: false },
      data_hora: {
        type: DataTypes.DATE,
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },
      item_entrada_id: { type: DataTypes.INTEGER.UNSIGNED },
      item_saida_id: { type: DataTypes.INTEGER.UNSIGNED },
      motivo: { type: DataTypes.STRING(255) },
      // Autor do lançamento manual (NULL nos automáticos e nos antigos).
      usuario_id: { type: DataTypes.INTEGER.UNSIGNED },
      // Evita lançar duas vezes o mesmo ajuste; única por empresa.
      chave_idempotencia: { type: DataTypes.STRING(64) },
    },
    {
      sequelize,
      modelName: "MovimentacaoEstoque",
      tableName: "movimentacao_estoque",
      underscored: true,
      timestamps: true,
      updatedAt: false,
    },
  );

  return MovimentacaoEstoque;
};
