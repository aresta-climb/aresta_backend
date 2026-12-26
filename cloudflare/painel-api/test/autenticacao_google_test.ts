// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import {
  analisarCredencialServiceAccount,
  assinarJwtServiceAccountRs256,
  ProvedorTokenGoogle,
} from "../src/autenticacao_google.ts";

function codificarPemPkcs8(bytes: Uint8Array): string {
  let binario = "";
  for (const b of bytes) {
    binario += String.fromCharCode(b);
  }
  const base64 = btoa(binario).replace(/(.{64})/g, "$1\n");
  return `-----BEGIN PRIVATE KEY-----\n${base64}\n-----END PRIVATE KEY-----\n`;
}

function decodificarBase64Url(texto: string): Uint8Array {
  const normalizado = texto.replace(/-/g, "+").replace(/_/g, "/");
  const preenchido = normalizado + "=".repeat((4 - (normalizado.length % 4)) % 4);
  const binario = atob(preenchido);
  const bytes = new Uint8Array(binario.length);
  for (let i = 0; i < binario.length; i++) {
    bytes[i] = binario.charCodeAt(i);
  }
  return bytes;
}

async function gerarParChavesRsaTeste(): Promise<{
  chavePrivadaPem: string;
  chavePublica: CryptoKey;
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
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", par.privateKey));
  return {
    chavePrivadaPem: codificarPemPkcs8(der),
    chavePublica: par.publicKey,
  };
}

Deno.test("autenticacao_google: assina JWT RS256 verificavel criptograficamente via Web Crypto API", async () => {
  const { chavePrivadaPem, chavePublica } = await gerarParChavesRsaTeste();
  const credencial = analisarCredencialServiceAccount(
    JSON.stringify({
      client_email: "painel-ga4-readonly@app-escalada-croquis.iam.gserviceaccount.com",
      private_key: chavePrivadaPem,
    }),
  );

  const agora = new Date("2026-12-26T12:00:00Z");
  const jwt = await assinarJwtServiceAccountRs256(
    credencial,
    "https://www.googleapis.com/auth/analytics.readonly",
    agora,
  );

  const partes = jwt.split(".");
  assertEquals(partes.length, 3);

  const cabecalho = JSON.parse(new TextDecoder().decode(decodificarBase64Url(partes[0])));
  const payload = JSON.parse(new TextDecoder().decode(decodificarBase64Url(partes[1])));
  assertEquals(cabecalho, { alg: "RS256", typ: "JWT" });
  assertEquals(payload.iss, credencial.client_email);
  assertEquals(payload.scope, "https://www.googleapis.com/auth/analytics.readonly");
  assertEquals(payload.aud, "https://oauth2.googleapis.com/token");
  assertEquals(payload.iat, Math.floor(agora.getTime() / 1000));
  assertEquals(payload.exp, payload.iat + 3600);

  const assinaturaValida = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    chavePublica,
    decodificarBase64Url(partes[2]) as unknown as BufferSource,
    new TextEncoder().encode(`${partes[0]}.${partes[1]}`),
  );
  assertEquals(assinaturaValida, true);
});

Deno.test("autenticacao_google: rejeita JSON ou PEM PKCS#8 invalido em Fail-Fast", async () => {
  await assertRejects(
    () => Promise.resolve().then(() => analisarCredencialServiceAccount("{invalido")),
    Error,
    "JSON",
  );
  await assertRejects(
    () =>
      Promise.resolve().then(() =>
        analisarCredencialServiceAccount(JSON.stringify({ client_email: "" }))
      ),
    Error,
    "client_email",
  );
  await assertRejects(
    () =>
      Promise.resolve().then(() =>
        analisarCredencialServiceAccount(
          JSON.stringify({
            client_email: "sa@proj.iam.gserviceaccount.com",
            private_key: "chave-sem-cabecalho-pem",
          }),
        )
      ),
    Error,
    "PKCS#8",
  );
});

Deno.test("autenticacao_google: cacheia access token de Service Account por ~50 min e renova ao expirar", async () => {
  const { chavePrivadaPem } = await gerarParChavesRsaTeste();
  const credencialJson = JSON.stringify({
    client_email: "sa@proj.iam.gserviceaccount.com",
    private_key: chavePrivadaPem,
    token_uri: "https://oauth2.googleapis.com/token",
  });

  let agoraMs = Date.parse("2026-12-26T12:00:00Z");
  let chamadasRede = 0;

  const provedor = new ProvedorTokenGoogle({
    agora: () => new Date(agoraMs),
    fetchFn: (_url, init) => {
      chamadasRede += 1;
      const corpo = String(init?.body ?? "");
      assertEquals(
        corpo.includes("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer"),
        true,
      );
      return Promise.resolve(
        new Response(
          JSON.stringify({ access_token: `token-sa-${chamadasRede}`, expires_in: 3600 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    },
  });

  const t1 = await provedor.obterTokenServiceAccount(
    credencialJson,
    "https://www.googleapis.com/auth/analytics.readonly",
  );
  assertEquals(t1, "token-sa-1");
  assertEquals(chamadasRede, 1);

  // Dentro dos 50 min reutiliza cache
  agoraMs += 40 * 60 * 1000;
  const t2 = await provedor.obterTokenServiceAccount(
    credencialJson,
    "https://www.googleapis.com/auth/analytics.readonly",
  );
  assertEquals(t2, "token-sa-1");
  assertEquals(chamadasRede, 1);

  // Após 51 min renova token
  agoraMs += 11 * 60 * 1000;
  const t3 = await provedor.obterTokenServiceAccount(
    credencialJson,
    "https://www.googleapis.com/auth/analytics.readonly",
  );
  assertEquals(t3, "token-sa-2");
  assertEquals(chamadasRede, 2);
});

Deno.test("autenticacao_google: realiza troca OAuth 2.0 refresh_token com cache e falha ruidosa em erro HTTP", async () => {
  let chamadas = 0;
  let falhar = false;
  let devolverVazio = false;

  const provedor = new ProvedorTokenGoogle({
    agora: () => new Date("2026-12-26T12:00:00Z"),
    fetchFn: (_url, init) => {
      chamadas += 1;
      const corpo = String(init?.body ?? "");
      assertEquals(corpo.includes("grant_type=refresh_token"), true);
      if (falhar) {
        return Promise.resolve(new Response("invalid_grant", { status: 400 }));
      }
      if (devolverVazio) {
        return Promise.resolve(
          new Response(JSON.stringify({ expires_in: 3600 }), { status: 200 }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({ access_token: "token-oauth-ok", expires_in: 3600 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    },
  });

  const cred = {
    clientId: "cid-1",
    clientSecret: "csec-1",
    refreshToken: "rtok-1",
  };
  assertEquals(await provedor.obterTokenOAuthRefresh(cred), "token-oauth-ok");
  assertEquals(await provedor.obterTokenOAuthRefresh(cred), "token-oauth-ok");
  assertEquals(chamadas, 1);

  falhar = true;
  await assertRejects(
    () =>
      provedor.obterTokenOAuthRefresh({
        ...cred,
        refreshToken: "rtok-falha",
      }),
    Error,
    "HTTP 400",
  );

  falhar = false;
  devolverVazio = true;
  await assertRejects(
    () =>
      provedor.obterTokenOAuthRefresh({
        ...cred,
        refreshToken: "rtok-vazio",
      }),
    Error,
    "access_token",
  );
});
