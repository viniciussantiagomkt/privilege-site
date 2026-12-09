# Privilege CRM | Incremento operacional de 07/12/2026

Execucao local do Codex. Complementa, sem substituir, as evidencias anteriores
em `crm-operational-candidate-20261207.md`. Nao e homologacao independente Work.
O Preview publicado e os PRs #16/#20 foram preservados. Nenhuma escrita remota.

## Entregas e limites

| Frente | Implementado com persistencia | Ainda nao comprovado/ativado |
| --- | --- | --- |
| Simulador | SAC/Price, juros efetivos explicitos, entrada/FGTS/subsidio informado, comprometimento, dois cenarios, historico por cliente e propriedade, revisao/idempotencia, compartilhamento minimo com expiracao/revogacao | Taxas oficiais, subsidio elegivel, seguros, CET e aprovacao bancaria nao sao inferidos; SQL remoto pendente |
| Meta Leads | Webhook assinado, consulta em host fixo, vinculo por campanha/owner, recibos e deduplicacao, atribuicao, distribuicao configurada ou fila institucional, follow-up interno opt-in transacional | Credenciais, propriedade Page/Form, permissoes do app, chamadas reais, concorrencia PostgreSQL independente e ativacao externa |
| Landing pages | Capability revogavel, pagina por campanha, consentimento, Turnstile verificado no servidor, origem limitada, deduplicacao e mesmo fluxo transacional de captacao | Provisionamento Turnstile, isolamento de analytics/logs/CSP e ativacao especifica; pagina publica desativada por padrao |
| WhatsApp | Fila interna persistente, consentimento explicito, remetente individual/institucional autorizado, comandos privados e worker com lease, resultados ambiguos sem retry automatico | Remetentes/credenciais/templates aprovados e envio real; aceite do provedor nao significa entrega; webhook de entrega ainda pendente |
| Financeiro | Custo conciliado BRL, CPL/CAC, vendas confirmadas explicitamente vinculadas, comissoes aprovadas e recebimentos liquidos; ROAS de recebimentos/custo | Sem custo/vinculo confiavel o indicador fica indisponivel, nunca zero inventado; importacao real Ads depende de autorizacao/credenciais |

As etapas 01-09 existentes foram reutilizadas. Etapa 10 ganhou simulador, alem
dos casos/marcos existentes. Etapa 11 ganhou os adaptadores e controles acima,
mas NAO esta conectada a provedores reais. Etapa 12 continua pendente de revisao,
recuperacao atualizada, SQL autorizado e homologacao remota do novo candidato.

## SQL, recuperacao e escopo do proximo Preview

`node scripts/crm-operational-release-plan.mjs` gera o inventario offline com
ordem, bytes, SHA-256 bruto e LF de cada uma das 15 propostas. Nenhuma proposta
foi promovida automaticamente a migration ativa. Versoes oficiais e hashes finais
devem ser congelados antes da autorizacao. Historico conhecido anterior: 26 CRM;
se todas as 15 unidades forem aprovadas, resultado esperado: 41 CRM.

O arquivo historico de restricao foi preservado byte a byte com SHA-256
`eda35818c0c89c997bfb81e819ee5746e65088fd4bd9b0c5ad44b8461b5dc763`.
Nao deve ser reaplicado. As 25 migrations anteriores tambem nao devem ser repetidas.

A ultima proposta remove exclusivamente as quatro proibicoes gerais de Negocios
e recupera tres grants de RPCs ja protegidas. O impacto e em TODO o staging
compartilhado, nao apenas no novo Preview. RLS de titularidade original e todas
as restricoes de Storage/midia permanecem. Essa mudanca exige aceite expresso.

Os helpers antigos que exigem 22/25 migrations devem continuar recusando um
historico divergente. Nao foram usados nem burlados. O novo verificador offline
exige baseline aprovada por hash, 26 versoes CRM completas, Auth85, Storage0..81,
dez categorias v2, 811 colunas, 274 indices, owners, roles e memberships. Deltas
posteriores devem interromper, nunca atualizar automaticamente a baseline.
Hashes de catalogo NAO demonstram igualdade de todas as linhas comerciais/Auth.

Antes de SQL remoto: novo backup consistente com ferramentas oficiais, manifesto
privado, restauracao em NOVO PostgreSQL17 isolado, comparacao integral e revisao
dos limites de plataforma. Nenhum backup novo ou preflight remoto foi executado
nesta rodada. Reversao deve preservar registros novos; sem DROP CASCADE,
restauracao destrutiva ou reabertura automatica de permissoes.

O Preview operacional usa `operational-review-v2` somente apos comprovacao do
backend; a variavel `CRM_OPERATIONAL_BACKEND_GATE=reviewed` e um bloqueio de
configuracao, nao prova de seguranca. Rotas de API, analytics e apresentacoes
publicas antigas permanecem negadas nesse escopo. Storage/midia continuam
restritos. Interfaces internas usam RPCs limitadas, nunca service_role no cliente.
Analytics, webhooks, Ads, cron e envio externo ficam desativados nesse Preview.

## Solicitacao consolidada para decisao, nao executada

1. Revisar candidato exato e hashes das 15 propostas; congelar versoes oficiais.
2. Autorizar leitura/preflight, backup atual e restauracao local nova, exclusivamente
   `sdpqphiooiuglywcmkxv`; parar em delta nao aprovado ou recuperacao falha.
3. Autorizar somente a lista SQL congelada, ordem especificada, dry-run exclusivo,
   aplicacao uma vez por unidade e postflight. Resposta ambigua: consultar antes,
   nunca repetir. Aceitar separadamente o efeito compartilhado de Negocios.
4. Autorizar push do SHA revisado, PR Draft, CI e um unico Preview protegido na
   Vercel, apenas staging publico, sem segredos administrativos/provedores.
5. Autorizar homologacao por login oficial dos quatro perfis, leituras e somente
   operacoes sinteticas previamente manifestadas. Sem reexecutar os 27 controles
   antigos que nao sofreram impacto, S2/B1/B2/B3 ou limpeza anterior.

Parar em acesso alheio, falha de controle positivo, envio externo, efeito fora do
manifesto, timeout ou escrita ambigua. Sem producao, merge ou limpeza implicita.

## Entrada externa necessaria, por canal protegido

- Meta: app/Page/Form de teste autorizados, token de verificacao e app secret,
  permissao de recuperacao dos leads, versao Graph suportada e mapeamento privado
  de campanhas/corretores; nao copiar valores de producao para Preview.
- WhatsApp: WABA/remetente institucional e individuais, autorizacoes/templates,
  consentimentos e mapeamento privado DBA. Preview nunca envia; ativacao em
  ambiente separado requer autorizacao especifica. Webhook de entrega e pendencia.
- Landing: origem HTTPS propria, Turnstile site/secret e hostname, politica de
  retencao/consentimento e exclusao de tokens dos logs/analytics antes de ativar.
- Ads: contas autorizadas e credenciais server-only para importacao de custos,
  moeda/periodo/escopo comprovados. Configuracao ausente nao vira integracao ativa.

Nao enviar segredos no chat. Os adaptadores sao codigo real testado localmente;
nao sao prova de integracao externa, sessoes Supabase ou homologacao HTTP remota.
