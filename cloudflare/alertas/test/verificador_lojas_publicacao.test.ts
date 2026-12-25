// SPDX-License-Identifier: MPL-2.0
// Copyright (C) 2026 Aresta Contributors

import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  TIMEOUT_LOJAS_HTTP_PADRAO_MS,
  VerificadorLojasPublicacaoHttp,
} from "../src/verificador_lojas_publicacao.ts";

class KvMemoriaTeste {
  public readonly dados = new Map<string, { valor: string; ttl?: number }>();

  async put(chave: string, valor: string, opcoes?: { expirationTtl?: number }): Promise<void> {
    this.dados.set(chave, { valor, ttl: opcoes?.expirationTtl });
  }

  async get(chave: string): Promise<string | null> {
    return this.dados.get(chave)?.valor ?? null;
  }

  async delete(chave: string): Promise<void> {
    this.dados.delete(chave);
  }

  async list(opcoes?: { prefix?: string }): Promise<{ keys: Array<{ name: string }> }> {
    const prefixo = opcoes?.prefix ?? "";
    return {
      keys: Array.from(this.dados.keys())
        .filter((k) => k.startsWith(prefixo))
        .map((name) => ({ name })),
    };
  }
}

async function gerarPemPkcs8RsaTeste(): Promise<string> {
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
  const b64 = btoa(String.fromCharCode(...der));
  return `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----`;
}

async function gerarPemPkcs8EcdsaP256Teste(): Promise<string> {
  const par = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", par.privateKey));
  const b64 = btoa(String.fromCharCode(...der));
  return `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----`;
}

Deno.test("VerificadorLojasPublicacaoHttp: retorna verificadoNaLoja=false quando credenciais da loja nao estao configuradas", async () => {
  const verificadorSemCredenciais = new VerificadorLojasPublicacaoHttp({});

  const resAndroid = await verificadorSemCredenciais.verificarBuildEmProducao({
    plataforma: "android",
    identificadorApp: "app.escalada.croquis",
    build: "108",
  });
  assertEquals(resAndroid, {
    sucesso: true,
    verificadoNaLoja: false,
    statusHttp: 200,
  });

  const resIosSemAppId = new VerificadorLojasPublicacaoHttp({
    appStoreKeyId: "KID123",
    appStoreIssuerId: "ISS123",
    appStorePrivateKey: "chave",
    appStoreIdsPorBundle: { "outro.bundle": "999" },
  });
  const resIos = await resIosSemAppId.verificarBuildEmProducao({
    plataforma: "ios",
    identificadorApp: "app.escalada.croquis",
    build: "108",
  });
  assertEquals(resIos, {
    sucesso: true,
    verificadoNaLoja: false,
    statusHttp: 200,
  });
});

Deno.test("VerificadorLojasPublicacaoHttp: consulta Google Play track production com JWT RS256 real e reutiliza cache KV de 15 minutos", async () => {
  const rsaPem = await gerarPemPkcs8RsaTeste();
  const kv = new KvMemoriaTeste();
  const requisicoes: Array<{ url: string; method: string; auth?: string }> = [];

  const fetchSimulado: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    requisicoes.push({ url, method, auth: headers.get("Authorization") ?? undefined });

    if (url === "https://oauth2.googleapis.com/token") {
      const corpoForm = String(init?.body ?? "");
      assertStringIncludes(corpoForm, "urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer");
      return new Response(JSON.stringify({ access_token: "ya29.token-play" }), { status: 200 });
    }
    if (url.endsWith("/applications/app.escalada.croquis/edits") && method === "POST") {
      assertEquals(headers.get("Authorization"), "Bearer ya29.token-play");
      return new Response(JSON.stringify({ id: "edit-42" }), { status: 200 });
    }
    if (url.endsWith("/edits/edit-42/tracks/production") && method === "GET") {
      return new Response(
        JSON.stringify({
          track: "production",
          releases: [
            { status: "completed", versionCodes: ["102", 108] },
            { status: "inProgress", versionCodes: ["109"] },
            { status: "draft", versionCodes: ["110"] },
          ],
        }),
        { status: 200 },
      );
    }
    if (url.endsWith("/edits/edit-42") && method === "DELETE") {
      return new Response(null, { status: 204 });
    }
    return new Response("rota inesperada", { status: 404 });
  };

  const verificador = new VerificadorLojasPublicacaoHttp({
    googlePlayServiceAccountJson: JSON.stringify({
      client_email: "play-reader@aresta.iam.gserviceaccount.com",
      private_key: rsaPem,
    }),
    kvCache: kv,
    fetchImpl: fetchSimulado,
  });

  const emProd = await verificador.verificarBuildEmProducao({
    plataforma: "android",
    identificadorApp: "app.escalada.croquis",
    build: "108",
  });
  assertEquals(emProd, {
    sucesso: true,
    verificadoNaLoja: true,
    emProducao: true,
    origemCacheKv: false,
    statusHttp: 200,
  });
  assertEquals(requisicoes.length, 4);
  assertEquals(kv.dados.get("loja:producao:android:app.escalada.croquis")?.ttl, 900);

  // Segunda chamada para build draft (110) deve bater exclusivamente no cache KV sem acionar fetch
  const draftEmTeste = await verificador.verificarBuildEmProducao({
    plataforma: "android",
    identificadorApp: "app.escalada.croquis",
    build: "110",
  });
  assertEquals(draftEmTeste, {
    sucesso: true,
    verificadoNaLoja: true,
    emProducao: false,
    origemCacheKv: true,
    statusHttp: 200,
  });
  assertEquals(requisicoes.length, 4);
});

