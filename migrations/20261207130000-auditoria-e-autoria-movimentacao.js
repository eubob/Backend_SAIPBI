"use strict";

/**
 * FEAT 06 (auditoria) e FEAT 03 (operações de estoque).
 *
 * - `auditoria`: trilha append-only de quem fez o quê, em qual empresa, quando
 *   e sobre qual registro, com os dados enviados já sem segredos.
 * - `movimentacao_estoque.usuario_id`: autor do lançamento manual (ajuste,
 *   saldo inicial). Lançamentos antigos e automáticos ficam NULL.
 * - `movimentacao_estoque.chave_idempotencia`: impede lançar duas vezes o mesmo
 *   ajuste (clique duplo, reenvio após falha de rede). Única por empresa;
 *   NULL não conflita (MySQL permite vários NULL num índice único).
 *
 * DDL no MySQL faz commit implícito; por isso não há transação.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable(
      "auditoria",
      {
        id: { type: Sequelize.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
        empresa_id: {
          type: Sequelize.INTEGER.UNSIGNED,
          allowNull: false,
          references: { model: "empresa", key: "id" },
          onUpdate: "CASCADE",
          onDelete: "RESTRICT",
        },
        usuario_id: {
          type: Sequelize.INTEGER.UNSIGNED,
          allowNull: true,
          references: { model: "usuario", key: "id" },
          onUpdate: "CASCADE",
          onDelete: "SET NULL",
        },
        acao: { type: Sequelize.STRING(60), allowNull: false },
        entidade: { type: Sequelize.STRING(40), allowNull: false },
        entidade_id: { type: Sequelize.BIGINT.UNSIGNED, allowNull: true },
        descricao: { type: Sequelize.STRING(255), allowNull: false },
        dados: { type: Sequelize.JSON, allowNull: true },
        created_at: {
          allowNull: false,
          type: Sequelize.DATE,
          defaultValue: Sequelize.literal("CURRENT_TIMESTAMP"),
        },
      },
      { engine: "InnoDB", charset: "utf8mb4", collate: "utf8mb4_unicode_ci" },
    );
    await queryInterface.addIndex("auditoria", ["empresa_id", "created_at"], {
      name: "idx_auditoria_empresa_data",
    });
    await queryInterface.addIndex("auditoria", ["empresa_id", "entidade", "entidade_id"], {
      name: "idx_auditoria_entidade",
    });

    await queryInterface.addColumn("movimentacao_estoque", "usuario_id", {
      type: Sequelize.INTEGER.UNSIGNED,
      allowNull: true,
      references: { model: "usuario", key: "id" },
      onUpdate: "CASCADE",
      onDelete: "SET NULL",
    });
    await queryInterface.addColumn("movimentacao_estoque", "chave_idempotencia", {
      type: Sequelize.STRING(64),
      allowNull: true,
    });
    await queryInterface.addConstraint("movimentacao_estoque", {
      fields: ["empresa_id", "chave_idempotencia"],
      type: "unique",
      name: "uq_mov_empresa_chave_idempotencia",
    });
  },

  async down(queryInterface) {
    await queryInterface.removeConstraint("movimentacao_estoque", "uq_mov_empresa_chave_idempotencia");
    await queryInterface.removeColumn("movimentacao_estoque", "chave_idempotencia");
    await queryInterface.removeColumn("movimentacao_estoque", "usuario_id");
    await queryInterface.dropTable("auditoria");
  },
};
