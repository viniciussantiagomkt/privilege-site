# Captacao guiada local

Branch: `codex/crm-capture-delivery-20261201`. Base: `ec0e0c95f89cbaf41fa716e52d74db605c88ba84`. Entrega independente; candidato a22b4d4 preservado, sem push.

## Implementado

- Captacao em tres passos: rascunho do imovel, proprietario e complementacao. Reutiliza PropertyForm, ClientEditor, cadastro e vinculos existentes.
- Cadastro curto com titulo, categoria, cidade, bairro, localizacao e responsavel. Campos completos e midias nao sao descartados ao alternar apresentacao.
- Retomada do mesmo rascunho com verificacao de identidade, acesso e carga; nao duplica o imovel apos resposta confirmada.
- Selecao/vinculo explicito de proprietario ou contato ambos somente da propria carteira. Nenhuma conversao implicita de comprador em proprietario.
- Gestor/administrador nao recebe seu UUID como corretor padrao quando nao possui cadastro de corretor; pode manter sem corretor ou escolher um elegivel.
- Tratamento de formulario ocupado, confirmacao de descarte e pendencias de complementacao. Falhas de carga ou perda de acesso bloqueiam o fluxo.

A demonstracao loopback passou a suportar apenas rascunhos privados e vinculos de proprietario em memoria, alem da agenda existente. Rejeita reassignment, atualizacao ampla, publicacao, novas midias e vinculos alheios. O diretorio de corretores elegiveis e explicito; a RPC sintetica de midia aceita apenas os valores existentes, nunca simula upload. Cadastro/edicao de contatos continua usando ClientEditor e a RPC real existente; a API de demonstracao NAO implementa essa gravacao e devolve erro, sem falso sucesso.

## Validacao em 02/12/2026

- Oito novos testes do fluxo e quatro do provedor local: PASS.
- Suite de codigo atual: 221/221 PASS.
- TypeScript, lint sem erros e diff check: PASS.
- Build Next 16.4.6 Webpack: PASS, 32 paginas estaticas, sem credenciais remotas ou .env; Supabase loopback inativo e chave ficticia.
- Testes do provedor exercitam o handler existente sem iniciar rede; nao sao HTTP autenticado do staging nem prova de RLS.
- Navegador desktop/mobile: NAO EXECUTADO. A politica do ambiente recusou a inicializacao automatica do servidor local. Nao foi utilizado outro mecanismo para contornar a recusa. Nao declarar a URL local disponivel.

## Limites de entrega

Fluxo de rascunho e proprietario existente implementado e ensaiado em codigo. Exige homologacao visual e regressao com o provedor real autorizado antes de liberacao. Novo proprietario reutiliza o modulo existente, mas nao foi homologado por navegador nesta rodada. Nao houve SQL remoto, criacao de usuario, alteracao de RLS, push, merge, deployment ou producao.

O plano original das12 etapas foi consultado; esta frente avanca Etapa05 sem reconstruir Contatos ou Imoveis. Nao conclui parcerias, comissoes, financiamento, documentacao ou automacoes externas. Mecanismos locais nao substituem a matriz de seguranca da Etapa03.

## Integracao e recuperacao

Reconciliar PropertyForm com as restricoes de midia do candidato a22b4d4 antes de qualquer integracao futura. Esta branch nao esta autorizada como novo candidato nem deployment. Uma retirada da melhoria e somente reversao do commit local; nao exige migration nem limpeza remota. Nenhuma reversao foi executada.
