"use strict";

/**
 * Dias de cobertura com herança produto → categoria → empresa, como as demais
 * regras de estoque. NULL herda do nível acima; o padrão da empresa é o
 * parâmetro ESTOQUE.DIAS_COBERTURA_PADRAO. Usado pela sugestão de compra.
 *
 * Observação: DDL no MySQL faz commit implícito; por isso não há transação.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const opcional = { type: Sequelize.INTEGER, allowNull: true, defaultValue: null };

    await queryInterface.addColumn("produto", "dias_cobertura", opcional);
    await queryInterface.sequelize.query(`
      ALTER TABLE produto
        ADD CONSTRAINT ck_produto_dias_cobertura CHECK (dias_cobertura BETWEEN 1 AND 365)
    `);

    await queryInterface.addColumn("categoria", "dias_cobertura_padrao", opcional);
    await queryInterface.sequelize.query(`
      ALTER TABLE categoria
        ADD CONSTRAINT ck_categoria_dias_cobertura_padrao CHECK (dias_cobertura_padrao BETWEEN 1 AND 365)
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(
      "ALTER TABLE categoria DROP CHECK ck_categoria_dias_cobertura_padrao",
    );
    await queryInterface.removeColumn("categoria", "dias_cobertura_padrao");
    await queryInterface.sequelize.query("ALTER TABLE produto DROP CHECK ck_produto_dias_cobertura");
    await queryInterface.removeColumn("produto", "dias_cobertura");
  },
};
