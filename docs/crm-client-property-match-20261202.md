# F02 / Etapa 06 - perfil para filtros existentes

Entrega exclusivamente local em `codex/crm-client-property-match-20261202`, base `ec0e0c95f89cbaf41fa716e52d74db605c88ba84`.

## Inventario e integracao

Lidos AGENTS.md, roadmap de produtividade, entrega operacional integrada e documentacao instalada Next 16.4.6 sobre use client. Ja existiam InterestProfile/validateInterest/moneyCents, filtros PortfolioFilters/filterPortfolio, comparador, PortfolioFiltersBar e clientes carregados pelo Workspace na rota de imoveis. Nao foi necessario alterar Properties, Workspace, model, contatos, Agenda ou CSS; nenhum patch no pai e necessario.

PortfolioFiltersBar agora permite aplicar perfil de cliente proprio carregado (cliente ou ambos). A acao substitui filtros de cidade, categoria conhecida, orcamento e quartos; depois permite ajuste manual e limpeza existentes. Nao guarda selecao de cliente, nome ou perfil em estado/storage. Revalida titularidade e perfil no momento da acao; indisponibilidade, refresh, erro de sessao/clientes/imoveis desabilitam a selecao. AdminGuard existente remonta a arvore pela identidade/papel. Nenhuma consulta adicional ou bypass de carteira.

Categorias conhecidas: apartamento -> Apartamentos, casa -> Casas, condominio -> Condominios, terreno -> Terrenos, com labels do catalogo existente (incluindo acentos). Comercial/outro nao sao convertidos em categoria ficticia. Cidade/categoria sem ocorrencia carregada continuam visiveis no filtro, sem ampliar resultados. Quartos aceita 1-30, conforme o validador de perfil; zero significa sem restricao minima.

## Limites

- Apenas clientes e imoveis ja carregados/autorizados; nao e busca completa nem garantia de compatibilidade. Limite/paginacao e demais filtros de texto/escopo/status do pai permanecem inalterados.
- Finalidade, bairros, vagas, preferencias, entrada e condicoes de pagamento nao possuem equivalencia neste filtro. Aviso explicito na interface; nao ha enquadramento de financiamento/MCMV ou inferencia por preco.
- validateInterest reutiliza moneyCents (BigInt) para validar orcamento e intervalo. Strings monetarias sao repassadas sem calculo ou conversao nova. filterPortfolio/getPropertyNumericPrice existentes continuam comparando e arredondando o preco textual do imovel para reais; esta entrega nao certifica precisao financeira em centavos da busca herdada.
- Sem ranking, alertas, novo CRUD, outra busca, persistencia ou declaracao de conclusao integral da Etapa 06.
- Nenhum acesso remoto Supabase/Vercel/GitHub, env privado, SQL, migration, push, merge, deployment ou producao. Candidato a22b4d4 nao alterado/incorporado. node_modules e junction local para crm-operational-priority-20261125/node_modules.

## Testes Focados

`node --test tests/crm-property-match.test.mjs tests/crm-operations.test.mjs`: 18/18 aprovados. Inclui titularidade, perda/troca de identidade no helper, cliente ausente, tipos de contato, perfil invalido, valores exatos preservados, categorias conhecidas/desconhecidas, nenhuma inferencia financeira e consumo pelo filtro existente. Assercoes de UI sao estaticas, nao testes de navegador. Primeira execucao teve falso positivo na assercao de consulta por Array.from; assercao corrigida e suite reexecutada integralmente.

## Typecheck

`npm run typecheck`: aprovado.

## Lint

`npm run lint -- components/crm/PortfolioTools.tsx lib/crm/property-match.ts tests/crm-property-match.test.mjs`: aprovado.

## Revisao e Pendencias

Diff revisado e `git diff --check` aprovado. Sem alteracoes fora dos quatro arquivos autorizados. Nenhum servidor iniciado; build, navegador, teclado/mobile e jornada autenticada nao executados. Homologacao visual/autenticada permanece pendente, inclusive troca de conta na UI e combinacao com filtros preexistentes do pai. Testes sinteticos locais nao substituem essas evidencias.
