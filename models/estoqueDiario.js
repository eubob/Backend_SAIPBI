"use strict";
const { Model, DataTypes } = require("sequelize");

/** Histórico diário derivado do razão (FEAT 07). Reprocessável; não é fonte da verdade. */
module.exports = (sequelize) => {
  class EstoqueDiario extends Model {
    static associate(models) {
      EstoqueDiario.belongsTo(models.Empresa, { foreignKey: "empresa_id", as: "empresa" });
      EstoqueDiario.belongsTo(models.Produto, { foreignKey: "produto_id", as: "produto" });
    }
  }
  const inteiro = () => ({ type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 });
  EstoqueDiario.init(
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
      empresa_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      produto_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      data: { type: DataTypes.DATEONLY, allowNull: false },
      saldo_inicial: inteiro(),
      inventario: inteiro(),
      compras: inteiro(),
      vendas: inteiro(),
      estornos: inteiro(),
      ajustes: inteiro(),
      saldo_final: inteiro(),
      custo_referencia: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
      valor_final: { type: DataTypes.DECIMAL(16, 2), allowNull: false, defaultValue: 0 },
      processado_em: { type: DataTypes.DATE, allowNull: false },
    },
    { sequelize, modelName: "EstoqueDiario", tableName: "estoque_diario", underscored: true, timestamps: false },
  );
  return EstoqueDiario;
};
