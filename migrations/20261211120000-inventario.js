"use strict";

/**
 * Inventário por contagem (complemento da FEAT 03).
 *
 * inventario: uma sessão de contagem (ABERTO → FECHADO ou CANCELADO).
 *   `aberto` é 1 enquanto ABERTO e NULL depois; o índice único
 *   (empresa_id, aberto) impede dois inventários abertos na mesma empresa.
 * item_inventario: um produto do inventário. Guarda a quantidade contada e o
 *   saldo do sistema no momento da contagem; a decisão do gestor (APROVADO,
 *   que lança a diferença no razão, ou MANTIDO) e o lançamento gerado.
 */

module.exports = {
  async up(queryInterface, Sequelize) {
    const usuario = (allowNull = true) => ({
      type: Sequelize.INTEGER.UNSIGNED,
      allowNull,
      references: { model: "usuario", key: "id" },
      onUpdate: "CASCADE",
      onDelete: allowNull ? "SET NULL" : "RESTRICT",
    });
    const timestamps = {
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal("CURRENT_TIMESTAMP") },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal("CURRENT_TIMESTAMP") },
    };
    const opcoes = { engine: "InnoDB", charset: "utf8mb4", collate: "utf8mb4_unicode_ci" };

    await queryInterface.createTable(
      "inventario",
      {
        id: { type: Sequelize.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true },
        empresa_id: {
          type: Sequelize.INTEGER.UNSIGNED,
          allowNull: false,
          references: { model: "empresa", key: "id" },
          onUpdate: "CASCADE",
          onDelete: "RESTRICT",
        },
        descricao: { type: Sequelize.STRING(120), allowNull: false },
        escopo: { type: Sequelize.ENUM("TODOS", "CATEGORIA", "PRODUTOS"), allowNull: false },
        categoria_id: {
          type: Sequelize.INTEGER.UNSIGNED,
          allowNull: true,
          references: { model: "categoria", key: "id" },
          onUpdate: "CASCADE",
          onDelete: "SET NULL",
        },
        status: { type: Sequelize.ENUM("ABERTO", "FECHADO", "CANCELADO"), allowNull: false, defaultValue: "ABERTO" },
        aberto: { type: Sequelize.TINYINT.UNSIGNED, allowNull: true, defaultValue: 1 },
        aberto_por: usuario(false),
        aberto_em: { type: Sequelize.DATE, allowNull: false },
        encerrado_por: usuario(),
        encerrado_em: { type: Sequelize.DATE, allowNull: true },
        observacao: { type: Sequelize.STRING(255), allowNull: true },
        // Retrato do fechamento (acurácia, diferenças), para não recalcular.
        resumo: { type: Sequelize.JSON, allowNull: true },
        ...timestamps,
      },
      opcoes,
    );
    await queryInterface.addConstraint("inventario", {
      fields: ["empresa_id", "aberto"],
      type: "unique",
      name: "uq_inventario_um_aberto",
    });
    await queryInterface.sequelize.query(`
      ALTER TABLE inventario ADD CONSTRAINT ck_inventario_aberto CHECK (
        (status = 'ABERTO' AND aberto = 1) OR (status <> 'ABERTO' AND aberto IS NULL)
      )
    `);

    await queryInterface.createTable(
      "item_inventario",
      {
        id: { type: Sequelize.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true },
        inventario_id: {
          type: Sequelize.INTEGER.UNSIGNED,
          allowNull: false,
          references: { model: "inventario", key: "id" },
          onUpdate: "CASCADE",
          onDelete: "CASCADE",
        },
        produto_id: {
          type: Sequelize.INTEGER.UNSIGNED,
          allowNull: false,
          references: { model: "produto", key: "id" },
          onUpdate: "CASCADE",
          onDelete: "RESTRICT",
        },
        status: {
          type: Sequelize.ENUM("PENDENTE", "CONTADO", "RECONTAR", "APROVADO", "MANTIDO", "NAO_CONTADO"),
          allowNull: false,
          defaultValue: "PENDENTE",
        },
        quantidade_contada: { type: Sequelize.INTEGER, allowNull: true },
        saldo_na_contagem: { type: Sequelize.INTEGER, allowNull: true },
        contagens: { type: Sequelize.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
        contado_por: usuario(),
        contado_em: { type: Sequelize.DATE, allowNull: true },
        decidido_por: usuario(),
        decidido_em: { type: Sequelize.DATE, allowNull: true },
        observacao: { type: Sequelize.STRING(255), allowNull: true },
        movimentacao_id: {
          type: Sequelize.BIGINT.UNSIGNED,
          allowNull: true,
          references: { model: "movimentacao_estoque", key: "id" },
          onUpdate: "CASCADE",
          onDelete: "RESTRICT",
        },
        ...timestamps,
      },
      opcoes,
    );
    await queryInterface.addConstraint("item_inventario", {
      fields: ["inventario_id", "produto_id"],
      type: "unique",
      name: "uq_item_inventario_produto",
    });
    await queryInterface.sequelize.query(`
      ALTER TABLE item_inventario ADD CONSTRAINT ck_item_inventario_contagem CHECK (
        quantidade_contada IS NULL OR (quantidade_contada >= 0 AND saldo_na_contagem IS NOT NULL)
      )
    `);
  },

  async down(queryInterface) {
    await queryInterface.dropTable("item_inventario");
    await queryInterface.dropTable("inventario");
  },
};
