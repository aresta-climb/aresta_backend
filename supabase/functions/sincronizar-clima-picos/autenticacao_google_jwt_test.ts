// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import http from "node:http";
import {
  assinarJwtServiceAccountGoogle,
  ESCOPO_OAUTH_BIGQUERY,
  obterAccessTokenGoogleBigQuery,
  parsearCredenciaisServiceAccountGoogle,
  type TokenOAuthGoogleEmCache,
} from "./autenticacao_google_jwt.ts";

async function gerarParChavesRsaTeste(): Promise<{
  privateKeyPem: string;
  publicKey: CryptoKey;
}> {
  const par = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", par.privateKey));
  let bin = "";
  for (const b of pkcs8) bin += String.fromCharCode(b);
  const b64 = btoa(bin).replace(/(.{64})/g, "$1\n");
  const privateKeyPem = `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----\n`;
  return { privateKeyPem, publicKey: par.publicKey };
}

function decodificarBase64UrlBytes(texto: string): Uint8Array<ArrayBuffer> {
  const normalizado = texto.replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalizado.length % 4 === 0 ? "" : "=".repeat(4 - (normalizado.length % 4));
  const bin = atob(normalizado + pad);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function iniciarServidorOAuthLocal(
  responder: (
    chamada: number,
    params: URLSearchParams,
  ) => { status: number; corpo: Record<string, unknown> },
): Promise<{ tokenUri: string; encerrar: () => Promise<void> }> {
  let chamadas = 0;
  const servidor = http.createServer((req, res) => {
    chamadas++;
    const chunks: Uint8Array[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const params = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
      const { status, corpo } = responder(chamadas, params);
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(corpo));
    });
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const porta = (servidor.address() as { port: number }).port;
  return {
    tokenUri: `http://127.0.0.1:${porta}/token`,
    encerrar: () => new Promise<void>((r) => servidor.close(() => r())),
  };
}

Deno.test("autenticacao_google_jwt: rejeita JSON vazio, malformado ou sem client_email/private_key PKCS#8 sob Fail-Fast", () => {
  assertThrows(() => parsearCredenciaisServiceAccountGoogle(""));
  assertThrows(() => parsearCredenciaisServiceAccountGoogle("{json-invalido"));
  assertThrows(() => parsearCredenciaisServiceAccountGoogle(JSON.stringify({})));
  assertThrows(() =>
    parsearCredenciaisServiceAccountGoogle(JSON.stringify({ client_email: "a@b" }))
  );
  assertThrows(() =>
    parsearCredenciaisServiceAccountGoogle(
      JSON.stringify({ client_email: "a@b", private_key: "sem-pem" }),
    )
  );
});

Deno.test("autenticacao_google_jwt: analisa Service Account válida aplicando token_uri padrão ou explícito", () => {
  const padrao = parsearCredenciaisServiceAccountGoogle(
    JSON.stringify({
      client_email: "aresta-clima@app-escalada-croquis.iam.gserviceaccount.com",
      private_key: "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n",
    }),
  );
  assertEquals(padrao.client_email, "aresta-clima@app-escalada-croquis.iam.gserviceaccount.com");
  assertEquals(padrao.token_uri, "https://oauth2.googleapis.com/token");

  const explicita = parsearCredenciaisServiceAccountGoogle(
    JSON.stringify({
      client_email: "aresta-clima@app-escalada-croquis.iam.gserviceaccount.com",
      private_key: "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n",
      token_uri: "https://oauth2.custom.local/token",
    }),
  );
  assertEquals(explicita.token_uri, "https://oauth2.custom.local/token");
});

Deno.test("autenticacao_google_jwt: assina JWT RS256 verificável pela chave pública RSA", async () => {
  const { privateKeyPem, publicKey } = await gerarParChavesRsaTeste();
  const credenciais = {
    client_email: "aresta-clima@app-escalada-croquis.iam.gserviceaccount.com",
    private_key: privateKeyPem,
    token_uri: "https://oauth2.googleapis.com/token",
  };

  const jwt = await assinarJwtServiceAccountGoogle(
    credenciais,
    new Date("2026-12-22T12:00:00.000Z"),
  );
  const partes = jwt.split(".");
  assertEquals(partes.length, 3);

  const header = JSON.parse(new TextDecoder().decode(decodificarBase64UrlBytes(partes[0])));
  const payload = JSON.parse(new TextDecoder().decode(decodificarBase64UrlBytes(partes[1])));
  assertEquals(header, { alg: "RS256", typ: "JWT" });
  assertEquals(payload.iss, credenciais.client_email);
  assertEquals(payload.scope, ESCOPO_OAUTH_BIGQUERY);
  assertEquals(payload.aud, credenciais.token_uri);
  assertEquals(payload.exp - payload.iat, 3600);

  const valida = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    publicKey,
    decodificarBase64UrlBytes(partes[2]),
    new TextEncoder().encode(`${partes[0]}.${partes[1]}`),
  );
  assert(valida);
});

