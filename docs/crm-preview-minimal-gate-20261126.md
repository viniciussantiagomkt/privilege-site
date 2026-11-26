# Candidato de desbloqueio minimo do Preview

Base congelada: 51035a98b12f59fd1761deebb15dcee93ff75c9f.
Branch local: codex/crm-preview-minimal-gate-20261126.
SHA final: identificado no CANDIDATE.json do pacote, apos o commit.
Nenhuma alteracao remota foi executada nesta entrega. PR #16 e #20 nao foram alterados.
O desenvolvimento posterior de ec0e0c9 permanece na branch independente, fora deste candidato.

## Alteracoes propostas

SQL criado pela CLI oficial em 26/11/2026 e mantido FORA da cadeia ativa:
supabase/proposed/20261126200403_crm_restricted_preview_capabilities.sql.
SHA-256 bruto LF: dd144e95acd231adf4c1859f545cb7c1b42302acad7b2aa806c15d7d655487e6.
As 25 migrations existentes nao foram alteradas ou reaplicadas.

Storage: tres novas politicas RESTRICTIVE para INSERT, UPDATE e DELETE somente nos
buckets crm-property-images e crm-marketing. USING e WITH CHECK impedem mover um
objeto de outro bucket para um protegido. SELECT e politicas anteriores preservados.
Upsert fica coberto tanto na insercao quanto na atualizacao; exclusao, rename e move
nao podem alterar metadados protegidos pelas identidades de API sujeitas a RLS.

Vinculos: triggers BEFORE STATEMENT bloqueiam INSERT/UPDATE/DELETE/TRUNCATE em
property_images, property_videos, asset_versions e asset_relations. Triggers operam
tambem quando a escrita e iniciada por SECURITY DEFINER, sem depender da RLS do
chamador. Um trigger de properties preserva images/videos/main_image_url/video_url/
virtual_tour_url/og_image e impede inserir novas midias por campos diretos.
crm_save_property_media perde EXECUTE para PUBLIC/anon/authenticated/service_role.
O formulario preserva exatamente os valores de midia existentes, desativa entradas
de upload/URLs e nao chama a RPC ao salvar dados do imovel no Preview restrito.
Os dados de endereco, coordenadas e demais campos continuam disponiveis.

Negocios: /admin/negocios e subrotas deixam o allowlist. Todas as APIs Next continuam
negadas nesta branch. Propostas e negociacoes nao aparecem no menu nem nas acoes ou
aba do Meu Trabalho; um pedido direto de aba=negocios volta ao plano Hoje. As tabelas
proposals/negotiations/sales/sale_confirmations recebem politica restritiva para
todas as operacoes e triggers de escrita inclusive contra bypass por funcao owner.
crm_review_sale, crm_sale_review_queue e crm_management_metrics perdem EXECUTE para
PUBLIC/anon/authenticated/service_role, sem reescrever seus corpos/owners.
Workspace deixa de consultar tabelas de Negocios. Dashboard nao chama a agregacao
financeira restrita e mostra Indisponivel, nunca zero como se fosse total confirmado.
Codigo e schema do modulo permanecem presentes para futura homologacao.

## Matriz de liberacao

| Superficie | Preview apos gates | Backend proposto |
| --- | --- | --- |
| Login, papel e sessao | Preservados | current_user_role e regras existentes intactos |
| Meu Trabalho | Hoje/Atendimentos/Imoveis | Clientes/leads/tarefas/visitas preservados |
| Contatos compradores/vendedores | Preservados | RPCs e isolamento atuais preservados |
| Agenda, retornos e visitas | Preservados | DML legitimo existente preservado |
| Imoveis, captacao, busca/comparacao | Preservados, sem alterar midia | Dados do imovel editaveis; vinculos/arrays de midia protegidos |
| Leitura de midia existente | Preservada no provedor | Nenhuma nova politica SELECT em Storage |
| Upload/upsert/rename/move/delete nos dois buckets | Indisponiveis | Politicas restritivas de escrita |
| Vinculos de midia | Indisponiveis | Triggers e ACL da RPC |
| Negocios/propostas/negociacoes/vendas | Integralmente indisponiveis | Politicas, triggers e ACLs das RPCs relacionadas |
| Outras rotas admin, APIs Next e apresentacoes Next | Continuam negadas | Nao ampliadas por esta proposta |

Esta correcao NAO e uma nova auditoria nem um desligamento geral das capacidades de
marketing/campanhas/papeis/apresentacoes existentes no Supabase. A matriz anterior
continua exigindo decisao de escopo para essas superficies. Nao declarar fechamento
de todos os gates apenas porque os dois bloqueios desta entrega foram ensaiados.

## Limites e impactos obrigatorios

- O efeito SQL e de TODO o staging compartilhado, inclusive previews antigos,
  nao apenas desta branch. A aprovacao precisa aceitar isso expressamente.
- storage.objects e gerenciado por supabase_storage_admin. A conexao postgres
  anteriormente inspecionada nao possui sua titularidade. A proposta aborta com
  42501 antes do DDL se o executor nao estiver autorizado sobre Storage.
  Tambem sao necessarios privilegios legitimos sobre os objetos public envolvidos.
  Confirmar um caminho oficialmente suportado e autorizado ANTES da aplicacao;
  nao executar SET ROLE, alterar owners/memberships ou abrir permissoes para contornar.
- RLS nao limita superusers/owners/BYPASSRLS. service_role nao pode ser credencial
  da aplicacao nem identidade dos testes. A proposta nao retira privilegios internos
  gerenciados desse papel sobre Storage. Edge de midia existente so le Storage; a
  ausencia de novo writer privilegiado/segredo exposto e gate separado de configuracao.
