# Composicao local de apresentacoes

Base: `680f3c0`, branch `codex/crm-presentation-flow-20261202`.

## Lacuna e entrega

Leitura previa de AGENTS, Next instalado (use-client), roadmap, Presentations,
ShareComposer, PortfolioTools e marketing. O compositor existente emitia um
unico property_id no array, embora o contrato de marketing_shares aceite de
1 a 12 imoveis. Nao foi criado outro compositor ou backend.

O modal existente agora permite adicionar e remover ate 12 imoveis elegiveis.
A entrada pela ficha conserva o imovel inicial; a entrada pelo lead conserva
o vinculo. Materiais aprovados sao reunidos pelos helpers existentes e
deduplicados. Remover um imovel remove materiais exclusivos dele da selecao,
preservando materiais compartilhados. O primeiro imovel permanece primeiro no
payload (relevante ao retorno existente). Nao ha promessa de ordem na pagina
publica, cuja agregacao nao foi alterada.

Validacao bloqueia selecao vazia, excessiva ou com imovel que perdeu
elegibilidade; nao descarta silenciosamente parte da apresentacao.
Carregamento, refresh, sessao ausente e erros nas tabelas dependentes bloqueiam
a composicao. Identidade/papel remontam o rascunho. RLS e triggers continuam
como autoridade; nao houve ampliacao de carteira nem mudanca de payload.

## Verificacao

- `node --test tests/crm-presentation-selection.test.mjs tests/crm-marketing-audience.test.mjs`: 7 testes aprovados.
- `npx tsc --noEmit --incremental false`: aprovado, projeto completo sem emissao.
- `npx eslint components/crm/ShareComposer.tsx lib/crm/presentation-selection.ts tests/crm-presentation-selection.test.mjs`: aprovado.

Os testes novos executam helpers e uma verificacao estatica de wiring; nao
constituem teste de componente montado, navegador ou sessao autenticada.

## Limites

Somente ShareComposer, novo helper, novos testes e este documento foram
alterados. Sem edicao de pais/modelos compartilhados, banco, migrations,
persistencia ficticia, requisicoes remotas, servidores, build, push ou deploy.
O modulo real continua excluido do Preview congelado. Nenhuma integracao ao
Preview foi feita. Selecao de carteira/comparador nao foi conectada por exigir
edicao dos pais fora do escopo. O catalogo continua limitado aos registros
carregados e elegiveis. node_modules usa junction local para a arvore de
dependencias autorizada, nao versionada.
