# Correcao delimitada da guarda SQL

Base preservada: 22ce3715e43e9ecdc40c1c20bb7e566f29e25c7d.
Novo candidato identificado no manifesto complementar apos o commit.
Projeto exclusivo: sdpqphiooiuglywcmkxv. Nenhum DDL remoto, push ou deployment.

## Delta

Arquivo proposto: supabase/proposed/20261126200403_crm_restricted_preview_capabilities.sql.
Hash bruto LF novo: eda35818c0c89c997bfb81e819ee5746e65088fd4bd9b0c5ad44b8461b5dc763.
Hash anterior preservado nos artefatos anteriores: dd144e95acd231adf4c1859f545cb7c1b42302acad7b2aa806c15d7d655487e6.

Somente a guarda foi alterada. Todo o trecho funcional a partir de CREATE POLICY
crm_preview_no_media_insert permanece byte a byte igual ao candidato original,
SHA-256 90ea86b98da7a137adee4baee747eff90e6d161f14953e5a5f2533cb06cc564d.
Nenhuma migration aplicada foi modificada. A proposta permanece fora da cadeia ativa.

## Autorizacao por operacao

Storage recebe SOMENTE CREATE POLICY. A guarda aceita propriedade/privilegio de
owner legitimo, superuser ja existente ou delegacao exata em supautils.policy_grants.
Nao cria ou concede nenhum desses privilegios. Nao usa SET ROLE na execucao remota.

A delegacao e lida de pg_settings, deve ser uma configuracao registrada de contexto
sighup, tipo string e sem restart pendente. JSON precisa ser objeto, a chave precisa
ser current_user, seu valor precisa ser array exclusivamente de strings e conter
storage.objects qualificado. Configuracao ausente, malformada, papel/tabela divergente
ou custom setting controlavel por usuario nao autoriza o caminho delegado.

Public DDL e REVOKE tem verificacoes INDEPENDENTES: USAGE em public e plpgsql,
CREATE/USAGE em crm_private, USAGE em storage para resolver a relacao,
privilegios de owner nas nove relacoes afetadas e nas quatro funcoes com ACL revogada.
Tambem permanece a exigencia de RLS nas quatro tabelas de Negocios.
Delegacao sobre Storage nunca e usada como autorizacao desses outros comandos.

Conferencias remotas somente leitura em 30/11:
- postgres tem delegacao para storage.objects;
- nove relacoes public com autorizacao de owner;
- CREATE e USAGE em crm_private e owner das quatro funcoes: true;
- historico mantido em 25 versoes. Nenhuma tentativa de executar a proposta.

Fonte primaria: https://github.com/supabase/supautils#manage-policies.
O mecanismo permite CREATE/ALTER/DROP/COMMENT ON POLICY sem trocar owners.

## Testes

- 476 verificacoes SQL locais PASS, incluindo 13 novos cenarios da guarda.
- 211 testes de codigo, lint e TypeScript PASS.
- Adaptador local cobre owner, delegacao valida, executor divergente, tabela
  divergente/nao qualificada, ausencia, JSON invalido, array misto/tipo errado,
  contexto de usuario, restart pendente e falta de public DDL mesmo com delegacao.
- PGlite nao implementa o hook Supautils. O adaptador substitui apenas o catalogo
  de settings e o predicado de ownership de Storage para exercitar parsing e branching
  do SQL real. NAO e prova de DDL hospedado nem autenticacao HTTP.
- Regressao funcional dos bloqueios, leitura, tarefas, clientes e reversao mantida.
- Perfil recovery-preview25 tem testes PowerShell de sintaxe e rejeicao de historia
  CRM incorreta, Auth ausente e hash Storage divergente. Contrato antigo22 preservado.
- Runtime Next e lockfile nao mudaram. Build fq7MWZ42C6O0DQo-8ludI do candidato
  original reutilizado, sem repetir build apenas para empacotar SQL/documentacao.

## Recuperacao de 25 migrations

Novo perfil scripts/recovery-preview25, separado dos scripts historicos de22.
Lista exata CRM: anteriores22 mais 20261111151927, 20261118163136 e 20261125140440.
Auth: todas as84 versoes; Storage: ids0..81, com hashes revisados, e comparacao
integral contra baseline; indices: algoritmo complementar existente sem reinterpretar
hashes antigos. Dez categorias catalog-v2 preservadas. Manifesto/dump sao obrigatorios.

