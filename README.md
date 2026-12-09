# SAIPBI

Backend Node/Express/Sequelize.
## Execução

Configurar .env conforme .env.example, com banco já provisionado, JWT_SECRET e PORT. Executar `npm ci` se as dependências ainda não estiverem instaladas e `npm run dev` para iniciar. O ambiente inspecionado usa porta 8080; o prefixo principal é `/api/v1`. O alias legado permanece disponível.

Migrations: `npm run db:migrate` somente quando houver migrations pendentes no ambiente pretendido, após backup. A migration `20261124120000-regras-estoque-herdadas` torna `produto.estoque_minimo` opcional (valores existentes preservados), acrescenta máximo/segurança ao produto, padrões à categoria e `multiplo_compra` ao vínculo produto × fornecedor. Seu `down` remove essas colunas e converte mínimos NULL em 0.

Seeders inserem dados de demonstração (empresa, perfis, usuários com senha `1234` e parâmetros). Usam INSERT IGNORE pela chave única: repetir não duplica nem sobrescreve valores ajustados. Não usar db:reset sobre dados a preservar.

## Dados de desenvolvimento

`npm run db:seed:dev` gera dados **sintéticos** para uma empresa existente (padrão: documento `00000000000191`, a empresa demo; outra via `SEED_EMPRESA_DOCUMENTO`). Cria 5 categorias, 4 fornecedores, 8 clientes, 15 produtos (SKU `DEV-…`) com fornecedores e 24 meses de histórico: saldo inicial, compras (recebidas, em trânsito e canceladas), recebimentos, vendas com sazonalidade (verão, inverno e Natal), cancelamentos com estorno e ajustes de perda. O razão fecha com `produto.estoque_atual`.

- Fica em `seeders/dev/` e **não** roda com `npm run db:seed`.
- Bloqueado com `NODE_ENV=production`; é determinístico e idempotente (não insere de novo se já houver SKUs `DEV-`).
- `npm run db:seed:dev:undo` remove somente o que ele criou (SKUs `DEV-` e registros marcados com `[DEV]`).
- Não misturar com histórico real de produção: os dados servem para desenvolver telas e testar métodos, não para comprovar previsões.

## APIs de leitura (estoque e vendas)

Somente leitura, para todos os perfis autenticados: `GET /estoque/resumo`, `/estoque/posicao`, `/estoque/movimentacoes` (filtros combináveis `direcao` ENTRADA/SAIDA, `tipo`, `produto_id`, `inicio`, `fim`, `busca`; paginação `pagina`/`por_pagina`), `GET /vendas` (`status`, `inicio`, `fim`, `limite`) e `/vendas/indicadores`. Quantidades de unidades diferentes não são somadas; valores de estoque são gerenciais (saldo × custo de referência).

## Regras de estoque (herança)

Mínimo, máximo e segurança seguem produto → categoria → empresa: NULL herda do nível acima e zero é explícito. A empresa define `ESTOQUE.ESTOQUE_MINIMO_PADRAO` e `ESTOQUE.ESTOQUE_SEGURANCA_PADRAO`; não há máximo de empresa (sem máximo no produto/categoria = sem limite). As respostas de produto incluem `regras_estoque` com valor efetivo e origem. Alterações de produto, categoria ou parâmetro que deixariam algum produto com máximo efetivo menor que o mínimo ou a segurança são recusadas (400/409) e nada é gravado.

## Sugestão de compra (recomendação de reposição)

`GET /estoque/sugestoes-compra` calcula, sem gravar nada, o que comprar: consumo médio (vendas líquidas dos últimos 90 dias), posição (saldo + compras PEDIDAS), ponto de pedido = máx(mínimo, segurança + consumo × prazo do fornecedor) e estoque alvo = máx(mínimo, segurança + consumo × (prazo + dias de cobertura)), limitado ao máximo. A quantidade respeita lote mínimo e múltiplo do fornecedor principal (sem principal: menor prazo e custo). Cada item traz prioridade, motivos em texto e avisos. `proximas_reposicoes` lista os produtos que atingem o ponto de pedido dentro dos dias de cobertura.

`POST /compras/da-sugestao` (Administrador e Gestor) gera uma compra PEDIDA por fornecedor com os itens confirmados pelo gestor. O saldo não muda: os itens passam a contar como em trânsito.

Dias de cobertura seguem a mesma herança produto → categoria → empresa (`produto.dias_cobertura`, `categoria.dias_cobertura_padrao`, parâmetro `ESTOQUE.DIAS_COBERTURA_PADRAO`), criados pela migration `20261207120000-dias-cobertura-herdados`. O assistente de IA recebe as sugestões calculadas e as explica, sem recalcular quantidades.

