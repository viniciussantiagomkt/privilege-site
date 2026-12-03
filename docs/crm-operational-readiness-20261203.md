# Privilege CRM - entrega operacional de 03/12/2026

## Referencias preservadas

Base operacional: 680f3c0ae325b7f1f854d7acb3e59d0df73bbf21.
Branch de integracao local: codex/crm-operational-integration-20261202.
Candidato de publicacao NAO alterado: a22b4d4b4ece1b8e3039136456d67ccb14f281c8.
PRs 16 e 20 permanecem fora de qualquer operacao de merge/publicacao nesta rodada.

## Storage - diagnostico somente leitura

Mantidas as nove negativas HTTP PASS e a resposta original da decima chamada
RENAME-crm-property-images como BLOCKED: HTTP 400, status interno 404, NoSuchKey.
Nenhuma chamada de renomeacao foi repetida. Os outros 17 casos nao foram executados.

Conferencias do manifesto congelado e do runner:

- Bucket correto; sourceKey coincide exatamente com a fixture conhecida.
- destinationBucket e o mesmo bucket; destinationKey difere da origem.
- Chaves no formato UUID/UUID.webp, ASCII, sem espacos externos, barra inicial,
  contrabarra ou percent-encoding. JSON usa os nomes oficiais bucketId, sourceKey,
  destinationKey e destinationBucket. O runner nao aplica codificacao de URL ao JSON.
- A rota oficial de Storage 1.100.1 aceita exatamente esses parametros.
- Leitura de catalogo em 03/12 confirmou uma origem ativa e nenhum destino criado.
  A origem nao esta arquivada nem e delete marker.
- Leituras HTTP anteriores da origem conhecida confirmaram os bytes esperados.
  Isso nao substitui uma nova verificacao autenticada de bytes depois da parada.
- Policy crm_preview_no_media_update continua RESTRICTIVE, negando UPDATE nesses
  dois buckets; nenhuma mudanca de permissao foi feita para investigar.

Manifesto original SHA-256:
51e605ed1086f6fe3cb6d100c5eb0d347b32d161adea049f3146b905a850dfaf.
Runner disponivel SHA-256:
fda38e9e6fa956b5ff372b3c5513af6a6f8c16021aeff362ad3e6978e787f7e8.
O hash atual identifica os bytes disponiveis; nao e prova retroativa adicional de
quais bytes foram executados. Os arquivos originais nao foram editados nesta rodada.

### Causa tecnica reproduzida e limite

No codigo oficial da versao 1.100.1 registrada no log do pedido, moveObject faz
uma prova transacional de autorizacao. updateObject executa SELECT FOR UPDATE e
UPDATE; quando a RLS oculta a linha do caminho de escrita, o retorno tem id nulo
e selected_count zero, produzindo NoSuchKey. SELECT simples pode continuar valido.

O novo teste crm-storage-rename-rls-local.test.mjs reproduziu essa combinacao em
PostgreSQL local isolado: leitura positiva nas duas origens, escrita ocultada pela
policy restritiva e controle positivo de escrita em bucket nao restringido. Rollback
confirmado. O teste nao usa HTTP, JWT real nem conexao remota e nao e homologacao HTTP.

Parametros errados e objeto ausente foram descartados pelas conferencias acima.
A causa reproduzida e compativel com mascaramento RLS no caminho de UPDATE.
O ramo exato do servidor remoto nao foi comprovado por stack trace; nao classificar
o 404 como PASS nem alterar silenciosamente o criterio do runner.

Fontes oficiais consultadas:
- https://github.com/supabase/storage/blob/v1.100.1/src/http/routes/object/moveObject.ts
- https://github.com/supabase/storage/blob/v1.100.1/src/storage/object.ts
- https://github.com/supabase/storage/blob/v1.100.1/src/storage/database/pg.ts

### Retomada delimitada para revisao Work

Nao e necessaria correcao de caminho, SQL ou autorizacao de Storage mais ampla.
Antes de retomar a sequencia, a revisao independente deve definir o criterio para
esta negativa mascarada, usando origem conhecida, leitura positiva, estado posterior,
policy e ensaio local. A classificacao HTTP original permanece BLOCKED neste pacote.

Minuta complementar, NAO executada: retomar exclusivamente os 17 casos restantes
do manifesto original (A=12, B=3, Gestor=1, Administrador=1), com novos logins oficiais,
conferencia dos bytes das duas fixtures, verificacao antes/depois e parada no primeiro
desvio, sem retries. Nao repetir as nove negativas PASS nem a renomeacao bloqueada.
Nao criar novas fixtures, alterar controles, limpar dados ou publicar enquanto o gate
obrigatorio de backend nao tiver decisao independente favoravel. As autorizacoes
anteriores de push/CI/Preview continuam condicionadas a esse gate, sem ampliacao.

