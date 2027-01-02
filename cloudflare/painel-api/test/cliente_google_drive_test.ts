// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { generateKeyPairSync } from "node:crypto";
import { assertEquals, assertRejects } from "@std/assert";
import { ProvedorTokenGoogle } from "../src/autenticacao_google.ts";
import { ClienteGoogleDriveHttp } from "../src/cliente_google_drive.ts";

function criarServiceAccountJsonTeste(): string {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return JSON.stringify({
    client_email: "painel-drive-readonly@app-escalada-croquis.iam.gserviceaccount.com",
    private_key: privateKey,
  });
}

Deno.test("cliente_google_drive: autentica via Service Account drive.readonly e envia GET Range com Accept-Encoding identity em HTTP 206", async () => {
  let rangeEnviado = "";
  let acceptEncodingEnviado = "";
  let urlChamada = "";
  let corpoTokenRecebido = "";
  const saJson = criarServiceAccountJsonTeste();

  const fetchMock: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === "https://oauth2.googleapis.com/token") {
      corpoTokenRecebido = String(init?.body ?? "");
      return Promise.resolve(
        new Response(JSON.stringify({ access_token: "tok-drive-sa", expires_in: 3600 }), {
          status: 200,
        }),
      );
    }
    urlChamada = url;
    const headers = new Headers(init?.headers);
    assertEquals(headers.get("Authorization"), "Bearer tok-drive-sa");
    rangeEnviado = headers.get("Range") ?? "";
    acceptEncodingEnviado = headers.get("Accept-Encoding") ?? "";
    return Promise.resolve(new Response(new Uint8Array([7, 8, 9, 10]), { status: 206 }));
  };

  const cliente = new ClienteGoogleDriveHttp({
    serviceAccountJson: saJson,
    provedorToken: new ProvedorTokenGoogle({ fetchFn: fetchMock }),
    fetchFn: fetchMock,
  });

  const bytes = await cliente.baixarIntervaloTar("file-abc", 512, 4);
  assertEquals(
    corpoTokenRecebido.includes("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer"),
    true,
  );
  assertEquals(
    urlChamada,
    "https://www.googleapis.com/drive/v3/files/file-abc?alt=media",
  );
  assertEquals(rangeEnviado, "bytes=512-515");
  assertEquals(acceptEncodingEnviado, "identity");
  assertEquals(bytes, new Uint8Array([7, 8, 9, 10]));
});

Deno.test("cliente_google_drive: cancela stream e falha Fail-Fast quando Drive devolve HTTP 200 ou tamanho truncado", async () => {
  let streamCancelado = false;
  let statusSimulado = 200;
  let bytesSimulados = new Uint8Array([1, 2, 3, 4]);
  const saJson = criarServiceAccountJsonTeste();

  const fetchMock: typeof fetch = (input) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === "https://oauth2.googleapis.com/token") {
      return Promise.resolve(
        new Response(JSON.stringify({ access_token: "tok-drive-sa", expires_in: 3600 }), {
          status: 200,
        }),
      );
    }
    if (statusSimulado !== 206) {
      const body = new ReadableStream<Uint8Array>({
        cancel() {
          streamCancelado = true;
        },
      });
      return Promise.resolve(new Response(body, { status: statusSimulado }));
    }
    return Promise.resolve(new Response(bytesSimulados, { status: 206 }));
  };

  const cliente = new ClienteGoogleDriveHttp({
    serviceAccountJson: saJson,
    provedorToken: new ProvedorTokenGoogle({ fetchFn: fetchMock }),
    fetchFn: fetchMock,
  });

  await assertRejects(
    () => cliente.baixarIntervaloTar("file-abc", 0, 4),
    Error,
    "HTTP 200",
  );
  assertEquals(streamCancelado, true);

  statusSimulado = 206;
  bytesSimulados = new Uint8Array([1, 2]);
  await assertRejects(
    () => cliente.baixarIntervaloTar("file-abc", 0, 4),
    Error,
    "esperados 4 bytes",
  );

  await assertRejects(
    () => cliente.baixarIntervaloTar("", 0, 4),
    Error,
    "drive_file_id",
  );
  await assertRejects(
    () => cliente.baixarIntervaloTar("file-abc", -1, 4),
    Error,
    "offset_dados",
  );
});
