// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertStringIncludes } from "@std/assert";
import { ClienteCloudRunJobsHttp } from "../src/cliente_cloud_run_jobs.ts";

async function gerarServiceAccountJsonTeste(): Promise<{
  saJson: string;
  chavePrivadaPem: string;
}> {
  const parRsa = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", parRsa.privateKey));
  let bin = "";
  for (let i = 0; i < pkcs8.length; i++) {
    bin += String.fromCharCode(pkcs8[i]);
  }
  const chavePrivadaPem = `-----BEGIN PRIVATE KEY-----\n${btoa(bin)}\n-----END PRIVATE KEY-----`;
  const saJson = JSON.stringify({
    client_email: "aresta-alertas-invoker@app-escalada-croquis.iam.gserviceaccount.com",
    private_key: chavePrivadaPem,
  });
  return { saJson, chavePrivadaPem };
}

Deno.test("ClienteCloudRunJobsHttp: autentica via JWT RS256 OAuth2 e executa POST :run com body {} vazio e AbortSignal", async () => {
  const { saJson } = await gerarServiceAccountJsonTeste();
  const requisicoes: Array<{
    url: string;
    method: string;
    headers: Record<string, string>;
    body: string;
    temSignal: boolean;
  }> = [];

  const cliente = new ClienteCloudRunJobsHttp(
    (input, init) => {
      const url = String(input);
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      requisicoes.push({
        url,
        method: init?.method ?? "GET",
        headers,
        body: String(init?.body ?? ""),
        temSignal: init?.signal instanceof AbortSignal,
      });
      if (url === "https://oauth2.googleapis.com/token") {
        return Promise.resolve(
          new Response(JSON.stringify({ access_token: "ya29.token-teste" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            name: "projects/app-escalada-croquis/locations/us-central1/operations/op-123",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    },
    10_000,
    () => Date.parse("2026-12-31T14:07:00.000Z"),
  );

  const res = await cliente.executarJob({
    serviceAccountJson: saJson,
    projectId: "app-escalada-croquis",
    region: "us-central1",
    jobName: "aresta-pipelines-producao",
    motivo: "smoke_semanal",
  });

  assertEquals(res.sucesso, true);
  assertEquals(res.statusHttp, 200);
  assertEquals(
    res.operacaoNome,
    "projects/app-escalada-croquis/locations/us-central1/operations/op-123",
  );
  assertEquals(requisicoes.length, 2);

  // 1ª chamada: troca de JWT RS256 no OAuth2 do Google com scope cloud-platform
  assertEquals(requisicoes[0].url, "https://oauth2.googleapis.com/token");
  assertEquals(requisicoes[0].method, "POST");
  assertEquals(requisicoes[0].temSignal, true);
  const params = new URLSearchParams(requisicoes[0].body);
  assertEquals(params.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
  const jwtPartes = (params.get("assertion") ?? "").split(".");
  assertEquals(jwtPartes.length, 3);
  const payloadJwt = JSON.parse(
    atob(jwtPartes[1].replaceAll("-", "+").replaceAll("_", "/")),
  ) as Record<string, unknown>;
  assertEquals(
    payloadJwt.iss,
    "aresta-alertas-invoker@app-escalada-croquis.iam.gserviceaccount.com",
  );
  assertEquals(payloadJwt.scope, "https://www.googleapis.com/auth/cloud-platform");
  assertEquals(payloadJwt.aud, "https://oauth2.googleapis.com/token");

  // 2ª chamada: Cloud Run Jobs v2 :run com corpo estritamente {} vazio (sem overrides)
  assertEquals(
    requisicoes[1].url,
    "https://run.googleapis.com/v2/projects/app-escalada-croquis/locations/us-central1/jobs/aresta-pipelines-producao:run",
  );
  assertEquals(requisicoes[1].method, "POST");
  assertEquals(requisicoes[1].headers["authorization"], "Bearer ya29.token-teste");
  assertEquals(requisicoes[1].body, "{}");
  assertEquals(requisicoes[1].temSignal, true);
});

Deno.test("ClienteCloudRunJobsHttp: falha Fail-Fast em credencial malformada, erro OAuth, erro API :run e erro de rede sem vazar chave privada", async () => {
  const { saJson, chavePrivadaPem } = await gerarServiceAccountJsonTeste();

  const clienteSemRede = new ClienteCloudRunJobsHttp(() =>
    Promise.reject(new Error("não deveria chamar fetch"))
  );

  // 1. JSON vazio, sintaticamente inválido (sem vazar snippet), não-objeto, campos ausentes e PEM PKCS#8 corrompida
  const resVazio = await clienteSemRede.executarJob({
    serviceAccountJson: "",
    projectId: "app-escalada-croquis",
    region: "us-central1",
    jobName: "aresta-pipelines-producao",
    motivo: "github_dispatch_falhou",
  });
  assertEquals(resVazio.sucesso, false);
  assertEquals(resVazio.statusHttp, 0);

  const resPemCru = await clienteSemRede.executarJob({
    serviceAccountJson: "-----BEGIN PRIVATE KEY-----\nSEGREDO_CRITICO_123\n-----END PRIVATE KEY-----",
    projectId: "app-escalada-croquis",
    region: "us-central1",
    jobName: "aresta-pipelines-producao",
    motivo: "github_dispatch_falhou",
  });
  assertEquals(resPemCru.sucesso, false);
  assertEquals(resPemCru.statusHttp, 0);
  assertStringIncludes(resPemCru.erro ?? "", "não contém JSON válido");
  assertEquals((resPemCru.erro ?? "").includes("SEGREDO_CRITICO_123"), false);
  assertEquals((resPemCru.erro ?? "").includes("BEGIN PRIVATE KEY"), false);

  const resJsonTruncado = await clienteSemRede.executarJob({
    serviceAccountJson: '{"client_email":"sa@proj.iam","private_key":"SEGREDO_TRUNCADO_456',
    projectId: "app-escalada-croquis",
    region: "us-central1",
    jobName: "aresta-pipelines-producao",
    motivo: "github_dispatch_falhou",
  });
  assertEquals(resJsonTruncado.sucesso, false);
  assertStringIncludes(resJsonTruncado.erro ?? "", "não contém JSON válido");
  assertEquals((resJsonTruncado.erro ?? "").includes("SEGREDO_TRUNCADO_456"), false);

  const resNaoObjeto = await clienteSemRede.executarJob({
    serviceAccountJson: '["SEGREDO_LISTA_000"]',
    projectId: "app-escalada-croquis",
    region: "us-central1",
    jobName: "aresta-pipelines-producao",
    motivo: "github_dispatch_falhou",
  });
  assertEquals(resNaoObjeto.sucesso, false);
  assertStringIncludes(resNaoObjeto.erro ?? "", "não contém objeto JSON válido");
  assertEquals((resNaoObjeto.erro ?? "").includes("SEGREDO_LISTA_000"), false);

  const resSemCampos = await clienteSemRede.executarJob({
    serviceAccountJson: JSON.stringify({ client_email: "sa@proj.iam.gserviceaccount.com" }),
    projectId: "app-escalada-croquis",
    region: "us-central1",
    jobName: "aresta-pipelines-producao",
    motivo: "github_dispatch_falhou",
  });
  assertEquals(resSemCampos.sucesso, false);
  assertStringIncludes(resSemCampos.erro ?? "", "client_email ou private_key");

  const resPemCorrompida = await clienteSemRede.executarJob({
    serviceAccountJson: JSON.stringify({
      client_email: "sa@proj.iam.gserviceaccount.com",
      private_key: "-----BEGIN PRIVATE KEY-----\nINVALIDO_BASE64_SEGREDO_789!!!\n-----END PRIVATE KEY-----",
    }),
    projectId: "app-escalada-croquis",
    region: "us-central1",
    jobName: "aresta-pipelines-producao",
    motivo: "github_dispatch_falhou",
  });
  assertEquals(resPemCorrompida.sucesso, false);
  assertEquals(resPemCorrompida.statusHttp, 0);
  assertStringIncludes(resPemCorrompida.erro ?? "", "assinar JWT RS256");
  assertEquals((resPemCorrompida.erro ?? "").includes("INVALIDO_BASE64_SEGREDO_789"), false);

  // 2. OAuth2 HTTP 401
  const clienteOauth401 = new ClienteCloudRunJobsHttp(() =>
    Promise.resolve(new Response("invalid_grant", { status: 401 }))
  );
  const resOauth401 = await clienteOauth401.executarJob({
    serviceAccountJson: saJson,
    projectId: "app-escalada-croquis",
    region: "us-central1",
    jobName: "aresta-pipelines-producao",
    motivo: "github_dispatch_falhou",
  });
  assertEquals(resOauth401.sucesso, false);
  assertEquals(resOauth401.statusHttp, 401);
  assertEquals((resOauth401.erro ?? "").includes(chavePrivadaPem), false);

  // 3. OAuth2 sem access_token
  const clienteSemToken = new ClienteCloudRunJobsHttp(() =>
    Promise.resolve(new Response(JSON.stringify({}), { status: 200 }))
  );
  const resSemToken = await clienteSemToken.executarJob({
    serviceAccountJson: saJson,
    projectId: "app-escalada-croquis",
    region: "us-central1",
    jobName: "aresta-pipelines-producao",
    motivo: "github_dispatch_falhou",
  });
  assertEquals(resSemToken.sucesso, false);
  assertStringIncludes(resSemToken.erro ?? "", "access_token");

  // 4. Cloud Run Jobs :run HTTP 403
  const clienteRun403 = new ClienteCloudRunJobsHttp((input) => {
    if (String(input) === "https://oauth2.googleapis.com/token") {
      return Promise.resolve(
        new Response(JSON.stringify({ access_token: "ya29.secret-nao-vazar" }), { status: 200 }),
      );
    }
    return Promise.resolve(new Response("PERMISSION_DENIED", { status: 403 }));
  });
  const resRun403 = await clienteRun403.executarJob({
    serviceAccountJson: saJson,
    projectId: "app-escalada-croquis",
    region: "us-central1",
    jobName: "aresta-pipelines-producao",
    motivo: "github_atrasado_ou_falhou",
  });
  assertEquals(resRun403.sucesso, false);
  assertEquals(resRun403.statusHttp, 403);
  assertEquals((resRun403.erro ?? "").includes("ya29.secret-nao-vazar"), false);
  assertEquals((resRun403.erro ?? "").includes(chavePrivadaPem), false);

  // 5. Erro de rede / exceção não-Error
  const clienteRede = new ClienteCloudRunJobsHttp(() => Promise.reject("timeout de socket"));
  const resRede = await clienteRede.executarJob({
    serviceAccountJson: saJson,
    projectId: "app-escalada-croquis",
    region: "us-central1",
    jobName: "aresta-pipelines-producao",
    motivo: "github_atrasado_ou_falhou",
  });
  assertEquals(resRede.sucesso, false);
  assertEquals(resRede.statusHttp, 0);
  assertStringIncludes(resRede.erro ?? "", "timeout de socket");
});
