# Cadeia comercial v1 (Etapa 09 / P01)

Entrega local proposta, base `19eecc25493f15916f81ad0bc7a8657ee9f6e236`.
Sem SQL remoto, rede externa, autenticacao real, push ou deploy. A integracao na navegacao e no adaptador fica com o parent.

## Contratos

- Componente nomeado sem props: `CommercialChain`, em `components/crm/CommercialChain.tsx`. Requer o WorkspaceProvider existente; usa a identidade atual, sem novo provider/polling.
- `crm_commercial_chain_load(p_proposal_id bigint default null) -> jsonb`: opcoes proprias limitadas a 100 por lista, cobertura loaded/total/truncated, relacao selecionada, ultimos 100 eventos e indicador agregado proprio. ID direcionado prioriza a proposta na lista; nao ha busca exaustiva de leads/vendas antigos nesta versao.
- `crm_commercial_chain_command(p_request_id uuid, p_payload jsonb) -> jsonb`: `action` link/unlink, `proposal_id`, `expected_revision` da relacao (0 inexistente), `proposal_revision` atual e `reason` obrigatorio (1-500). Link exige `lead_id`; aceita `negotiation_id` com `negotiation_revision` e `sale_id` com `sale_revision`. Unlink nao aceita referencias e conserva a linha/revisao e todo o historico.
- IDs sao referencias reais, nao dados de demonstracao. Cliente/imovel sao os da proposta e venda existentes; nao sao parametros substituiveis pelo cliente. Gestor/admin so operam suas proprias referencias, sem SELECT adicional sobre carteiras privadas.

## Semantica e evidencia

As tabelas comerciais existentes nao possuem FK venda->proposta/lead. A nova `crm_commercial_chains` apenas guarda essa relacao, uma por proposta, venda unica entre relacoes ativas, lead podendo participar de propostas distintas. Nao duplica proposals/negotiations/sales e nao preenche registros antigos por heuristica. Cliente e imovel iguais apenas restringem a selecao de venda; nunca criam origem automatica.

Lead pode ser vinculado antes do aceite, inclusive no rascunho. Venda somente depois do aceite, ligada explicitamente a revisao aceita observada. Negociacao opcional deve pertencer a mesma proposta. A cadeia nao cria venda, nao muda pipeline, nao aceita proposta, nao aprova venda e nao altera o fluxo independente `crm_review_sale`/`sale_confirmations`.

Cada comando gera evento append-only com antes/depois, motivo, revisoes e snapshot da proposta (inclusive condicoes/estado/valor) e da venda. Aceites legados na revisao zero continuam legados; o snapshot registra o que foi observado no vinculo, sem fabricar um evento de aceite anterior. Edicoes posteriores de proposta, venda ou negociacao tornam a evidencia desatualizada; novo comando explicito com revisoes atuais e motivo e necessario. Arquivamento e perda de propriedade excluem a cadeia dos indicadores. A interface permite desvincular referencias fora das opcoes; nao precisa selecionar novamente o lead antigo para remover o vinculo.

Receipts persistentes por ator/request ID tornam replay exato idempotente, inclusive apos perda de resposta; conteudo diferente com o mesmo ID retorna `PT409 REQUEST_REUSED`. Referencias fornecidas sao autorizadas novamente antes do replay. UI retém request ID apos falha de transporte, bloqueia conflitos ate recarga, descarta dados em negacao, troca de identidade/papel ou resposta tardia. Nenhum retry automatico de conflito.

## Seguranca e conflitos

RPCs SECURITY DEFINER com search_path vazio e ator validado pelo workflow existente (papel habilitado, usuario nao banido, corretor ativo). Toda proposta/cliente/imovel/lead/negociacao/venda precisa estar na carteira do ator. IDs estrangeiros validos retornam estritamente `42501`, inclusive para gestor/admin e antes de conflitos de revisao. Funcoes nao concedem leitura direta das tres tabelas novas; RLS habilitada e todos os privilegios diretos revogados de public/anon/authenticated. Historico/receipts imutaveis por trigger.

CAS exige revisoes da relacao, proposta e referencias opcionais. Comandos do ator sao serializados por advisory lock; linhas de proposta, negociacao, venda e relacao sao bloqueadas, lead tem share lock. Restricao UNIQUE protege a exclusividade da venda. Eventos/receipts sao escritos na mesma transacao. Testes sequenciais nao constituem ensaio de concorrencia multi-conexao.

