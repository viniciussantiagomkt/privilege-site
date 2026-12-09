# Privilege CRM | Candidato operacional integrado

Data: 07/12/2026. Execucao local do Codex; nao constitui revisao independente Work.

## Identidade e limites

- Branch: `codex/crm-operational-candidate-20261207`.
- Base integrada preservada: `19eecc2`.
- Runtime validado: `904bb02a217e4c6eb4f37c11566bea09503a92e7`.
- Preview publicado `a22b4d4b4ece1b8e3039136456d67ccb14f281c8` preservado. Nenhum push, deployment ou SQL remoto nesta execucao. PRs #16/#20 nao alterados.
- URL local em execucao: `http://127.0.0.1:3270/login`. Loopback apenas, sem exposicao na rede ou acesso pelo celular fisico.
- Runtime instalado com `npm ci` em `crm-candidate-validation-20261207`, checkout isolado do mesmo commit. A porta 3260 estava ocupada e foi preservada.
- Banco PostgreSQL embutido PGlite persistente em diretorio privado `commerce-20261207-v2`, fora do Git. Os diretorios anteriores nao foram sobrescritos. Fixtures e login locais nao representam sessoes Supabase Staging.

## Entregas novas integradas

1. **Visitas:** confirmacao manual, realizacao, ausencia, cancelamento/reagendamento, relato, motivo e historico imutavel. Revisao avanca tambem nas edicoes antigas da Agenda. Retorno opcional e uma tarefa real, criada atomicamente, com FK unica para o evento; sem mensagem automatica. Agenda passa a oferecer a visao Resultados e atualiza seus dados apos a gravacao.
2. **Financiamento/documentacao:** marcos persistentes de simulacao registrada, analise de credito externa, ITBI, cartorio, registro do contrato e entrega, conforme o tipo de caso. Responsavel interno permanece o titular; papel externo, prazo e protocolo sao metadados manuais. Pre-requisitos impedem pular marcos ou concluir caso inicializado com pendencias. Aprovacao externa nao e gerada pelo sistema e exige referencia. Sem consulta bancaria, calculadora de juros ou armazenamento de documentos sensiveis.
3. **Cadeia comercial:** vinculo explicito entre lead, proposta, negociacao e venda existentes; motivo, revisoes, historico, idempotencia e desvinculacao auditada. Venda continua sujeita a revisao financeira independente. Indicador conta somente vendas confirmadas com vinculo vigente; custo ausente nao vira zero nem ROI ficticio.
4. **Ambiente integrado:** consultas de selecao, ordenacao, paginacao e contagem sao executadas no banco sob RLS; limite 501 preserva o sentinela do Workspace. Superficies nao implementadas retornam erro, sem fallback para memoria. Preferencias de automacao, apresentacoes, historico e transferencias utilizam suas tabelas/RPCs existentes. A atualizacao transiente de minimatch e compativel com o consumidor de desenvolvimento.

## Testes efetivos

| Verificacao | Resultado e limite |
| --- | --- |
| Instalacao limpa | PASS; npm ci, 379 pacotes, Node 24.15.0/npm 11.12.1 |
| Lint e TypeScript | PASS no checkout com dependencias reais |
| Testes de codigo/banco embutido | 377 PASS, zero FAIL/skip; inclui historico real de SQL, tres incrementos novos e teste combinado |
| Suite CRM local existente | 397 PASS, zero FAIL; resultados historicos reaproveitados quando nao afetados |
| Build de producao local | PASS com Turbopack; variaveis sinteticas loopback, sem dados remotos. Nao comprova configuracao Vercel/Staging |
| Auditoria completa/producao | Zero vulnerabilidades depois da correcao; antes, uma low apenas dev, GHSA-3924-r96c-gp9w em minimatch 11.0.9; atualizado a 11.0.10 pelo npm, sem overrides/force |
| Login pelo navegador | PASS para A, B, Gestor e Admin, pela tela de login local; nenhuma sessao injetada no navegador |
| Visita pelo navegador | A registrou confirmacao, revisao 0 para 1, historico exibido e preservado apos recarga; sem retorno ou mensagem nessa verificacao |
| Fechamento pelo navegador | A criou um caso de financiamento ligado a proposta conhecida e inicializou seis marcos reais |
| Cadeia pelo navegador | A vinculou lead conhecido a proposta conhecida; evento r1 e motivo exibidos, sem fabricar venda ou conversao |
| Mobile | Viewport 390x844; Agenda/filtros, marcos e cadeia sem overflow horizontal (scrollWidth/clientWidth 375/375). Desktop 1440x1000 |
| Troca de conta | A encerrou sessao, B nao recebeu o caso de A na lista; G/Admin exibiram supervisao agregada. Quatro sessoes encerradas |
| Anonimo local | /login 200; REST clients sem sessao retorna 401. Sem chamar Supabase remoto |

As negativas SQL usam atores sinteticos em banco isolado; nao sao homologacao HTTP autenticada no Staging. Os testes novos verificam payload alheio valido, 42501, PT409 de negocio, preservacao de 40001 nativo, rollback, historico e idempotencia. Nao foi ensaiada concorrencia real por multiplas conexoes PostgreSQL neste incremento. Permanecem avisos visuais nao criticos existentes de proporcao dos logos Next Image; nenhum erro de console observado na sessao final.

## Matriz das 12 etapas

Escopo: estado de desenvolvimento consolidado, nao substitui os 28 cenarios da Etapa 03 nem suas limitacoes anteriores.

