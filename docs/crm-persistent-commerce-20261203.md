# Integracao comercial persistente local - 03/12/2026

Base: 66e8ae2bf2b5c0c2c1fe03ac7223548c860da851.
Branch: codex/crm-persistent-commerce-20261203.
Candidato remoto preservado: a22b4d4b4ece1b8e3039136456d67ccb14f281c8.

## Entrega local

- Propostas e negociacoes: CRUD via RPC, revisao, historico imutavel, idempotencia e retorno interno opt-in transacional.
- Parcerias: convite, autorizacao do captador, aceite do parceiro, revisao financeira independente, compartilhamento limitado e revogacao.
- Comissoes: venda real, acordo versionado, parcelas, cotas exatas, recebimentos, pagamentos registrados e estornos append-only.
- Financiamento e documentos: casos ligados a propostas, checklist, etapas, prazos, historico e notificacoes internas.
- Navegacao integrada; editores legados de propostas deixam de ser a entrada principal. Registro existente de vendas preservado.
- Trigger proposto impede trocar o contexto de uma proposta com acompanhamento documental existente.

## Persistencia e isolamento

`npm run dev:crm-commerce` inicia http://127.0.0.1:3230/login.
Contas exclusivamente sinteticas: a@example.invalid, b@example.invalid,
gestor@example.invalid e admin@example.invalid. Senha local: demo-local-only.

O adapter usa PostgreSQL PGlite em disco privado sob LOCALAPPDATA/PrivilegeCRM-Operations.
Carrega o schema historico, migrations locais e propostas explicitas. RLS, triggers,
constraints e RPCs sao executados pelo banco. O fingerprint impede reutilizacao silenciosa
de um banco com schema diferente. Fechamento e reabertura preservam dados.

A autenticacao e de fixtures locais; NAO constitui homologacao Supabase HTTP/JWT real.
Nao foram coletadas sessoes do navegador nem utilizados dados ou credenciais remotos.
Os SQL novos permanecem em supabase/proposed; nao foram aplicados remotamente.

## Evidencias desta integracao

- npm run lint: PASS.
- npm run typecheck: PASS.
- npm test: 328 PASS, zero falhas.
- npm run test:crm-local: 397 PASS, zero falhas.
- npm run build -- --webpack: PASS, configuracao publica loopback sintetica.
- Banco file-backed fechado e reaberto sem reseeding: PASS.
- Navegador: login normal A, dashboard, criacao da proposta sintetica #3, revisao 1: PASS.
- Navegador mobile 390x844: convite sintetico persistido, largura documento/viewport 390: PASS.
- Os testes SQL usam identidades sinteticas locais; nao sao testes HTTP autenticados de staging.

## Limites e proximas validacoes

A homologacao visual completa de quatro perfis e dos fluxos combinados permanece pendente.
Nenhum envio WhatsApp, integracao bancaria, aprovacao de credito, upload documental,
cron, provedor Ads ou automacao externa foi ativado. Notificacoes sao internas.
Campanhas existentes nao foram declaradas novamente homologadas por esta entrega.

Nao houve push, deployment, merge ou SQL remoto. PRs 16/20 continuam fora desta frente.
Storage e o candidato de publicacao nao foram alterados.

Residuos locais sinteticos criados pela UI: proposta #3 e convite identificado pelas
condicoes HML local. Banco privado retido; nenhuma limpeza foi executada.
