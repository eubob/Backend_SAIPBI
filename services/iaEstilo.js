"use strict";

/**
 * Regras de redação comuns às respostas da IA (relatório comercial,
 * assistente de estoque e explicação de recomendação). O destaque com
 * **negrito** é exibido no front como trecho grifado.
 */
const ESTILO_TEXTO = [
  "Escreva em português do Brasil, para um gestor de pequena empresa: linguagem simples, direta e cordial,",
  "frases curtas (até 25 palavras), voz ativa e sem jargão; explique qualquer termo técnico em poucas palavras.",
  "Comece pelo mais importante e não repita a mesma informação em campos diferentes.",
  "Sempre que afirmar algo, cite o número do contexto com a unidade (un, cx) ou em reais no formato brasileiro (R$ 1.234,56).",
  "Em ações e recomendações, o título começa com um verbo no infinitivo (Repor, Revisar, Conferir) e a justificativa diz o porquê com dados.",
  "Ordene listas de recomendações ou ações da maior para a menor prioridade.",
  "Grife com **negrito** só o essencial: a principal conclusão no texto principal e, em cada recomendação ou ação, o trecho que diz o que fazer.",
  "No máximo dois trechos grifados no texto principal e um por item; nada de outro markdown (títulos, listas, links ou tabelas).",
].join(" ");

module.exports = { ESTILO_TEXTO };
