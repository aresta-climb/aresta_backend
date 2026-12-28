// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertRejects } from "@std/assert";
import { calcularSha256Hex } from "../../supabase/functions/atualizar-dados-dinamicos/publicador_r2_sigv4.ts";
import { ClienteGoogleDriveFake } from "../compartilhado/cliente_google_drive_fake.ts";
import { ClienteR2S3Fake } from "../compartilhado/cliente_r2_s3_fake.ts";
import { ClienteStorageSupabaseFake } from "./cliente_storage_supabase_fake.ts";
import type { ExecutorComandoSubprocesso } from "./criptografador_age.ts";
import {
  calcularNomeArquivoDrivePorChave,
  criarManifestoVazio,
} from "./manifesto_backup.ts";
import {
  executarCliRestaurarObjetos,
  inferirContentTypePorChave,
  interpretarArgsRestauracao,
  restaurarObjetosDoBackup,
} from "./restaurar_objetos_backup.ts";

const ENCODER = new TextEncoder();

function criarExecutorAgeFake(
  mapaDecifrado?: Map<string, Uint8Array>,
): ExecutorComandoSubprocesso {
  return (cmd, args, entrada) => {
    assertEquals(cmd, "age");
    assertEquals(args[0], "--decrypt");
    assertEquals(args[1], "-i");
    const bytes = entrada ?? new Uint8Array(0);
    // Remove prefixo "AGE!" usado na fixture
    const chave = new TextDecoder().decode(bytes);
    if (mapaDecifrado?.has(chave)) {
      return Promise.resolve({
        sucesso: true,
        codigo: 0,
        stdout: mapaDecifrado.get(chave)!,
        stderr: new Uint8Array(0),
      });
    }
    return Promise.resolve({
      sucesso: true,
      codigo: 0,
      stdout: bytes.slice(4),
      stderr: new Uint8Array(0),
    });
  };
}

Deno.test("restaurar_objetos_backup: infere Content-Type e valida argumentos Fail-Fast", () => {
  assertEquals(inferirContentTypePorChave("u1/avatar.webp"), "image/webp");
  assertEquals(inferirContentTypePorChave("2026/a.png"), "image/png");
  assertEquals(inferirContentTypePorChave("2026/a.jpg"), "image/jpeg");
  assertEquals(inferirContentTypePorChave("2026/a.JPEG"), "image/jpeg");
  assertEquals(inferirContentTypePorChave("laudos/1/v1.epub"), "application/epub+zip");
  assertEquals(inferirContentTypePorChave("laudos/1/v1.pdf"), "application/pdf");
  assertEquals(inferirContentTypePorChave("outro.bin"), "application/octet-stream");

  const ok = interpretarArgsRestauracao([
    "--alvo",
    "r2_fixalog_laudos",
    "--chave",
    "laudos/s1/",
    "--incluir-quarentena",
    "--chave-privada",
    "/tmp/chave.txt",
    "--dry-run",
  ]);
  assertEquals(ok, {
    alvo: "r2_fixalog_laudos",
    chave: "laudos/s1/",
    todos: false,
    incluirQuarentena: true,
    caminhoChavePrivada: "/tmp/chave.txt",
    dryRun: true,
  });

  const okTodos = interpretarArgsRestauracao([
    "--alvo=r2_aresta_perfil",
    "--chave=u1/",
    "--chave-privada=/tmp/k.txt",
  ]);
  assertEquals(okTodos.chave, "u1/");
  assertEquals(okTodos.alvo, "r2_aresta_perfil");

  // Rejeições Fail-Fast
  for (const argsInvalidos of [
    [],
    ["--alvo", "invalido", "--todos", "--chave-privada", "/k"],
    ["--alvo", "r2_aresta_perfil", "--chave-privada", "/k"],
    ["--alvo", "r2_aresta_perfil", "--todos", "--chave", "a", "--chave-privada", "/k"],
    ["--alvo", "r2_aresta_perfil", "--todos"],
    ["--alvo", "r2_aresta_perfil", "--todos", "--chave-privada", "/k", "--desconhecida"],
  ]) {
    let falhou = false;
    try {
      interpretarArgsRestauracao(argsInvalidos);
    } catch {
      falhou = true;
    }
    assert(falhou, `Deveria rejeitar: ${argsInvalidos.join(" ")}`);
  }
});

