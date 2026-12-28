// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertRejects } from "@std/assert";
import http from "node:http";
import { ClienteGoogleDriveFake } from "./cliente_google_drive_fake.ts";
import {
  ESCOPO_GOOGLE_DRIVE_FILE,
  executarCliConfigurarOAuthDrive,
  gerarUrlAutorizacaoGoogleDrive,
  inicializarPastaRaizDataLakeDrive,
  NOME_PASTA_RAIZ_BACKUPS_DRIVE,
  NOME_PASTA_RAIZ_DATALAKE_DRIVE,
  resolverOpcoesSetupOAuthDrive,
  trocarCodigoPorTokensOAuth,
} from "./configurar_oauth_google_drive.ts";

Deno.test("configurar_oauth_google_drive: gera URL OAuth drive.file com access_type=offline e prompt=consent, troca code por refresh_token e cria pasta raiz", async () => {
  const url = gerarUrlAutorizacaoGoogleDrive({
    clientId: "cid-123",
    redirectUri: "http://127.0.0.1:8787/callback",
    state: "estado-xyz",
  });
  const parsed = new URL(url);
  assertEquals(parsed.searchParams.get("client_id"), "cid-123");
  assertEquals(parsed.searchParams.get("scope"), ESCOPO_GOOGLE_DRIVE_FILE);
  assertEquals(parsed.searchParams.get("access_type"), "offline");
  assertEquals(parsed.searchParams.get("prompt"), "consent");
  assertEquals(parsed.searchParams.get("response_type"), "code");
  assertEquals(parsed.searchParams.get("state"), "estado-xyz");

  let falhouVazio = false;
  try {
    gerarUrlAutorizacaoGoogleDrive({
      clientId: "",
      redirectUri: "http://127.0.0.1:8787/callback",
      state: "s",
    });
  } catch {
    falhouVazio = true;
  }
  assert(falhouVazio);

  let modo: "ok" | "sem_refresh" | "http_400" = "ok";
  const servidor = http.createServer(async (req, res) => {
    res.setHeader("connection", "close");
    for await (const _ of req) { /* drena */ }
    if (modo === "http_400") {
      res.writeHead(400).end('{"error":"invalid_grant"}');
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify(
        modo === "ok"
          ? {
            access_token: "acc-1",
            refresh_token: "ref-1",
            expires_in: 3600,
            scope: ESCOPO_GOOGLE_DRIVE_FILE,
          }
          : { access_token: "acc-1", expires_in: 3600 },
      ),
    );
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${
    (servidor.address() as { port: number }).port
  }`;

  try {
    const tokens = await trocarCodigoPorTokensOAuth({
      clientId: "cid-123",
      clientSecret: "csec-123",
      code: "codigo-abc",
      redirectUri: "http://127.0.0.1:8787/callback",
      urlTokenOAuth: `${base}/token`,
    });
    assertEquals(tokens.refreshToken, "ref-1");

    const driveFake = new ClienteGoogleDriveFake();
    const setup = await inicializarPastaRaizDataLakeDrive(driveFake);
    assertEquals(setup.pastaRaizNome, NOME_PASTA_RAIZ_DATALAKE_DRIVE);
    assert(setup.pastaRaizId.length > 0);

    // Fail-Fast quando Google omite refresh_token ou retorna erro HTTP
    modo = "sem_refresh";
    await assertRejects(
      () =>
        trocarCodigoPorTokensOAuth({
          clientId: "cid-123",
          clientSecret: "csec-123",
          code: "codigo-abc",
          redirectUri: "http://127.0.0.1:8787/callback",
          urlTokenOAuth: `${base}/token`,
        }),
      Error,
      "refresh_token",
    );

    modo = "http_400";
    await assertRejects(
      () =>
        trocarCodigoPorTokensOAuth({
          clientId: "cid-123",
          clientSecret: "SEGREDO_QUE_NAO_VAZA",
          code: "codigo-abc",
          redirectUri: "http://127.0.0.1:8787/callback",
          urlTokenOAuth: `${base}/token`,
        }),
      Error,
      "400",
    );

    // Entrypoint CLI: env ausente, modo gerar_url e modo concluido
    await assertRejects(
      () => executarCliConfigurarOAuthDrive({ obterEnv: () => undefined }),
      Error,
      "GOOGLE_DRIVE_CLIENT_ID",
    );

    const passo1 = await executarCliConfigurarOAuthDrive({
      obterEnv: (k) =>
        ({ GOOGLE_DRIVE_CLIENT_ID: "cid-123", GOOGLE_DRIVE_CLIENT_SECRET: "csec" })[k],
      gerarState: () => "state-fixo",
    });
    assertEquals(passo1.modo, "gerar_url");
    if (passo1.modo === "gerar_url") {
      assert(passo1.urlConsentimento.includes("state=state-fixo"));
    }

    modo = "ok";
    const passo2 = await executarCliConfigurarOAuthDrive({
      obterEnv: (k) =>
        ({
          GOOGLE_DRIVE_CLIENT_ID: "cid-123",
          GOOGLE_DRIVE_CLIENT_SECRET: "csec",
          GOOGLE_DRIVE_AUTH_CODE: "codigo-abc",
        })[k],
      urlTokenOAuth: `${base}/token`,
      criarClienteDrive: () => new ClienteGoogleDriveFake(),
    });
    assertEquals(passo2.modo, "concluido");
    if (passo2.modo === "concluido") {
      assertEquals(passo2.refreshToken, "ref-1");
      assertEquals(passo2.pastaRaizNome, NOME_PASTA_RAIZ_DATALAKE_DRIVE);
    }

    // Isolamento estrito de credenciais para --pasta aresta-backups (PMA-0058):
    // 1. Não faz fallback para GOOGLE_DRIVE_* quando apenas credenciais do Data Lake existem
    await assertRejects(
      () =>
        executarCliConfigurarOAuthDrive({
          args: ["--pasta", NOME_PASTA_RAIZ_BACKUPS_DRIVE],
          obterEnv: (k) =>
            ({
              GOOGLE_DRIVE_CLIENT_ID: "cid-datalake",
              GOOGLE_DRIVE_CLIENT_SECRET: "csec-datalake",
            })[k],
        }),
      Error,
      "GOOGLE_DRIVE_BACKUP_CLIENT_ID",
    );

    // 2. Bloqueia Fail-Fast tentativa explícita de misturar GOOGLE_DRIVE com aresta-backups
    let bloqueouMistura = false;
    try {
      resolverOpcoesSetupOAuthDrive([
        "--pasta",
        NOME_PASTA_RAIZ_BACKUPS_DRIVE,
        "--prefixo-env",
        "GOOGLE_DRIVE",
      ]);
    } catch (e) {
      bloqueouMistura = String(e).includes("GOOGLE_DRIVE_BACKUP");
    }
    assert(bloqueouMistura);

    // 3. Rejeita prefixo desconhecido ou flags sem valor
    for (
      const argsInvalidos of [
        ["--prefixo-env", "OUTRO"],
        ["--pasta"],
        ["--prefixo-env"],
      ]
    ) {
      let falhouFlag = false;
      try {
        resolverOpcoesSetupOAuthDrive(argsInvalidos);
      } catch {
        falhouFlag = true;
      }
      assert(falhouFlag);
    }

    // 4. Fluxo completo de backups usando GOOGLE_DRIVE_BACKUP_* cria pasta raiz aresta-backups
    const passoBackups = await executarCliConfigurarOAuthDrive({
      args: [
        "--pasta",
        NOME_PASTA_RAIZ_BACKUPS_DRIVE,
        "--prefixo-env",
        "GOOGLE_DRIVE_BACKUP",
      ],
      obterEnv: (k) =>
        ({
          GOOGLE_DRIVE_BACKUP_CLIENT_ID: "cid-backup",
          GOOGLE_DRIVE_BACKUP_CLIENT_SECRET: "csec-backup",
          GOOGLE_DRIVE_BACKUP_AUTH_CODE: "codigo-backup",
        })[k],
      urlTokenOAuth: `${base}/token`,
      criarClienteDrive: () => new ClienteGoogleDriveFake(),
    });
    assertEquals(passoBackups.modo, "concluido");
    if (passoBackups.modo === "concluido") {
      assertEquals(passoBackups.pastaRaizNome, NOME_PASTA_RAIZ_BACKUPS_DRIVE);
      assertEquals(passoBackups.prefixoEnv, "GOOGLE_DRIVE_BACKUP");
    }
  } finally {
    servidor.closeAllConnections?.();
    servidor.close();
  }
});
