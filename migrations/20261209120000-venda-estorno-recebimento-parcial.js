"use strict";

/**
 * FEAT 04: venda registrada pelo sistema guarda o autor e uma chave de
 * idempotência (única por empresa); o estorno guarda quem estornou e o motivo.
 * FEAT 05: compra ganha o status PARCIAL (parte dos itens já recebida).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const usuario = () => ({
      type: Sequelize.INTEGER.UNSIGNED,
      allowNull: true,
      references: { model: "usuario", key: "id" },
      onUpdate: "CASCADE",
      onDelete: "RESTRICT",
    });
    await queryInterface.addColumn("saida", "usuario_id", usuario());
    await queryInterface.addColumn("saida", "chave_idempotencia", { type: Sequelize.STRING(64), allowNull: true });
    await queryInterface.addColumn("saida", "cancelada_por", usuario());
    await queryInterface.addColumn("saida", "motivo_cancelamento", { type: Sequelize.STRING(255), allowNull: true });
    await queryInterface.addConstraint("saida", {
      fields: ["empresa_id", "chave_idempotencia"],
      type: "unique",
      name: "uq_saida_empresa_chave",
    });
    await queryInterface.changeColumn("compra", "status", {
      type: Sequelize.ENUM("PEDIDA", "PARCIAL", "RECEBIDA", "CANCELADA"),
      allowNull: false,
      defaultValue: "PEDIDA",
    });
  },

  async down(queryInterface, Sequelize) {
    // Compras PARCIAIS voltam a PEDIDA (o saldo pendente se perde no rótulo).
    await queryInterface.sequelize.query("UPDATE compra SET status = 'PEDIDA' WHERE status = 'PARCIAL'");
    await queryInterface.changeColumn("compra", "status", {
      type: Sequelize.ENUM("PEDIDA", "RECEBIDA", "CANCELADA"),
      allowNull: false,
      defaultValue: "PEDIDA",
    });
    await queryInterface.removeConstraint("saida", "uq_saida_empresa_chave");
    for (const coluna of ["motivo_cancelamento", "cancelada_por", "chave_idempotencia", "usuario_id"])
      await queryInterface.removeColumn("saida", coluna);
  },
};
