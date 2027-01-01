# Princípios de Engenharia Aresta (`aresta_backend`)

Para garantir que o nosso código, seja ele escrito por humanos ou por agentes autônomos de IA (como Google Antigravity e OPSX), se mantenha coeso, testável, sustentável e simples, adotamos onze princípios basilares e inegociáveis.

Estes princípios devem guiar toda e qualquer nova implementação, revisão ou refatoração no repositório de backend (Supabase Edge Functions, migrações SQL e Cloudflare Workers).

## I. Tudo em Português
Todo o repositório deve **OBRIGATORIAMENTE** ser em português brasileiro. Isso inclui, mas não se limita a: documentação, especificações (OpenSpec), comentários de código, docstrings (JSDoc/TSDoc), mensagens de erro, esquemas e tabelas de banco de dados, nomes de módulos, funções, métodos e variáveis.
*Exceções:* Nomes de bibliotecas de terceiros, APIs nativas do Deno/Cloudflare/Web Standards, termos técnicos consolidados do ecossistema e títulos de seção exigidos em inglês pelo schema do OpenSpec.

## II. Modularidade e Desacoplamento (Library-First)
Toda funcionalidade DEVE começar e ser estruturada como uma biblioteca ou módulo independente.
- As bibliotecas compartilhadas (como em `supabase/functions/compartilhado/` e módulos internos dos Workers) devem ser autossuficientes, testáveis de forma isolada e claramente documentadas.
- Evite criar arquivos que sirvam apenas para fins puramente organizacionais; cada módulo separado deve ter um propósito funcional claro e uma interface pública coesa.
- Não misture regras de negócios, parsers de protocolo ou validações diretamente dentro dos handlers HTTP brutos das Edge Functions.

## III. Testes Orientados a Comportamento e Espelhamento 1:1
Os testes devem validar **o que** o código faz (comportamento), e nunca **como** ele foi implementado internamente.
- **Espelhamento 1:1 Obrigatório**: QUALQUER arquivo `.ts` de lógica ou handler DEVE possuir um arquivo `_test.ts` (ou `.test.ts`) correspondente. Se decidimos separar código em um arquivo próprio, ele possui por definição uma interface pública que deve ser testada.
- **Um Teste por Comportamento (Behavior-Driven Testing)**: Cada bloco `Deno.test()` ou `it()` deve verificar um único comportamento ou regra de negócio observável através da API pública do módulo ou contrato HTTP (seguindo a estrutura *Dado/Quando/Então* ou *Preparar/Agir/Verificar*).
- **Proibição de Change-Detector Tests**: É estritamente proibido escrever testes acoplados à implementação interna (inspecionar variáveis privadas, verificar chamadas de funções auxiliares internas ou replicar a lógica de produção dentro do asserto). Uma refatoração interna que preserve o contrato público nunca deve quebrar os testes.

## IV. 100% de Cobertura Comportamental e TDD (Red-Green-Refactor)
O Desenvolvimento Orientado a Testes (Test-Driven Development) e a cobertura integral são **obrigatórios** e inegociáveis.
- **Ciclo Red-Green-Refactor**: Os testes DEVEM ser escritos e vistos falhar (*Red*) antes do início de qualquer implementação de código de produção (*Green*), seguidos de refatoração (*Refactor*).
- **100% de Test Coverage via Comportamento**: Qualquer alteração submetida deve manter 100% de cobertura de testes atingida exclusivamente exercitando comportamentos reais pela interface pública.
- **Resolução de Cobertura pelo Design**: Se uma linha ou ramificação (`if/else`, `try/catch`) não puder ser alcançada por um teste de comportamento público, **o defeito está no código de produção** (código morto, validação defensiva redundante ou acoplamento direto de I/O). A solução obrigatória é simplificar o código de produção ou remover a ramificação inalcançável — sendo proibido usar mocks internos ou chamar funções privadas para forçar cobertura artificial.

## V. Fidelidade de Produção, Anti-Mocking e Testes de Integração em Primeiro Lugar
A suíte de testes deve ser representativa do comportamento real do sistema em produção.
- **Testes de Integração em Primeiro Lugar**: Priorize testar as fronteiras e os contratos HTTP/WebSocket/SQL entre os componentes do sistema antes de descer para detalhes isolados.
- **Proibição de Mocks para Código Interno**: É proibido usar mocks ou spies (`vi.mock`, `stub`, `spy`) para isolar validadores, parsers, gerenciadores de sessão ou bibliotecas internas do próprio projeto. Use sempre as implementações reais e bancos locais/em memória (como SQLite/D1 local).
- **Bibliotecas `test-only` de Fakes Determinísticos**: Para fronteiras externas (GitHub API, Supabase Auth/Storage/REST, Discord Webhooks ou R2), devem ser utilizadas **bibliotecas `test-only` de Fakes determinísticos** em memória (configuráveis inclusive para simular falhas determinísticas de rede/status HTTP), evitando reimplementar stubs ad-hoc em cada arquivo de teste.
- **Fakes Também São Bibliotecas Testadas**: Toda biblioteca de Fake (`*_fake.ts`) é uma biblioteca de primeira classe e DEVE obrigatoriamente possuir seu próprio arquivo de teste espelhado (`*_fake_test.ts`) garantindo que o Fake cumpre fielmente o contrato real.
- **Fidelidade de Payloads de Webhooks e Fronteiras**: Testes de webhooks e integrações externas (ex.: `event_alert` do Sentry) NÃO podem injetar tags ou campos opcionais sintéticos ausentes nos payloads reais de produção para mascarar fallbacks de roteamento; identificadores ausentes ou desconhecidos DEVEM falhar explicitamente (Fail-Fast).

