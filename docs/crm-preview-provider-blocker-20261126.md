# Preview restrito: limite efetivo do provedor

Data: 26/11/2026. Destino inspecionado somente por leitura: sdpqphiooiuglywcmkxv.
Candidato congelado: 51035a98b12f59fd1761deebb15dcee93ff75c9f, preservado.
Desenvolvimento separado: codex/crm-operational-followup-20261126, a partir de 809b90c.
PR #16 permanece fora de qualquer operacao de merge/publicacao desta entrega.

## Resultado

BLOCKED para publicacao restrita. O bloqueio de rotas Next nao restringe chamadas
diretas ao Supabase. Nenhuma migration ou alteracao remota foi executada.
Nao ha nova versao de Preview aprovada nesta entrega.

## Evidencias direcionadas de catalogo

- crm_public_presentation(uuid) e crm_record_presentation_open(uuid,uuid,boolean)
  sao SECURITY DEFINER, owner postgres, executaveis por anon e authenticated.
- sync_property_media_arrays(bigint) e executavel por authenticated. E funcao comum,
  nao trigger; suas dependencias de trigger exigem teste antes de revogar acesso direto.
- current_user_role() e dependencia essencial do login: nao deve ser bloqueada.
- crm_claim_ad_sync e crm_fail_ad_sync nao sao executaveis por anon/authenticated;
  isso nao comprova ausencia de worker privilegiado ou integracao configurada.
- crm-presentation-media e crm-ads-sync estao ACTIVE, versao 2, verify_jwt=false.
  Configuracao publica do endpoint nao significa ausencia de autorizacao interna.
- storage.objects pertence a supabase_storage_admin. A conexao postgres nao e
  membro desse papel. Nao foi tentado SET ROLE, troca de owner ou elevacao.
- Politicas CRM private media upload e marketing_storage_upload permitem INSERT
  de authenticated usando can_manage_commercial() e prefixo proprio do caminho.
  Nao dependem de crm_private.asset_readable/public_asset. Alterar somente esses
  helpers ou revogar RPCs NAO desativa upload direto.
- CRM private media read permite acesso proprio/operacional e leitura de imagens
  vinculadas a imoveis publicados. marketing_storage_read possui ramo de prefixo
  proprio que tambem nao depende de asset_readable.

Nao foram consultadas carteiras comerciais nem extraidas sessoes do navegador.
Permissao de EXECUTE nao equivale a prova de acesso indevido: controles internos
podem limitar dados, mas a capacidade nao fica indisponivel so pelo menu oculto.

## Capacidades pendentes da liberacao restrita

| Capacidade | Superficies que precisam ser delimitadas | Estado |
| --- | --- | --- |
| Apresentacoes publicas e registro de abertura | duas RPCs, shares, Edge de midia, links existentes | Nao bloqueadas no provedor |
| Midia privada/marketing | Storage SELECT/INSERT, tabelas de assets/versoes, URLs assinadas | Nao bloqueada integralmente |
| Campanhas e sincronizacao Ads | RPCs de campanha/worker e tabelas relacionadas | Revisao de ACL e bloqueio seletivo ainda necessarios |
| Alteracao de papeis | set_user_role e DML de user_roles, sem afetar leitura do proprio papel | Gate de liberacao ainda necessario |
| Revisao financeira e fechamento nao homologados | RPCs de revisao, sales/propostas e rotas correspondentes | Delimitar antes da liberacao |

Essas capacidades nao sao necessariamente falhas de seguranca existentes; sao
capacidades funcionais ainda incompativeis com o escopo reduzido proposto.
Clientes, proprietarios, leads, agenda e consulta de imoveis devem preservar seus
controles atuais. Uma revogacao global de can_manage_commercial quebraria esse contrato.
Workspace ainda consulta tabelas auxiliares de marketing em modulos operacionais;
o plano de carregamento precisa ser ajustado junto com qualquer gate de banco.

