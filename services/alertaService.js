"use strict";

/**
 * Alertas do sininho: falhas e riscos operacionais do estoque, derivados das
 * mesmas regras usadas nas telas (posição, sugestão de compra e compras).
 * Somente leitura; nada é gravado. O "lido" fica no navegador.
 *
 * O id de cada alerta muda quando o conjunto de produtos/compras muda, para
 * que um problema novo volte a aparecer como não lido.
 */

const { Op } = require("sequelize");
const { Compra, Fornecedor } = require("../models");
const consulta = require("./estoqueConsultaService");
const sugestaoCompra = require("./sugestaoCompraService");

const PERFIS_COMPRA = ["Administrador", "Gestor"];
const DIAS_ALERTA_REPOSICAO = 3;
const ORDEM = { ALTA: 0, MEDIA: 1, BAIXA: 2 };

/** "A, B, C e mais 2" com no máximo 3 nomes. */
function listaNomes(nomes) {
  const primeiros = nomes.slice(0, 3).join(", ");
  return nomes.length > 3 ? `${primeiros} e mais ${nomes.length - 3}` : primeiros;
}

const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
const produtos = (n) => plural(n, "produto", "produtos");

/** Acrescenta quantos já têm compra a caminho (evita pedido em dobro). */
function comTransito(lista, nomes) {
  const n = lista.filter((p) => p.em_transito > 0).length;
  if (!n) return nomes;
  const quem = n < lista.length ? `${n} já ${n === 1 ? "tem" : "têm"}` : n === 1 ? "Já tem" : "Todos já têm";
  return `${nomes}. ${quem} compra em trânsito.`;
}

const chave = (tipo, ids) => `${tipo}:${[...ids].sort((a, b) => a - b).join(",")}`;

function alertaDeProdutos(tipo, produtos, montar) {
  if (!produtos.length) return null;
  return {
    id: chave(tipo, produtos.map((p) => p.id)),
    tipo,
    quantidade: produtos.length,
    ...montar(produtos, listaNomes(produtos.map((p) => p.nome))),
  };
}

async function comprasAtrasadas(empresaId, hoje) {
  return Compra.findAll({
    attributes: ["id", "data_prevista"],
    where: { empresa_id: empresaId, status: "PEDIDA", data_prevista: { [Op.lt]: hoje } },
    include: [{ model: Fornecedor, as: "fornecedor", attributes: ["razao_social"] }],
    order: [["data_prevista", "ASC"]],
  });
}

/**
 * @param {number} empresaId
 * @param {string} perfil nome do perfil (alertas de compra só para quem compra)
 */
async function listar(empresaId, perfil, agora = new Date()) {
  const hoje = agora.toISOString().slice(0, 10);
  const podeComprar = PERFIS_COMPRA.includes(perfil);
  const [posicao, atrasadas] = await Promise.all([
    consulta.posicao(empresaId),
    comprasAtrasadas(empresaId, hoje),
  ]);
  const sugestao = podeComprar
    ? await sugestaoCompra.sugestoes(empresaId, agora, { itens: posicao })
    : null;

  const porStatus = (status) => posicao.filter((p) => p.status === status);
  const alertas = [
    alertaDeProdutos("SEM_ESTOQUE", porStatus("SEM_ESTOQUE"), (lista, nomes) => ({
      severidade: "ALTA",
      titulo: `${produtos(lista.length)} sem estoque`,
      descricao: comTransito(lista, nomes),
      link: "/app/estoque/controle?status=SEM_ESTOQUE",
    })),
    alertaDeProdutos("ABAIXO_MINIMO", porStatus("ABAIXO_MINIMO"), (lista, nomes) => ({
      severidade: "MEDIA",
      titulo: `${produtos(lista.length)} abaixo do mínimo`,
      descricao: comTransito(lista, nomes),
      link: "/app/estoque/controle?status=ABAIXO_MINIMO",
    })),
    alertaDeProdutos("ACIMA_MAXIMO", porStatus("ACIMA_MAXIMO"), (lista, nomes) => ({
      severidade: "BAIXA",
      titulo: `${produtos(lista.length)} acima do máximo`,
      descricao: `${nomes}. Capital parado em estoque.`,
      link: "/app/estoque/controle?status=ACIMA_MAXIMO",
    })),
  ];

  if (sugestao) {
    const comprar = sugestao.itens.map((i) => ({ ...i.produto, prioridade: i.prioridade }));
    alertas.push(
      alertaDeProdutos("COMPRA_SUGERIDA", comprar, (lista, nomes) => ({
        severidade: lista.some((p) => p.prioridade === "ALTA") ? "ALTA" : "MEDIA",
        titulo: `${produtos(lista.length)} ${lista.length === 1 ? "precisa" : "precisam"} de compra`,
        descricao: `${nomes}. Veja a sugestão calculada.`,
        link: "/app/estoque/sugestao-compra",
      })),
    );
    const embreve = sugestao.proximas_reposicoes
      .filter((p) => p.dias_ate_pedido <= DIAS_ALERTA_REPOSICAO)
      .map((p) => p.produto);
    alertas.push(
      alertaDeProdutos("REPOSICAO_PROXIMA", embreve, (lista, nomes) => ({
        severidade: "BAIXA",
        titulo: `${produtos(lista.length)} ${lista.length === 1 ? "atinge" : "atingem"} o ponto de pedido em até ${DIAS_ALERTA_REPOSICAO} dias`,
        descricao: nomes,
        link: "/app/estoque/sugestao-compra",
      })),
    );
  }

  // Pendência de qualidade: o saldo guardado difere do razão (F02-03).
  if (podeComprar)
    alertas.push(
      alertaDeProdutos("SALDO_DIVERGENTE", posicao.filter((p) => p.divergencia !== 0), (lista, nomes) => ({
        severidade: "ALTA",
        titulo: `${produtos(lista.length)} com saldo diferente do razão`,
        descricao: `${nomes}. A sugestão de compra ignora esses produtos até a correção.`,
        link: "/app/estoque/controle?divergencia=1",
      })),
    );

  if (atrasadas.length) {
    const fornecedores = [...new Set(atrasadas.map((c) => c.fornecedor?.razao_social).filter(Boolean))];
    alertas.push({
      id: chave("COMPRA_ATRASADA", atrasadas.map((c) => c.id)),
      tipo: "COMPRA_ATRASADA",
      quantidade: atrasadas.length,
      severidade: "MEDIA",
      titulo: `${plural(atrasadas.length, "compra", "compras")} com entrega atrasada`,
      descricao: `${listaNomes(fornecedores)}. A mais antiga era prevista para ${String(atrasadas[0].data_prevista).split("-").reverse().join("/")}.`,
      link: "/app/estoque/compras?status=PEDIDA",
    });
  }

  return {
    gerado_em: agora.toISOString(),
    alertas: alertas.filter(Boolean).sort((a, b) => ORDEM[a.severidade] - ORDEM[b.severidade]),
  };
}

module.exports = { listar, listaNomes };