## VI. Simplicidade, Anti-Abstração e Documentação Contínua
O código DEVE ser simples, declarativo, bem documentado e fácil de compreender.
- Evite abstrações prematuras e códigos "espertos" (complexidade desnecessária). Siga a regra de ouro: *"Melhor um pouco de duplicação do que a abstração errada."*
- Pratique o DRY (Don't Repeat Yourself) de forma prudente: extraia apenas o que for óbvio e simples para reutilização clara.
- Mantenha comentários explicando *o porquê* (intenção e invariantes de segurança) e atualize os arquivos `README.md` pertinentes sempre que introduzir ou alterar funções, rotas ou variáveis de ambiente.

## VII. Inegociabilidade Perante Código Legado (Regra do Escoteiro)
A existência de código ou testes legados no repositório que ainda não sigam integralmente estes padrões **NÃO é desculpa nem precedente** para violá-los.
- Agentes autônomos e desenvolvedores estão proibidos de imitar antipadrões presentes em arquivos vizinhos (como mocks ad-hoc, *change-detector tests* ou identificadores em inglês).
- Sempre que tocar em um arquivo ou módulo existente que viole este `AGENTS.md`, você DEVE refatorar o trecho e os testes afetados para que passem a seguir integralmente estes princípios.

## VIII. Fail-Fast, Proibição de Fallbacks Silenciosos e Observabilidade Obrigatória no Sentry
O código DEVE operar por padrão sob a filosofia **Fail-Fast** (falhar cedo, de forma ruidosa e explícita), realizar **cortes limpos** ao evoluir contratos, schemas e arquiteturas e reportar anomalias ao **Sentry**.
- **Proibição de Fallbacks Legados por Padrão**: Quando um contrato, schema, formato de arquivo ou fluxo arquitetural for substituído, o caminho antigo DEVE ser integralmente removido na mesma alteração (migrando os dados existentes de uma só vez quando necessário). Por padrão, é proibido manter parâmetros opcionais legados, leitura dupla (*dual-read*) de formatos obsoletos ou ramificações de retrocompatibilidade.
- **Proibição de Degradação Silenciosa e Engolimento de Erros**: É proibido usar blocos `try/catch` genéricos que engulam exceções (blocos vazios, retorno de valores vazios/padrão mágicos) para mascarar pré-condições violadas ou acoplamento indevido entre módulos. Se uma pré-condição, dependência ou invariante falhar, o sistema DEVE lançar um erro claro imediatamente para que a falha seja capturada nos testes, no CI ou no Sentry.
- **Observabilidade Obrigatória no Sentry**: Toda Edge Function do Supabase e todo Cloudflare Worker (novo ou refatorado) DEVE obrigatoriamente integrar `relator_sentry.ts` (`relatarErroSentry`, testado via `RelatorSentryFake`) para reportar imediatamente falhas críticas, violações de contrato/invariante e respostas HTTP inesperadas de provedores externos. É proibido ocultar degradações operacionais apenas em `console.warn`/`console.error` ou colunas de banco — mesmo quando uma contingência explícita (*escape hatch*) for autorizada, o acionamento da contingência DEVE ser reportado ao Sentry (aplicando deduplicação por transição de estado e batimento espaçado em tarefas periódicas/`pg_cron`).
- **Exceção Explícita (*Escape Hatch*)**: Fallbacks (sejam de compatibilidade ou dentro da lógica de negócios) e degradações graciosas **SÓ** podem ser implementados quando **explicitamente solicitados pelo usuário** para um caso específico. Agentes autônomos jamais devem introduzir fallbacks por iniciativa própria; na dúvida se um cenário exige fallback ou erro explícito, o padrão é falhar explicitamente ou perguntar ao usuário.
- **Honestidade de Relato (Fail-Fast na Comunicação)**: Seja estritamente honesto em respostas, descrições de PR, diagnósticos e revisões: destaque com proeminência qualquer falha conhecida, lacuna de teste, verificação não executada ou pendente, efeito colateral fora do escopo ou dado ausente/parcial — nunca os omita nem minimize para aparentar sucesso. Trate *"testes passaram"* como fato restrito ao que foi exercitado, jamais como prova absoluta de ausência de defeitos.

## IX. Eficiência de Borda (Edge-First) e Isolamento Compartilhado
Toda funcionalidade de backend deve ser desenhada para execução enxuta na borda (Supabase Edge Functions e Cloudflare Workers) com **menor custo de operação e latência**:
- Os handlers de Edge Functions e Workers devem atuar como uma camada fina de roteamento, autenticação JWT, validação de segurança e orquestração de acesso a dados (D1, R2, Supabase, GitHub).
- Toda lógica de protocolo (como análise de `pkt-line` do Git Smart HTTP, regras de nomenclatura de branches `sugestao-*` e validação de escopo de arquivos) deve permanecer desacoplada em bibliotecas puras dentro de `compartilhado/` ou módulos de domínio dedicados.
- **Chaves Modernas do Supabase (Corte Limpo)**: Workflows de CI, Supabase Vault e smoke tests DEVEM usar exclusivamente chaves modernas (`sb_secret_*` / `sb_publishable_*`, selecionando `type == "secret" && name == "default"` na Management API), proibindo fallback para chaves JWT legadas (`service_role`).
- **Limites de Runtime, Timeout e TOAST no Postgres**: Todo `fetch()` externo em Edge Functions e Workers DEVE aplicar `AbortSignal.timeout`; é proibido acumular buffers crescentes via append em uma única célula JSONB (a reescrita TOAST O(N²) estoura o `statement_timeout = 8s` herdado da role `authenticator` no PostgREST — normalize para 1 linha por item).
- **Cloudflare Workers e Higiene Local/CI**: Mantenha `preview_urls: false` (equivalente a `previews_enabled: false` no legado) nos Workers que não possuam bloco `previews` com recursos isolados no `wrangler.jsonc`/`wrangler.toml`, mantendo o campo `name` idêntico ao serviço na Cloudflare. Handlers `fetch` de Workers que processam webhooks com múltiplas subrequests ou gravações em KV (como o roteador de alertas do Sentry) DEVEM registrar a promessa em `ctx.waitUntil(...)` para evitar aborto prematuro por `clientDisconnected` do chamador (~2s). Ao executar testes Deno em `cloudflare/alertas/`, passe `--config supabase/functions/deno.json`; ao criar arquivos `.openspec.yaml`, inclua cabeçalho SPDX `MPL-2.0` (validado por `validador_cabecalhos_spdx_test.ts`).
- **Autenticação Sem Credenciais em URL**: É proibido trafegar JWTs ou credenciais em query strings de URLs ou conexões WebSocket (utilize cabeçalho `Authorization` ou ticket efêmero de uso único), exigindo validação server-side da sessão em todo endpoint autenticado e redação desses valores em logs e telemetria.

## X. Governança de Propostas de Melhoria do Aresta (PMAs) e Pull Requests
- **PMA Aprovada antes de Funcionalidades Novas**: é proibido iniciar mudanças OpenSpec ou código de funcionalidades novas ou alterações de contratos sem uma `PMA-NNNN` aprovada e integrada na branch `main` em `aresta_api/pmas/` (sem campo `Status` de exceção como `Rascunho` ou `Rejeitada`). Caso não exista PMA aprovada, interrompa e conduza `/explorar-pma` (seguido de `/grill-me` e `/propor-pma`).
- **Via Rápida para Correções**: bugfixes, issues do Sentry, otimizações de performance e refatorações internas sem mudança de contrato/produto dispensam PMA (sendo o OpenSpec técnico opcional), mas exigem TDD e envio via Pull Request (sem `git push` direto na `main`).

## XI. Fronteiras de Repositório e Contratos Canônicos Obrigatórios em `aresta_api`
- **Contrato Obrigatório para Toda Comunicação Entre Processos**: nenhuma rota HTTP, Edge Function, Cloudflare Worker, WebSocket, payload binário na CDN ou superfície de tabelas/RPCs/Storage/Auth (PostgREST / Supabase Auth) exposta a clientes pode existir sem especificação formal em `aresta_api` (`proto/`, `sql/` ou `openapi/`).
- **Consumo Direto dos Artefatos Gerados (Zero Duplicação Manual)**: os módulos do `aresta_backend` DEVEM importar diretamente as constantes de rota, interfaces e decodificadores compilados em `aresta_api/{proto,sql,openapi}/generated/ts/`, sendo proibido recriar DTOs JSON ou parsers Protobuf manualmente.
- **Sede Exclusiva de Infraestrutura Serverless**: o `aresta_backend` é o único repositório autorizado a manter diretórios `supabase/` e `cloudflare/`, migrations PostgreSQL/RLS/RPCs e regras `powersync` (enquanto 100% dos `.proto` e esquemas SQLite/D1 compartilhados vivem em `aresta_api`).

---
> **Nota para Agentes Autônomos**: Vocês estão estritamente obrigados a considerar este documento como diretriz de mais alta prioridade ao planejar arquitetura, sugerir refatorações, ou implementar novas rotinas (incluindo o uso do OpenSpec). Seja rigorosamente honesto em todas as suas respostas e relatórios: jamais oculte ou suavize limitações, etapas incompletas, chamadas pendentes ou contraevidências para entregar uma narrativa de sucesso.
