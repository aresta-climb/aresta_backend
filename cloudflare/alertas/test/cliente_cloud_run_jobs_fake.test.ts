// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import { ClienteCloudRunJobsFake } from "./cliente_cloud_run_jobs_fake.ts";

Deno.test("ClienteCloudRunJobsFake: registra execuções com sucesso determinístico, simula falhas e limpa estado", async () => {
  const fake = new ClienteCloudRunJobsFake();

  const resOk = await fake.executarJob({
    serviceAccountJson: '{"client_email":"sa@proj.iam.gserviceaccount.com","private_key":"k"}',
    projectId: "app-escalada-croquis",
    region: "us-central1",
    jobName: "aresta-pipelines-producao",
    motivo: "smoke_semanal",
  });
  assertEquals(resOk.sucesso, true);
  assertEquals(resOk.statusHttp, 200);
  assertEquals(
    resOk.operacaoNome,
    "projects/app-escalada-croquis/locations/us-central1/operations/op-fake-1",
  );
  assertEquals(fake.execucoesSolicitadas.length, 1);
  assertEquals(fake.execucoesSolicitadas[0].motivo, "smoke_semanal");

  fake.deveFalhar = true;
  fake.statusFalha = 403;
  fake.mensagemFalha = "HTTP 403 PERMISSION_DENIED";
  const resFalha = await fake.executarJob({
    serviceAccountJson: "{}",
    projectId: "app-escalada-croquis",
    region: "us-central1",
    jobName: "aresta-pipelines-producao",
    motivo: "github_dispatch_falhou",
  });
  assertEquals(resFalha.sucesso, false);
  assertEquals(resFalha.statusHttp, 403);
  assertEquals(resFalha.erro, "HTTP 403 PERMISSION_DENIED");
  assertEquals(fake.execucoesSolicitadas.length, 2);

  fake.limpar();
  assertEquals(fake.execucoesSolicitadas.length, 0);
  assertEquals(fake.deveFalhar, false);
  assertEquals(fake.statusFalha, 503);
});