| Etapa original | Reutilizado/concluido no escopo indicado | Lacuna restante |
| --- | --- | --- |
| 01 Auditoria/planejamento | Planejamento original reaproveitado; sem auditoria geral nova | Nenhuma frente nova aberta |
| 02 Centralizacao | Shell/Workspace, quatro abas, acoes de cadastro e editor existentes | Homologacao integrada remota da nova versao |
| 03 Clientes/atendimento | Carteira, proprietario/ambos, perfil, duplicidade, contato, timeline, funil/atribuicao existentes preservados | Restricoes e homologacoes especificas anteriores continuam; sem declaracao integral nova |
| 04 Agenda/assistente | CRUD, reagendamento, filtros mobile, prioridades e notificacoes internas existentes; revisao integrada | Alertas externos/calendario dependem de conector; conflitos locais limitados aos dados carregados |
| 05 Captacao/proprietarios | Rascunho privado, retomada, vinculo de proprietario e codigo real existentes | Publicacao/midia continuam sujeitas ao gate remoto; sem habilitacao implicita |
| 06 Busca/apresentacoes | Busca por perfil, comparacao/selecao, composicao/revogacao e followup opt-in existentes; adaptador persistente validado | Storage remoto segue restrito; bytes de midia nao sao simulados como disponiveis |
| 07 Visitas | Resultado, historico, revisao, reagendamento e tarefa transacional implementados | Revisao SQL e homologacao remota do incremento |
| 08 Parcerias | Consentimento, aceite, compartilhamento autorizado e divisao versionada existentes | Homologacao remota completa; sem liberar imoveis globalmente |
| 09 Comercial | Propostas/negociacoes/vendas, revisao financeira e ledger de comissoes existentes; cadeia explicita nova | Homologacao remota; ROI depende de custos reais e atribuicao comprovada |
| 10 Financiamento/documentos | Caso/checklist existente mais seis marcos, referencias, prazos e pre-requisitos persistentes | Simulacao financeira calculada e conectores bancarios/documentais nao implementados; nenhum credito aprovado automaticamente |
| 11 Automacoes/marketing/mobile | Followups internos, preferencia, campanhas/origem e estrutura de relatorios existentes | WhatsApp Business, Meta Lead Ads e Ads reais nao conectados/ativados; credenciais, consentimento e autorizacao especificos necessarios |
| 12 Homologacao comercial | Candidato local integrado, regressao e verificacao de navegador | Revisao independente, recuperacao/gates para SQL proposto, homologacao Staging e autorizacao de nova publicacao. Nao pronto para declarar operacao comercial integral |

## Dependencias de banco para revisao, nao aplicacao

Os 25 arquivos historicos representados pela fixture de 19/10 mais migrations posteriores foram carregados somente localmente. Nao houve inspecao ou afirmacao nova sobre o historico remoto atual.

Ordem do adaptador local: `crm_partnerships_v1.sql`, `crm_closing_cases_v1.sql`, `crm_sale_commissions_v1.sql`, `crm_proposal_workflow_v1.sql`, `crm_sale_commissions_partnership_bridge_v1.sql`, `crm_commercial_module_links_v1.sql`, **`crm_closing_milestones_v1.sql`**, **`crm_commercial_chain_v1.sql`**, **`crm_visit_outcomes_v1.sql`**. Todos em `supabase/proposed`. Os tres ultimos sao incrementos novos desta rodada; nao editar/aplicar migrations historicas nem considerar que os seis anteriores ja existem remotamente.

Antes da proxima publicacao: revisar cada proposta e sua cobertura combinada, gerar arquivos versionados pelo mecanismo oficial apenas mediante escopo aprovado, renovar recuperacao/preflight conforme estado efetivo e obter autorizacao especifica de aplicacao. RPC ausente falha explicitamente; nao habilitar funcionalidades por mera presenca de interface. `next.config.ts` bloqueia deploy acidental desta branch local.

Recuperacao local: preservar o diretorio do banco; falha de fingerprint exige novo diretorio explicitamente escolhido, nunca reset automatico. Voltar o codigo nao deve remover historico/dados dos novos modulos. Remotamente nao existe rollback aplicado ou autorizado; eventual rollback exige plano incremental que preserve dados, sem DROP CASCADE, grants ampliados ou restauracao destrutiva.

## Residuos e intervencoes realmente necessarias

- Banco local: uma visita sintetica confirmada, um caso com seis marcos e um vinculo comercial com seus historicos/recibos, mantidos no diretorio privado v2. Nenhuma limpeza executada.
- Nao foram alterados os residuos remotos de homologacao, sua titularidade ou retencao previamente definida.
- Para integracoes reais: acesso de teste aos provedores, conta/numero remetente autorizado, app/webhook e consentimentos, objetivos e orcamentos aprovados. Nao usar credenciais de producao como fallback.
- Para publicar este candidato: revisao independente das propostas novas e escopo remoto explicito; a autorizacao do Preview anterior nao abrange estes incrementos.

Referencias: roteiro original `docs/crm-broker-productivity-roadmap.md`, contratos individuais dos tres incrementos e testes `crm-operational-candidate.test.mjs`, `crm-local-commerce.test.mjs`, `crm-local-presentations.test.mjs`. Changelog/RLS Supabase consultados em 07/12, sem mudanca de versao do SDK: https://supabase.com/changelog.md e https://supabase.com/docs/guides/database/postgres/row-level-security.md.
