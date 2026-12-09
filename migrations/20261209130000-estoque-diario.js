"use strict";

/**
 * FEAT 07: histórico diário do estoque por produto, derivado do razão de
 * movimentações e reprocessável por empresa e período. É uma tabela de
 * leitura analítica: o razão continua sendo a fonte da verdade.
 *
 * Por dia (UTC): saldo inicial, movimentos por natureza e saldo final, com
 * a identidade saldo_final = saldo_inicial + inventário + compras − vendas +
 * estornos + ajustes garantida por CHECK.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const inteiro = () => ({ type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 });
    await queryInterface.createTable(
      "estoque_diario",
      {
        id: { type: Sequelize.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
        empresa_id: {
          type: Sequelize.INTEGER.UNSIGNED,
          allowNull: false,
          references: { model: "empresa", key: "id" },
          onUpdate: "CASCADE",
          onDelete: "RESTRICT",
        },
        produto_id: {
          type: Sequelize.INTEGER.UNSIGNED,
          allowNull: false,
          references: { model: "produto", key: "id" },
          onUpdate: "CASCADE",
          onDelete: "RESTRICT",
        },
        data: { type: Sequelize.DATEONLY, allowNull: false },
        saldo_inicial: inteiro(),
        inventario: inteiro(),
        compras: inteiro(),
        vendas: inteiro(),
        estornos: inteiro(),
        ajustes: inteiro(),
        saldo_final: inteiro(),
        // Custo de referência do produto no momento do processamento (não histórico).
        custo_referencia: { type: Sequelize.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
        valor_final: { type: Sequelize.DECIMAL(16, 2), allowNull: false, defaultValue: 0 },
        processado_em: { type: Sequelize.DATE, allowNull: false },
      },
      { engine: "InnoDB", charset: "utf8mb4", collate: "utf8mb4_unicode_ci" },
    );
    await queryInterface.addConstraint("estoque_diario", {
      fields: ["empresa_id", "produto_id", "data"],
      type: "unique",
      name: "uq_estoque_diario_produto_data",
    });
    await queryInterface.addIndex("estoque_diario", ["empresa_id", "data"], { name: "ix_estoque_diario_empresa_data" });
    await queryInterface.sequelize.query(`
      ALTER TABLE estoque_diario
        ADD CONSTRAINT ck_estoque_diario_identidade CHECK (
          saldo_final = saldo_inicial + inventario + compras - vendas + estornos + ajustes
        ),
        ADD CONSTRAINT ck_estoque_diario_sinais CHECK (
          inventario >= 0 AND compras >= 0 AND vendas >= 0 AND estornos >= 0
        )
    `);
  },

  async down(queryInterface) {
    await queryInterface.dropTable("estoque_diario");
  },
};
