# Privilege CRM | Correcoes consolidadas do parecer Work

09/12/2026, America/Sao_Paulo. Base `c3e2379b0929b5feb93979a9efb30f1d2c49d880`.
Branch `codex/crm-operational-candidate-20261207`. Execucao Codex e agentes;
nao substitui revisao independente Work. Preview publicado preservado.

## Correcoes efetivas

| Ressalva | Correcao e evidencia |
| --- | --- |
| Auth historico 00 | Validador aceita exclusivamente `00` ou identificador de 14 digitos, exige unicidade e compara TODAS as 85 versoes; ausencia, extra, duplicada, `0` e `000` rejeitados. SHA bruto aceita representacao hexadecimal maiuscula sem alterar bytes/hashes historicos |
| Retorno versus reserva | `tasks.reserves_schedule`: dados antigos e reservas mantem exclusividade; ingressos Meta/landing criam retornos explicitamente nao exclusivos. Trigger, precheck de visita e filtro local respeitam a classificacao. Eventos concorrentes distintos nao perdem leads/tarefas |
| Encerramento incompleto | Exige inicializacao comprovada e TODOS os seis marcos de financiamento ou quatro de documentacao concluidos. Ausencia parcial/total e concorrencia com alteracao de marco impedem fechamento |
| Lead excluido | Sem novas opcoes/vinculos/replay operacional com lead arquivado; historico imutavel preservado. Coorte/custo historico continuam registrados, mas origem arquivada nao comprova receita/CAC/ROAS atual |
| Visita, owner e responsavel | Imovel pode pertencer ao titular OU estar legitimamente sob sua responsabilidade. Cliente e visita continuam privados; terceiro sem acesso nao e autorizado |
| Meta | Aprovacao privada vincula pagina/formulario, owner e campanha exatos. Usuario autenticado nao se autoaprova nem troca owner/campanha com o mesmo par. Aprovacao tem revalidacao em cada ingresso; nenhum provedor foi ativado |
| WhatsApp | Claim e verificacao imediatamente anterior ao dispatch revalidam usuario existente, banimento/exclusao, papel/desativacao, corretor ativo, ownership, remetente e consentimento. SQL de servico nao simula uma sessao de corretor |
| Replay apos revogacao de referencia | PostgreSQL real revelou dois retornos de recibo apos transferencia/exclusao do cliente. Proposta/negociacao agora revalidam e bloqueiam referencias atuais ANTES do replay; recibos/historico continuam imutaveis |

As alteracoes SQL estao exclusivamente nas 15 propostas ainda nao aplicadas.
Nao houve edicao de migrations historicas, H26/PT409 aplicadas, RLS/usuarios
remotos ou permissoes gerenciadas. Liberacao de Negocios continua ultima unidade.

## Validacao efetiva

- 442 testes de codigo/PGlite: PASS, zero FAIL/skip. Substituem a rodada anterior
  de 424; nao somar ambas como testes distintos. As 397 verificacoes historicas
  permanecem evidencias anteriores, sem repeticao desnecessaria.
- Lint e TypeScript: PASS. Build Next16.4.6 em checkout de validacao com
  dependencias instaladas: PASS, variaveis sinteticas loopback, sem dados remotos.
- PostgreSQL nativo17.11: 16 verificacoes PASS, conexoes/processos independentes,
  PIDs distintos, recibos idempotentes, CAS/PT409, lancamentos em centavos exatos,
  transferencias consentidas, referencias revogadas e exclusao logica.
- Tres provas adicionais dentro dessas 16 observam a sessao concorrente bloqueada
  via `pg_blocking_pids`, mantem o holder aberto e so entao fazem commit: replay
  apos transferencia, replay apos arquivo e fechamento com marco ausente.
- Outro ensaio PostgreSQL17.11: 10 cenarios PASS de Meta/landing simultaneos,
  replay, colisao telefonica atomica, reservas exclusivas entre tarefas/visitas e
  precheck de visita diante de retornos comerciais. Nenhuma chamada a provedores.
- Atores SQL sinteticos NAO sao homologacao HTTP/JWT. Testes HTTP novos permanecem
  pendentes de aplicacao autorizada e login oficial; roteiro separado.

Falhas iniciais foram preservadas: colisao PT409 em ingressos e dois replays
indevidos antes das correcoes; depois, um problema de observador do harness com
snapshot de estatisticas em cache. Corrigido o observador, as provas de bloqueio
passaram; nao foram convertidas falhas de negocio em resultados esperados.

## Recuperacao e inspeccao remota somente leitura

