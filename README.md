# SAIPBI — Sistema web multiempresa para gestão de estoque e apoio à decisão de reposição

> Sistema web desenvolvido na disciplina **Projetos Integrados II** da **Universidade de Uberaba**, voltado a pequenas e médias empresas que precisam controlar estoque, registrar vendas e compras e decidir **quando e quanto repor** cada produto, com recomendações transparentes e decisão final humana.

---

## Sumário

- [Sobre o Projeto](#sobre-o-projeto)
- [Funcionalidades](#funcionalidades)
- [Tecnologias](#tecnologias)
- [Pré-requisitos](#pré-requisitos)
- [Instalação](#instalação)
- [Configuração](#configuração)
- [Execução com Docker](#execução-com-docker)
- [Módulos do Sistema](#módulos-do-sistema)
  - [Comercial](#comercial)
  - [Estoque](#estoque)
  - [Administração](#administração)
  - [Financeiro e RH (demonstração)](#financeiro-e-rh-demonstração)
- [Perfis de Acesso](#perfis-de-acesso)
- [Autenticação e Controle de Acesso](#autenticação-e-controle-de-acesso)
- [Sugestão de Compra e Inteligência Artificial](#sugestão-de-compra-e-inteligência-artificial)
- [Referência da API](#referência-da-api)
- [Regras de Negócio](#regras-de-negócio)
- [Banco de Dados](#banco-de-dados)
- [Testes](#testes)
- [Estrutura do Projeto](#estrutura-do-projeto)
- [Limitações Conhecidas](#limitações-conhecidas)
- [Equipe](#equipe)
- [Licença](#licença)

---

## Sobre o Projeto

Pequenas e médias empresas costumam decidir compras por percepção, com planilhas desatualizadas e sem registro do motivo de cada decisão. O resultado é a combinação de **rupturas** (falta de produto) e **excessos** (capital parado).

O SAIPBI reúne em uma única aplicação o ciclo completo do estoque:

- Cadastro de produtos, categorias, clientes e fornecedores, com importação por planilha
- Razão de movimentações auditável: todo saldo é resultado de lançamentos tipados
- Vendas com baixa de estoque, estorno e relatórios comerciais
- Compras com recebimento total ou parcial
- Inventário com contagem cega
- Análises (curva ABC, histórico diário, previsão de demanda e alertas) que alimentam a **sugestão de compra**

A quantidade sugerida é sempre calculada por **regras determinísticas e versionadas**, exibidas ao usuário. A inteligência artificial (via **OpenRouter**) apenas **explica** recomendações e responde perguntas sobre dados já calculados — nunca altera quantidades. Cada recomendação guarda um retrato dos dados, a decisão do gestor (aceitar, ajustar ou rejeitar) e a compra gerada.

O sistema é **multiempresa**: cada empresa enxerga apenas os próprios dados, com isolamento garantido pela API e comprovado por testes automatizados.

Este repositório contém o **backend** (API REST em Node.js). A interface fica no repositório [Frontend_SAIPBI](https://github.com/eubob/Frontend_SAIPBI).

---

## Funcionalidades

- Login com e-mail e senha, opção "Lembrar de mim" e menus gerados conforme o perfil
- Três perfis de acesso (Administrador, Gestor e Operador) com autorização validada na API
- Isolamento multiempresa: o `empresa_id` vem sempre do token, nunca do corpo da requisição
- Cadastro de categorias com regras de estoque herdáveis (mínimo, máximo, segurança e dias de cobertura)
- Cadastro de produtos com SKU único por empresa e vínculo a fornecedores (prazo, lote mínimo, múltiplo, custo e fornecedor principal)
- Importação de produtos por planilha `.xlsx` ou `.csv`, com prévia por linha antes de gravar (até 1.000 linhas)
- Exclusão lógica de cadastros (inativação), preservando o histórico
- Registro de vendas com baixa de saldo, cliente opcional e proteção contra envio duplicado (chave de idempotência)
- Estorno de venda com motivo, devolvendo o saldo uma única vez
- Ajustes de estoque (entrada, saída, contagem e saldo inicial) com motivo padronizado e auditoria
- Detecção de saldo divergente do razão, com bloqueio de operações e reconciliação pelo Administrador
- Inventário por escopo (todos, categoria ou produtos), contagem cega para o Operador, decisões e acurácia no fechamento
- Pedidos de compra manuais ou gerados a partir da sugestão (um pedido por fornecedor)
- Recebimento total ou parcial e cancelamento de compras
- Sugestão de compra com ponto de pedido, estoque alvo, prioridade, motivos e avisos
- Registro de recomendações com retrato dos dados, hash SHA-256, versão da fórmula e validade de 6 horas
- Explicação da recomendação por IA, validada, com alternativa por regras quando o provedor falha
- Avaliação humana das explicações (aderência, correção, clareza, ausência de invenção e utilidade)
- Painel executivo, curva ABC de estoque (receita, quantidade ou custo) e histórico diário de estoque
- Previsão de demanda comparando quatro métodos estatísticos com avaliação retroativa
- Central de alertas (sem estoque, abaixo do mínimo, acima do máximo, compra sugerida, reposição próxima, saldo divergente e compra atrasada)
- Relatório comercial, vendas por período, desempenho por vendedor e curva ABC comercial (produto, cliente e vendedor)
- Assistente de estoque e relatório comercial com IA
- Auditoria de todas as escritas, com omissão automática de dados sensíveis
- Simulação de acesso: o Administrador vê o sistema como outro usuário, somente leitura
- Parâmetros configuráveis por empresa e ajuda contextual em cada tela

---

## Tecnologias

### Backend (este repositório)

| Tecnologia | Uso |
|---|---|
| Node.js + Express 5 | API REST sob o prefixo `/api/v1` (com alias legado na raiz) |
| Sequelize 6 + sequelize-cli | ORM, transações, migrations e seeders |
| MySQL 8 + mysql2 | Banco de dados relacional (25 tabelas) |
| jsonwebtoken | Emissão e validação de tokens JWT |
| bcryptjs | Hash de senhas |
| cors + dotenv | Origem permitida e variáveis de ambiente |
| node:test | Testes unitários e de integração, sem biblioteca externa |
| nodemon | Reinício automático em desenvolvimento |
| OpenRouter | Modelos de linguagem para explicações e assistentes (opcional) |

### Frontend ([repositório separado](https://github.com/eubob/Frontend_SAIPBI))

| Tecnologia | Uso |
|---|---|
| React 19 + Vite 8 | Interface em componentes e build de produção |
| React Router 7 | Rotas protegidas por permissão e carregamento sob demanda |
| PrimeReact 10 + PrimeIcons | Componentes de interface com localização em português |
| Axios | Requisições HTTP com interceptor de token |
| Recharts | Gráficos de painéis e relatórios |

---

## Pré-requisitos

- **Node.js** 20.19+ ou 22.12+ (exigência do Vite; validado com a versão 26)
- **MySQL** 8 em execução
- Usuário do MySQL com permissão para criar o banco de testes (`<DB_NAME>_test`), caso vá rodar os testes de integração
- Navegador atual (Chrome, Edge ou Firefox)
- Opcional: chave da API do **OpenRouter** para os recursos de IA
- Opcional: **Docker** com Docker Compose, para subir tudo com um comando

---

## Instalação

### 1. Backend

```bash
# Clone o repositório
git clone https://github.com/eubob/Backend_SAIPBI.git
cd Backend_SAIPBI

# Instale as dependências
npm install

# Configure o ambiente (ver seção Configuração)
cp .env.example .env

# Crie as tabelas e os dados iniciais
npm run db:migrate
npm run db:seed

# Opcional: dados sintéticos de 24 meses para demonstração
npm run db:seed:dev

# Inicie a API (http://localhost:3000/api/v1)
npm run dev
```

### 2. Frontend

```bash
# Clone o repositório
git clone https://github.com/eubob/Frontend_SAIPBI.git
cd Frontend_SAIPBI

# Instale as dependências
npm install

# Inicie em desenvolvimento (http://localhost:5173)
npm run dev

# Build para produção
npm run build
```

> O banco precisa existir antes das migrations: `CREATE DATABASE Saipbi CHARACTER SET utf8mb4;`. O seeder cria uma empresa de demonstração e os usuários `admin@saipbi.local`, `gestor@saipbi.local` e `operador@saipbi.local`, com senha de desenvolvimento definida no seeder. Altere as senhas antes de qualquer uso fora do ambiente local.

---

## Configuração

Crie um arquivo `.env` na raiz do backend com base no `.env.example`:

| Variável | Exemplo | Finalidade |
|---|---|---|
| `PORT` | `3000` | Porta da API |
| `ORIGIN` | `http://localhost:5173` | Origem aceita pelo CORS (endereço exato do frontend) |
| `NODE_ENV` | `development` | Ambiente de execução |
| `DB_HOST` / `DB_PORT` | `localhost` / `3306` | Servidor MySQL |
| `DB_USER` / `DB_PASSWORD` | `saipbi` / `troque-esta-senha` | Credenciais do banco |
| `DB_NAME` | `Saipbi` | Banco principal |
| `JWT_SECRET` | `gere-um-segredo-longo-e-aleatorio` | Assinatura dos tokens |
| `JWT_EXPIRES_IN` | `1d` | Validade do token |
| `BCRYPT_ROUNDS` | `10` | Custo do hash de senha |
| `SEED_EMPRESA_DOCUMENTO` | `00000000000191` | Empresa alvo do seeder de desenvolvimento |
| `OPENROUTER_API_KEY` | vazio | Chave do provedor de IA (opcional) |
| `OPENROUTER_MODEL` | `modelo-a:free,modelo-b:free` | Modelos tentados em ordem |
| `IA_MODO_DEMO` | `false` | Dados sintéticos para a IA (só com `NODE_ENV=development`) |

As variáveis `SEED_ADMIN_*` constam do `.env.example`, mas o seeder atual não as lê: os usuários iniciais são fixos (ver [Seeders](#seeders)).

Opcionais: `DB_POOL_MAX` (tamanho do pool), `SQL_LOG=true` (log das consultas) e `DB_NAME_TEST` (banco de testes, que precisa terminar em `_test`).

No frontend, basta `VITE_API_URL=http://localhost:3000`; o prefixo `/api/v1` é acrescentado automaticamente.

Nunca versione o `.env` com valores reais.

---

## Execução com Docker

Na pasta que contém os dois repositórios (`Backend_SAIPBI` e `Frontend_SAIPBI`) há um `docker-compose.yml` que sobe **MySQL + API + interface**:

```bash
# Copie o modelo e preencha senhas e segredo JWT
cp .env.docker.example .env

# Construa e suba os containers
docker compose up -d --build
```

| Serviço | Endereço |
|---|---|
| Interface (Nginx) | http://localhost:8080 |
| API | http://localhost:3000/api/v1 |
| MySQL | localhost:3307 |

Ao iniciar, o container da API (`Dockerfile` e `docker-entrypoint.sh` deste repositório) aplica as migrations e os seeders automaticamente (ambos idempotentes). `RUN_MIGRATIONS=false` e `RUN_SEED=false` desligam essas etapas. Para carregar os dados sintéticos de demonstração, use `RUN_SEED_DEV=true` com `NODE_ENV=development` no `.env`.

---

## Módulos do Sistema

Após o login, o usuário escolhe o módulo de trabalho (**Comercial** ou **Estoque**). Os menus e as telas exibidos dependem do perfil.

---

### Comercial

#### Visão Geral

Indicadores do período (vendas, faturamento, ticket médio, clientes identificados e estornos), comparação com o período anterior e faturamento diário.

#### Vendas e Nova Venda

Registro de venda com um ou mais itens (até 100), cliente opcional e baixa imediata do estoque. O botão de confirmação usa uma chave de idempotência: reenviar a mesma venda não gera lançamento duplicado. A lista de vendas permite consultar o detalhe e, para a gestão, **estornar** a venda com motivo.

#### Clientes, Produtos e Categorias

Cadastros compartilhados com o módulo de Estoque. Todos os perfis consultam; Administrador e Gestor incluem, editam e inativam.

#### Relatórios

| Relatório | Descrição |
|---|---|
| **Vendas por Período** | Faturamento diário, comparação com o período anterior, produtos e clientes de maior faturamento (até 366 dias). |
| **Desempenho por Vendedor** | Vendas por usuário que registrou a venda. |
| **Curva ABC Comercial** | Classificação de produtos, clientes ou vendedores pela receita; vendas sem identificação aparecem à parte. |
| **Relatório com IA** | Análise textual do período gerada a partir dos indicadores calculados pelo sistema. |

---

### Estoque

#### Visão Geral e Painel Executivo

A tela inicial do módulo é o **Dashboard de Estoque** para a gestão e a **Minha Rotina** para o Operador, com o que precisa de atenção no dia. O **Painel Executivo** consolida indicadores de estoque, vendas, compras e riscos do período.

#### Produtos, Categorias e Fornecedores

Cadastro de produtos com SKU, unidade, preço, custo e regras de estoque. Regras vazias **herdam** da categoria e, depois, da empresa; zero é um valor explícito. Cada produto pode ter vários fornecedores, com prazo, lote mínimo, múltiplo de compra, custo e um fornecedor principal.

#### Importar Produtos

Leitura de planilha `.xlsx` ou `.csv` no navegador, com modelo para download. A primeira etapa mostra, por linha, se o produto será **criado**, **atualizado**, ficará **sem alteração** ou tem **erro**; só após a confirmação os dados são gravados. Categorias inexistentes são criadas e o saldo inicial vale apenas para produtos novos.

#### Controle de Estoque e Movimentações

Posição de cada produto (saldo, mínimo, máximo, situação e valor) e o razão de movimentações com filtros por direção, tipo, produto, período e texto. A gestão registra **ajustes** (entrada, saída, contagem ou saldo inicial) com motivo; o motivo `OUTRO` exige observação. Produtos com saldo divergente do razão ficam bloqueados até a reconciliação pelo Administrador.

#### Inventário

| Etapa | Quem | O que acontece |
|---|---|---|
| **Abrir** | Gestão | Escopo: todos os produtos, uma categoria ou produtos escolhidos. Apenas um inventário aberto por empresa. |
| **Contar** | Todos | O Operador faz a contagem **cega**, sem ver o saldo do sistema. |
| **Decidir** | Gestão | Para cada diferença: aprovar (gera ajuste), manter ou recontar. |
| **Fechar** | Gestão | Grava o resumo com acurácia e diferença em unidades e em valor. |

#### Sugestão de Compra e Decisões de Reposição

Lista os produtos que precisam de compra, com quantidade, prioridade (**ALTA**, **MÉDIA** ou **BAIXA**), motivos em texto e avisos, além das **próximas reposições** previstas. Cada item pode ser registrado como recomendação, explicado por IA, avaliado e decidido. Os itens aceitos ou ajustados geram pedidos de compra, um por fornecedor. A tela **Decisões de Reposição** mantém o histórico.

#### Compras

Pedidos manuais ou vindos da sugestão. O recebimento pode ser **total ou parcial** (situação `PARCIAL` até receber tudo) e lança as entradas no razão. A gestão pode cancelar pedidos `PEDIDA` ou `PARCIAL`, mantendo o que já foi recebido.

#### Análises

| Tela | Descrição |
|---|---|
| **Curva ABC** | Classificação por receita, quantidade ou custo, com limites A e B configuráveis. |
| **Histórico** | Série diária por produto e da empresa (saldos, entradas, saídas, ajustes e valor), reprocessável. |
| **Previsão de Demanda** | Compara média de 90 dias, média móvel de 28 dias, sazonal semanal e suavização exponencial, e indica o método de menor erro. |
| **Central de Alertas** | Ocorrências abertas e resolvidas, com filtros, reconhecimento e sincronização manual. |

O sino no topo da tela mostra os alertas atuais para todos os perfis; tipos exclusivos da gestão (como compra sugerida) não aparecem para o Operador.

---

### Administração

| Tela | Descrição |
|---|---|
| **Usuários** | Cadastro, edição, perfil e ativação. A empresa sempre mantém ao menos um Administrador ativo. Permite **simular acesso** como outro usuário (somente leitura, 1 hora). |
| **Empresa** | Dados cadastrais da empresa. |
| **Configurações** | Parâmetros por grupo (estoque, compras, análises e risco), como dias de cobertura padrão e limites da curva ABC. |
| **Auditoria** | Registro de quem fez o quê e quando, com filtros por entidade, ação, usuário, período e texto (Administrador e Gestor). |

---

### Financeiro e RH (demonstração)

As telas de **Financeiro** (contas a pagar e a receber, fluxo de caixa, lançamentos e relatórios) e de **Recursos Humanos** (colaboradores, departamentos, cargos, controle de pessoal e relatórios) são **interfaces demonstrativas** com dados fixos, identificadas por um aviso na própria tela. Não possuem API nem gravam dados.

---

## Perfis de Acesso

| Perfil | Responsabilidade | Principais permissões |
|---|---|---|
| **Administrador** | Responsável pela empresa no sistema | Tudo o que o Gestor faz, além de usuários, dados da empresa, parâmetros, reconciliação de saldo e simulação de acesso. |
| **Gestor** | Estoque, compras e vendas | Cadastros, ajustes, inventário, sugestão e decisões de reposição, compras, relatórios, análises, alertas, auditoria e IA. |
| **Operador** | Rotina de loja e depósito | Consulta de cadastros e estoque, registro de vendas, recebimento de compras e contagem de inventário. |

---

## Autenticação e Controle de Acesso

- Login com **e-mail e senha**; a API valida a senha com bcrypt e devolve um token **JWT** com validade configurável
- Com "Lembrar de mim", o token fica no `localStorage`; sem a opção, no `sessionStorage`
- O `AxiosInstance` anexa o token a todas as requisições e, ao receber **401**, limpa a sessão e volta ao login
- Rotas do frontend protegidas por **capacidades** do perfil (`src/config/permissions.js`); o menu lateral mostra apenas o que o perfil pode usar
- A API valida token, usuário ativo, empresa ativa e perfil em cada rota; operações não permitidas respondem **403**
- Durante a simulação de acesso, uma faixa no topo avisa o Administrador e qualquer escrita é recusada
- Erros da API chegam como `{ "mensagem": "..." }`, sem detalhes internos

---

## Sugestão de Compra e Inteligência Artificial

O cálculo é feito no backend (`sugestaoCompraService`) para cada produto ativo:

```
Consumo diário   = vendas líquidas dos últimos 90 dias ÷ dias observados
Posição          = saldo + compras em trânsito
Ponto de pedido  = máx(mínimo; segurança + consumo × prazo)
Estoque alvo     = máx(mínimo; segurança + consumo × (prazo + cobertura)), limitado ao máximo
Necessidade      = alvo − posição   (somente quando posição ≤ ponto de pedido)
Quantidade       = necessidade ajustada ao lote mínimo e ao múltiplo do fornecedor
```

**Exemplo (dados fictícios):** saldo 40, consumo de 3 un/dia, prazo de 10 dias, segurança 15, mínimo 20, cobertura de 15 dias, lote mínimo 24 e múltiplo 12 → ponto de pedido 45, alvo 90, necessidade 50, **quantidade sugerida 60**, prioridade **BAIXA**.

O fluxo de decisão é:

```
Sugestão calculada (regras)
        ↓
Recomendação registrada (retrato + hash + validade de 6 h)
        ↓
Explicação por IA (validada) ou por regras (se o provedor falhar)
        ↓
Avaliação humana da explicação
        ↓
Decisão do gestor: aceitar, ajustar ou rejeitar
        ↓
Pedido de compra vinculado à decisão
```

A chave do OpenRouter fica **somente no servidor**. Sem ela, o sistema continua funcionando: as rotas de IA respondem 503 e as explicações usam o texto gerado por regras.

---

## Referência da API

Todas as rotas ficam sob `/api/v1` e exigem `Authorization: Bearer <token>`, exceto o login. Perfis: **Todos** = Administrador, Gestor e Operador; **Gestão** = Administrador e Gestor; **Admin** = Administrador.

| Grupo | Rotas principais | Acesso |
|---|---|---|
| Autenticação | `POST /auth/login`, `GET /auth/me` | Público / Todos |
| Usuários e perfis | `GET/POST /usuarios`, `GET/PUT /usuarios/:id`, `PUT /usuarios/:id/status`, `POST /usuarios/:id/simular`, `GET /perfis` | Admin (perfis: Todos) |
| Empresa e parâmetros | `GET/PUT /empresa`, `GET/PUT /parametros`, `GET/PUT /parametros/:chave` | Admin |
| Cadastros | `/categorias`, `/clientes`, `/fornecedores` (GET, POST, PUT, DELETE lógico) | Consulta: Todos; escrita: Gestão |
| Produtos | `/produtos`, `/produtos/:id/fornecedores`, `POST /produtos/importar` | Consulta: Todos; escrita: Gestão |
| Estoque | `GET /estoque/resumo`, `/posicao`, `/movimentacoes`, `/motivos-ajuste` | Todos |
| Ajustes e saldo | `POST /estoque/ajustes` (Gestão), `POST /estoque/produtos/:id/reconciliar` (Admin) | Gestão / Admin |
| Análises | `GET /estoque/sugestoes-compra`, `/painel-executivo`, `/historico`, `/abc`, `/previsao`; `POST /estoque/historico/reprocessar` | Gestão |
| Recomendações | `GET/POST /estoque/recomendacoes`, `POST .../:id/explicacao`, `.../explicacoes/:id/avaliacao`, `.../:id/decisao` | Gestão |
| Vendas | `GET/POST /vendas`, `GET /vendas/:id`, `/vendas/indicadores` (Todos); `POST /vendas/:id/estornar`, `GET /vendas/relatorio`, `/vendas/abc` (Gestão) | Todos / Gestão |
| Compras | `GET /compras`, `/compras/:id`, `POST /compras/:id/receber` (Todos); `POST /compras`, `/compras/da-sugestao`, `/compras/:id/cancelar` (Gestão) | Todos / Gestão |
| Inventário | `GET /inventarios`, `/:id`, `POST /:id/contagens` (Todos); `POST /inventarios`, `/:id/decisoes`, `/:id/fechar`, `/:id/cancelar` (Gestão) | Todos / Gestão |
| Alertas | `GET /alertas` (Todos); `GET /alertas/ocorrencias`, `POST /alertas/sincronizar`, `POST /alertas/:id/reconhecer` (Gestão) | Todos / Gestão |
| Auditoria | `GET /auditoria` | Gestão |
| IA | `GET /ia/comercial/contexto`, `POST /ia/comercial/relatorio`, `GET /ia/estoque/contexto`, `POST /ia/estoque/perguntar` | Gestão |

São **88 endpoints** no total. Erros seguem o formato `{ "mensagem": "..." }` com os códigos 400 (validação), 401 (sem autenticação), 403 (perfil ou simulação), 404 (inexistente ou de outra empresa), 409 (conflito de regra ou duplicidade), 413 (corpo excessivo), 503 (IA indisponível) e 500 (erro interno, sem detalhes). O corpo JSON é limitado a 100 kB (1 MB em `/produtos/importar`).

---

## Regras de Negócio

### Regras de estoque herdadas

Mínimo, máximo, segurança e dias de cobertura seguem **produto → categoria → empresa**: `NULL` herda do nível acima e zero é explícito. A empresa define `ESTOQUE.ESTOQUE_MINIMO_PADRAO`, `ESTOQUE.ESTOQUE_SEGURANCA_PADRAO` e `ESTOQUE.DIAS_COBERTURA_PADRAO`; não há máximo de empresa. As respostas de produto trazem `regras_estoque` com o valor efetivo e a origem. Alterações que deixariam um máximo efetivo menor que o mínimo ou a segurança são recusadas.

### Saldo × razão

`produto.estoque_atual` é um cache; a fonte da verdade é a soma de `movimentacao_estoque`. A posição traz `saldo_razao` e `divergencia`; produto divergente fica fora da sugestão de compra (em `bloqueados`), não aceita ajuste nem venda e gera o alerta `SALDO_DIVERGENTE`. Só o Administrador reconcilia, com registro na auditoria.

### Ajustes de estoque

`POST /estoque/ajustes` recebe `{ produto_id, operacao, quantidade, motivo, observacao, chave_idempotencia }`:

- **Operações:** `ENTRADA`, `SAIDA` e `CONTAGEM` (lança a diferença) viram `AJUSTE`; `SALDO_INICIAL` vira `INVENTARIO_INICIAL` e só vale para produto sem movimentações.
- **Motivo:** obrigatório fora do saldo inicial (lista em `GET /estoque/motivos-ajuste`); `OUTRO` exige observação.
- **Bloqueios (409):** produto inativo, saldo negativo (salvo com `ESTOQUE.PERMITIR_SALDO_NEGATIVO=true`), contagem igual ao saldo e saldo divergente.
- **Idempotência:** a chave (8 a 64 caracteres) é única por empresa; reenviar devolve o lançamento original com `repetido: true` e status 200.
- **Transação:** produto bloqueado (`FOR UPDATE`), lançamento, saldo e auditoria gravados juntos.

### Vendas e compras

A venda bloqueia os produtos, confere saldo e razão, grava `saida`/`item_saida`, lança `SAIDA_VENDA` e é idempotente. O estorno (Gestão, com motivo) lança `ESTORNO_VENDA` uma única vez. O recebimento de compra pode ser **total ou parcial**: cada item recebido gera `ENTRADA_COMPRA`, e a compra fica `PARCIAL` até receber tudo, quando passa a `RECEBIDA`. Cancelar uma compra `PARCIAL` mantém o que já entrou e tira o pendente do trânsito.

### Importação de produtos

`POST /produtos/importar` recebe `{ linhas, confirmar }` (até 1.000 linhas). Com `confirmar: false` nada é gravado e cada linha volta como `CRIAR`, `ATUALIZAR`, `SEM_ALTERACAO` ou `ERRO`; com `confirmar: true` as linhas válidas são gravadas numa transação. O SKU identifica o produto (sem diferenciar maiúsculas), célula vazia mantém o valor, categorias inexistentes são criadas e o saldo inicial só vale para produto novo.

### Inventário

Um inventário aberto por empresa, com escopo `TODOS`, `CATEGORIA` ou `PRODUTOS`. O Operador recebe a contagem **cega**. Aprovar uma diferença lança `contada − saldo na contagem` como ajuste com motivo Contagem (idempotente por item). Fechar exige decisão em toda contagem e grava acurácia e diferenças; cancelar só é possível sem ajuste aprovado.

### Alertas

Tipos: `SEM_ESTOQUE`, `ABAIXO_MINIMO`, `ACIMA_MAXIMO`, `COMPRA_SUGERIDA`, `REPOSICAO_PROXIMA` (até 3 dias), `SALDO_DIVERGENTE` e `COMPRA_ATRASADA`. As ocorrências ficam na tabela `alerta`; a chave única `(empresa_id, chave_aberta)` impede duplicidade, inclusive em consultas simultâneas. A verificação roda na consulta ou em `POST /alertas/sincronizar`.

### Previsão de demanda

Sem IA. Compara média de 90 dias (referência), média móvel de 28 dias, sazonal semanal e suavização exponencial (α = 0,3) por avaliação retroativa (MAE, WAPE, viés e erro do total) e indica o de menor erro do total. Horizonte padrão em `ANALYTICS.PERIODO_PREVISAO_DIAS` (máximo de 90 dias).

### Auditoria

Escritas de cadastros, compras, usuários, empresa e parâmetros são registradas pelo middleware `auditar` após a resposta; ajustes, saldo inicial e reconciliação, na mesma transação do lançamento. Chaves como senha, token, secret, api_key e authorization viram `[omitido]` e o JSON é limitado a 8 KB.

### Simulação de acesso

`POST /usuarios/:id/simular` (Admin) devolve um token de 1 hora para ver o sistema como outro usuário ativo da mesma empresa. Com esse token qualquer escrita responde 403; `/auth/me` informa a `simulacao`. O token perde a validade se o Administrador for inativado.

---

## Banco de Dados

- 25 tabelas de negócio criadas por **26 migrations** versionadas em `migrations/`
- Modelo documentado em [`database.dbml`](database.dbml), gerado do esquema real por `node scripts/export-schema.js` (que também grava `docs/evidencias/schema-real.json`). CHECKs, valores padrão e colunas geradas aparecem como notas: o DBML não é um dump para restauração
- Chaves estrangeiras com restrição de exclusão; cadastros são inativados, não excluídos
- Chaves únicas compostas por empresa (SKU, documentos, nomes) e restrições CHECK no razão de movimentações

### Seeders

- `npm run db:seed`: perfis, empresa de demonstração, usuários `admin@`, `gestor@` e `operador@saipbi.local` (senha de desenvolvimento definida no seeder) e parâmetros. Usa `INSERT IGNORE`: repetir não duplica nem sobrescreve valores ajustados.
- `npm run db:seed:dev`: dados **sintéticos** de 24 meses (5 categorias, 4 fornecedores, 8 clientes e 15 produtos `DEV-…`, com compras, vendas sazonais, estornos e ajustes). Fica em `seeders/dev/`, é bloqueado com `NODE_ENV=production`, é idempotente e `npm run db:seed:dev:undo` remove só o que ele criou.

> Aplique migrations em bases com dados somente após backup. Não use `db:reset` sobre dados a preservar.

---

## Testes

```bash
npm run test:unit         # testes unitários (sem banco)
npm run test:isolamento   # integração em MySQL real
npm run test:evidencias   # integração + relatório em docs/evidencias/testes-integracao.txt
npm run lint              # verificação de sintaxe de todos os arquivos
```

- **Unitários** (`tests/unit/`): contratos HTTP e erros da API, cliente do OpenRouter, métodos de previsão e cálculo da sugestão de compra.
- **Integração** (`tests/integration/`): **apaga e recria** o banco `<DB_NAME>_test` (ou `DB_NAME_TEST`, que precisa terminar em `_test`) pelas migrations e sobe a API real com duas empresas. Cobre isolamento multiempresa (17 consultas, filtros, busca por id, alterações, referências cruzadas e `empresa_id` no corpo), ajustes e idempotência, divergência, auditoria, vendas e estornos, compras e recebimento parcial, inventário, histórico, curva ABC, previsão, alertas, recomendação com explicação e decisão, simulação de acesso e os cenários de reposição do trabalho. O banco principal não é tocado.
- `node scripts/verify-api-readonly.js`: verifica leituras e rejeições de escrita numa base local, sem alterar dados.

O usuário do banco precisa poder criar e apagar o banco de testes.

---

## Estrutura do Projeto

```
Backend_SAIPBI/
├── server.js                         # Conecta ao banco e inicia a API
├── app.js                            # Express: CORS, JSON, rotas /api/v1, 404 e erros
├── config/
│   ├── app.js, auth.js               # Porta, origem e JWT
│   ├── database.js, config.js        # Conexão (aplicação e sequelize-cli)
│   └── parametros.js                 # Parâmetros padrão por empresa
├── routes/                           # Um arquivo por recurso + index.js
├── middlewares/
│   ├── auth.js                       # Valida o token, usuário e empresa ativos; bloqueia escrita na simulação
│   ├── authorize.js                  # Perfis permitidos por rota
│   ├── validateRequest.js            # Validação de corpo, ids e parâmetros
│   ├── auditar.js                    # Auditoria das escritas bem-sucedidas
│   └── errorHandler.js               # Erros padronizados, sem detalhes internos
├── controllers/                      # Leitura da requisição e formatação da resposta
├── services/
│   ├── sugestaoCompraService.js      # Ponto de pedido, alvo, quantidade e prioridade
│   ├── recomendacaoService.js        # Retrato, explicação, avaliação e decisão
│   ├── previsaoDemandaService.js     # Métodos estatísticos e avaliação retroativa
│   ├── alertaService.js              # Ocorrências de alerta
│   ├── movimentacaoService.js        # Ajustes, saldo inicial e reconciliação
│   ├── vendaService.js, compraService.js, inventarioService.js
│   ├── importacaoProdutoService.js   # Importação por planilha
│   ├── curvaAbcService.js, historicoEstoqueService.js, painelExecutivoService.js
│   ├── comercialAnalyticsService.js  # Relatório e curva ABC comercial
│   ├── openRouterService.js          # Cliente do OpenRouter
│   ├── estoqueIAService.js, contextoIAService.js, iaEstilo.js
│   └── auditoriaService.js, regrasEstoqueService.js, parametroService.js
├── models/                           # 25 modelos Sequelize + index.js
├── migrations/                       # 26 migrations versionadas
├── seeders/                          # Dados iniciais; dev/ com dados sintéticos
├── tests/
│   ├── unit/                         # Testes unitários
│   └── integration/                  # Testes de integração + apoio.js
├── utils/                            # AppError, datas e valores
├── scripts/                          # check-syntax, export-schema, verify-api-readonly
├── docs/evidencias/                  # Relatórios de testes e esquema exportado
├── database.dbml                     # Modelo de dados gerado do banco
├── Dockerfile, docker-entrypoint.sh  # Imagem da API com migrations e seeders
├── .env.example
└── README.md
```

---

## Limitações Conhecidas

- Não há recuperação nem troca de senha pelo próprio usuário (o link da tela de login ainda não tem implementação)
- O Operador não registra nem solicita ajustes de estoque
- A verificação de alertas ocorre na consulta ou por sincronização manual, sem agendamento
- Financeiro e RH são apenas demonstrativos
- Não há cadastro de vendedores nem metas; o vendedor é o usuário que registrou a venda
- A sugestão de compra usa o consumo médio de 90 dias; a previsão de demanda é exibida à parte
- O frontend ainda não possui testes automatizados
- Não há limitação de tentativas de login nem renovação ou revogação de tokens
- Os dias são agrupados em UTC nas análises, o que pode deslocar vendas próximas à meia-noite

---

## Equipe

| Integrante | RA |
|---|---|
| Karen Sousa Ferreira | 5162774 |
| Brunno Oliveira Bernardes | 5160915 |
| Hygor Custódio dos Reis | 5162386 |

**Orientador:** Prof. Arthur Brenno Ribeiro Coelho

---

## Licença

Projeto acadêmico desenvolvido para a disciplina **Projetos Integrados II** da **Universidade de Uberaba — Uberaba/MG (2026)**.