## Compras: recebimento e cancelamento

`GET /compras` (todos os perfis; filtro `status` PEDIDA/RECEBIDA/CANCELADA) lista as compras com itens, valor, atraso e data de recebimento. `POST /compras/:id/receber` (Administrador e Gestor; `data_recebimento` opcional, padrão hoje, nunca futura nem anterior ao pedido) faz o recebimento **total** numa transação: cria a entrada e os itens de entrada, um lançamento ENTRADA_COMPRA por item no razão (`saldo_apos` com o produto bloqueado), atualiza `produto.estoque_atual` e marca a compra como RECEBIDA. Receber de novo responde 409. `POST /compras/:id/cancelar` (`motivo` opcional) só vale para compras PEDIDAS e não altera estoque. Recebimento parcial continua pendente (F25).

## Importação de produtos por planilha

`POST /produtos/importar` (Administrador e Gestor; até 1000 linhas, corpo JSON de até 1 MB) recebe `{ linhas, confirmar }`. O front lê o `.xlsx` ou `.csv` no navegador (sem dependências externas) e envia as linhas já mapeadas pelo cabeçalho; o modelo para download está na tela. Com `confirmar: false` nada é gravado e a resposta traz, por linha, a ação (CRIAR, ATUALIZAR, SEM_ALTERACAO ou ERRO), os erros e os avisos. Com `confirmar: true` tudo é conferido de novo e as linhas válidas são gravadas numa única transação; as com erro são ignoradas. O SKU identifica o produto (sem diferenciar maiúsculas). Em produto existente, célula vazia mantém o valor atual. Regras de estoque vazias em produto novo herdam da categoria/empresa. Categorias inexistentes são criadas, mas só se alguma linha válida as usar. `Saldo inicial` vale só para produto novo e vira um lançamento INVENTARIO_INICIAL no razão; em produto existente é ignorado com aviso, pois o saldo só muda por movimentação.

## Alertas (sininho)

`GET /alertas` (todos os perfis) devolve alertas agregados e sem gravar nada: produtos sem estoque, abaixo do mínimo e acima do máximo (avisando quando já há compra em trânsito) e compras PEDIDAS com entrega atrasada. Para Administrador e Gestor também: produtos que precisam de compra (da sugestão) e os que atingem o ponto de pedido em até 3 dias. O id de cada alerta muda quando o conjunto de produtos/compras muda; o front guarda os lidos no navegador, por usuário, e atualiza a cada 5 minutos.

## Ajustes de estoque e saldo inicial (FEAT 03)

`POST /estoque/ajustes` (Administrador e Gestor) recebe `{ produto_id, operacao, quantidade, motivo, observacao, chave_idempotencia }`:

- **Operações:** `ENTRADA` soma, `SAIDA` subtrai, `CONTAGEM` recebe o saldo contado e lança a diferença. As três viram um lançamento AJUSTE no razão. `SALDO_INICIAL` vira INVENTARIO_INICIAL e só vale para produto **sem nenhuma movimentação**; também resolve cadastros antigos com saldo digitado e sem razão.
- **Motivo:** obrigatório fora do saldo inicial. A lista vem de `GET /estoque/motivos-ajuste`; `OUTRO` exige observação. O lançamento guarda o motivo em texto e o autor (`movimentacao_estoque.usuario_id`).
- **Bloqueios (409):** produto inativo; resultado negativo (salvo com `ESTOQUE.PERMITIR_SALDO_NEGATIVO=true`); contagem igual ao saldo; saldo do cadastro diferente do razão.
- **Idempotência:** `chave_idempotencia` (8 a 64 caracteres) é única por empresa. Reenviar a mesma chave devolve o lançamento original com `repetido: true` e status 200, também em envios simultâneos. A mesma chave com outro produto responde 409. A tela gera a chave ao abrir o diálogo e a reaproveita nas novas tentativas.
- **Transação:** produto bloqueado (FOR UPDATE), lançamento, saldo e auditoria são gravados juntos.

O Operador ainda não registra ajustes (o fluxo de solicitação e aprovação é uma etapa futura). Inventário por lote (abrir, contar vários produtos, aprovar) também fica para depois; hoje a contagem é feita produto a produto.

## Saldo × razão (F02-03)

`produto.estoque_atual` é um cache; a fonte da verdade é a soma de `movimentacao_estoque`.