Conflitos nomeados `PT409`: `REQUEST_REUSED`, `STALE_CHAIN_OR_PROPOSAL`, `PROPOSAL_ARCHIVED`, `NEGOTIATION_MISMATCH`, `STALE_NEGOTIATION`, `ACCEPTED_PROPOSAL_REQUIRED`, `SALE_REFERENCES_MISMATCH`, `STALE_SALE`, `SALE_ALREADY_LINKED`, `ALREADY_UNLINKED`. Formato/campos/motivo invalidos usam `22023` (casts invalidos podem produzir erros nativos de formato). O legado `crm_review_sale` nao foi reescrito, inclusive seu contrato de conflito existente.

## Indicadores

Somente `confirmed_linked_sales`: contagem propria integral de cadeias explicitas vigentes, proposta aceita nao arquivada, revisoes coincidentes, referencias atualmente proprias e confirmacao independente `confirmed` na revisao atual da venda. Nao usa status convertido do lead, mesmo imovel ou mesmo cliente como conversao. Nao representa recebimento, lucro ou comissao paga. Vendas antigas/sem vinculo, pendentes, rejeitadas ou com evidencia obsoleta ficam fora. Custos ausentes sao explicitos (`cost_status: missing`, `roi: null`); nenhum ROI/CPL/CPA ficticio ou valor recebido inferido.

## Ordem e reversao

1. Fundacao historica e as 25 migrations versionadas, na ordem normal (sem reaplicar as 11 ja representadas no snapshot de testes).
2. `supabase/proposed/crm_proposal_workflow_v1.sql`, respeitando sua exigencia de coordenar todos os escritores legados de propostas/negociacoes.
3. `supabase/proposed/crm_commercial_chain_v1.sql`.
4. Parent importa `<CommercialChain />` na superficie autenticada escolhida; adaptador local precisa registrar os dois RPCs antes de demonstrar persistencia pela UI.

Nao promover automaticamente a migration. Para desativar, retirar a montagem e revogar EXECUTE dos dois RPCs; preservar relacoes/eventos/receipts para auditoria. Nao apagar tabelas com evidencia nem reconstruir origem por cliente/imovel. SQL usa transacao unica, timeouts locais; erro de aplicacao reverte todo o novo contrato.

## Verificacao local

Resultado em 07/12/2026: `npm test` 363/363 PASS; `npm run typecheck` PASS; `npm run lint` PASS; lint dos cinco arquivos de codigo/teste novos com `--max-warnings 0` PASS. Build nao executado nesta entrega isolada. Somente sete arquivos novos; navegacao, adaptador e componentes anteriores intactos.

`tests/crm-commercial-chain-sql.test.mjs`: PGlite real, fixture historica completa, inventario exato de 25 migrations (11 representadas pelo snapshot + 14 corpos posteriores realmente executados), workflow proposto e cadeia proposta. Matriz A/B/gestor/admin com IDs estrangeiros validos, anon/visitor/disabled/inactive/banned, legados sem vinculo, antes/depois do aceite, CAS, replay, exclusividade, edicao de venda/proposta, revisao independente, rollback de falha no evento e ausencia de receipt, referencias revogadas, historico imutavel, grants negados e cobertura truncada.

`tests/crm-commercial-chain-client.test.mjs`: contratos RPC, request ID, falhas fechadas, schema/cobertura, ausencia de ROI, verificacoes de estrutura da UI e limpeza de identidade. Nao substitui teste interativo de navegador.

`tests/crm-commercial-chain-ui.test.mjs`: componente TSX real renderizado por React com hooks/transportes controlados, selecao limitada, escape de labels, aviso sem vinculo, historico, motivos, comandos com IDs/revisoes exatos, retry apos falha de transporte, bloqueio de conflito e descarte por negacao. Nao e uma sessao interativa de navegador.

Ainda nao homologado: HTTP/PostgREST/Supabase Auth, sessoes legitimas, concorrencia multi-conexao, integracao parent/adaptador, UI visual/mobile/teclado e SQL remoto. Nenhuma dessas verificacoes e declarada aprovada por claims SQL sinteticas.