Identidade confirmada por conector oficial: `privilege-imoveis-staging`, ref
`sdpqphiooiuglywcmkxv`, ACTIVE_HEALTHY, PostgreSQL17.11.0.003.
Snapshot atual comparado integralmente ao postflight aprovado de 01/12:
dez fingerprints v2, owners/ACLs/RLS, roles/memberships, 26 versoes CRM, 85 Auth
(incluindo 00), Storage0..81 com nomes/hashes, 811 colunas e 274 indices: igualdade.
O backup repetiu a verificacao antes/depois; nenhum delta foi aceito automaticamente.

Backup novo, consistente, privado:

- Criado em 09/12/2026, `17:38:29Z` (14:38:29 Brasilia).
- 900429 bytes, pg_dump17.11, formato custom; listagem e decodificacao PASS.
- SHA-256: `5711e483c54f8cff54da1e1bcfa0f616a8367a1b8306357328d03a0bab84d0d0`.
- Manifesto privado SHA-256: `ee1f756d83c23abdb59f6494acbb6bd3c208fdc8886e48a4fc26f87edbb5209d`.
- Restauracao transacional em NOVO banco do container local pinado, sem rede e
  sem portas publicadas: PASS. Nenhuma restauracao anterior sobrescrita.
- Catalogo completo dos cinco schemas do contrato, historicos, ACLs, owners,
  RLS, roles/memberships e indices: igualdade exata. Nenhum indice invalido ou
  constraint nao validada no escopo; tabelas publicas continuam com RLS.

Limites de plataforma ja aceitos permanecem individualizados:

1. Origem17.11 versus container17.6. A concorrencia foi testada separadamente em
   PostgreSQL17.11 nativo; nao afirmar que o container usa17.11.
2. `pg_stat_statements`1.11: owner local supabase_admin, origem postgres.
3. `pgcrypto`1.3: mesma diferenca de owner.
4. `uuid-ossp`1.1: mesma diferenca de owner.
   Nao foram alterados owners/grants para esconder diferencas. `plpgsql` e
   `supabase_vault` possuem versoes e owners correspondentes.
5. Fora do escopo dos cinco schemas, `realtime.messages_payload_exclusive`
   permanece NOT VALID tanto na origem como na restauracao, com a mesma definicao.
   Foi identificado por leitura; nao foi validado, corrigido ou tratado como novo
   defeito da aplicacao. O primeiro gate global excessivamente amplo foi refinado
   ao escopo explicitamente contratado, preservando o alerta complementar.

Backup nao inclui bytes Storage, configuracao completa da plataforma, credenciais
externas ou garantia de igualdade de todas as linhas com o banco vivo. Hashes de
catalogo nao sao hashes de dados comerciais. Dump, roles e dados Auth permanecem
fora do Git/pacote. As evidencias e recuperacoes antigas foram preservadas.

## Preparacao da release

Workspace isolado gerado pela CLI oficial Supabase3.5.0: 26 historicas + 15 novas.
Versoes novas foram geradas por `migration new`, sem inventar/reparar versoes.
Conteudo das propostas exportado explicitamente em LF; manifesto distingue
SHA bruto da proposta, SHA LF e bytes do arquivo congelado. Historicas preservadas.
O manifesto final do pacote lista nomes, versoes e SHA-256 das 15 novas unidades.

Dry-run oficial em PostgreSQL17.11 loopback, banco sintetico NOVO com historico
completo de 26 versoes: PASS, lista EXCLUSIVAMENTE as 15 novas em ordem, Negocios
por ultimo, historico segue26 e novos objetos continuam ausentes. Usou
`db push --dry-run --skip-vault`, sem include-all/roles/seed. Isso NAO e dry-run
no staging; o dry-run remoto imediato deve ocorrer somente apos autorizacao.

Nenhum push, deployment, merge ou migration remota foi executado. PRs16/20
nao foram modificados e devem permanecer Draft. Nenhum dado real foi usado nos
testes locais, nenhum envio externo ou encerramento de backend remoto ocorreu.

## Pendencias reais

- Revisao Work e autorizacao expressa vinculada ao novo SHA e manifesto congelado.
- Preflight/dry-run imediato no staging e homologacao HTTP dos deltas por sessoes
  legitimas apos aplicacao; fixtures desconhecidas/ausentes resultam BLOCKED.
- Conferencia integral das herancas/configuracoes Vercel no momento autorizado.
- A senha foi exposta pelo usuario durante uma tentativa de entrada no console.
  Nao foi copiada a evidencias, scripts ou pacote. Rotacao pelo responsavel, por
  canal oficial, e necessaria antes do uso oficial; nao houve redefinicao automatica.

Os erros locais do helper (case do hash e variaveis libpq vazias) foram corrigidos
e testados antes do backup bem-sucedido. A entrada passou a campo mascarado sem
prompt livre apos encerramento. Nenhuma senha aparece neste documento.
