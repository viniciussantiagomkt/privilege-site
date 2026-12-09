# Agenda e reagendamento local

Branch: `codex/crm-agenda-delivery-20261201`. Base: `ec0e0c95f89cbaf41fa716e52d74db605c88ba84`. Entrega independente; nao incorporada ao candidato a22b4d4 e sem push.

## Implementado

- Reagendar tarefas e visitas ativas pelo editor existente, preservando ID, estado, cliente, lead e imovel.
- Bloquear horarios iniciais iguais por responsavel entre tarefas e visitas do snapshot carregado; normalizar offsets e excluir somente a propria entidade.
- Desconsiderar itens encerrados ou cancelados; encaminhar a escolha de visita remarcada ao editor de data.
- Rejeitar edicao se identidade, titularidade, snapshot ou registro carregado mudaram. Preservar campos em erros de persistencia.
- Confirmar descarte de alteracoes pendentes; informar conflitos com foco no alerta acessivel.

Sem novas rotas, tabelas, RPCs ou regras de permissao. O backend existente continua sendo a autoridade. Esta verificacao e local: nao e lock, garantia de concorrencia, busca global de conflitos, calculo de duracao ou deslocamento. Registros fora do recorte de ate 500 linhas por tabela nao sao avaliados.

## Validacao em 02/12/2026

- Sete novos testes focados: PASS.
- Suite de codigo: 216/216 PASS.
- TypeScript, lint sem erros e diff check: PASS.
- Build Next 16.4.6 Webpack: PASS, 32 paginas estaticas; ambiente allowlisted, Supabase loopback inativo e chave ficticia, sem .env ou credencial remota.
- Navegador desktop/mobile: NAO EXECUTADO nesta rodada. A inicializacao automatica do servidor local foi recusada pela politica do ambiente; nao houve tentativa de contornar essa recusa. Nenhuma URL local foi declarada operacional.

Nao repetidos S2/B1/B2/B3 ou migrations remotas. Nao houve acesso a producao, push, merge ou deployment.

## Relacao com as 12 etapas

O plano `crm-broker-productivity-roadmap.md` e a matriz integrada de 26/11 foram consultados antes da continuidade. Esta entrega avanca Etapas04/07, reutilizando Agenda e AgendaEditor. Etapas01/02/03 mantem evidencias anteriores; Etapa05 avanca em branch separada. Busca/comparacao da06 e modulos existentes de09/11 foram preservados. Parcerias08, financiamento/documentos10, comissoes/fechamento e automacoes externas nao foram declarados concluidos. A Etapa12 continua condicionada a homologacao real e gates do Preview.

## Integracao e recuperacao

Revisar semanticamente a interface Agenda e seu helper/testes; nao importar uma branch inteira sobre o candidato aprovado. Retirada desta melhoria requer apenas reverter seu commit local, sem SQL ou mudanca de dados. Nenhuma reversao foi executada.
