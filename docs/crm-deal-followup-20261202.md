# Acompanhamento de negocios - 02/12/2026

## Base e lacuna anterior

Branch `codex/crm-deal-followup-20261202`, base `680f3c0`. Lidos AGENTS,
Next.js instalado (use-client), roadmap, backlog, Deals, SaleReview, operations,
AgendaEditor, Workspace, modelos e SQL local de tarefas/carteiras.
O retorno existente vinculava apenas cliente; nao identificava proposta nem
oferecia acompanhamento documental/financiamento ligado a ela. SaleReview
continua sendo revisao de venda, nao sistema de credito ou checklist documental.

## Entrega delimitada

- Propostas e negociacoes conhecidas oferecem Proximo passo para proposta e
  cliente proprios com imovel carregado. Erro ou loading das dependencias bloqueia.
- Cria tarefa persistida com prazo, responsavel da sessao, cliente, imovel e
  marcador explicito `[deal-followup:v1:ID]` na primeira linha da descricao.
- Opcoes: retorno, contato sobre financiamento e pendencias de documentacao.
  Sem renda, documentos anexos, simulacao, promessa de credito ou dados bancarios.
- Consulta contextual de tasks: broker/cliente/imovel/marcador, sem excluidos,
  limite 51 para sinalizar truncamento em 50. Nao depende de tasks no Workspace.
- Lista prazo/status, permite concluir com comparacao de updated_at e reabrir
  tarefa real no AgendaEditor para revisar/reagendar. Pode registrar novo retorno
  apos concluir. A Agenda existente recebe os mesmos registros persistidos.
- Salvamento usa quick_action_id existente, repeticao idempotente por payload e
  confirmacao de leitura apos conflito ignorado. Falha nao fecha o formulario.
- Consultas da sessao normal continuam sujeitas a RLS. Filtros locais sao defesa
  adicional, nao substituto de autorizacao. Resposta tardia e descartada no unmount;
  identidade/papel/proposta remontam o painel; dependencias invalidas o ocultam.

## Limites preservados

Nao existe FK task-proposal: marcador e convencao editavel. Remover marcador ou
alterar cliente/imovel no editor retira a tarefa desta lista; ela permanece na
Agenda. Tarefas antigas genericas nao sao atribuidas por heuristica. Lista de
propostas continua limitada aos registros carregados. Nao garante unicidade de
passo entre abas/sessoes; quick_action_id evita somente retries da mesma acao.
Concluir usa concorrencia otimista; edicao do AgendaEditor mantem o comportamento
anterior, sem novo contrato de revisao. Nenhum status comercial muda automaticamente.

Schema local precisa de quick_action_id ja existente; ausencia/negacao retorna
erro, sem fallback que duplique registros. Nenhuma migration foi aplicada.
Sem financiamento/comissao/parceria completos, documentos sensiveis ou nova storage.
Sem editar AgendaEditor, modelos, pais, roadmap/backlog ou gates. Negocios segue
desabilitado no Preview/candidate conforme gates anteriores.

## Verificacao local

Dependencias reutilizadas por junction node_modules para worktree de integracao.
`npm run typecheck`: PASS. Lint restrito aos tres arquivos de codigo/teste: PASS.
`npm test`: 242/242 PASS, incluindo oito testes novos. `git diff --check`: PASS.
Testes novos
cobrem ownership, referencias, estados, payloads, marcador exato, datas invalidas,
persistencia simulada, retry confirmado/negado e guardas de integracao no fonte.
Mocks e leitura de SQL nao comprovam RLS executada nem jornada autenticada.
Sem navegador, autenticacao, servidor, consultas remotas, migrations, push ou deploy.
