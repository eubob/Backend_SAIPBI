"use strict";

/**
 * FEAT 14: alertas operacionais persistidos e deduplicados.
 *
 * Uma linha por ocorrência de um problema (tipo + produto ou compra). Enquanto
 * o problema continua, a mesma linha é atualizada (ultimo_em, verificacoes);
 * quando some, a linha é resolvida. Se voltar depois, nasce outra ocorrência.
 *
 * Deduplicação no banco: `chave_aberta` é igual a `chave` enquanto o alerta
 * está ABERTO e NULL depois de resolvido. O índice único (empresa_id,
 * chave_aberta) impede duas ocorrências abertas do mesmo problema; o MySQL
 * aceita vários NULL, então o histórico de resolvidos é livre.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable(
      "alerta",
      {
        id: { type: Sequelize.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
        empresa_id: {
          type: Sequelize.INTEGER.UNSIGNED,
          allowNull: false,
          references: { model: "empresa", key: "id" },
          onUpdate: "CASCADE",
          onDelete: "RESTRICT",
        },
        tipo: { type: Sequelize.STRING(40), allowNull: false },
        severidade: { type: Sequelize.ENUM("ALTA", "MEDIA", "BAIXA"), allowNull: false },
        referencia_tipo: { type: Sequelize.ENUM("PRODUTO", "COMPRA"), allowNull: false },
        referencia_id: { type: Sequelize.INTEGER.UNSIGNED, allowNull: false },
        chave: { type: Sequelize.STRING(80), allowNull: false },
        chave_aberta: { type: Sequelize.STRING(80), allowNull: true },
        status: { type: Sequelize.ENUM("ABERTO", "RESOLVIDO"), allowNull: false, defaultValue: "ABERTO" },
        titulo: { type: Sequelize.STRING(160), allowNull: false },
        descricao: { type: Sequelize.STRING(255), allowNull: true },
        link: { type: Sequelize.STRING(160), allowNull: true },
        // Fatos da última verificação (saldo, trânsito, prioridade etc.).
        dados: { type: Sequelize.JSON, allowNull: true },
        primeiro_em: { type: Sequelize.DATE, allowNull: false },
        ultimo_em: { type: Sequelize.DATE, allowNull: false },
        verificacoes: { type: Sequelize.INTEGER.UNSIGNED, allowNull: false, defaultValue: 1 },
        resolvido_em: { type: Sequelize.DATE, allowNull: true },
        reconhecido_por: {
          type: Sequelize.INTEGER.UNSIGNED,
          allowNull: true,
          references: { model: "usuario", key: "id" },
          onUpdate: "CASCADE",
          onDelete: "SET NULL",
        },
        reconhecido_em: { type: Sequelize.DATE, allowNull: true },
        observacao: { type: Sequelize.STRING(255), allowNull: true },
        created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal("CURRENT_TIMESTAMP") },
        updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal("CURRENT_TIMESTAMP") },
      },
      { engine: "InnoDB", charset: "utf8mb4", collate: "utf8mb4_unicode_ci" },
    );
    await queryInterface.addConstraint("alerta", {
      fields: ["empresa_id", "chave_aberta"],
      type: "unique",
      name: "uq_alerta_aberto",
    });
    await queryInterface.addIndex("alerta", ["empresa_id", "status", "tipo"], { name: "ix_alerta_empresa_status" });
    await queryInterface.addIndex("alerta", ["empresa_id", "primeiro_em"], { name: "ix_alerta_empresa_primeiro" });
    await queryInterface.sequelize.query(`
      ALTER TABLE alerta
        ADD CONSTRAINT ck_alerta_aberto CHECK (
          (status = 'ABERTO' AND chave_aberta = chave AND resolvido_em IS NULL) OR
          (status = 'RESOLVIDO' AND chave_aberta IS NULL AND resolvido_em IS NOT NULL)
        )
    `);
  },

  async down(queryInterface) {
    await queryInterface.dropTable("alerta");
  },
};
