// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertRejects } from "@std/assert";
import { calcularSha256Hex } from "../../supabase/functions/atualizar-dados-dinamicos/publicador_r2_sigv4.ts";
import { ClienteGoogleDriveFake } from "../compartilhado/cliente_google_drive_fake.ts";
import {
  analisarManifestoBackup,
  calcularNomeArquivoDrivePorChave,
  criarManifestoVazio,
} from "./manifesto_backup.ts";
import {
  executarCliPurgarEmergencia,
  interpretarArgsPurgaEmergencia,
  purgarObjetoEmergencialDrive,
} from "./purgar_emergencia_drive.ts";

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();

Deno.test("purgar_emergencia_drive: valida flags obrigatórias Fail-Fast", () => {
  const ok = interpretarArgsPurgaEmergencia([
    "--alvo",
    "r2_fixalog_laudos",
    "--chave",
    "laudos/urgente/v1.epub",
    "--confirmar-purga-permanente",
  ]);
  assertEquals(ok, {
    alvo: "r2_fixalog_laudos",
    chave: "laudos/urgente/v1.epub",
    confirmarPurgaPermanente: true,
    dryRun: false,
  });

  const okDry = interpretarArgsPurgaEmergencia([
    "--alvo=r2_aresta_perfil",
    "--chave=u1/avatar.webp",
    "--dry-run",
  ]);
  assertEquals(okDry.dryRun, true);
  assertEquals(okDry.confirmarPurgaPermanente, false);

  for (const invalidos of [
    [],
    ["--alvo", "invalido", "--chave", "a", "--confirmar-purga-permanente"],
    ["--alvo", "r2_fixalog_laudos", "--confirmar-purga-permanente"],
    ["--alvo", "r2_fixalog_laudos", "--chave", "a"], // sem --confirmar-purga-permanente nem --dry-run!
    ["--alvo", "r2_fixalog_laudos", "--chave", "a", "--dry-run", "--extra"],
  ]) {
    let falhou = false;
    try {
      interpretarArgsPurgaEmergencia(invalidos);
    } catch {
      falhou = true;
    }
    assert(falhou, `Deveria rejeitar: ${invalidos.join(" ")}`);
  }
});