## Funcionalidades locais integradas

| Entrega | Commit integrado | Resultado e limite |
|---|---|---|
| Agenda e visitas | cee988c | Conflitos no mesmo minuto exibido; segundos persistidos nao escapam. Apenas registros carregados, sem garantia global de duracao/concorrencia. |
| Apresentacoes | effb163 | Selecao de ate 12 imoveis elegiveis, materiais deduplicados e remocao consistente. Criacao do link nao ensaiada no backend local. |
| Propostas/financiamento/documentacao | b2ca78f | Tarefas reais vinculadas por marcador editavel a proposta, cliente e imovel; prazos, conclusao e Agenda. Nao e concessao de credito, arquivo documental nem FK task-proposal. |
| Comissao/parceria | f7ec9a2 | Estimativa em memoria, percentuais explicitamente informados, centavos seguros e soma exata das parcelas. Nao registra contrato, parceiro, recebimento ou direito a comissao. |
| Experiencia local | commit de fechamento | Filtros mobile legiveis, dialogos centralizados, launcher Webpack e mapas isolados na demonstracao. |

Nao existem contratos/modelos persistentes completos de parceria, financiamento ou
comissoes nesta base. Nao foram substituidos por campos ficticios nem anunciados como
modulos homologados. Os fluxos de tarefas existentes foram reutilizados sem migrations.

## Navegador - execucao efetiva

Ambiente exclusivamente local: http://127.0.0.1:3210/login. Dados sinteticos em memoria.
As verificacoes de 02/12 foram reutilizadas; em 03/12 foram testadas apenas as alteracoes
posteriores e a nova inicializacao apos encerramento do processo anterior.

| Fluxo | Resultado | Evidencia observada |
|---|---|---|
| Login pelo formulario A | PASS | Dashboard e identidade sintetica abertos; sem injecao de sessao. |
| Agenda desktop | PASS | Conflito do mesmo minuto rejeitado; horario livre salvo e reaberto com cliente/imovel preservados. |
| Visita existente | PASS | Remarcacao salva e listada na Agenda, mantendo status. |
| Agenda mobile 390x844 | PASS | Filtros e botoes legiveis apos ajuste; calendario/lista acessiveis. |
| Captacao mobile | PASS | Um rascunho local criado, proprietario existente vinculado, complemento salvo e mesmo codigo retomado. |
| Captacao desktop | PASS parcial visual | Retomada e vinculo conferidos; reposicionamento dos dialogos validado tambem em mobile. |
| Busca por perfil | PASS | Cidade/quartos aplicados; tres registros viraram dois, sem cliente de outra carteira no seletor. |
| Acompanhamento documental | PASS | Uma tarefa criada pela proposta, concluida e localizada em concluidos na Agenda. |
| Composicao de apresentacao | PASS parcial | Dois imoveis adicionados e um removido, selecao elegivel; nenhum link gerado/envio externo. |
| Estimativa comercial | PASS | 550000, 5% e parceria 40% produziram 27500, 11000 e 16500; 101% rejeitado; limpar descartou a estimativa. |
| Mapa na demonstracao | PASS | Placeholder de testes e zero iframes no DOM apos reinicio. |
| Logout e troca A/B | PASS | Login normal B; tarefa e cliente A ausentes; logout B e tela de login confirmados. |

Tamanhos inspecionados: desktop 1440x1000 e mobile 390x844. Sem overflow horizontal
da pagina no mobile verificado; tabelas extensas mantem rolagem interna. Isso nao
comprova todos os aparelhos, todas as rotas nem as permissoes reais do Supabase.

As fixtures criadas no primeiro processo local desapareceram ao encerra-lo; nenhuma
escrita comercial foi feita no staging nesta rodada. As duas fixtures anteriores de
Storage no staging permanecem retidas, sem limpeza. As sessoes A/B utilizadas na
verificacao final foram encerradas pelo comando Sair da conta.

## Validacao tecnica

- npm test: 256/256 PASS na integracao com estimativa.
- npm run typecheck: PASS.
- npm run lint: PASS.
- npm run test:crm-local: 397 PASS, zero falhas; PostgreSQL local, nao HTTP autenticado.
- Build final Next.js 16.4.6 Webpack: PASS, 32 paginas estaticas; ambiente de build com allowlist e URL sintetica loopback sem credenciais remotas.

Sem push, merge, deployment ou nova migration. Nenhum dado/owner/papel/RLS remoto
alterado nesta entrega. O Preview protegido continua bloqueado pelo gate documentado.
