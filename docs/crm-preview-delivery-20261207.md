# Preview protegido - fechamento

Execucao: 03/12/2026. Disponibilidade e referencia remota reconferidas em 07/12/2026.

## Publicacao

- URL: https://privilege-site-3pdgpa4c0-viniciussantiagomkts-projects.vercel.app/login
- Deployment: dpl_Ed4zmCPFrBkGquNhwnXkbae4yNpg, READY, target null (Preview).
- Commit exato: a22b4d4b4ece1b8e3039136456d67ccb14f281c8.
- Branch publicada: codex/crm-operational-priority-20261125.
- PR #20 em Draft; PR #16 preservado em Draft. Sem merge.
- CI #97: SUCCESS, https://github.com/viniciussantiagomkt/privilege-site/actions/runs/47210655193.
- Staging exclusivo: sdpqphiooiuglywcmkxv. Sem nova migration nesta publicacao.
- Restricao previamente aplicada: 20261126200403; SQL SHA-256
  eda35818c0c89c997bfb81e819ee5746e65088fd4bd9b0c5ad44b8461b5dc763.
- Um deployment manual; nenhuma promocao ou dominio de producao.

## Controles HTTP

Os 16 controles pendentes foram executados uma unica vez, preservando as evidencias
anteriores. Com os nove controles iniciais e os complementos dos dois primeiros
casos de rename/move, o manifesto de 27 operacoes ficou coberto:

- 21 negativas explicitas de permissao: dez Storage e onze REST/RPC.
- Duas remocoes com zero linhas, comprovadas por leitura positiva dos objetos conhecidos.
- Quatro respostas NoSuchKey conservadas integralmente e encerradas somente pelo
  complemento autorizado: origem legivel pelo titular, caminho/ID/versao/SHA-256
  preservados, destino ausente no catalogo confiavel e nenhum efeito parcial observado.

O arquivo HTTP original preserva PENDING_READONLY_COMPLEMENT nos dois casos finais;
os registros posteriores READONLY-COMPLEMENT: PASS concluem esses casos. Nao houve
reenvio de escrita, alteracao de policy, novas fixtures ou limpeza nesta rodada.
Os quatro logouts HTTP retornaram 204.

Matriz individual: tests/security/crm-preview-controls-matrix-20261207.json.
Respostas originais: crm-preview-initial-http-20261202.json,
crm-preview-resume-http-20261203.json e crm-preview-final16-http-20261203.json,
todos em tests/security. Os complementos de rename/move permanecem separados.

## Configuracao e protecao

Inventario completo pela CLI oficial: 143 variaveis anteriores, mais 14 exclusivamente
Preview/branch. Variaveis anteriores, inclusive producao e outras branches, preservadas.
URL e chave publica conferidas com o staging e o fingerprint aprovado. Nenhuma chave
administrativa configurada. Integracoes GA4/GTM/Meta/Clarity, mapas e webhooks desativados
por overrides vazios da branch, inclusive o segredo GA4 herdado. Valores nao exportados.
CRM_OPERATIONAL_SCOPE=daily-operations somente apos os controles do backend.

Protecao oficial Vercel preservada. Requisicao sem autenticacao recebeu redirecionamento
de protecao. Verificacoes HTTP autenticadas usaram a CLI oficial, sem alterar a protecao.
Origem canonica compilada para a URL real do Preview via build command deste deployment;
as configuracoes globais do projeto permaneceram identicas.

Login e HTML inicial privado: HTTP 200, sem identificadores de fixtures ou emails privados
na amostra SSR. Isso isoladamente nao comprova autorizacao. Negocios, marketing, APIs
administrativas, API de leads e apresentacoes retornaram 403 pelo guard de escopo.

## Navegador real

Login normal pelo formulario, sem injecao ou extracao de sessoes.

| Perfil/cenario | Resultado | Evidencia e limite |
| --- | --- | --- |
| A | PASS | Dashboard, Meu Trabalho, atendimento proprio, ausencia da fixture B, Agenda e logout. |
| B | PASS | Dashboard e cliente proprio conhecidos; fixture A e residuos de A ausentes; logout. |
| Gestor | PASS | Papel exibido corretamente; fixture propria presente, clientes privados A/B ausentes; logout. |
| Administrador | PASS | Papel correto, fixture propria, sem clientes A/B; Negocios negado por URL direta; logout. |
| URL privada apos logout | PASS | Redirecionamento para login e nenhum texto das fixtures particulares. |
| Desktop/mobile | PASS com ressalva | 1440x1000 e 390x844; sem overflow horizontal da pagina; tabela de contatos com rolagem interna. |
| Filtros mobile da Agenda | PARTIAL | Controles legados ficam compactos. Melhoria local ja existente nao foi incorporada silenciosamente. |
| Teclado | PASS limitado | Foco navegavel entre controles observados; nao equivale a auditoria integral de acessibilidade. |

Nenhum cliente, lead, tarefa, visita, apresentacao ou midia foi criado na homologacao
publicada. Nenhuma mensagem foi enviada. As quatro sessoes utilizadas foram encerradas.
No DOM final nao foram encontrados embeds ativos dos provedores proibidos; nao foi
capturado um trace completo de rede pelo navegador. Sem declaracao de homologacao
integral da Etapa 03 ou autorizacao para operacao comercial com dados reais.

## Escopo disponivel

Dashboard, Meu Trabalho (Hoje/Atendimentos/Imoveis), contatos compradores/proprietarios,
leads, Agenda/retornos/visitas e imoveis/captacao sem escrita de midia. Negocios,
propostas, negociacoes, vendas, uploads, vinculos de midia, apresentacoes e demais
rotas excluidas continuam bloqueados no candidato conforme a matriz aprovada.
As escritas comerciais nao foram re-homologadas por este teste de leitura publicado.

## Frente operacional independente

Branch: codex/crm-persistent-commerce-20261203, codigo em 748196f60893a90b705150b0470c5c278bd69c60.
Persistencia PostgreSQL local, propostas/negociacoes com historico/CAS/idempotencia,
parcerias com consentimentos, comissoes vinculadas a vendas/acordos e acompanhamento
documental com prazos/notificacoes internas permanecem separados do Preview.

Incrementos finais: nomes/status de parcerias e acessibilidade do menu; filtros de
fase/tipo, referencias legiveis e cobertura de paginacao do acompanhamento documental.
SQL desses novos modulos permanece proposto, sem aplicacao remota.

Validacao reutilizada da frente operacional: 344 testes de codigo, 397 verificacoes
CRM locais, lint, TypeScript, npm ci isolado e build aprovados. Testes focados de UX
tambem reexecutados na integracao. Isso nao substitui homologacao Supabase HTTP real.

Auditoria do candidato congelado em 03/12: producao zero, uma critica dev de cross-spawn
7.0.6, GHSA-ghv9-86vm-4v8m, restrita a argumentos nao confiaveis para batch no Windows.
CI e build Vercel Linux nao utilizam esse caminho. Correcao compativel 7.1.2 preparada
somente na frente operacional: auditorias completa e de producao zeradas na execucao
documentada. Nao afirmar vigencia permanente dessas auditorias.

## Retencao

Fixtures sinteticas e arquivos descartaveis anteriores permanecem no staging. Nenhuma
limpeza nova foi executada. Responsavel previamente definido: Vinicius, revisao de
retencao em 10/12/2026. Dumps, credenciais, tokens, configuracoes e runners privados
permanecem fora do pacote e do Git.