Deno.test("autenticacao_google_jwt: troca JWT por access_token via HTTP local e reutiliza cache antes de exp - 60s", async () => {
  const { privateKeyPem } = await gerarParChavesRsaTeste();
  let totalChamadas = 0;
  let grantRecebido = "";
  let assertionRecebida = "";
  const servidor = await iniciarServidorOAuthLocal((n, params) => {
    totalChamadas = n;
    grantRecebido = params.get("grant_type") ?? "";
    assertionRecebida = params.get("assertion") ?? "";
    return {
      status: 200,
      corpo: { access_token: `token-bq-${n}`, expires_in: 3600, token_type: "Bearer" },
    };
  });

  try {
    const credenciais = {
      client_email: "aresta-clima@app-escalada-croquis.iam.gserviceaccount.com",
      private_key: privateKeyPem,
      token_uri: servidor.tokenUri,
    };
    const cache = new Map<string, TokenOAuthGoogleEmCache>();

    const t1 = await obterAccessTokenGoogleBigQuery({
      credenciais,
      agora: new Date("2026-12-22T12:00:00.000Z"),
      cacheTokens: cache,
    });
    assertEquals(t1, "token-bq-1");
    assertEquals(totalChamadas, 1);
    assertEquals(grantRecebido, "urn:ietf:params:oauth:grant-type:jwt-bearer");
    assertEquals(assertionRecebida.split(".").length, 3);

    // 58 min depois (< 59 min) -> reutiliza token em cache sem nova chamada HTTP
    const t2 = await obterAccessTokenGoogleBigQuery({
      credenciais,
      agora: new Date("2026-12-22T12:58:00.000Z"),
      cacheTokens: cache,
    });
    assertEquals(t2, "token-bq-1");
    assertEquals(totalChamadas, 1);
  } finally {
    await servidor.encerrar();
  }
});

Deno.test("autenticacao_google_jwt: renova access_token ao atingir margem exp - 60s", async () => {
  const { privateKeyPem } = await gerarParChavesRsaTeste();
  let totalChamadas = 0;
  const servidor = await iniciarServidorOAuthLocal((n) => {
    totalChamadas = n;
    return {
      status: 200,
      corpo: { access_token: `token-bq-${n}`, expires_in: 3600, token_type: "Bearer" },
    };
  });

  try {
    const credenciais = {
      client_email: "aresta-clima@app-escalada-croquis.iam.gserviceaccount.com",
      private_key: privateKeyPem,
      token_uri: servidor.tokenUri,
    };
    const cache = new Map<string, TokenOAuthGoogleEmCache>();

    await obterAccessTokenGoogleBigQuery({
      credenciais,
      agora: new Date("2026-12-22T12:00:00.000Z"),
      cacheTokens: cache,
    });
    const tRenovado = await obterAccessTokenGoogleBigQuery({
      credenciais,
      agora: new Date("2026-12-22T12:59:00.000Z"),
      cacheTokens: cache,
    });
    assertEquals(tRenovado, "token-bq-2");
    assertEquals(totalChamadas, 2);
  } finally {
    await servidor.encerrar();
  }
});

Deno.test("autenticacao_google_jwt: falha Fail-Fast quando resposta OAuth2 omite access_token", async () => {
  const { privateKeyPem } = await gerarParChavesRsaTeste();
  const servidor = await iniciarServidorOAuthLocal(() => ({
    status: 200,
    corpo: { token_type: "Bearer", expires_in: 3600 },
  }));
  try {
    await assertRejects(() =>
      obterAccessTokenGoogleBigQuery({
        credenciais: {
          client_email: "aresta-clima@app-escalada-croquis.iam.gserviceaccount.com",
          private_key: privateKeyPem,
          token_uri: servidor.tokenUri,
        },
        agora: new Date("2026-12-22T14:00:00.000Z"),
        cacheTokens: new Map(),
      })
    );
  } finally {
    await servidor.encerrar();
  }
});

Deno.test("autenticacao_google_jwt: falha Fail-Fast quando resposta OAuth2 traz expires_in inválido", async () => {
  const { privateKeyPem } = await gerarParChavesRsaTeste();
  const servidor = await iniciarServidorOAuthLocal(() => ({
    status: 200,
    corpo: { access_token: "token-ok", expires_in: 0 },
  }));
  try {
    await assertRejects(() =>
      obterAccessTokenGoogleBigQuery({
        credenciais: {
          client_email: "aresta-clima@app-escalada-croquis.iam.gserviceaccount.com",
          private_key: privateKeyPem,
          token_uri: servidor.tokenUri,
        },
        agora: new Date("2026-12-22T14:00:00.000Z"),
        cacheTokens: new Map(),
      })
    );
  } finally {
    await servidor.encerrar();
  }
});

Deno.test("autenticacao_google_jwt: falha Fail-Fast quando servidor OAuth2 retorna HTTP 401", async () => {
  const { privateKeyPem } = await gerarParChavesRsaTeste();
  const servidor = await iniciarServidorOAuthLocal(() => ({
    status: 401,
    corpo: { error: "invalid_grant" },
  }));
  try {
    await assertRejects(() =>
      obterAccessTokenGoogleBigQuery({
        credenciais: {
          client_email: "aresta-clima@app-escalada-croquis.iam.gserviceaccount.com",
          private_key: privateKeyPem,
          token_uri: servidor.tokenUri,
        },
        agora: new Date("2026-12-22T14:00:00.000Z"),
        cacheTokens: new Map(),
      })
    );
  } finally {
    await servidor.encerrar();
  }
});
