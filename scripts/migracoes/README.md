# Utilitários de Migração One-Off (`scripts/migracoes`)

Esta pasta reúne scripts idempotentes executados pontualmente em migrações de armazenamento do ecossistema Aresta Climb.

## `migrar_midia_perfil_r2.ts` (PMA-0057)

Copia todas as fotos de perfil existentes em `aresta-serving` sob `perfil/{autor_id_publico}/{arquivo}` para o bucket dedicado `aresta-perfil` sob `{autor_id_publico}/{arquivo}`, garantindo:

1. **Validação Fail-Fast** de 100% das chaves (`perfil/{autor_id_publico}/{arquivo}.webp`), `Content-Type: image/webp` e assinatura binária WebP (`RIFF....WEBP`) antes de qualquer escrita ou limpeza.
2. **Preservação integral** de bytes brutos (`Accept-Encoding: identity` na origem e na releitura), `Content-Type` e `Cache-Control`.
3. **Verificação bit a bit SHA-256** lendo de volta cada objeto gravado em `aresta-perfil` e abortando imediatamente sem apagar nada diante de qualquer divergência.
4. **Segurança operacional**: exige credenciais independentes de origem (`R2_ORIGEM_*`) e destino (`R2_DESTINO_*`), dá precedência absoluta a `--dry-run` sobre `--limpar-origem` e só remove `perfil/*` da origem quando `--limpar-origem` é informado sem `--dry-run` após 100% de confirmação.

### Variáveis de Ambiente Obrigatórias

- `R2_ORIGEM_ACCOUNT_ID` / `R2_ORIGEM_ACCESS_KEY_ID` / `R2_ORIGEM_SECRET_ACCESS_KEY` (bucket opcional `R2_BUCKET_ORIGEM`, padrão `aresta-serving`)
- `R2_DESTINO_ACCOUNT_ID` / `R2_DESTINO_ACCESS_KEY_ID` / `R2_DESTINO_SECRET_ACCESS_KEY` (bucket opcional `R2_BUCKET_DESTINO`, padrão `aresta-perfil`)

### Ordem Recomendada de Execução

```bash
# 1. Auditoria prévia (somente leitura)
deno run --allow-net --allow-env --config supabase/functions/deno.json \
  scripts/migracoes/migrar_midia_perfil_r2.ts --dry-run

# 2. Cópia verificada bit a bit (mantém origem intacta)
deno run --allow-net --allow-env --config supabase/functions/deno.json \
  scripts/migracoes/migrar_midia_perfil_r2.ts

# 3. Somente após aplicar a migração SQL e confirmar produção: limpar origem
deno run --allow-net --allow-env --config supabase/functions/deno.json \
  scripts/migracoes/migrar_midia_perfil_r2.ts --limpar-origem
```