Deno.test("restaurar_objetos_backup: restaura ativos e quarentena em R2 e Supabase Storage, valida sha256_age e sha256_origem e suporta dry-run", async () => {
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

  const origAtivo = ENCODER.encode("epub-ativo-v1");
  const ageAtivo = ENCODER.encode("AGE!epub-ativo-v1");
  const shaOrigAtivo = await calcularSha256Hex(origAtivo);
  const shaAgeAtivo = await calcularSha256Hex(ageAtivo);
  const nomeAtivo = await calcularNomeArquivoDrivePorChave("laudos/s1/v1.epub");
  const metaAtivo = await drive.enviarArquivoResumable({
    pastaPaiId: pastaAtivos,
    nomeArquivo: nomeAtivo,
    contentType: "application/octet-stream",
    bytes: ageAtivo,
    sha256Esperado: shaAgeAtivo,
  });

  const origQuar = ENCODER.encode("epub-quarentena-v1");
  const ageQuar = ENCODER.encode("AGE!epub-quarentena-v1");
  const shaOrigQuar = await calcularSha256Hex(origQuar);
  const shaAgeQuar = await calcularSha256Hex(ageQuar);
  const nomeQuar = await calcularNomeArquivoDrivePorChave("laudos/s2/v1.epub");
  const metaQuar = await drive.enviarArquivoResumable({
    pastaPaiId: pastaQuar,
    nomeArquivo: nomeQuar,
    contentType: "application/octet-stream",
    bytes: ageQuar,
    sha256Esperado: shaAgeQuar,
  });

  const manifesto = criarManifestoVazio("r2_fixalog_laudos", "2026-12-28T05:00:00Z");
  manifesto.ativos["laudos/s1/v1.epub"] = {
    drive_file_id: metaAtivo.id,
    nome_arquivo_drive: nomeAtivo,
    etag_origem: '"e1"',
    tamanho_origem_bytes: origAtivo.byteLength,
    sha256_origem: shaOrigAtivo,
    sha256_age: shaAgeAtivo,
    enviado_em: "2026-12-28T05:00:00Z",
  };
  manifesto.quarentena.push({
    chave_origem: "laudos/s2/v1.epub",
    drive_file_id: metaQuar.id,
    nome_arquivo_drive: nomeQuar,
    sha256_origem: shaOrigQuar,
    sha256_age: shaAgeQuar,
    quarentena_em: "2026-12-27",
    motivo: "removido_na_origem",
  });
  const bytesMan = ENCODER.encode(JSON.stringify(manifesto));
  await drive.enviarArquivoResumable({
    pastaPaiId: pastaAlvo,
    nomeArquivo: "manifesto.json",
    contentType: "application/json",
    bytes: bytesMan,
    sha256Esperado: await calcularSha256Hex(bytesMan),
  });

  const r2 = new ClienteR2S3Fake();
  const enviadosR2: string[] = [];

  // 1) Dry-run lista selecionados sem enviar ao R2
  const resDry = await restaurarObjetosDoBackup({
    alvo: "r2_fixalog_laudos",
    todos: true,
    incluirQuarentena: true,
    caminhoChavePrivada: "/tmp/chave.txt",
    dryRun: true,
    pastaRaizDriveId: raiz.id,
    clienteDrive: drive,
    enviarDestino: async (chave, bytes, contentType) => {
      enviadosR2.push(chave);
      await r2.publicarObjeto({
        bucket: "fixalog-laudos",
        chave,
        corpo: bytes,
        contentType,
      });
    },
    executarComando: criarExecutorAgeFake(),
  });
  assertEquals(resDry.totalSelecionados, 2);
  assertEquals(resDry.restaurados, 0);
  assertEquals(enviadosR2.length, 0);

  // 2) Restauração real de ativos + quarentena via prefixo "laudos/"
  const resReal = await restaurarObjetosDoBackup({
    alvo: "r2_fixalog_laudos",
    chave: "laudos/",
    todos: false,
    incluirQuarentena: true,
    caminhoChavePrivada: "/tmp/chave.txt",
    dryRun: false,
    pastaRaizDriveId: raiz.id,
    clienteDrive: drive,
    enviarDestino: async (chave, bytes, contentType) => {
      await r2.publicarObjeto({
        bucket: "fixalog-laudos",
        chave,
        corpo: bytes,
        contentType,
      });
    },
    executarComando: criarExecutorAgeFake(),
  });
  assertEquals(resReal.restaurados, 2);
  assertEquals(await r2.baixarObjeto("fixalog-laudos", "laudos/s1/v1.epub"), origAtivo);
  assertEquals(await r2.baixarObjeto("fixalog-laudos", "laudos/s2/v1.epub"), origQuar);

  // 3) Sem correspondência falha Fail-Fast
  await assertRejects(
    () =>
      restaurarObjetosDoBackup({
        alvo: "r2_fixalog_laudos",
        chave: "laudos/inexistente",
        todos: false,
        incluirQuarentena: false,
        caminhoChavePrivada: "/tmp/chave.txt",
        dryRun: false,
        pastaRaizDriveId: raiz.id,
        clienteDrive: drive,
        enviarDestino: () => Promise.resolve(),
        executarComando: criarExecutorAgeFake(),
      }),
    Error,
    "Nenhum objeto",
  );

  // 4) Divergência de sha256_origem pós-descriptografia aborta Fail-Fast
  await assertRejects(
    () =>
      restaurarObjetosDoBackup({
        alvo: "r2_fixalog_laudos",
        chave: "laudos/s1/v1.epub",
        todos: false,
        incluirQuarentena: false,
        caminhoChavePrivada: "/tmp/chave.txt",
        dryRun: false,
        pastaRaizDriveId: raiz.id,
        clienteDrive: drive,
        enviarDestino: () => Promise.resolve(),
        executarComando: criarExecutorAgeFake(
          new Map([["AGE!epub-ativo-v1", ENCODER.encode("corrompido")]]),
        ),
      }),
    Error,
    "sha256_origem",
  );

  // 5) Divergência de sha256_age pré-descriptografia aborta Fail-Fast
  manifesto.ativos["laudos/s1/v1.epub"].sha256_age = "0".repeat(64);
  const bytesManCor = ENCODER.encode(JSON.stringify(manifesto));
  await drive.enviarArquivoResumable({
    pastaPaiId: pastaAlvo,
    nomeArquivo: "manifesto.json",
    contentType: "application/json",
    bytes: bytesManCor,
    sha256Esperado: await calcularSha256Hex(bytesManCor),
  });
  await assertRejects(
    () =>
      restaurarObjetosDoBackup({
        alvo: "r2_fixalog_laudos",
        chave: "laudos/s1/v1.epub",
        todos: false,
        incluirQuarentena: false,
        caminhoChavePrivada: "/tmp/chave.txt",
        dryRun: false,
        pastaRaizDriveId: raiz.id,
        clienteDrive: drive,
        enviarDestino: () => Promise.resolve(),
        executarComando: criarExecutorAgeFake(),
      }),
    Error,
    "sha256_age",
  );

  // 6) Manifesto ausente falha Fail-Fast
  await assertRejects(
    () =>
      restaurarObjetosDoBackup({
        alvo: "supabase_storage_feedback",
        todos: true,
        incluirQuarentena: false,
        caminhoChavePrivada: "/tmp/chave.txt",
        dryRun: false,
        pastaRaizDriveId: raiz.id,
        clienteDrive: drive,
        enviarDestino: () => Promise.resolve(),
        executarComando: criarExecutorAgeFake(),
      }),
    Error,
    "manifesto.json",
  );

  // 7) CLI para supabase_storage_feedback e r2_aresta_perfil + erro de args + subprocesso real
  const storage = new ClienteStorageSupabaseFake();
  const pastaFb = await drive.garantirPasta(raiz.id, [
    "objetos",
    "supabase_storage_feedback",
  ]);
  const pastaFbAtivos = await drive.garantirPasta(pastaFb, ["ativos"]);
  const origFb = ENCODER.encode("png-fb");
  const ageFb = ENCODER.encode("AGE!png-fb");
  const metaFb = await drive.enviarArquivoResumable({
    pastaPaiId: pastaFbAtivos,
    nomeArquivo: await calcularNomeArquivoDrivePorChave("2026/fb.png"),
    contentType: "application/octet-stream",
    bytes: ageFb,
    sha256Esperado: await calcularSha256Hex(ageFb),
  });
  const manFb = criarManifestoVazio("supabase_storage_feedback", "2026-12-28T05:00:00Z");
  manFb.ativos["2026/fb.png"] = {
    drive_file_id: metaFb.id,
    nome_arquivo_drive: metaFb.name,
    etag_origem: '"ef"',
    tamanho_origem_bytes: origFb.byteLength,
    sha256_origem: await calcularSha256Hex(origFb),
    sha256_age: await calcularSha256Hex(ageFb),
    enviado_em: "2026-12-28T05:00:00Z",
  };
  const bytesManFb = ENCODER.encode(JSON.stringify(manFb));
  await drive.enviarArquivoResumable({
    pastaPaiId: pastaFb,
    nomeArquivo: "manifesto.json",
    contentType: "application/json",
    bytes: bytesManFb,
    sha256Esperado: await calcularSha256Hex(bytesManFb),
  });

  const logs: string[] = [];
  const rcFb = await executarCliRestaurarObjetos(
    [
      "--alvo",
      "supabase_storage_feedback",
      "--todos",
      "--chave-privada",
      "/tmp/k.txt",
    ],
    {
      GOOGLE_DRIVE_BACKUP_CLIENT_ID: "cid",
      GOOGLE_DRIVE_BACKUP_CLIENT_SECRET: "csec",
      GOOGLE_DRIVE_BACKUP_REFRESH_TOKEN: "rtok",
      GOOGLE_DRIVE_BACKUP_PASTA_RAIZ_ID: raiz.id,
      SUPABASE_URL: "https://proj.supabase.co",
      SUPABASE_ACCESS_TOKEN: "sbp_tok",
      SUPABASE_PROJECT_ID: "proj",
    },
    {
      clienteDrive: drive,
      clienteStorage: storage,
      executarComando: criarExecutorAgeFake(),
      imprimir: (m) => logs.push(m),
    },
  );
  assertEquals(rcFb, 0);
  assertEquals(await storage.baixarObjeto("feedback_anexos", "2026/fb.png"), origFb);

  // CLI para alvo R2 (r2_aresta_perfil + r2_fixalog_laudos) e caminho de construtores reais
  const pastaPerfil = await drive.garantirPasta(raiz.id, [
    "objetos",
    "r2_aresta_perfil",
  ]);
  const pastaPerfilAtivos = await drive.garantirPasta(pastaPerfil, ["ativos"]);
  const origAvatar = ENCODER.encode("webp-avatar");
  const ageAvatar = ENCODER.encode("AGE!webp-avatar");
  const metaAvatar = await drive.enviarArquivoResumable({
    pastaPaiId: pastaPerfilAtivos,
    nomeArquivo: await calcularNomeArquivoDrivePorChave("u1/avatar.webp"),
    contentType: "application/octet-stream",
    bytes: ageAvatar,
    sha256Esperado: await calcularSha256Hex(ageAvatar),
  });
  const manPerfil = criarManifestoVazio("r2_aresta_perfil", "2026-12-28T05:00:00Z");
  manPerfil.ativos["u1/avatar.webp"] = {
    drive_file_id: metaAvatar.id,
    nome_arquivo_drive: metaAvatar.name,
    etag_origem: '"ep"',
    tamanho_origem_bytes: origAvatar.byteLength,
    sha256_origem: await calcularSha256Hex(origAvatar),
    sha256_age: await calcularSha256Hex(ageAvatar),
    enviado_em: "2026-12-28T05:00:00Z",
  };
  const bytesManPerfil = ENCODER.encode(JSON.stringify(manPerfil));
  await drive.enviarArquivoResumable({
    pastaPaiId: pastaPerfil,
    nomeArquivo: "manifesto.json",
    contentType: "application/json",
    bytes: bytesManPerfil,
    sha256Esperado: await calcularSha256Hex(bytesManPerfil),
  });

  const rcR2 = await executarCliRestaurarObjetos(
    [
      "--alvo",
      "r2_aresta_perfil",
      "--todos",
      "--chave-privada",
      "/tmp/k.txt",
    ],
    {
      GOOGLE_DRIVE_BACKUP_PASTA_RAIZ_ID: raiz.id,
    },
    {
      clienteDrive: drive,
      clienteR2: r2,
      executarComando: criarExecutorAgeFake(),
      imprimir: (m) => logs.push(m),
    },
  );
  assertEquals(rcR2, 0);
  assertEquals(await r2.baixarObjeto("aresta-perfil", "u1/avatar.webp"), origAvatar);

  // Exercita construtores reais da CLI (Drive + R2 + Management API Storage) via fetchFn local
  const fetchCliSim: typeof fetch = (input) => {
    const url = typeof input === "string"
      ? input
      : input instanceof URL
      ? input.toString()
      : input.url;
    if (url.includes("api.supabase.com/v1/projects/")) {
      return Promise.resolve(
        new Response(
          JSON.stringify([
            { name: "default", type: "secret", api_key: "sb_secret_rest_ok" },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }
    return Promise.resolve(new Response("erro", { status: 503 }));
  };
  assertEquals(
    await executarCliRestaurarObjetos(
      ["--alvo", "r2_fixalog_laudos", "--todos", "--chave-privada", "/tmp/k.txt", "--dry-run"],
      {
        GOOGLE_DRIVE_BACKUP_CLIENT_ID: "cid",
        GOOGLE_DRIVE_BACKUP_CLIENT_SECRET: "csec",
        GOOGLE_DRIVE_BACKUP_REFRESH_TOKEN: "rtok",
        GOOGLE_DRIVE_BACKUP_PASTA_RAIZ_ID: raiz.id,
        R2_RESTAURACAO_ACCOUNT_ID: "acc",
        R2_RESTAURACAO_ACCESS_KEY_ID: "ak",
        R2_RESTAURACAO_SECRET_ACCESS_KEY: "sk",
      },
      { fetchFn: fetchCliSim, imprimir: (m) => logs.push(m) },
    ),
    1,
  );
  assertEquals(
    await executarCliRestaurarObjetos(
      ["--alvo", "supabase_storage_feedback", "--todos", "--chave-privada", "/tmp/k.txt", "--dry-run"],
      {
        GOOGLE_DRIVE_BACKUP_CLIENT_ID: "cid",
        GOOGLE_DRIVE_BACKUP_CLIENT_SECRET: "csec",
        GOOGLE_DRIVE_BACKUP_REFRESH_TOKEN: "rtok",
        GOOGLE_DRIVE_BACKUP_PASTA_RAIZ_ID: raiz.id,
        SUPABASE_URL: "https://proj.supabase.co",
        SUPABASE_ACCESS_TOKEN: "sbp_tok",
        SUPABASE_PROJECT_ID: "proj",
      },
      { fetchFn: fetchCliSim, imprimir: (m) => logs.push(m) },
    ),
    1,
  );
  assertEquals(
    await executarCliRestaurarObjetos(
      ["--alvo", "r2_aresta_perfil", "--todos", "--chave-privada", "/tmp/k.txt"],
      {},
      { imprimir: (m) => logs.push(m) },
    ),
    1,
  );

  const rcErro = await executarCliRestaurarObjetos([], {}, {
    imprimir: (m) => logs.push(m),
  });
  assertEquals(rcErro, 1);

  // Exercita if (import.meta.main) via subprocesso real Deno preservando DENO_COVERAGE_DIR
  const envSub: Record<string, string> = {};
  const dirCov = Deno.env.get("DENO_COVERAGE_DIR");
  if (dirCov) envSub.DENO_COVERAGE_DIR = dirCov;
  const proc = await new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      "--config",
      "supabase/functions/deno.json",
      "scripts/backups/restaurar_objetos_backup.ts",
    ],
    env: envSub,
    clearEnv: true,
    stdout: "piped",
    stderr: "piped",
  }).output();
  assertEquals(proc.code, 1);
});
