// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { createVerify, generateKeyPairSync } from "node:crypto";
import { assertEquals, assertRejects } from "@std/assert";
import {
  assinarJwtGithubAppRs256,
  ProvedorTokenGithubApp,
  validarCredencialGithubApp,
} from "../src/autenticacao_github_app.ts";

function gerarChavesRsaGithub(formato: "pkcs1" | "pkcs8"): {
  chavePrivadaPem: string;
  chavePublicaPem: string;
} {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: formato, format: "pem" },
  });
  return { chavePrivadaPem: privateKey, chavePublicaPem: publicKey };
}

function decodificarJsonBase64Url(segmento: string): Record<string, unknown> {
  const normalizado = segmento.replace(/-/g, "+").replace(/_/g, "/");
  const preenchido = normalizado + "=".repeat((4 - (normalizado.length % 4)) % 4);
  return JSON.parse(atob(preenchido)) as Record<string, unknown>;
}

Deno.test("autenticacao_github_app: assina JWT RS256 verificavel tanto com chave PKCS#1 do GitHub quanto PKCS#8", () => {
  for (const formato of ["pkcs1", "pkcs8"] as const) {
    const { chavePrivadaPem, chavePublicaPem } = gerarChavesRsaGithub(formato);
    const agora = new Date("2026-12-27T12:00:00Z");
    const jwt = assinarJwtGithubAppRs256(
      {
        clientId: "Iv23liPainelBot",
        privateKey: chavePrivadaPem.replace(/\n/g, "\\n"),
        installationId: "98765432",
      },
      agora,
    );

    const partes = jwt.split(".");
    assertEquals(partes.length, 3);
    assertEquals(decodificarJsonBase64Url(partes[0]), { alg: "RS256", typ: "JWT" });
    const payload = decodificarJsonBase64Url(partes[1]);
    const agoraSeg = Math.floor(agora.getTime() / 1000);
    assertEquals(payload.iss, "Iv23liPainelBot");
    assertEquals(payload.iat, agoraSeg - 60);
    assertEquals(payload.exp, agoraSeg + 540);

    const verificador = createVerify("RSA-SHA256");
    verificador.update(`${partes[0]}.${partes[1]}`);
    verificador.end();
    assertEquals(verificador.verify(chavePublicaPem, partes[2], "base64url"), true);
  }
});

Deno.test("autenticacao_github_app: valida credenciais obrigatorias em Fail-Fast", async () => {
  const { chavePrivadaPem } = gerarChavesRsaGithub("pkcs1");

  await assertRejects(
    () =>
      Promise.resolve().then(() =>
        validarCredencialGithubApp({
          clientId: " ",
          privateKey: chavePrivadaPem,
          installationId: "123",
        })
      ),
    Error,
    "PAINEL_GITHUB_APP_CLIENT_ID",
  );

  await assertRejects(
    () =>
      Promise.resolve().then(() =>
        validarCredencialGithubApp({
          clientId: "Iv23liPainelBot",
          privateKey: "invalida",
          installationId: "123",
        })
      ),
    Error,
    "PAINEL_GITHUB_APP_PRIVATE_KEY",
  );

  await assertRejects(
    () =>
      Promise.resolve().then(() =>
        validarCredencialGithubApp({
          clientId: "Iv23liPainelBot",
          privateKey: chavePrivadaPem,
          installationId: "abc-invalido",
        })
      ),
    Error,
    "PAINEL_GITHUB_APP_INSTALLATION_ID",
  );
});

Deno.test("autenticacao_github_app: troca JWT por installation token, aplica cache e renova ao expirar", async () => {
  const { chavePrivadaPem } = gerarChavesRsaGithub("pkcs1");
  let agoraMs = Date.parse("2026-12-27T12:00:00Z");
  let chamadas = 0;

  const fetchMock: typeof fetch = (input, init) => {
    chamadas += 1;
    const url = typeof input === "string" ? input : input.toString();
    assertEquals(
      url,
      "https://api.github.com/app/installations/98765432/access_tokens",
    );
    assertEquals(init?.method, "POST");
    const headers = new Headers(init?.headers);
    assertEquals((headers.get("Authorization") ?? "").startsWith("Bearer "), true);
    assertEquals(headers.get("Accept"), "application/vnd.github+json");
    assertEquals(headers.get("X-GitHub-Api-Version"), "2022-11-28");

    if (chamadas === 1) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            token: "ghs_instalacao_1",
            expires_at: "2026-12-27T13:00:00Z",
          }),
          { status: 201 },
        ),
      );
    }
    if (chamadas === 2) {
      return Promise.resolve(
        new Response(
          JSON.stringify({ token: "ghs_instalacao_2", expires_at: "data-invalida" }),
          { status: 201 },
        ),
      );
    }
    if (chamadas === 3) {
      return Promise.resolve(new Response("unauthorized", { status: 401 }));
    }
    return Promise.resolve(new Response(JSON.stringify({}), { status: 201 }));
  };

  const provedor = new ProvedorTokenGithubApp({
    fetchFn: fetchMock,
    agora: () => new Date(agoraMs),
  });
  const cred = {
    clientId: "Iv23liPainelBot",
    privateKey: chavePrivadaPem,
    installationId: "98765432",
  };

  assertEquals(await provedor.obterTokenInstalacao(cred), "ghs_instalacao_1");
  // Dentro da janela de cache (30 min depois): reutiliza sem chamar HTTP
  agoraMs += 30 * 60 * 1000;
  assertEquals(await provedor.obterTokenInstalacao(cred), "ghs_instalacao_1");
  assertEquals(chamadas, 1);

  // Apos janela de expiracao (56 min): renova automaticamente
  agoraMs += 26 * 60 * 1000;
  assertEquals(await provedor.obterTokenInstalacao(cred), "ghs_instalacao_2");
  assertEquals(chamadas, 2);

  // Erro HTTP e resposta sem token falham Fail-Fast
  agoraMs += 60 * 60 * 1000;
  await assertRejects(() => provedor.obterTokenInstalacao(cred), Error, "HTTP 401");
  await assertRejects(() => provedor.obterTokenInstalacao(cred), Error, "token");
});
