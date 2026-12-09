# Estimativa comercial local

Base: b2ca78f. Sidecar: codex/crm-commission-estimate-20261202.

## Escopo

A tabela de propostas oferece Estimar comissão apenas com sessão e dependências carregadas sem erros, proposta própria, cliente próprio conhecido, imóvel conhecido e preço representável em centavos seguros (zero incluído). Nenhuma autorização de leitura existente foi ampliada. Follow-up, negociação, retorno, registro e revisão de vendas permanecem independentes.

O modal reutiliza Modal/Button e ícones lucide. Preço começa no valor da proposta; comissão e participação da parceria começam vazios e exigem entrada explícita, inclusive zero. Participação é percentual da comissão, não do imóvel. Não coleta identidade de parceiro, banco, documentos ou dados sensíveis.

## Cálculo e limites

Entradas decimais sem agrupamento, no máximo duas casas; percentuais entre 0 e 100 inclusivos. Valores negativos, vazios, não finitos, notação exponencial, precisão excedente e centavos acima de Number.MAX_SAFE_INTEGER são rejeitados. Preços existentes fora desse formato não habilitam a ação.

Texto decimal é convertido com BigInt, limitado a centavos inteiros seguros. Comissão é arredondada ao centavo, metade para cima; parcela da parceria usa a mesma regra sobre a comissão arredondada. A parcela própria recebe o restante, garantindo soma exata. Não há impostos, deduções ou condições contratuais modelados.

## Estado e privacidade

Estado exclusivamente React, sem persistência ou simulação de gravação. Fechar/reabrir e limpar descartam entradas. Chave de conta/papel/proposta/preço remonta o formulário; seleção de outra sessão não é exibida. Falhas de carregamento ou perda de elegibilidade desmontam o modal. O aviso Estimativa não salva é permanente: estimativas não representam recebimentos reais, pagamentos, contratos, direito a comissão ou aprovação de crédito.

Não existem tabelas de comissão/parceria neste escopo. Nenhuma tabela, migration, API, chamada externa, upload ou integração financeira foi adicionada. Sem alterações globais de CSS ou modelos. Candidatea22 não foi modificado. Sem servidor, push ou deploy. Validação real de navegador fica com o processo pai; testes de fonte não substituem essa validação visual/interativa.

## Verificação local

- Helpers: node --test tests/crm-commission-estimate.test.mjs tests/crm-deal-followup.test.mjs.
- Lint restrito: components/crm/CommercialEstimate.tsx, components/crm/Deals.tsx, lib/crm/commission-estimate.ts e tests/crm-commission-estimate.test.mjs.
- TypeScript do projeto: tsc --noEmit --incremental false.
- Revisão React: estado local sem efeitos de rede, IDs de campos únicos, rótulos associados, live region, modal existente, grid responsivo sem CSS global.

Resultado: 14 testes aprovados (6 da estimativa e 8 regressões de follow-up), lint restrito sem avisos e TypeScript do projeto sem erros. Formatação monetária preserva centavos inteiros até o limite seguro, sem conversão fracionária para number. Nenhuma validação de navegador executada neste sidecar.