Deno.test("VerificadorLojasPublicacaoHttp: consulta App Store Connect READY_FOR_SALE com JWT ES256 P-256 real e grava cache KV", async () => {
  const ecPem = await gerarPemPkcs8EcdsaP256Teste();
  const kv = new KvMemoriaTeste();
  let chamadasApple = 0;

  const fetchSimulado: typeof fetch = async (input, init) => {
    chamadasApple++;
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init?.headers);
    const auth = headers.get("Authorization") ?? "";
    assert(auth.startsWith("Bearer "));
    const partesJwt = auth.slice(7).split(".");
    assertEquals(partesJwt.length, 3);
    assertStringIncludes(url, "filter%5BappStoreState%5D=READY_FOR_SALE");

    return new Response(
      JSON.stringify({
        data: [
          {
            type: "appStoreVersions",
            attributes: { versionString: "0.7.0", appStoreState: "READY_FOR_SALE" },
          },
        ],
        included: [
          { type: "builds", attributes: { version: "108" } },
          { type: "other", attributes: { version: "999" } },
        ],
      }),
      { status: 200 },
    );
  };

  const verificador = new VerificadorLojasPublicacaoHttp({
    appStoreKeyId: "KEYID99",
    appStoreIssuerId: "ISSUER-UUID-1",
    appStorePrivateKey: ecPem,
    appStoreIdsPorBundle: { "app.escalada.croquis": "6738123456" },
    kvCache: kv,
    ttlSegundos: 600,
    fetchImpl: fetchSimulado,
  });

  const prodPorBuild = await verificador.verificarBuildEmProducao({
    plataforma: "ios",
    identificadorApp: "app.escalada.croquis",
    build: "108",
    versao: "0.7.0",
  });
  assertEquals(prodPorBuild.emProducao, true);
  assertEquals(prodPorBuild.origemCacheKv, false);
  assertEquals(chamadasApple, 1);

  const testFlight = await verificador.verificarBuildEmProducao({
    plataforma: "ios",
    identificadorApp: "app.escalada.croquis",
    build: "109",
    versao: "0.7.1",
  });
  assertEquals(testFlight.emProducao, false);
  assertEquals(testFlight.origemCacheKv, true);
  assertEquals(chamadasApple, 1);
});