Deno.test("purgar_emergencia_drive: remove definitivamente ativos e quarentena (idempotente com 404), atualiza manifesto e não vaza PII", async () => {
  const drive = new ClienteGoogleDriveFake();
  const raiz = await drive.criarPastaRaiz("aresta-backups");
  const pastaAlvo = await drive.garantirPasta(raiz.id, [
    "objetos",
    "r2_fixalog_laudos",
  ]);
  const pastaAtivos = await drive.garantirPasta(pastaAlvo, ["ativos"]);
  const pastaQuar = await drive.garantirPasta(pastaAlvo, [
    "_quarentena",
    "2026-12-27",
  ]);

  const chaveSensivel = "laudos/caso-judicial-secreto/v1.epub";
  const nomeDrive = await calcularNomeArquivoDrivePorChave(chaveSensivel);

  const bytesAtivo = ENCODER.encode("AGE!ativo");
  const metaAtivo = await drive.enviarArquivoResumable({
    pastaPaiId: pastaAtivos,
    nomeArquivo: nomeDrive,
    contentType: "application/octet-stream",
    bytes: bytesAtivo,
    sha256Esperado: await calcularSha256Hex(bytesAtivo),
  });
  const bytesQuar = ENCODER.encode("AGE!quarentena-antiga");
  const metaQuar = await drive.enviarArquivoResumable({
    pastaPaiId: pastaQuar,
    nomeArquivo: nomeDrive,
    contentType: "application/octet-stream",
    bytes: bytesQuar,
    sha256Esperado: await calcularSha256Hex(bytesQuar),
  });
  const bytesOutro = ENCODER.encode("AGE!outro-laudo");
  const metaOutro = await drive.enviarArquivoResumable({
    pastaPaiId: pastaAtivos,
    nomeArquivo: await calcularNomeArquivoDrivePorChave("laudos/outro/v1.epub"),
    contentType: "application/octet-stream",
    bytes: bytesOutro,
    sha256Esperado: await calcularSha256Hex(bytesOutro),
  });

  const manifesto = criarManifestoVazio("r2_fixalog_laudos", "2026-12-28T05:00:00Z");
  manifesto.ativos[chaveSensivel] = {
    drive_file_id: metaAtivo.id,
    nome_arquivo_drive: nomeDrive,
    etag_origem: '"e1"',
    tamanho_origem_bytes: 10,
    sha256_origem: "1".repeat(64),
    sha256_age: await calcularSha256Hex(bytesAtivo),
    enviado_em: "2026-12-28T05:00:00Z",
  };
  manifesto.ativos["laudos/outro/v1.epub"] = {
    drive_file_id: metaOutro.id,
    nome_arquivo_drive: metaOutro.name,
    etag_origem: '"e2"',
    tamanho_origem_bytes: 10,
    sha256_origem: "2".repeat(64),
    sha256_age: await calcularSha256Hex(bytesOutro),
    enviado_em: "2026-12-28T05:00:00Z",
  };
  manifesto.quarentena.push(
    {
      chave_origem: chaveSensivel,
      drive_file_id: metaQuar.id,
      nome_arquivo_drive: nomeDrive,
      sha256_origem: "3".repeat(64),
      sha256_age: await calcularSha256Hex(bytesQuar),
      quarentena_em: "2026-12-27",
      motivo: "substituido_na_origem",
    },
    {
      // Simula segunda cópia histórica já removida numa tentativa anterior interrompida (retomada idempotente)
      chave_origem: chaveSensivel,
      drive_file_id: "id-ja-removido-em-tentativa-anterior",
      nome_arquivo_drive: nomeDrive,
      sha256_origem: "4".repeat(64),
      sha256_age: "5".repeat(64),
      quarentena_em: "2026-12-26",
      motivo: "substituido_na_origem",
    },
  );
  const bytesMan = ENCODER.encode(JSON.stringify(manifesto));
  await drive.enviarArquivoResumable({
    pastaPaiId: pastaAlvo,
    nomeArquivo: "manifesto.json",
    contentType: "application/json",
    bytes: bytesMan,
    sha256Esperado: await calcularSha256Hex(bytesMan),
  });

  // 1) Dry-run reporta 3 entradas sem excluir nada
  const resDry = await purgarObjetoEmergencialDrive({
    alvo: "r2_fixalog_laudos",
    chave: chaveSensivel,
    confirmarPurgaPermanente: false,
    dryRun: true,
    pastaRaizDriveId: raiz.id,
    clienteDrive: drive,
  });
  assertEquals(resDry.totalEntradasManifestoRemovidas, 3);
  assertEquals(resDry.arquivosRemovidos, 0);
  assertEquals((await drive.listarArquivosEmPasta(pastaAtivos)).length, 2);

  // 2) Purga real via CLI remove ambos arquivos existentes, trata 3º idempotente (404), preserva outro laudo e não imprime chave bruta
  const logs: string[] = [];
  const rcOk = await executarCliPurgarEmergencia(
    [
      "--alvo",
      "r2_fixalog_laudos",
      "--chave",
      chaveSensivel,
      "--confirmar-purga-permanente",
    ],
    {
      GOOGLE_DRIVE_BACKUP_CLIENT_ID: "cid",
      GOOGLE_DRIVE_BACKUP_CLIENT_SECRET: "csec",
      GOOGLE_DRIVE_BACKUP_REFRESH_TOKEN: "rtok",
      GOOGLE_DRIVE_BACKUP_PASTA_RAIZ_ID: raiz.id,
    },
    {
      clienteDrive: drive,
      imprimir: (m) => logs.push(m),
    },
  );
  assertEquals(rcOk, 0);
  const saidaAuditoria = logs.join("\n");
  assert(!saidaAuditoria.includes("caso-judicial-secreto"));
  assert(saidaAuditoria.includes('"arquivosRemovidos":2'));
  assert(saidaAuditoria.includes('"jaAusentesNoDrive":1'));

  const metaManDepois = await drive.buscarArquivoPorNome(
    pastaAlvo,
    "manifesto.json",
  );
  const manDepois = analisarManifestoBackup(
    DECODER.decode(await drive.baixarArquivo(metaManDepois!.id)),
    "r2_fixalog_laudos",
  );
  assertEquals(Object.keys(manDepois.ativos), ["laudos/outro/v1.epub"]);
  assertEquals(manDepois.quarentena.length, 0);

  // 3) Chave inexistente ou manifesto ausente falham Fail-Fast
  await assertRejects(
    () =>
      purgarObjetoEmergencialDrive({
        alvo: "r2_fixalog_laudos",
        chave: chaveSensivel,
        confirmarPurgaPermanente: true,
        dryRun: false,
        pastaRaizDriveId: raiz.id,
        clienteDrive: drive,
      }),
    Error,
    "Nenhuma entrada",
  );

  await assertRejects(
    () =>
      purgarObjetoEmergencialDrive({
        alvo: "r2_aresta_perfil",
        chave: "u1/a.webp",
        confirmarPurgaPermanente: true,
        dryRun: false,
        pastaRaizDriveId: raiz.id,
        clienteDrive: drive,
      }),
    Error,
    "manifesto.json",
  );

  // 4) CLI sem env, construtor real via fetchFn, erro de args e subprocesso real cobrindo if (import.meta.main)
  assertEquals(
    await executarCliPurgarEmergencia(
      ["--alvo", "r2_fixalog_laudos", "--chave", "k", "--dry-run"],
      {},
      { imprimir: (m) => logs.push(m) },
    ),
    1,
  );
  assertEquals(
    await executarCliPurgarEmergencia(
      ["--alvo", "r2_fixalog_laudos", "--chave", "k", "--dry-run"],
      {
        GOOGLE_DRIVE_BACKUP_CLIENT_ID: "cid",
        GOOGLE_DRIVE_BACKUP_CLIENT_SECRET: "csec",
        GOOGLE_DRIVE_BACKUP_REFRESH_TOKEN: "rtok",
        GOOGLE_DRIVE_BACKUP_PASTA_RAIZ_ID: raiz.id,
      },
      {
        fetchFn: () => Promise.resolve(new Response("erro", { status: 503 })),
        imprimir: (m) => logs.push(m),
      },
    ),
    1,
  );
  const rcErro = await executarCliPurgarEmergencia([], {}, {
    imprimir: (m) => logs.push(m),
  });
  assertEquals(rcErro, 1);

  const envSub: Record<string, string> = {};
  const dirCov = Deno.env.get("DENO_COVERAGE_DIR");
  if (dirCov) envSub.DENO_COVERAGE_DIR = dirCov;
  const proc = await new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      "--config",
      "supabase/functions/deno.json",
      "scripts/backups/purgar_emergencia_drive.ts",
    ],
    env: envSub,
    clearEnv: true,
    stdout: "piped",
    stderr: "piped",
  }).output();
  assertEquals(proc.code, 1);
});
