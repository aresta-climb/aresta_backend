## ADDED Requirements

### Requirement: Envio periódico de snapshot de métricas da VM GCP para o Painel Aresta
Quando `PAINEL_INGESTAO_VM_TOKEN` estiver configurado no `monitor-saude`, o ciclo de 5 minutos SHALL enviar um `POST` autenticado com `AbortSignal.timeout` para `/api/v1/painel/ingestao/vm-gcp`, reportando falhas na lista única de alertas deduplicados ao Sentry sem abortar a coleta local, e `deploy-gcp.yml` SHALL copiar os novos módulos para a VM.

#### Scenario: Snapshot da VM é enviado ao painel após coleta local bem-sucedida
- **WHEN** `monitor-saude` conclui a coleta local de RAM, disco, carga e contêineres com `PAINEL_INGESTAO_VM_TOKEN` configurado
- **THEN** o serviço SHALL enviar `RequisicaoIngestaoVmGcp` via `POST` autenticado para `PAINEL_INGESTAO_VM_URL` (padrão `https://painel.arestaclimb.com/api/v1/painel/ingestao/vm-gcp`) dentro do timeout de `5 s`

#### Scenario: Falha no envio ao painel compõe a lista única de alertas deduplicados sem abortar check-in da VM
- **WHEN** o `POST` de ingestão ao painel retorna HTTP diferente de `2xx` ou sofre erro de rede/timeout
- **THEN** `monitor-saude` SHALL incluir o alerta (`chave = "ingestao_painel_vm"`) na mesma lista `alertasAtivos` avaliada por `ControladorAlertasTransicao` (sem resetar a janela de deduplicação de 6h dos demais alertas), mantendo intactos os alertas locais da VM e o check-in `ok` de `vm-servicos-saude`

#### Scenario: Execução sem `PAINEL_INGESTAO_VM_TOKEN` preserva operação autônoma do monitor da VM
- **WHEN** `PAINEL_INGESTAO_VM_TOKEN` estiver ausente ou vazio no ambiente (ex.: antes do provisionamento do segredo na VM ou em smoke test Docker isolado)
- **THEN** `monitor-saude` SHALL executar normalmente a coleta local e os check-ins Sentry Crons sem tentar enviar requisições sem credencial

#### Scenario: Pipeline `deploy-gcp.yml` transfere e instala os novos módulos do monitor na VM
- **WHEN** `.github/workflows/deploy-gcp.yml` transfere os artefatos de `gcp/vm-servicos/` via `gcloud compute scp` e `sudo install` antes de executar `docker compose up -d --build`
- **THEN** o workflow SHALL incluir `cliente_ingestao_painel.ts` e `cliente_ingestao_painel_fake.ts` tanto no `scp` quanto no loop `install`, garantindo que o `COPY` do `Dockerfile.monitor` encontre todos os arquivos no contexto de build na VM