Deno.test("VerificadorLojasPublicacaoHttp: reporta falhas explicitas de OAuth, HTTP das lojas, JSON invalido no KV e excecao de rede", async () => {
  const rsaPem = await gerarPemPkcs8RsaTeste();
  const ecPem = await gerarPemPkcs8EcdsaP256Teste();
  const kv = new KvMemoriaTeste();
  // Simula entrada corrompida no KV: deve ser ignorada e reconsultar a API
  await kv.put("loja:producao:android:app.escalada.croquis", "{json-corrompido");

  // 1. Falha no OAuth do Google
  const vFalhaOauth = new VerificadorLojasPublicacaoHttp({
    googlePlayServiceAccountJson: JSON.stringify({
      client_email: "play@aresta.iam.gserviceaccount.com",
      private_key: rsaPem,
    }),
    kvCache: kv,
    fetchImpl: async () => new Response("invalid_grant", { status: 401 }),
  });
  const resOauth = await vFalhaOauth.verificarBuildEmProducao({
    plataforma: "android",
    identificadorApp: "app.escalada.croquis",
    build: "108",
  });
  assertEquals(resOauth.sucesso, false);
  assertEquals(resOauth.statusHttp, 401);

  // 2. Falha ao criar edit na Google Play API
  const vFalhaEdit = new VerificadorLojasPublicacaoHttp({
    googlePlayServiceAccountJson: JSON.stringify({
      client_email: "play@aresta.iam.gserviceaccount.com",
      private_key: rsaPem,
    }),
    fetchImpl: async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("oauth2")) {
        return new Response(JSON.stringify({ access_token: "tok" }), { status: 200 });
      }
      return new Response("forbidden package", { status: 403 });
    },
  });
  const resEdit = await vFalhaEdit.verificarBuildEmProducao({
    plataforma: "android",
    identificadorApp: "app.escalada.croquis",
    build: "108",
  });
  assertEquals(resEdit.sucesso, false);
  assertEquals(resEdit.statusHttp, 403);

  // 3. Falha ao consultar tracks/production na Google Play API
  const vFalhaTrack = new VerificadorLojasPublicacaoHttp({
    googlePlayServiceAccountJson: JSON.stringify({
      client_email: "play@aresta.iam.gserviceaccount.com",
      private_key: rsaPem,
    }),
    fetchImpl: async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("oauth2")) {
        return new Response(JSON.stringify({ access_token: "tok" }), { status: 200 });
      }
      if (url.endsWith("/edits") && init?.method === "POST") {
        return new Response(JSON.stringify({ id: "ed1" }), { status: 200 });
      }
      return new Response("track not found", { status: 404 });
    },
  });
  const resTrack = await vFalhaTrack.verificarBuildEmProducao({
    plataforma: "android",
    identificadorApp: "app.escalada.croquis",
    build: "108",
  });
  assertEquals(resTrack.sucesso, false);
  assertEquals(resTrack.statusHttp, 404);

  // 4. Credencial JSON invalida da Service Account Google
  const vJsonInvalido = new VerificadorLojasPublicacaoHttp({
    googlePlayServiceAccountJson: JSON.stringify({ client_email: "" }),
  });
  const resCredInvalida = await vJsonInvalido.verificarBuildEmProducao({
    plataforma: "android",
    identificadorApp: "app.escalada.croquis",
    build: "108",
  });
  assertEquals(resCredInvalida.sucesso, false);
  assertEquals(resCredInvalida.statusHttp, 0);

  // 5. Falha HTTP e falha de rede na App Store Connect API
  const vFalhaAppleHttp = new VerificadorLojasPublicacaoHttp({
    appStoreKeyId: "K1",
    appStoreIssuerId: "I1",
    appStorePrivateKey: ecPem,
    appStoreIdsPorBundle: { "app.escalada.croquis": "12345" },
    fetchImpl: async () => new Response("apple 500", { status: 500 }),
  });
  const resApple500 = await vFalhaAppleHttp.verificarBuildEmProducao({
    plataforma: "ios",
    identificadorApp: "app.escalada.croquis",
    versao: "0.7.0",
  });
  assertEquals(resApple500.sucesso, false);
  assertEquals(resApple500.statusHttp, 500);

  const vFalhaRedeApple = new VerificadorLojasPublicacaoHttp({
    appStoreKeyId: "K1",
    appStoreIssuerId: "I1",
    appStorePrivateKey: ecPem,
    appStoreIdsPorBundle: { "app.escalada.croquis": "12345" },
    fetchImpl: async () => {
      throw new Error("Timeout de conexão TLS");
    },
  });
  const resRede = await vFalhaRedeApple.verificarBuildEmProducao({
    plataforma: "ios",
    identificadorApp: "app.escalada.croquis",
    versao: "0.7.0",
  });
  assertEquals(resRede.sucesso, false);
  assertEquals(resRede.statusHttp, 0);
  assertStringIncludes(resRede.erro ?? "", "Timeout de conexão TLS");
});

Deno.test("VerificadorLojasPublicacaoHttp: anexa AbortSignal.timeout em todas as chamadas Google Play e App Store Connect", async () => {
  assertEquals(TIMEOUT_LOJAS_HTTP_PADRAO_MS, 10_000);
  const rsaPem = await gerarPemPkcs8RsaTeste();
  const ecPem = await gerarPemPkcs8EcdsaP256Teste();
  const sinais: Array<AbortSignal | null | undefined> = [];

  const vAndroid = new VerificadorLojasPublicacaoHttp({
    googlePlayServiceAccountJson: JSON.stringify({
      client_email: "play@aresta.iam.gserviceaccount.com",
      private_key: rsaPem,
    }),
    timeoutMs: 2_000,
    fetchImpl: (input, init) => {
      sinais.push(init?.signal);
      const url = String(input);
      if (url.includes("oauth2")) {
        return Promise.resolve(
          new Response(JSON.stringify({ access_token: "tok" }), { status: 200 }),
        );
      }
      if (url.endsWith("/edits") && init?.method === "POST") {
        return Promise.resolve(
          new Response(JSON.stringify({ id: "ed-sig" }), { status: 200 }),
        );
      }
      if (url.includes("/tracks/production")) {
        return Promise.resolve(
          new Response(JSON.stringify({ releases: [] }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response(null, { status: 204 }));
    },
  });
  await vAndroid.verificarBuildEmProducao({
    plataforma: "android",
    identificadorApp: "app.escalada.croquis",
    build: "1",
  });

  const vIos = new VerificadorLojasPublicacaoHttp({
    appStoreKeyId: "K1",
    appStoreIssuerId: "I1",
    appStorePrivateKey: ecPem,
    appStoreIdsPorBundle: { "app.escalada.croquis": "12345" },
    timeoutMs: 2_000,
    fetchImpl: (_input, init) => {
      sinais.push(init?.signal);
      return Promise.resolve(
        new Response(JSON.stringify({ data: [], included: [] }), { status: 200 }),
      );
    },
  });
  await vIos.verificarBuildEmProducao({
    plataforma: "ios",
    identificadorApp: "app.escalada.croquis",
    versao: "1.0.0",
  });

  assertEquals(sinais.length, 5);
  for (const sinal of sinais) {
    assert(sinal instanceof AbortSignal);
  }
});
