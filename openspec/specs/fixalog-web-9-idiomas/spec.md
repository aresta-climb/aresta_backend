## Purpose
Especifica a internacionalização da casca HTML do portal de verificação de laudos Fixalog (`fixalog.app/v/:id`) nos 9 idiomas oficiais do ecossistema Aresta (`PMA-0055`), preservando integralmente a imutabilidade criptográfica do miolo XHTML assinado (XML-DSig), CSP estrita e cache de borda auto-invalidável.

## Requirements

### Requirement: Negociação de Idioma sem Alterar URLs de QR Code
O Worker `cloudflare/fixalog` MUST resolver o idioma da casca HTML nas rotas `/v/:id` seguindo a cascata estrita: (1) `?lang=<codigo>` válido em `IDIOMAS_OFICIAIS_ARESTA`, (2) negociação RFC 9110 por `q`-value de `Accept-Language`, (3) idioma nativo do `.epub` extraído primeiro do XHTML assinado (`relatorio.xhtml`) e apenas como fallback de `content.opf` (`<dc:language>`), e (4) fallback obrigatório `"pt"` (`pt-BR`).

#### Scenario: Precedência de ?lang sobre Accept-Language, idioma do EPUB e fallback pt-BR
- **WHEN** um visitante acessa `GET /v/:id?lang=ja` com `Accept-Language: es-ES,es;q=0.9` sobre um EPUB em `en`
- **THEN** a casca SHALL ser renderizada em japonês (`lang="ja"`), sem cabeçalho `Vary: Accept-Language` e preservando `&lang=ja` nos links de versão (`#seletor-versoes-laudo`)
- **AND** quando `?lang=` está ausente ou inválido e `Accept-Language: fr-CA;q=0.5, de-DE;q=0.9, ar;q=0` é enviado, a casca SHALL ser renderizada em alemão (`lang="de"`) com `Vary: Accept-Language` e links de versão sem `&lang=`
- **AND** quando nem `?lang=` nem `Accept-Language` casam um idioma oficial, a casca SHALL adotar o idioma do XHTML assinado (ou de `content.opf` como fallback) ou `"pt"` (`pt-BR`) caso ausente/não suportado

### Requirement: Paridade 1:1 nos 9 Idiomas, Seletor Zero-JS e Páginas de Estado/Erro Localizadas
A casca HTML de `fixalog.app/v/:id` (`renderizarPaginaPublicaLaudo`, `renderizarPaginaEmAnaliseLaudo` e `renderizarPaginaErroLaudo` para `400`, `404` e `451`) MUST cobrir os 9 idiomas de `CATALOGO_IDIOMAS_OFICIAIS_ARESTA`, exibir seletor `SIGLA · Autônimo` sem bandeiras nem JS adicional (preservando os hashes SHA-256 de CSP), validar `?v=` (`/^[1-9]\d*$/`) e `decodeURIComponent` retornando `400` `no-store`/`noindex`, emitir `og:locale` e zerar `letter-spacing` em árabe RTL.

#### Scenario: Casca em Árabe RTL preserva hashes CSP exatos, valida ?v= e renderiza erros no-store/noindex
- **WHEN** `GET /v/:id?lang=ar` é renderizada em estado `ativo`, `em_analise` (`202`), erro `400` (`?v=abc` ou `idSessao` inválido), `404` ou `451`
- **THEN** o documento SHALL declarar `<html lang="ar" dir="rtl">`, exibir seletor `SIGLA · Autônimo` com links `?lang=<base>` (relativos `?lang=<base>` em erro `400`), manter os hashes SHA-256 exatos em `CABECALHO_CSP_LAUDO_PUBLICO` / `CABECALHO_CSP_EM_ANALISE` (`script-src 'none'`, `Cache-Control: no-store` e `noindex, nofollow` em páginas de erro), isolar `dataChave`/fingerprints em `dir="ltr"` e aplicar `letter-spacing: 0` em selos/textos árabes

### Requirement: Isolamento Bidirecional e Imutabilidade do Miolo XHTML Assinado (XML-DSig)
Ao renderizar o conteúdo pericial extraído de `OEBPS/relatorio.xhtml` e dos materiais anexos, a página MUST priorizar `lang`/`xml:lang` (validado contra regex BCP 47, fallback `"pt-BR"`) e `dir` explícito do próprio XHTML assinado (lendo `content.opf` apenas como fallback), envolvendo o miolo e cada anexo em contêineres com seus próprios `lang`/`dir` sem alterar o conteúdo assinado.

#### Scenario: Casca RTL em Árabe com miolo EPUB LTR (inclusive legado sem lang) e vice-versa
- **WHEN** um laudo com XHTML assinado em `pt-BR` (ou sem atributo `lang`) é visualizado com `?lang=ar`
- **THEN** `<html lang="ar" dir="rtl">` SHALL aplicar RTL à barra de verificação e ao seletor, enquanto `<div class="conteudo-laudo-epub" lang="pt-BR" dir="ltr">` SHALL isolar o corpo pericial em LTR sem alterar o conteúdo assinado
- **AND** quando um laudo com XHTML assinado em `ar` (`dir="rtl"`) é visualizado com `?lang=en`, `<html lang="en" dir="ltr">` SHALL manter `<div class="conteudo-laudo-epub" lang="ar" dir="rtl">` (e um `content.opf` não assinado não sobrescreve `lang`/`dir` declarados no XHTML assinado)

### Requirement: Cache de Borda Auto-Invalidável Segregado por Modo/Idioma e Limite de Subrequests
O `cacheBorda` da rota `GET /v/:id` MUST verificar os metadados/status no D1 antes do `cacheBorda.match`, segregar a chave de cache por estado do D1 (`versao`, `versao_atual`, `hash_epub`, `totalLaudos`), modo (`q` | `al` | `auto`) e idioma (sem jamais mutar `Headers` imutáveis pós-`match`), mantendo `invalidarCacheBordaLaudo` bem abaixo do limite de 50 subrequests da Cloudflare.

#### Scenario: Segregação entre ?lang=ja e Accept-Language: ja e bloqueio imediato 451 após denúncia
- **WHEN** `GET /v/:id` é acessada com `Accept-Language: ja` e em seguida com `?lang=ja`, e posteriormente o laudo é denunciado (`451`) ou atualizado para `v2`
- **THEN** a primeira resposta SHALL incluir `Vary: Accept-Language` e links de versão sem `&lang=`, a segunda SHALL omitir `Vary: Accept-Language` e incluir `&lang=ja` nos links de versão (sem colisão nem erro de cabeçalho imutável no `workerd`), e após denúncia `451` qualquer idioma SHALL responder `451` imediatamente sem exceder 50 subrequests em `invalidarCacheBordaLaudo`
