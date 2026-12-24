# exclusao-conta-carencia — Delta PEA-0037

## ADDED Requirements

### Requirement: Corte Limpo de `interacoes_comunidade`, Fechamento de Leitura Pública e Gatilhos de Republicação
O banco SHALL renomear `fila_interacoes` para `interacoes_comunidade` com `pico_id` obrigatório (`^[A-Za-z0-9_-]{1,128}$`) imutável, remover `status`, revogar `anon`, restringir `SELECT` de `authenticated` às próprias linhas e confirmações sobre alertas criados pelo titular (via `interno.alerta_criado_pelo_usuario`) e alimentar `public.picos_comunidade_pendentes` em mutações, trocas de perfil, carência e `purgar_conta_agendada`.

#### Scenario: Acesso anon bloqueado e SELECT autenticado restrito às próprias interações e Meus Alertas
- **WHEN** um cliente `anon` consulta `GET /rest/v1/interacoes_comunidade` e um usuário autenticado A consulta a mesma rota com interações de A, B e C no banco
- **THEN** `anon` SHALL ser rejeitado por falta de privilégio e A SHALL receber exclusivamente suas próprias interações ativas e confirmações sobre alertas criados por A (ocultando `+1` de B em carência e mantendo `alerta_ativo = false`)

#### Scenario: Carência, edição de perfil e purga marcam automaticamente os picos afetados em `picos_comunidade_pendentes`
- **WHEN** um usuário cria/edita/exclui interação, altera nome/avatar, agenda/cancela exclusão ou é purgado via `purgar_conta_agendada`
- **THEN** os triggers e a RPC SHALL inserir os `pico_id` impactados em `public.picos_comunidade_pendentes` (acessível exclusivamente a `service_role`)