- `GET /estoque/posicao` traz `saldo_razao` e `divergencia` (saldo − razão); `/estoque/resumo` traz `divergentes`.
- Produto divergente fica fora da sugestão de compra (aparece em `bloqueados`) e não aceita ajuste.
- Gera o alerta SALDO_DIVERGENTE para Administrador e Gestor.
- `POST /estoque/produtos/:id/reconciliar` (somente Administrador) acerta o saldo para a soma do razão e registra na auditoria. Se o físico for outro, faz-se uma contagem depois.

## Auditoria (FEAT 06)

A tabela `auditoria` (migration `20261207130000-auditoria-e-autoria-movimentacao`, que também cria `usuario_id` e `chave_idempotencia` no razão) guarda ator, empresa, ação, entidade, id, descrição, dados e data. Os dados passam por um filtro: chaves como senha, token, secret, api_key e authorization viram `[omitido]`, textos e listas longas são resumidos, e o JSON é limitado a 8 KB.

- **Estoque:** ajuste, saldo inicial e reconciliação gravam na mesma transação do lançamento.
- **Cadastros e compras:** o middleware `auditar` registra as escritas com sucesso (2xx) depois da resposta, fora da transação da escrita. Cobre usuários, empresa, categorias, clientes, fornecedores, produtos (incluindo importação e fornecedores do produto), parâmetros e compras (criação, da sugestão, recebimento e cancelamento). Se a gravação da auditoria falhar, o erro vai para o log e a escrita é mantida.
- **Consulta:** `GET /auditoria` (Administrador e Gestor; só a própria empresa) é paginado e aceita os filtros `entidade`, `acao`, `usuario_id`, `entidade_id`, `inicio`/`fim` e `busca`.

## IA (OpenRouter)

`OPENROUTER_API_KEY` fica apenas no servidor; `OPENROUTER_MODEL` escolhe o modelo. Sem chave, a rota responde 503 tipado e o restante do sistema continua disponível. `IA_MODO_DEMO=true` só vale com `NODE_ENV=development` e marca os dados como sintéticos.

## Verificação

- `npm run lint`: verificação de sintaxe JavaScript.
- `npm run test:unit`: contratos HTTP das duas tarefas do ciclo, usando doubles de ORM e sem escrita no banco.
- `npm run test:isolamento`: isolamento entre empresas (multi-tenant) num MySQL real. **Apaga e recria** o banco `<DB_NAME>_test` (ou `DB_NAME_TEST`, que precisa terminar em `_test`) pelas migrations; o banco principal não é tocado. Cria as empresas A e B com usuários, categorias, fornecedores, clientes, produtos, vínculos, compra atrasada, venda e movimentações, e autentica como A para verificar:
  - **Leitura:** as 17 consultas (cadastros, usuários, empresa, parâmetros, compras, estoque, sugestão de compra, vendas, alertas e contextos de IA) não trazem dados de B, e trazem os de A. O mesmo vale no sentido contrário.
  - **Filtros e busca por id:** um filtro com id de B volta vazio, e buscar por id um registro de B responde 404.
  - **Alteração e exclusão:** responde 404 para registros de B (cadastros, vínculos produto–fornecedor, usuários, recebimento e cancelamento de compra), e os dados de B continuam idênticos, conferidos linha a linha.
  - **Referências cruzadas:** referências a categoria, fornecedor ou produto de B em cadastros, vínculos e compras de A são recusadas.
  - **`empresa_id` no corpo da requisição:** é ignorado.
  - **Importação por planilha:** só enxerga SKUs e categorias da própria empresa.
  - **SKU:** é único por empresa.
  - **Empresa inativa:** os usuários dela perdem o acesso.

  O mesmo comando roda `tests/integration/estoque-operacoes.test.js`, que cobre:
  - **Ajustes:** entrada, saída e contagem com saldo, razão, autor e auditoria conferidos.
  - **Idempotência:** inclusive com envios simultâneos.
  - **Validações e bloqueios:** motivo obrigatório, OUTRO sem observação, saldo negativo, produto inativo, permissões e produto de outra empresa.
  - **Saldo inicial:** inclusive em cadastro antigo sem razão.
  - **Divergência:** aparece na posição, no resumo, nos alertas e em `bloqueados`; ajuste bloqueado; reconciliação só por Administrador.
  - **Auditoria:** cadastros auditados sem a senha; consulta por perfil, empresa e período.

  A preparação comum fica em `tests/integration/apoio.js`.
  
  O usuário do banco precisa poder criar e apagar bancos. Os tokens são assinados no próprio teste, então senha e login não são testados aqui. Para conferir que o teste pega vazamento, basta remover o filtro `empresa_id` de uma consulta e rodar de novo.
