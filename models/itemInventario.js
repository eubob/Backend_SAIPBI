"use strict";
const { Model, DataTypes } = require("sequelize");

/** Produto de um inventário: contagem, saldo na hora da contagem e decisão. */
module.exports = (sequelize) => {
  class ItemInventario extends Model {
    static associate(models) {
      ItemInventario.belongsTo(models.Inventario, { foreignKey: "inventario_id", as: "inventario" });
      ItemInventario.belongsTo(models.Produto, { foreignKey: "produto_id", as: "produto" });
      ItemInventario.belongsTo(models.Usuario, { foreignKey: "contado_por", as: "contador" });
      ItemInventario.belongsTo(models.Usuario, { foreignKey: "decidido_por", as: "decisor" });
      ItemInventario.belongsTo(models.MovimentacaoEstoque, { foreignKey: "movimentacao_id", as: "movimentacao" });
    }
  }
  ItemInventario.init(
    {
      id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true },
      inventario_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      produto_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      status: {
        type: DataTypes.ENUM("PENDENTE", "CONTADO", "RECONTAR", "APROVADO", "MANTIDO", "NAO_CONTADO"),
        allowNull: false,
        defaultValue: "PENDENTE",
      },
      quantidade_contada: { type: DataTypes.INTEGER, allowNull: true },
      saldo_na_contagem: { type: DataTypes.INTEGER, allowNull: true },
      contagens: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
      contado_por: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      contado_em: { type: DataTypes.DATE, allowNull: true },
      decidido_por: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      decidido_em: { type: DataTypes.DATE, allowNull: true },
      observacao: { type: DataTypes.STRING(255), allowNull: true },
      movimentacao_id: { type: DataTypes.BIGINT.UNSIGNED, allowNull: true },
    },
    { sequelize, modelName: "ItemInventario", tableName: "item_inventario", underscored: true, timestamps: true },
  );
  return ItemInventario;
};
