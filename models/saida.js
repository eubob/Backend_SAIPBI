"use strict";
const { Model, DataTypes } = require("sequelize");

module.exports = (sequelize) => {
  class Saida extends Model {
    static associate(models) {
      Saida.belongsTo(models.Empresa, {
        foreignKey: "empresa_id",
        as: "empresa",
      });
      Saida.belongsTo(models.Cliente, {
        foreignKey: "cliente_id",
        as: "cliente",
      });
      Saida.hasMany(models.ItemSaida, { foreignKey: "saida_id", as: "itens" });
      Saida.belongsTo(models.Usuario, { foreignKey: "usuario_id", as: "usuario" });
      Saida.belongsTo(models.Usuario, { foreignKey: "cancelada_por", as: "cancelador" });
    }
  }

  Saida.init(
    {
      id: {
        type: DataTypes.INTEGER.UNSIGNED,
        primaryKey: true,
        autoIncrement: true,
      },
      empresa_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      cliente_id: { type: DataTypes.INTEGER.UNSIGNED },
      tipo: {
        type: DataTypes.ENUM("VENDA"),
        allowNull: false,
        defaultValue: "VENDA",
      },
      data_hora: {
        type: DataTypes.DATE,
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },
      status: {
        type: DataTypes.ENUM("REGISTRADA", "CANCELADA"),
        allowNull: false,
        defaultValue: "REGISTRADA",
      },
      cancelada_em: { type: DataTypes.DATE },
      observacao: { type: DataTypes.STRING(500) },
      // FEAT 04: autor, chave contra lançamento duplicado e dados do estorno.
      usuario_id: { type: DataTypes.INTEGER.UNSIGNED },
      chave_idempotencia: { type: DataTypes.STRING(64) },
      cancelada_por: { type: DataTypes.INTEGER.UNSIGNED },
      motivo_cancelamento: { type: DataTypes.STRING(255) },
    },
    {
      sequelize,
      modelName: "Saida",
      tableName: "saida",
      underscored: true,
      timestamps: true,
    },
  );

  return Saida;
};
