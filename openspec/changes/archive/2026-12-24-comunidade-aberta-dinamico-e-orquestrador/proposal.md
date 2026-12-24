# Proposta: Comunidade Aberta (ODbL 1.0) em `dinamico.arestaclimb.com` e Orquestrador Unificado `atualizar-dados-dinamicos` (PEA-0037)

## Why
A **PEA-0037** substitui a leitura pública direta no PostgREST e o modelo legado de fila transitória (`public.fila_interacoes` + coluna `status`) pela publicação periódica de pacotes comunitários abertos sob **ODbL 1.0** (`v1/picos/{pico_id}/comunidade.binarypb` + espelho `.yaml`) e do documento `LICENCA.txt` na borda `dinamico.arestaclimb.com`, unificando clima e comunidade em um único orquestrador (`atualizar-dados-dinamicos`) para eliminar disputas de escrita no `v1/indice.binarypb`, habilitar uso 100% offline e fechar a leitura anônima e de terceiros no PostgreSQL.

## What Changes
- **Migration SQL (`20261224010000_comunidade_aberta_dinamico_e_orquestrador.sql`):**
  - Corte limpo renomeando `public.fila_interacoes` → `public.interacoes_comunidade`, adicionando `pico_id VARCHAR(128) NOT NULL` (`CHECK (pico_id ~ '^[A-Za-z0-9_-]{1,128}$')`, unificado ao `id_slug` = `ResumoCroqui.id` de `aresta_api#42`), removendo `status` e índices antigos, recriando índices limpos e triggers (`validar_contribuicao_unica_alerta`, `proteger_campos_imutaveis_interacoes` incluindo `pico_id`, hidratação de avatar).
  - Fechamento da leitura no banco: `REVOKE ALL ON public.interacoes_comunidade FROM anon`, novo helper `interno.alerta_criado_pelo_usuario(p_alerta_uid, p_user_id)` (`SECURITY DEFINER STABLE` evitando recursão RLS) e política `SELECT` para `authenticated` restrita às próprias linhas do titular ativo e a confirmações/encerramentos (`CONFIRMACAO_ALERTA`) sobre alertas criados pelo titular (`Meus Alertas`).
  - Nova tabela privada `public.picos_comunidade_pendentes` (`service_role` exclusivo) alimentada por triggers `SECURITY DEFINER` em `interacoes_comunidade` (`INSERT`/`UPDATE`/`DELETE`), em `perfis` (`autor_nome_publico`, `avatar_url`, `exclusao_agendada_em`), na RPC `purgar_conta_agendada` (antes da deleção/desvinculação) e no backfill inicial.
  - Substituição do agendamento `pg_cron` legado de `sincronizar-clima-picos` pelo job `'atualizar-dados-dinamicos-10m'` (`3-59/10 * * * *`) invocando `interno.disparar_atualizar_dados_dinamicos()` via Supabase Vault.
- **Orquestrador unificado `supabase/functions/atualizar-dados-dinamicos/` (renomeando `sincronizar-clima-picos/`):**
  - Renomeia pasta, manipulador (`criarManipuladorAtualizarDadosDinamicos`), `NOME_SERVICO_SENTRY = "supabase-atualizar-dados-dinamicos"`, slug padrão Sentry Crons e workflows (`deploy-functions.yml`, `pr-code-validator.yml`, `validador_cabecalhos_spdx_test.ts`).
  - Estende `InterfacePublicadorR2`, `PublicadorR2SigV4` e `PublicadorR2Fake` (+ testes) com `removerObjeto` (`DELETE` SigV4 idempotente `204`/`404`).
  - Novo módulo `publicador_comunidade_dinamico.ts` (+ testes 100%): processa até 50 picos pendentes antes das coletas climáticas pesadas sob `GuardaOrcamentoExecucao`, publica `v1/picos/{pico_id}/comunidade.{binarypb,yaml}` (apenas quando conteúdo mudar) e `LICENCA.txt` bipartido na raiz, remove objetos do R2 e do índice quando um pico zera, e só limpa `picos_comunidade_pendentes` (`marcado_em <= marcado_em_lido`) após `v1/indice.{binarypb,yaml}` e `estado_orquestrador_clima` confirmados.
  - Atualiza `montador_dinamico_protobuf.ts` e `serializador_yaml.ts` para incluir `TipoArtefatoDinamico.COMUNIDADE` em `resumos_picos[].arquivos` e gerar espelho YAML de `ComunidadePico`.
- **Smoke Test Docker (`supabase/tests/smoke_exclusao_conta_docker_test.ts`):**
  - Atualiza para `interacoes_comunidade` com `pico_id`, valida bloqueio `anon` (`401`/`403`), isolamento RLS de `authenticated` (`Meus Alertas`), população de `picos_comunidade_pendentes` em escrita/perfil/carência/cancelamento/purga, e publicação/limpeza ponta a ponta de `comunidade.{binarypb,yaml}` e `LICENCA.txt` via `atualizar-dados-dinamicos`.

## Capabilities
### Modified Capabilities
- `publicacao-dados-dinamicos-r2`: inclui publicação/remoção de pacotes comunitários ODbL 1.0 (`comunidade.{binarypb,yaml}`), `LICENCA.txt`, `DELETE` SigV4 no R2 e `TipoArtefatoDinamico.COMUNIDADE` no índice global.
- `orquestracao-fontes-climaticas`: renomeia a Edge Function e `pg_cron` para `atualizar-dados-dinamicos`, executando o publicador comunitário antes das fontes pesadas sob o mesmo guarda de orçamento.
- `exclusao-conta-carencia`: adapta `purgar_conta_agendada`, políticas RLS, `interno.*` e smoke test Docker para `interacoes_comunidade` (revogando `anon` e marcando `picos_comunidade_pendentes`).

## Impact
- Submódulo `aresta_api` atualizado para `1eac1e8` (`aresta-climb/aresta_api#42`).
- `supabase/config.toml` (`[functions.atualizar-dados-dinamicos]`)
- `supabase/migrations/20261224010000_comunidade_aberta_dinamico_e_orquestrador.sql`
- `supabase/functions/atualizar-dados-dinamicos/` (renomeada de `sincronizar-clima-picos/`)
- `supabase/functions/processar-exclusoes-agendadas/cliente_exclusoes_supabase.ts`
- `supabase/functions/compartilhado/validador_cabecalhos_spdx_test.ts`
- `supabase/tests/smoke_exclusao_conta_docker_test.ts`
- `.github/workflows/{deploy-functions,pr-code-validator}.yml`, `README.md`, `gcp/vm-servicos/README.md`
