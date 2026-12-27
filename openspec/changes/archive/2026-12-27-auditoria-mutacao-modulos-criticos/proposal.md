# Proposal

## Why

Mesmo com alta cobertura de linhas e branches bloqueante no CI, testes com asserções fracas podem deixar mutações lógicas sobreviverem em módulos críticos de segurança, criptografia e protocolo (`validador_escopo_arquivos.ts`, `validador_regras_branch.ts`, `analisador_pkt_line.ts`, `extrator_indice_epub.ts`, `verificador_assinatura_laudo.ts` e `validador_jwt.ts`). Uma auditoria periódica de Mutation Testing (semanal e sob demanda) mede objetivamente a força das asserções sem impactar a latência dos PRs diários.

**Governança PEA**: Dispensa PEA — adição de ferramenta interna de Mutation Testing (Deno nativo, zero dependências externas), workflow semanal/manual e fortalecimento de asserções de teste sem mudança de contrato externo ou nova funcionalidade de produto.

## What Changes

- Criar biblioteca + CLI `supabase/functions/compartilhado/auditor_mutacao.ts` (com teste unitário 1:1 `auditor_mutacao_test.ts`) para gerar mutantes semânticos (`===`/`!==`, `&&`/`||`, `<=`/`<`, `>=`/`>`, inversão booleana e remoção de guarda) e avaliá-los contra a suíte real de testes em isolamento via import map temporário (sem alterar arquivos do workspace).
- Criar workflow `.github/workflows/auditoria-mutacao-semanal.yml` (`schedule` semanal + `workflow_dispatch`, actions pinadas por SHA e cabeçalho SPDX MPL-2.0) aplicando limiar mínimo bloqueante de `80%` de Mutation Score sobre os 6 módulos críticos de segurança/protocolo.
- Executar a auditoria localmente nos 6 módulos críticos e reforçar asserções caso algum mutante relevante de segurança sobreviva.

## Capabilities

### New Capabilities
- Nenhuma nova capacidade de produto.

### Modified Capabilities
- `qualidade-testes-backend`: adicionar requisito de auditoria periódica de Mutation Testing nos módulos críticos de segurança e protocolo do backend.

## Impact

- `supabase/functions/compartilhado/auditor_mutacao.ts` e `auditor_mutacao_test.ts`
- `.github/workflows/auditoria-mutacao-semanal.yml`
- Reforço de asserções nos testes unitários dos módulos auditados, se aplicável.
