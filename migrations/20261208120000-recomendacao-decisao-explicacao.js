"use strict";

/**
 * FEAT 11 (snapshot), FEAT 12 (explicação por IA) e FEAT 13 (decisão humana).
 *
 * - `recomendacao_reposicao`: retrato imutável da sugestão de um produto no
 *   instante do cálculo (entradas, regras e origens, trânsito, fornecedor,
 *   fórmula/versão, quantidade, limitações) com prazo de validade.
 * - `decisao_reposicao`: aceitar, ajustar ou rejeitar uma recomendação, com
 *   motivo e autor. Uma decisão por recomendação; `compra_id` liga a decisão à
 *   compra gerada depois, por ação explícita.
 * - `explicacao_recomendacao`: trilha das explicações pedidas à IA (ou o
 *   fallback por regras), sempre presa ao snapshot explicado.
 *
 * DDL no MySQL faz commit implícito; por isso não há transação.
 */
const fk = (Sequelize, model, { nulo = false, onDelete = "RESTRICT" } = {}) => ({
  type: model === "recomendacao_reposicao" ? Sequelize.BIGINT.UNSIGNED : Sequelize.INTEGER.UNSIGNED,
  allowNull: nulo,
  references: { model, key: "id" },
  onUpdate: "CASCADE",
  onDelete,
});
const criado = (Sequelize) => ({
  allowNull: false,
  type: Sequelize.DATE,
  defaultValue: Sequelize.literal("CURRENT_TIMESTAMP"),
});
const OPCOES = { engine: "InnoDB", charset: "utf8mb4", collate: "utf8mb4_unicode_ci" };

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable(
      "recomendacao_reposicao",
      {
        id: { type: Sequelize.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
        empresa_id: fk(Sequelize, "empresa"),
        produto_id: fk(Sequelize, "produto"),
        fornecedor_id: fk(Sequelize, "fornecedor", { nulo: true }),
        usuario_id: fk(Sequelize, "usuario", { nulo: true, onDelete: "SET NULL" }),
        versao_formula: { type: Sequelize.STRING(20), allowNull: false },
        quantidade_sugerida: { type: Sequelize.INTEGER.UNSIGNED, allowNull: false },
        prioridade: { type: Sequelize.STRING(10), allowNull: false },
        dados: { type: Sequelize.JSON, allowNull: false },
        hash_dados: { type: Sequelize.CHAR(64), allowNull: false },
        gerada_em: { type: Sequelize.DATE, allowNull: false },
        valida_ate: { type: Sequelize.DATE, allowNull: false },
        created_at: criado(Sequelize),
      },
      OPCOES,
    );
    await queryInterface.addIndex("recomendacao_reposicao", ["empresa_id", "produto_id", "gerada_em"], {
      name: "idx_recomendacao_empresa_produto",
    });

    await queryInterface.createTable(
      "decisao_reposicao",
      {
        id: { type: Sequelize.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
        empresa_id: fk(Sequelize, "empresa"),
        recomendacao_id: fk(Sequelize, "recomendacao_reposicao"),
        usuario_id: fk(Sequelize, "usuario", { nulo: true, onDelete: "SET NULL" }),
        decisao: { type: Sequelize.ENUM("ACEITAR", "AJUSTAR", "REJEITAR"), allowNull: false },
        quantidade_decidida: { type: Sequelize.INTEGER.UNSIGNED, allowNull: true },
        motivo: { type: Sequelize.STRING(255), allowNull: true },
        compra_id: fk(Sequelize, "compra", { nulo: true, onDelete: "SET NULL" }),
        created_at: criado(Sequelize),
      },
      OPCOES,
    );
    await queryInterface.addConstraint("decisao_reposicao", {
      fields: ["recomendacao_id"],
      type: "unique",
      name: "uq_decisao_recomendacao",
    });
    await queryInterface.addIndex("decisao_reposicao", ["empresa_id", "created_at"], {
      name: "idx_decisao_empresa_data",
    });
    // Rejeitar não tem quantidade; aceitar e ajustar sempre têm.
    await queryInterface.sequelize.query(`
      ALTER TABLE decisao_reposicao
        ADD CONSTRAINT ck_decisao_quantidade CHECK (
          (decisao = 'REJEITAR' AND quantidade_decidida IS NULL)
          OR (decisao <> 'REJEITAR' AND quantidade_decidida > 0)
        )
    `);

    await queryInterface.createTable(
      "explicacao_recomendacao",
      {
        id: { type: Sequelize.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
        empresa_id: fk(Sequelize, "empresa"),
        recomendacao_id: fk(Sequelize, "recomendacao_reposicao"),
        usuario_id: fk(Sequelize, "usuario", { nulo: true, onDelete: "SET NULL" }),
        fonte: { type: Sequelize.ENUM("IA", "REGRAS"), allowNull: false },
        modelo: { type: Sequelize.STRING(100), allowNull: true },
        conteudo: { type: Sequelize.JSON, allowNull: false },
        erro: { type: Sequelize.STRING(255), allowNull: true },
        duracao_ms: { type: Sequelize.INTEGER.UNSIGNED, allowNull: true },
        created_at: criado(Sequelize),
      },
      OPCOES,
    );
    await queryInterface.addIndex("explicacao_recomendacao", ["recomendacao_id"], {
      name: "idx_explicacao_recomendacao",
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("explicacao_recomendacao");
    await queryInterface.dropTable("decisao_reposicao");
    await queryInterface.dropTable("recomendacao_reposicao");
  },
};
