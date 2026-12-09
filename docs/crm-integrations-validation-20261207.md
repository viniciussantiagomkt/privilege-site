# Validacao do incremento operacional

Data local: 07/12/2026. Candidato de runtime: `def7eca`.
Branch: `codex/crm-operational-candidate-20261207`. Base solicitada: `1924b8f`.

| Verificacao efetiva | Resultado |
| --- | --- |
| Instalacao limpa | npm ci, 379 pacotes; Node24.15.0/npm11.12.1, registry oficial npmjs |
| Auditoria completa e producao | Zero vulnerabilidades no checkout limpo; Next16.4.6/eslint-config-next16.4.6, lockfile preservado |
| Lint / TypeScript | PASS, zero avisos/erros apos ajuste do mock de imagem |
| Testes de codigo e PostgreSQL embutido | 424 PASS, zero FAIL/skip |
| Suite CRM local existente | 397 PASS, zero FAIL; arquivos de evidencia anteriores preservados |
| Build de producao local | PASS na instalacao limpa; sem variaveis ou chamadas remotas |
| Ensaio integrado das 15 propostas | PASS, funcoes validadas na ordem contra historico + restricao aprovada; PGlite, nao PostgREST remoto |
| Login real por formulario local | A acessou dashboard e Financiamento, sem sessao injetada |
| Simulador pelo navegador | Comparou SAC/Price com valores sinteticos explicitos; salvou versao1, recarregou e reencontrou historico |
| Apresentacao pelo navegador | Geracao opt-in; apenas principal/taxa/prazo/parcelas/metodo, sem nome/renda/telefone; revogacao pelo titular e posterior indisponibilidade confirmadas |
| Mobile | 390x844, formulario e apresentacao sem overflow horizontal, 390/390; desktop1440x1000 |
| WhatsApp pelo navegador | Fila real consultada, zero pendentes e nenhum remetente configurado; acoes indisponiveis, envio externo nao verificado/bloqueado |
| Campanhas pelo navegador | Campanha sintetica propria persistida; configuracao privada de IDs Meta salva com vinculo e follow-up desabilitados; interface confirmou gravacao, sem conector externo |
| Encerramento | Sessao A encerrada pela interface. Nenhuma sessao Supabase Staging criada/utilizada |

Login/troca dos quatro perfis ja comprovados na rodada anterior foram reutilizados
como evidencia historica, nao apresentados como repetidos neste incremento.
As verificacoes novas de titularidade usam atores SQL sinteticos locais e payloads
validos; nao sao prova de HTTP/JWT hospedado. Provedores HTTP foram mockados nos
testes; nenhuma mensagem, anuncio ou lead externo foi enviado/recebido realmente.

Servidor novo: `http://127.0.0.1:3280/login`, somente loopback. Conta sintetica
`a@example.invalid`, senha publica de demonstracao `demo-local-only`.
Demais aliases: `b@example.invalid`, `gestor@example.invalid`, `admin@example.invalid`.
Nao usar essas credenciais em qualquer ambiente remoto. O banco embutido e
persistente e exclusivo desta validacao; bancos e servidores anteriores preservados.

Residuos locais: uma simulacao sintetica SAC salva e sua capability revogada;
uma campanha sintetica e seu binding Meta desabilitado, sem token de provedor.
Nenhum residuo remoto novo. Tokens nao incluidos neste documento/pacote.

## Limites de prontidao

- Nao houve consulta remota de catalogo, backup, restauracao atualizada, migration,
  push, alteracao de PR ou deployment. O Preview publicado permanece intacto.
- Capacidade de persistencia local nao significa aplicacao das propostas no staging.
- Taxas sao hipoteses informadas, nao referencias bancarias. Sem elegibilidade,
  CET, seguros, subsidio automatico ou aprovacao de financiamento.
- WhatsApp carece de credenciais/templates e webhook de entrega; landing depende
  de configuracao Turnstile, exclusao de analytics/logs e ativacao especifica.
- Recuperacao atualizada e concorrencia por conexoes PostgreSQL independentes
  continuam gates antes da proxima publicacao. Nao substituir por PGlite.
- Matriz e solicitacao consolidada estao em `crm-integrations-release-20261207.md`.
