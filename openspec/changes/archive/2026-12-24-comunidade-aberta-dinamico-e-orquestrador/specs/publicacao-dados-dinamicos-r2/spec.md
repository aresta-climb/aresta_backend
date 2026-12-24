# publicacao-dados-dinamicos-r2 — Delta PEA-0037

## ADDED Requirements

### Requirement: Remoção assinada (DeleteObject SigV4) no Cloudflare R2
O `PublicadorR2SigV4` e o `PublicadorR2Fake` SHALL implementar `removerObjeto` via `DELETE` S3 assinado com AWS Signature Version 4 (`x-amz-content-sha256` do payload vazio, RFC 3986 e `AbortSignal.timeout`), aceitando `HTTP 204` e `HTTP 404` de forma idempotente e lançando erro explícito em qualquer outro status HTTP.

#### Scenario: Remoção idempotente de objeto existente (204) e inexistente (404) com falha em 500
- **WHEN** `removerObjeto` envia `DELETE` assinado ao Cloudflare R2 recebendo `204`, `404` ou `500`
- **THEN** o cliente SHALL concluir com sucesso em `204` e `404` e SHALL lançar erro Fail-Fast em `500`

### Requirement: Publicação de Pacotes Comunitários ODbL 1.0 e `LICENCA.txt` no Bucket Dinâmico
O orquestrador SHALL publicar `v1/picos/{pico_id}/comunidade.binarypb` e `comunidade.yaml` (`application/yaml; charset=utf-8` via `ROTA_OBTER_COMUNIDADE_PICO_YAML`, apenas para picos presentes no catálogo oficial e quando o conteúdo mudar), preservar `EstadoPicoPersistido.atualizado_em` do clima, incluir `TipoArtefatoDinamico.COMUNIDADE` no índice, remover objetos zerados ou órfãos, reportar falhas individuais ao Sentry e publicar `LICENCA.txt` na raiz.

#### Scenario: Publicação paginada de pacote comunitário com fusão de alertas, delta zero e filtro de carência
- **WHEN** um pico oficial pendente possui mais de 1.000 linhas em `interacoes_comunidade` incluindo votos (`delta_grau = 0`, `TENTATIVA` ignorado), comentários, alertas ativos concorrentes na mesma categoria e contribuições em carência
- **THEN** o publicador SHALL paginar todas as linhas deterministicamente, omitir contribuições em carência/alertas encerrados/votos `TENTATIVA`, fundir alertas ativos da mesma categoria via alias, hidratar `public.perfis` em lotes, preservar `delta_grau = 0` sem nome/avatar, publicar `.binarypb` + `.yaml` (`application/yaml; charset=utf-8`) sem alterar `atualizado_em` do clima e anunciar `TipoArtefatoDinamico.COMUNIDADE` no índice global

#### Scenario: Remoção de arquivos no R2 e no índice para picos zerados ou removidos do catálogo
- **WHEN** um pico previamente publicado passa a ter zero interações visíveis (ou deixa de constar no catálogo oficial)
- **THEN** o publicador SHALL chamar `removerObjeto` para `comunidade.binarypb` e `comunidade.yaml`, limpar os checksums comunitários do pico em `estado_orquestrador_clima` e omitir `COMUNIDADE` em `v1/indice.{binarypb,yaml}`

#### Scenario: Isolamento de falha parcial por pico com observabilidade no Sentry
- **WHEN** ocorre falha de consulta ou publicação R2 em um pico específico dentro de um lote com vários picos pendentes
- **THEN** o publicador SHALL reportar o erro imediatamente ao Sentry via `relatarErroSentry`, incrementar `comunidade_falhas`, preservar os checksums anteriores e a pendência apenas daquele pico na fila, e concluir a publicação dos demais picos saudáveis

#### Scenario: Publicação do aviso bipartido `LICENCA.txt` na raiz de `dinamico.arestaclimb.com`
- **WHEN** `LICENCA.txt` ainda não foi publicado ou seu SHA-256 difere do armazenado em `cache_estado_tempo_real`
- **THEN** o orquestrador SHALL gravar `LICENCA.txt` (`text/plain; charset=utf-8`) com link oficial ODbL 1.0, atribuição literal, nota de remoção após exclusão de conta e exclusão expressa de `previsao.*`/`indice.*` citando nominalmente as 7 fontes meteorológicas