- `node scripts/verify-api-readonly.js`: requer banco local configurado e usuários ativos; verifica leituras e rejeições de escrita, sem mutações.
- `node scripts/export-schema.js`: exporta metadados locais para database.dbml e docs/evidencias/schema-real.json.

O script de integração assina JWTs localmente usando a configuração do servidor e não testa senha/login. Não usar sua evidência como substituto de E2E completo; o isolamento A/B real é coberto por `npm run test:isolamento`.

 Schema observado: [database.dbml](database.dbml). O SQL gerado em evidências serve para validar sintaxe DBML; CHECKs/defaults/colunas geradas em notas impedem tratá-lo como dump fiel para restauração.

### Relatório comercial

`GET /vendas/relatorio?inicio&fim` (Administrador e Gestor; sem datas, últimos 30 dias; até 366 dias) alimenta a Visão Geral Comercial, Vendas por Período e Desempenho por Vendedor. Traz indicadores do período (vendas registradas, faturamento bruto, ticket médio, clientes identificados, estornos à parte), a comparação com o período anterior de mesmo tamanho, o faturamento de cada dia (dias sem venda zerados), vendedores (usuário que registrou a venda; não há cadastro de vendedores nem metas), os 10 produtos e os 5 clientes de maior faturamento e as últimas vendas. A tela de Pedidos, que era só demonstração, foi removida: no sistema a venda registrada é o pedido.

`GET /vendas/abc?dimensao=PRODUTO|CLIENTE|VENDEDOR&inicio&fim` (Administrador e Gestor) é a Curva ABC comercial: classifica pelo faturamento das vendas registradas, com os mesmos limites da curva de estoque (`ANALYTICS.ABC_LIMITE_A/B`) e a mesma janela padrão (`ANALYTICS.JANELA_HISTORICO_DIAS`). Só entra quem teve venda no período; vendas sem cliente (ou sem usuário) ficam fora da curva e aparecem em `nao_identificado`.

### Estilo das respostas da IA

Os três usos da IA (relatório comercial, assistente de estoque e explicação de recomendação) recebem as mesmas regras de redação de `services/iaEstilo.js`: frases curtas e diretas, números citados com unidade ou em reais, ações começando por verbo, listas da maior para a menor prioridade e no máximo dois trechos grifados com `**negrito**`. O front exibe esses trechos grifados e destaca a recomendação principal.

### Simular acesso (somente leitura)

`POST /usuarios/:id/simular` (Administrador) devolve um token de 1 hora para ver o sistema como outro usuário ativo da mesma empresa (Gestor ou Operador). Com esse token o usuário é o simulado, com as permissões dele, mas o middleware de autenticação recusa qualquer escrita (só GET) com 403. `/auth/me` informa `simulacao` (quem simula e quando expira). O token deixa de valer se o Administrador for inativado ou perder o perfil. O início fica na auditoria (`USUARIO.SIMULAR`).

### Inventário por contagem

Tabelas `inventario` e `item_inventario` (migration `20261211120000-inventario`). Rotas em `/inventarios`:

| Rota | Quem | O que faz |
|---|---|---|
| `GET /inventarios`, `GET /inventarios/:id` | todos | Lista e detalhe. Com o inventário aberto, o Operador recebe a contagem cega (sem saldo do sistema, diferença ou acurácia). |
| `POST /inventarios` | gestão | Abre com `escopo` TODOS, CATEGORIA (`categoria_id`) ou PRODUTOS (`produto_ids`). Um aberto por empresa (índice único). |
| `POST /inventarios/:id/contagens` | todos | `{ itens: [{ produto_id, quantidade }] }`. Guarda o saldo do sistema no momento da contagem. |
| `POST /inventarios/:id/decisoes` | gestão | `{ itens: [{ produto_id, decisao: APROVAR \| MANTER \| RECONTAR }] }`. Aprovar lança `contada − saldo na contagem` como ajuste com motivo Contagem (chave idempotente por item), sobre o saldo atual. Erros por item voltam em `erros`. |
| `POST /inventarios/:id/fechar` | gestão | Exige decisão em toda contagem; não contados viram NAO_CONTADO. Grava o resumo: acurácia (% de contagens iguais ao sistema), diferença em unidades e em valor de custo. |
| `POST /inventarios/:id/cancelar` | gestão | Só sem ajuste aprovado; não mexe no estoque. |

Cada passo fica na auditoria (`INVENTARIO.ABRIR`, `CONTAR`, `DECIDIR`, `FECHAR`, `CANCELAR`).
