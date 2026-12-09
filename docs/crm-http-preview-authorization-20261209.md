# Homologacao HTTP e autorizacao consolidada proposta

Preparacao de 09/12/2026. Nenhuma operacao abaixo foi executada remotamente.
O SHA final, o manifesto das 15 unidades e os hashes sao vinculados pelo manifesto
do pacote sanitizado. Nao reutilizar autorizacao de c3e2379 para outro candidato.

## Roteiro dos quatro perfis

Login oficial em runner dedicado ou navegador: Corretor A, B, Gestor e Admin.
Verificar getUser/perfil/role atuais sem registrar e-mail, JWT ou cookie. Nunca
extrair sessoes do navegador, fabricar claims ou usar service_role como usuario.
Precondicao: fixtures EXISTENTES, sinteticas, conhecidas, titulares conferidos em
manifesto privado. Ausencia de fixture = BLOCKED, sem criar substituto implicito.

| Delta | Perfis e operacao | Esperado |
| --- | --- | --- |
| Carteiras | A/B: GET/RPC proprio como controle positivo; A/B/G/Admin: mesmos IDs alheios conhecidos | Proprio positivo; alheio sem dados/42501 conforme contrato; erro generico nao comprova autorizacao |
| Retornos | A: dois INSERTs `tasks` com reserves_schedule=false, mesmo minuto e fixtures proprias | Dois IDs persistentes, dois retornos, nenhum lead perdido; nenhum envio |
| Reservas | A: INSERT de reserva exclusiva e segundo INSERT no mesmo horario; B nao disputa agenda de A | Primeira positiva; segunda PT409 sem linha adicional; agendas de corretores distintos nao se bloqueiam |
| Marcos | A: `crm_closing_command` phase concluido em caso aprovado com checklist completo e marco esperado ausente; depois controle dedicado com todos concluidos | Primeiro22023 sem efeito, segundo sucesso apenas no caso dedicado completo; nao manipular marcos por SQL remoto |
| Exclusao logica | A/B: `crm_commercial_chain_options`, link/replay com lead arquivado conhecido e payload completo valido | Lead fora das opcoes; novos vinculos/replay42501; eventos anteriores preservados |
| Financeiro | A: `crm_campaign_financial_report` antes/depois sobre fixture historica arquivada conhecida | Coorte/custo historico preservados; origem arquivada nao comprova receita; nada de apagar ledger ou inventar ROI |
| Visitas | A: imovel conhecido de outro owner, mas legitimamente atribuido a A, visita/cliente proprios; B/G/Admin: IDs privados de A com payload valido | A positivo; terceiros42501; nenhum evento/tarefa em negativas |
| Replay atual | A: save de proposta conhecida sem limpar campos, replay deliberado e tentativa com corpo diferente | Resultado idempotente, um recibo, conflito PT409; apos revogacao conhecida de referencia,42501 antes do recibo |
| Meta | B/G/Admin: binding de owner/campanha nao aprovados, pagina/formulario de fixture conhecidos; leitura direta da tabela privada negada |42501/privilegio negado; nao criar aprovacao DBA para viabilizar teste. Positivo hospedado BLOCKED se nao houver aprovacao existente |
| WhatsApp | anon/A/B/G/Admin: RPCs de worker de servico; fila propria por RPC autenticada | Worker nao executavel; leitura propria permitida. Positivo de envio/banimento por provedor permanece EXCLUIDO; SQL local comprova a revalidacao |
| Preview | Quatro perfis: desktop/mobile, Agenda/visitas/Negocios, logout e troca A/B | Rotas aprovadas acessiveis, escopo privado preservado, nenhum residuo da conta anterior |
| Integrações | Rotas publicas/worker e controles de configuracao | Permanecem desativados/bloqueados; HTTP503/404 significa gate de ambiente, nao prova de ownership no banco |