Baseline esperada25 derivada em banco local NOVO: clone da restauracao24 preservada,
mais SQL PT409 canonico aprovado, hash f7eaf871f07b25c4b23d690efb079557804dd4f0dcdfba179420c6ca0d7bbd0a.
Historico registrado apenas nesse modelo local, sem alterar historico remoto.
Corpo esperado5d06ec04e18c2a7a73c101f7d87ab57f e demais categorias preservadas.
Isso prepara comparacao, NAO substitui backup atual ou prova de seus dados.

Backup atual25: BLOCKED. O helper protegido falhou localmente depois do dialogo,
antes da marca de tentativa e sem criar novo diretorio/manifesto de backup. Apos
as tentativas de corrigir o helper, a entrada de senha foi interrompida, sem novas
repeticoes. Autoteste com dados ficticios passou, mas nao substitui a execucao real.
Nao ha dump novo25 ou restore desse dump para declarar aprovado.
O responsavel precisa executar o perfil revisado por entrada local protegida
funcional antes de qualquer aplicacao. O backup24 e sua restauracao foram preservados.
Nenhum PASS pode ser inferido pela disponibilidade da senha, pela baseline local
ou por dump antigo.
Arquivos privados e credenciais permanecem fora do Git. Senha por campo mascarado,
SecureString e ambiente do processo filho; nunca argumento CLI ou arquivo persistido.

## Consumidores e variaveis

Vinicius reconfirmou em 30/11 que o inventario nao mudou e nao existem consumidores
externos conhecidos. Isso e declaracao do responsavel, nao descoberta universal.
Restricoes afetam TODO staging compartilhado, previews antigos e fluxos de midia/
Negocios. Leitura de Storage preservada; BYPASSRLS/owners continuam privilegiados.
As duas Edge Functions previamente conferidas ACTIVE v2 nao foram invocadas.
Nao ha autorizacao de mensagens, Ads, limpeza ou mudancas de papel.

Inventario completo de nomes/escopos obtido em memoria pela CLI Vercel oficial
65.11.0, env ls -e preview --json:127 entradas. Valores nao exportados.
Branches candidatas nao tem variaveis proprias. Gerais de Preview encontradas:
GA4_SERVICE_ACCOUNT_JSON (sensitive), NEXT_PUBLIC_GOOGLE_MAPS_API_KEY,
NEXT_PUBLIC_CLARITY_ID, NEXT_PUBLIC_META_PIXEL_ID, NEXT_PUBLIC_GA4_ID,
LEAD_WEBHOOK_SECRET. Existencia nao prova uso; heranca nao esta neutralizada.
Faltam URL/chave publica de staging e overrides exclusivos seguros das integracoes
na branch. Nenhuma variavel foi criada/editada e daily-operations nao foi habilitado.
SSO do projeto foi conferido anteriormente; protecao efetiva deve ser reconfirmada.

## Sequencia unica apos revisao e autorizacao dos novos hashes

1. Work revisa delta da guarda, testes e novo SHA/hash SQL, preservando22ce371.
2. Concluir backup atual25 e NOVA restauracao isolada; conferir manifesto, dados,
   historicos CRM/Auth/Storage, indices, roles/owners/memberships e dez fingerprints.
   Qualquer delta inesperado interrompe; nao aceitar baseline nova automaticamente.
3. Reconfirmar ref, executor/delegacao/public DDL, proposta ausente, locks e ACLs.
   Dry-run deve listar somente20261126200403. Aplicacao unica25->26, sem outras migrations.
4. Postflight apenas deltas previstos e teste HTTP delimitado com sessoes oficiais,
   fixtures conhecidas e manifesto. Falta de arquivo sintetico descartavel/copia/hash
   bloqueia negativas destrutivas; nao criar substituto implicitamente.
5. Push do SHA revisado ao head do PR20 sem force; manter16/20 Draft. Exigir CI e
   auditoria atual. Nao incorporar a branch operacional independente.
6. Configurar somente Preview da branch, neutralizar herancas, validar origem e
   chave publica de staging, SSO e ausencia de destinos externos/credenciais admin.
   Habilitar CRM_OPERATIONAL_SCOPE apenas com backend comprovado.
7. UM deployment protegido do SHA exato. Login/logout A/B/G/M, troca de conta,
   desktop/mobile, leitura e rotas negadas; entregar URL e limitacoes para Work.

Parada: falha positiva, acesso alheio, efeito extra, drift, timeout ou resposta ambigua.
Sem retry automatico, rollback automatico, reparo de historico ou limpeza. Reversao
posterior remove apenas objetos novos e restaura ACLs EXATAS do preflight, com nova
autorizacao; nunca GRANT PUBLIC generico, DROP CASCADE ou restore destrutivo remoto.
