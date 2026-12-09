"use strict";

/**
 * FEAT 16: avaliação humana das explicações da IA, com os critérios definidos
 * antes da validação (plano, seção 9.2): aderência aos parâmetros, correção
 * factual, clareza, ausência de invenções e utilidade para a decisão, em
 * escala de 1 a 5. Um avaliador avalia cada explicação uma única vez.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const nota = () => ({ type: Sequelize.TINYINT.UNSIGNED, allowNull: false });
    await queryInterface.createTable(
      "avaliacao_explicacao",
      {
        id: { type: Sequelize.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
        empresa_id: {
          type: Sequelize.INTEGER.UNSIGNED,
          allowNull: false,
          references: { model: "empresa", key: "id" },
          onUpdate: "CASCADE",
          onDelete: "RESTRICT",
        },
        explicacao_id: {
          type: Sequelize.BIGINT.UNSIGNED,
          allowNull: false,
          references: { model: "explicacao_recomendacao", key: "id" },
          onUpdate: "CASCADE",
          onDelete: "RESTRICT",
        },
        usuario_id: {
          type: Sequelize.INTEGER.UNSIGNED,
          allowNull: false,
          references: { model: "usuario", key: "id" },
          onUpdate: "CASCADE",
          onDelete: "RESTRICT",
        },
        aderencia: nota(),
        correcao: nota(),
        clareza: nota(),
        sem_invencao: nota(),
        utilidade: nota(),
        comentario: { type: Sequelize.STRING(500), allowNull: true },
        created_at: {
          allowNull: false,
          type: Sequelize.DATE,
          defaultValue: Sequelize.literal("CURRENT_TIMESTAMP"),
        },
      },
      { engine: "InnoDB", charset: "utf8mb4", collate: "utf8mb4_unicode_ci" },
    );
    await queryInterface.addConstraint("avaliacao_explicacao", {
      fields: ["explicacao_id", "usuario_id"],
      type: "unique",
      name: "uq_avaliacao_explicacao_usuario",
    });
    await queryInterface.sequelize.query(`
      ALTER TABLE avaliacao_explicacao
        ADD CONSTRAINT ck_avaliacao_notas CHECK (
          aderencia BETWEEN 1 AND 5 AND correcao BETWEEN 1 AND 5 AND clareza BETWEEN 1 AND 5
          AND sem_invencao BETWEEN 1 AND 5 AND utilidade BETWEEN 1 AND 5
        )
    `);
  },

  async down(queryInterface) {
    await queryInterface.dropTable("avaliacao_explicacao");
  },
};