Antes de qualquer teste mutante, congelar IDs, revisoes, action_ids, payloads
completos, owners e contagens anteriores em manifesto privado. Teto proposto:
18 chamadas RPC/REST mutantes, A12/B2/G2/Admin2; inclui negativas e replay deliberado,
nao retries. A12 = quatro tarefas, dois fechamentos, dois vinculos/replays de lead
arquivado, tres saves/replays de proposta e um resultado de visita. Cada B/G/Admin2
= uma negativa de visita e uma negativa de binding Meta. No maximo tres tarefas
novas, um fechamento completo dedicado, um evento de visita positivo e um recibo
de save; auditorias/historicos correspondentes devem ser conferidos. Saves de
controle devem ser no-op com todos os campos; visita sem tarefa de follow-up.
Nao criar clientes, leads, imoveis, apresentacoes, midia ou aprovacao privada Meta.
Sem fixture suficiente, bloquear somente o caso; nao extrapolar o teto para setups.
Leituras limitadas a48 chamadas RPC/REST; login/logout oficiais separados.

Nao executar arquivo, transferencia, exclusao de milestone, lancamento financeiro
ou alteracao de role/Auth para montar controles remotos. Usar estados sinteticos
ja existentes. Esses casos mutantes de preparacao nao estao incluidos no teto.
Sem novas fixtures adequadas, resultados locais permanecem SQL PASS / HTTP BLOCKED.
Responsavel e revisao de retencao dos eventuais residuos devem ser confirmados no
manifesto antes da escrita. Limpeza e uma autorizacao posterior, nunca implicita.

## Sequencia unica pronta para autorizacao

Texto proposto, NAO uma autorizacao ja concedida:

> Autorizo exclusivamente o candidato e as 15 migrations identificados pelo
> manifesto final do pacote, somente no Supabase Staging sdpqphiooiuglywcmkxv.
> Reconheco o impacto de liberar Negocios em TODO o staging compartilhado.
> Storage/midia permanecem restritos. Autorizo a sequencia abaixo, avancando
> somente quando o gate anterior passar, sem confirmacoes redundantes.

1. Conferir SHA integral, manifesto, hashes LF das 15, identidade staging e
   vigencia do backup26/restauracao aprovados. Comparar historicos completos e
   catalogo; qualquer delta inesperado bloqueia sem atualizar baseline.
2. Executar dry-run oficial REMOTO imediato, obrigatoriamente `--skip-vault`,
   sem include-all/roles/seed. Deve listar exatamente as 15 versoes congeladas.
3. Aplicar apenas essa lista uma vez, na ordem congelada, transacoes/timeouts
   preservados. Esperado26 para41, cada versao uma vez. Sem outras migrations.
4. Postflight de objetos/ACLs/owners/RLS, restricoes Storage e controles positivos
   e negativos afetados. Corpo/assinatura de historicas H26/PT409 preservados.
5. Publicar somente o SHA aprovado e seus artefatos seguros na branch/PR20,
   manter PR16/20 Draft, CI aprovada. Sem force-push/merge/main.
6. Conferir projeto/equipe Vercel e todas as variaveis efetivas da branch Preview:
   URL/chave publica do staging verificadas, origem oficial do Preview, protecao
   oficial Vercel, `CRM_OPERATIONAL_SCOPE=operational-review-v2` e backend gate
   somente apos postflight. Flags nao substituem comprovacao de backend.
7. Ausentes: service_role/secret, tokens provedores, webhooks, Ads/analytics, cron,
   chaves de worker/Turnstile. Meta/WhatsApp/landing externos continuam desativados.
   Sem copiar configuracao de producao ou afetar outras branches.
8. Um unico deployment manual protegido, SHA exato, targetPreview. Sem --prod,
   promocao, dominio de producao ou deployment automatico.
9. Homologar somente o roteiro/tetos acima, quatro sessoes legitimas, fixtures
   conhecidas. Nao repetir S2/B1/B2/B3, limpeza ou27 controles sem impacto.
10. Encerrar sessoes, inventariar residuos e entregar URL/evidencias sanitizadas,
    separando PASS/FAIL/PARTIAL/BLOCKED. Sem homologacao comercial integral automatica.

Parada: divergencia de ambiente/hash/history, recuperacao vencida, executor sem
privilégio legitimo, controle positivo falho, acesso alheio, envio externo, efeito
inesperado, timeout ou resposta ambigua. Sem retry mutante; consultar historico e
catalogo antes de decidir. Sem rollback automatico, DROP CASCADE, limpeza, ajuste
de owners, usuarios, papeis, RLS ou producao. Uma segunda tentativa/deployment ou
setup adicional nao integra esta proposta de autorizacao.