## Sequencia remota proposta, ainda NAO autorizada

1. Definir explicitamente se a restricao vale para TODO staging compartilhado.
   Um cliente pode acessar a API diretamente; um flag de branch nao cria isolamento no banco.
2. Obter caminho oficialmente suportado para aplicar politicas restritivas de
   Storage no projeto, sob identidade autorizada, SEM alterar owners, memberships
   ou permissoes internas gerenciadas. Sem esse caminho, interromper a publicacao.
3. Preparar nova migration proposta, com lista exata de RPCs/tabelas e politicas,
   sem editar as 25 migrations aplicadas. Nao ha SQL executavel parcialmente seguro
   nesta entrega: ele daria falsa garantia enquanto Storage permanece aberto.
4. Ensaiar localmente positivos de login, clientes, leads, tarefas, visitas,
   consulta de imoveis e triggers; negativas de chamadas diretas REST/RPC/Storage,
   incluindo Edge e workers. Confirmar que nao ha bypass SECURITY DEFINER.
5. Solicitar autorizacao unica delimitada pelo hash final: backup atual de 25
   migrations, restauracao nova isolada, preflight, dry-run exclusivo, aplicacao
   unica, postflight e testes nao mutantes. Backups antigos de 24 nao substituem
   recuperacao do estado posterior a B2/B3/limpeza.
6. Somente com PASS e revisao Work: solicitar push da versao identificada e UM
   deployment protegido, configuracao exclusiva de staging, sem producao/cron/Ads.

URL assinada ja emitida pode continuar valida ate expirar; nao afirmar revogacao
retroativa por mudanca de ACL. Inventario/expiracao deve integrar o gate, sem
publicar tokens. Falha ou resposta ambigua interrompe sem retry/rollback automatico.
Recuperacao deve preservar dados, recibos e auditorias; nenhuma restauracao remota
ou reabertura automatica de grants esta autorizada.

## Desenvolvimento entregue separadamente

- Proposta abre negociacao ativa existente, preservando condicoes e evitando
  oferecer criacao duplicada quando ela ja esta carregada.
- Nova negociacao contextual preenche a proposta. O formulario verifica a proposta
  visivel antes de salvar; isso e UX, nao substitui RLS/constraints do servidor.
- Proposta e negociacao abrem o editor existente de retorno, vinculado ao cliente.
  Salvamento e consulta usam o fluxo ja existente da agenda, sem nova tabela/RPC.
- Login normal local, abertura contextual, retorno salvo/visivel, mobile e logout
  foram exercitados pelo navegador com fixtures sinteticas, sem sessao injetada.

Ambiente local: http://127.0.0.1:3220/login. Conta sintetica a@example.invalid,
senha demonstrativa demo-local-only. Nao sao credenciais de staging/producao.
O simulador nao implementa gravacao de propostas/negociacoes; nao foi declarada
homologacao remota ou CRUD comercial completo a partir desse teste.

## Validacao desta alteracao

- TypeScript: PASS.
- ESLint: PASS.
- 208 testes unitarios existentes: PASS, antes do teste adicional de fronteira Edge.
- Navegador: 5 verificacoes PASS em fixtures locais.
- Teste adicional: nega RPC upstream e comprova zero chamadas privilegiadas a Storage.
- Build Turbopack em copia isolada: falhou na resolucao do node_modules por junction
  fora da raiz; nao e evidencia de falha de codigo.
- Build Webpack em copia isolada, sem .env e com destino de dados loopback
  inativo: PASS, 32 paginas estaticas geradas. Nao comprova configuracao Vercel
  nem substitui validacao Turbopack com dependencias instaladas dentro da raiz.
- Nenhum teste S2/B1/B2/B3 ou limpeza remota foi repetido.

Limite: esta entrega resolve o fluxo contextual local e identifica precisamente
o impedimento de Storage; NAO comprova fechamento completo das capacidades do
provedor, nem autoriza publicar o candidato congelado.