- Metadados historicos, URLs assinadas e leitura legitima nao sao revogados.
  Triggers de vinculo tambem impedem deletes em cascata que tentem remover midia.
  Arquivamento logico sem alteracao de midia e diferente de exclusao fisica; nao ha
  autorizacao de limpeza nesta entrega.
- DELETE/UPDATE sujeitos a RLS podem afetar zero linhas sem erro. A evidencia local
  usa objeto conhecido e leitura antes/depois, nao ID desconhecido ou validacao invalida.

## Testes e evidencias

- 463 verificacoes SQL locais PASS: regressao das 25 migrations mais cenarios novos.
- 209 testes de codigo PASS, incluindo renderizacao e controles de rota/demanda.
- Politicas permissivas sinteticas de UPDATE/DELETE e indice unico local permitem
  testar upsert/move contra caminhos antes autorizados, sem depender de grants ausentes.
- Controle positivo de upload anterior, leitura propria posterior, negativa alheia,
  tarefas proprias A/B/Gestor/Admin, edicao comum de imovel e RPCs restritas.
- Escritas de Negocios/vinculos via owner tambem negadas pelos triggers.
- Reversibilidade: rollback do ensaio restaurou integralmente snapshots de politicas,
  funcoes/ACLs/owners e triggers. Isso NAO e ensaio de restore remoto apos commit.
- Testes de renderizacao: tres abas no Preview, sem link de Negocios; formulario sem
  file/URL inputs e com latitude/longitude preservadas. Proxy testado com scope habilitado,
  desabilitado e producao. Plano de dados normal permanece inalterado fora do Preview.
- Lint/TypeScript e build Webpack isolado PASS; 32 paginas estaticas. Build sem .env,
  URL loopback inativa e chave ficticia. Usa Webpack porque dependencias locais estao
  em junction fora da raiz; nao comprova variaveis Vercel ou ambiente hospedado.
- PostgreSQL local/PGlite usa identidades sinteticas SQL. Nao sao sessoes Auth reais,
  bytes do Storage ou testes HTTP do staging. Nao repetidos S2/B1/B2/B3/limpeza.

## Sequencia de autorizacao, ainda NAO concedida

1. Revisao independente do SHA do candidato, patch e SQL com o hash acima. Aceitar
   impacto staging-wide e confirmar executor legitimo de Storage/public. Sem isso: BLOCKED.
2. Autorizar exclusivamente recuperacao atual de 25 migrations em sdpqphiooiuglywcmkxv:
   dump consistente, SHA/manifesto, novo restore local isolado, preservando anteriores.
   Comparar historicos CRM/Auth/Storage, catalogo, ACLs, owners e memberships com baseline
   aprovada; investigar qualquer delta adicional, sem atualizar baseline automaticamente.
3. Preflight imediato: projeto/ref/conexao segura, 25 versoes exatas, proposta ausente,
   owners/ACLs/definicoes esperados, locks, SQL bruto e hash, backup/restore aprovados.
   Criar workspace CLI isolado com somente o arquivo autorizado como pendencia; dry-run
   oficial deve listar exclusivamente a versao 20261126200403, sem seeds/roles/repair.
4. Autorizar UMA aplicacao transacional dessa versao, de 25 para 26 migrations.
   Sem outra migration, producao, owner ou permissao gerenciada alterados.
5. Postflight somente leitura: versao uma vez, deltas esperados, SELECT Storage original,
   RPCs/objetos/owners/RLS anteriores preservados fora do delta, advisors comparados.
   Leituras autenticadas usam login oficial e fixtures conhecidas. Testes HTTP de escrita
   Storage/REST exigem manifesto/autorizacao propria, pois podem criar residuos se o gate
   falhar; nao estao implicitamente autorizados por uma verificacao nao mutante.
6. Autorizar push do SHA candidato revisado para o head do PR #20, preservando Draft e
   PR #16 Draft. Nenhuma incorporacao de ec0e0c9. Exigir CI e auditoria atual de dependencias.
7. Autorizar configuracao Preview exclusiva da branch, inventario integral de herancas,
   URL/chave publica de staging correspondentes, protecao oficial, sem chaves privilegiadas,
   analytics/Ads/webhooks/cron. Habilitar CRM_OPERATIONAL_SCOPE apenas apos gates comprovados.
8. Autorizar UM deployment protegido do SHA exato; sem prod/promocao/dominio de producao.
9. Homologacao publicada A/B/Gestor/Admin, desktop/mobile, login/logout, leitura e rotas
   negadas, sem tokens extraidos ou novas fixtures. Escritas adicionais exigem limites
   especificos; nenhuma criacao/limpeza ou mensagem esta incluida.

Parar em divergencia, falha positiva, acesso alheio, timeout, resposta ambigua ou
efeito fora do manifesto. Nao reenviar migrations/chamadas mutantes automaticamente.
Consultar historico/catalogo antes de decidir sobre resposta ambigua.

## Recuperacao

Antes do commit SQL, erro reverte a transacao inteira. Apos commit, preservar dados
e evidencias e preferir correcao pontual revisada. Uma eventual retirada da restricao
remove somente objetos crm_preview_* novos e restaura APENAS as ACLs exatas capturadas
no preflight; nunca GRANT PUBLIC generico. Exige autorizacao separada e compatibilidade
com o codigo publicado. Nao executar rollback automatico, restore remoto ou DROP CASCADE.
Backup logico nao recupera integralmente plataforma Supabase, arquivos Storage ou Auth externo.

Referencia tecnica: https://www.postgresql.org/docs/17/sql-createpolicy.html.
Politicas restritivas se combinam com as permissivas existentes, sem substituir SELECT.
