// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertRejects } from "@std/assert";
import { calcularSha256Hex } from "../../supabase/functions/atualizar-dados-dinamicos/publicador_r2_sigv4.ts";
import { RelatorSentryFake } from "../../supabase/functions/compartilhado/relator_sentry_fake.ts";
import { ClienteGoogleDriveFake } from "../compartilhado/cliente_google_drive_fake.ts";
import { ClienteR2S3Fake } from "../compartilhado/cliente_r2_s3_fake.ts";
import { ClienteD1ExportFake } from "./cliente_d1_export_fake.ts";
import { ClienteSentryCronsFake } from "./cliente_sentry_crons_fake.ts";
import { ClienteStorageSupabaseFake } from "./cliente_storage_supabase_fake.ts";
import type { ExecutorComandoSubprocesso } from "./criptografador_age.ts";
import {
  analisarManifestoBackup,
  calcularNomeArquivoDrivePorChave,
} from "./manifesto_backup.ts";
import {
  BUCKET_R2_FIXALOG_LAUDOS,
  BUCKET_R2_PERFIL,
  BUCKET_STORAGE_FEEDBACK,
  executarCliOrquestradorBackups,
  executarDumpPostgres,
  filtrarListaRestauracaoPostgres,
  MONITOR_SLUG_SENTRY_CRON_BACKUP,
  NOME_ARQUIVO_MANIFESTO,
  orquestrarBackupsDiariosDrive,
  PREFIXO_SNAPSHOT_D1,
  PREFIXO_SNAPSHOT_POSTGRES,
  sanitizarCredenciaisPostgres,
  SERVICO_SENTRY_BACKUP_DRIVE,
  SUFIXO_SNAPSHOT_D1,
  SUFIXO_SNAPSHOT_POSTGRES,
} from "./orquestrador_backups_drive.ts";

const CHAVE_PQ_1 =
  "age1pq1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq2x4z";
const DSN_FAKE = "https://chave@o123.ingest.sentry.io/456";
const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();

const LISTAGEM_PG_VALIDA = [
  "; Archive created at 2026-12-28",
  "100; 0 1 TABLE DATA auth schema_migrations supabase_auth_admin",
  "101; 0 2 TABLE DATA auth users supabase_auth_admin",
  "102; 0 3 TABLE DATA public perfis postgres",
  "103; 0 4 TABLE DATA public cadenas postgres",
  "104; 0 5 TABLE DATA storage migrations supabase_storage_admin",
  "105; 0 6 TABLE DATA storage buckets supabase_storage_admin",
  "105b; 0 6 TABLE DATA storage buckets_vectors supabase_storage_admin",
  "106; 0 7 TABLE DATA supabase_migrations schema_migrations postgres",
  "107; 0 8 SEQUENCE SET supabase_migrations schema_migrations_seq postgres",
  "108; 0 9 SEQUENCE SET public interacoes_comunidade_id_seq postgres",
].join("\n");

function criarExecutorSimuladoSucesso(opcoes: {
  listagemPg?: string;
  falharPgDump?: string;
  falharPgRestore?: string;
} = {}): ExecutorComandoSubprocesso {
  return async (cmd, args, entrada) => {
    if (cmd === "pg_dump") {
      if (opcoes.falharPgDump) {
        return {
          sucesso: false,
          codigo: 1,
          stdout: new Uint8Array(0),
          stderr: ENCODER.encode(opcoes.falharPgDump),
        };
      }
      const argArquivo = args.find((a) => a.startsWith("--file="));
      if (argArquivo) {
        await Deno.writeFile(
          argArquivo.slice("--file=".length),
          ENCODER.encode("PGDMP-SYNTHETIC-CUSTOM"),
        );
      }
      return {
        sucesso: true,
        codigo: 0,
        stdout: new Uint8Array(0),
        stderr: new Uint8Array(0),
      };
    }
    if (cmd === "pg_restore") {
      if (opcoes.falharPgRestore) {
        return {
          sucesso: false,
          codigo: 1,
          stdout: new Uint8Array(0),
          stderr: ENCODER.encode(opcoes.falharPgRestore),
        };
      }
      return {
        sucesso: true,
        codigo: 0,
        stdout: ENCODER.encode(opcoes.listagemPg ?? LISTAGEM_PG_VALIDA),
        stderr: new Uint8Array(0),
      };
    }
    if (cmd === "sqlite3") {
      return {
        sucesso: true,
        codigo: 0,
        stdout: ENCODER.encode(
          "chaves_usuario_fixalog\ndeltas_catalogo\nlaudos_fixalog\nversoes_laudo_fixalog\n",
        ),
        stderr: new Uint8Array(0),
      };
    }
    if (cmd === "zstd") {
      const payload = entrada ?? new Uint8Array(0);
      const out = new Uint8Array(4 + payload.length);
      out.set(ENCODER.encode("ZST!"), 0);
      out.set(payload, 4);
      return { sucesso: true, codigo: 0, stdout: out, stderr: new Uint8Array(0) };
    }
    if (cmd === "age") {
      const payload = entrada ?? new Uint8Array(0);
      const out = new Uint8Array(4 + payload.length);
      out.set(ENCODER.encode("AGE!"), 0);
      out.set(payload, 4);
      return { sucesso: true, codigo: 0, stdout: out, stderr: new Uint8Array(0) };
    }
    throw new Error(`Comando inesperado no executor simulado: ${cmd}`);
  };
}

Deno.test("orquestrador_backups_drive: sanitiza URIs Postgres e filtra tabelas internas de migração em pg_restore --list", async () => {
  const dbUrl = "postgresql://postgres.abc:SEGREDO_FORTE@aws-1-sa-east-1.pooler.supabase.com:5432/postgres";
  const sanitizada = sanitizarCredenciaisPostgres(
    `pg_dump: error: connection to ${dbUrl} failed (also postgres://user:pass@host/db)`,
    dbUrl,
  );
  assert(!sanitizada.includes("SEGREDO_FORTE"));
  assert(!sanitizada.includes("user:pass"));
  assert(sanitizada.includes("[URL-POSTGRES-REDIGIDA]"));

  const filtrada = filtrarListaRestauracaoPostgres(LISTAGEM_PG_VALIDA);
  assert(!filtrada.includes("auth schema_migrations"));
  assert(!filtrada.includes("storage migrations"));
  assert(!filtrada.includes("storage buckets_vectors"));
  assert(!filtrada.includes("supabase_migrations"));
  assert(filtrada.includes("TABLE DATA auth users"));
  assert(filtrada.includes("TABLE DATA public perfis"));
  assert(filtrada.includes("TABLE DATA storage buckets"));
  assert(filtrada.includes("SEQUENCE SET public interacoes_comunidade_id_seq"));

  const filtradaPorPermissao = filtrarListaRestauracaoPostgres(
    LISTAGEM_PG_VALIDA,
    new Set(["auth.users", "public.perfis"]),
  );
  assert(filtradaPorPermissao.includes("TABLE DATA auth users"));
  assert(filtradaPorPermissao.includes("TABLE DATA public perfis"));
  assert(!filtradaPorPermissao.includes("TABLE DATA storage buckets"));

  // executarDumpPostgres valida URL vazia, erro sanitizado no pg_dump, dump vazio e listagem incompleta
  await assertRejects(
    () =>
      executarDumpPostgres({
        dbUrl: "   ",
        executarComando: criarExecutorSimuladoSucesso(),
      }),
    Error,
    "SUPABASE_DB_POOLER_URL",
  );

  let msgErroPgDump = "";
  try {
    await executarDumpPostgres({
      dbUrl,
      executarComando: criarExecutorSimuladoSucesso({
        falharPgDump: `connection to server at ${dbUrl} failed`,
      }),
    });
  } catch (e) {
    msgErroPgDump = e instanceof Error ? e.message : String(e);
  }
  assert(msgErroPgDump.includes("pg_dump"));
  assert(!msgErroPgDump.includes("SEGREDO_FORTE"));

  await assertRejects(
    () =>
      executarDumpPostgres({
        dbUrl,
        executarComando: async (cmd, args) => {
          if (cmd === "pg_dump") {
            const f = args.find((a) => a.startsWith("--file="))!.slice(7);
            await Deno.writeFile(f, new Uint8Array(0));
            return { sucesso: true, codigo: 0, stdout: new Uint8Array(0), stderr: new Uint8Array(0) };
          }
          return { sucesso: true, codigo: 0, stdout: new Uint8Array(0), stderr: new Uint8Array(0) };
        },
      }),
    Error,
    "vazio",
  );

  await assertRejects(
    () =>
      executarDumpPostgres({
        dbUrl,
        executarComando: criarExecutorSimuladoSucesso({
          falharPgRestore: "archive corrupted",
        }),
      }),
    Error,
    "pg_restore --list",
  );

  await assertRejects(
    () =>
      executarDumpPostgres({
        dbUrl,
        executarComando: criarExecutorSimuladoSucesso({
          listagemPg: "102; 0 3 TABLE DATA public perfis postgres\n",
        }),
      }),
    Error,
    "auth users",
  );
});

Deno.test("orquestrador_backups_drive (Jornada completa): executa 5 alvos, isola staging/ em fixalog-laudos, faz sync incremental, quarentena anti-sobrescrita, rotação 30d com piso 7 e Sentry Crons", async () => {
  const drive = new ClienteGoogleDriveFake();
  const raiz = await drive.criarPastaRaiz("aresta-backups");
  const r2 = new ClienteR2S3Fake();
  const d1 = new ClienteD1ExportFake(ENCODER.encode("CREATE TABLE t(id INT);"));
  const storage = new ClienteStorageSupabaseFake();
  const sentry = new RelatorSentryFake();
  const crons = new ClienteSentryCronsFake();
  const exec = criarExecutorSimuladoSucesso();

  // Semeia objetos iniciais:
  // - aresta-perfil: 2 avatares
  // - fixalog-laudos: 1 laudo publicado em laudos/ + 1 chunk temporário em staging/ (DEVE ser ignorado!)
  // - feedback_anexos: 1 PNG + 1 placeholder de 0 bytes
  await r2.publicarObjeto({
    bucket: BUCKET_R2_PERFIL,
    chave: "u1/avatar.webp",
    corpo: ENCODER.encode("avatar-u1-v1"),
    contentType: "image/webp",
  });
  await r2.publicarObjeto({
    bucket: BUCKET_R2_PERFIL,
    chave: "u2/avatar.webp",
    corpo: ENCODER.encode("avatar-u2-v1"),
    contentType: "image/webp",
  });
  await r2.publicarObjeto({
    bucket: BUCKET_R2_FIXALOG_LAUDOS,
    chave: "laudos/sessao-1/v1.epub",
    corpo: ENCODER.encode("epub-assinado-v1"),
    contentType: "application/epub+zip",
  });
  await r2.publicarObjeto({
    bucket: BUCKET_R2_FIXALOG_LAUDOS,
    chave: "staging/sessao-temp/abc/chunk_0",
    corpo: ENCODER.encode("chunk-temporario-efemero"),
    contentType: "application/octet-stream",
  });
  await storage.enviarObjeto(
    BUCKET_STORAGE_FEEDBACK,
    "2026/fb1.png",
    ENCODER.encode("png-fb1"),
    "image/png",
  );
  await storage.enviarObjeto(
    BUCKET_STORAGE_FEEDBACK,
    "2026/.emptyFolderPlaceholder",
    new Uint8Array(0),
    "application/octet-stream",
  );

  // Semeia 8 snapshots antigos (> 30d) de Postgres para validar rotação mantendo piso 7 íntegros
  const pastaPg = await drive.garantirPasta(raiz.id, [
    "snapshots",
    "supabase_postgres",
  ]);
  for (let dia = 1; dia <= 8; dia++) {
    const bytesSnap = ENCODER.encode(`snap-antigo-${dia}`);
    await drive.enviarArquivoResumable({
      pastaPaiId: pastaPg,
      nomeArquivo: `${PREFIXO_SNAPSHOT_POSTGRES}2026-11-0${dia}${SUFIXO_SNAPSHOT_POSTGRES}`,
      contentType: "application/octet-stream",
      bytes: bytesSnap,
      sha256Esperado: await calcularSha256Hex(bytesSnap),
    });
  }

  // 1) Execução --dry-run não muta Drive nem envia check-in ao Sentry Crons
  const resDry = await orquestrarBackupsDiariosDrive({
    pastaRaizDriveId: raiz.id,
    chavesPublicasAgeTexto: CHAVE_PQ_1,
    postgresDbUrl: "postgresql://postgres:senha@localhost:5432/postgres",
    clienteDrive: drive,
    clienteD1: d1,
    clienteR2: r2,
    obterClienteStorage: () => Promise.resolve(storage),
    relatorSentry: sentry,
    clienteSentryCrons: crons,
    dsnSentry: DSN_FAKE,
    executarComando: exec,
    agoraUtc: new Date("2026-12-28T05:00:00Z"),
    dryRun: true,
  });
  assertEquals(resDry.sucessoTotal, true);
  assertEquals(crons.checkIns.length, 0);
  assertEquals((await drive.listarArquivosEmPasta(pastaPg)).length, 8);

  // 2) Dia 1 (real): cria snapshots, rotaciona 2 mais antigos (8+1=9 -> mantém 7), copia objetos sem staging/
  const dia1 = await orquestrarBackupsDiariosDrive({
    pastaRaizDriveId: raiz.id,
    chavesPublicasAgeTexto: CHAVE_PQ_1,
    postgresDbUrl: "postgresql://postgres:senha@localhost:5432/postgres",
    clienteDrive: drive,
    clienteD1: d1,
    clienteR2: r2,
    obterClienteStorage: () => Promise.resolve(storage),
    relatorSentry: sentry,
    clienteSentryCrons: crons,
    dsnSentry: DSN_FAKE,
    executarComando: exec,
    agoraUtc: new Date("2026-12-28T05:00:00Z"),
    dryRun: false,
  });
  assertEquals(dia1.sucessoTotal, true);
  assertEquals(dia1.falhas.length, 0);
  // Check-ins in_progress + ok com checkInId 32-hex
  assertEquals(crons.checkIns.length, 2);
  assertEquals(crons.checkIns[0].monitorSlug, MONITOR_SLUG_SENTRY_CRON_BACKUP);
  assertEquals(crons.checkIns[0].status, "in_progress");
  assert(/^[0-9a-f]{32}$/.test(crons.checkIns[0].checkInId));
  assertEquals(crons.checkIns[1].status, "ok");
  assertEquals(crons.checkIns[1].checkInId, crons.checkIns[0].checkInId);
  // Rotação Postgres manteve exatamente 7 snapshots (removeu 2026-11-01 e 2026-11-02)
  const snapsPg = await drive.listarArquivosEmPasta(pastaPg);
  assertEquals(snapsPg.length, 7);
  assert(!snapsPg.some((s) => s.name.includes("2026-11-01")));
  assert(snapsPg.some((s) => s.name.includes("2026-12-28")));
  // Snapshot D1 enviado
  const pastaD1 = await drive.garantirPasta(raiz.id, [
    "snapshots",
    "cloudflare_d1",
  ]);
  const snapsD1 = await drive.listarArquivosEmPasta(pastaD1);
  assertEquals(snapsD1.length, 1);
  assertEquals(snapsD1[0].name, `${PREFIXO_SNAPSHOT_D1}2026-12-28${SUFIXO_SNAPSHOT_D1}`);

  // Manifesto de fixalog-laudos contém SOMENTE laudos/sessao-1/v1.epub (ZERO staging/)
  const pastaFixalog = await drive.garantirPasta(raiz.id, [
    "objetos",
    "r2_fixalog_laudos",
  ]);
  const metaManFix = await drive.buscarArquivoPorNome(
    pastaFixalog,
    NOME_ARQUIVO_MANIFESTO,
  );
  assert(metaManFix !== null);
  const manFix1 = analisarManifestoBackup(
    DECODER.decode(await drive.baixarArquivo(metaManFix.id)),
    "r2_fixalog_laudos",
  );
  assertEquals(Object.keys(manFix1.ativos), ["laudos/sessao-1/v1.epub"]);
  assertEquals(sentry.eventos.length, 0);

  // 3) Dia 2:
  // - staging/ foi removido pelo GC do Fixalog -> ZERO alerta!
  // - u1/avatar.webp substituído (move v1 para _quarentena/ ANTES do novo upload)
  // - u2/avatar.webp removido (1/2 = 50% > 10% -> dispara warning calibrado em aresta-perfil)
  // - 2026/fb1.png removido em feedback_anexos -> dispara warning imediato!
  await r2.removerObjeto({
    bucket: BUCKET_R2_FIXALOG_LAUDOS,
    chave: "staging/sessao-temp/abc/chunk_0",
  });
  await r2.publicarObjeto({
    bucket: BUCKET_R2_PERFIL,
    chave: "u1/avatar.webp",
    corpo: ENCODER.encode("avatar-u1-v2-novo"),
    contentType: "image/webp",
  });
  await r2.removerObjeto({ bucket: BUCKET_R2_PERFIL, chave: "u2/avatar.webp" });
  storage.removerObjeto(BUCKET_STORAGE_FEEDBACK, "2026/fb1.png");

  const dia2 = await orquestrarBackupsDiariosDrive({
    pastaRaizDriveId: raiz.id,
    chavesPublicasAgeTexto: CHAVE_PQ_1,
    postgresDbUrl: "postgresql://postgres:senha@localhost:5432/postgres",
    clienteDrive: drive,
    clienteD1: d1,
    clienteR2: r2,
    obterClienteStorage: () => Promise.resolve(storage),
    relatorSentry: sentry,
    clienteSentryCrons: crons,
    dsnSentry: DSN_FAKE,
    executarComando: exec,
    agoraUtc: new Date("2026-12-29T05:00:00Z"),
    dryRun: false,
  });
  assertEquals(dia2.sucessoTotal, true);
  // Verifica quarentena anti-sobrescrita em aresta-perfil (u1 v1 + u2 v1 em _quarentena/2026-12-29)
  const pastaPerfil = await drive.garantirPasta(raiz.id, [
    "objetos",
    "r2_aresta_perfil",
  ]);
  const metaManPerfil = await drive.buscarArquivoPorNome(
    pastaPerfil,
    NOME_ARQUIVO_MANIFESTO,
  );
  const manPerfil2 = analisarManifestoBackup(
    DECODER.decode(await drive.baixarArquivo(metaManPerfil!.id)),
    "r2_aresta_perfil",
  );
  assertEquals(Object.keys(manPerfil2.ativos), ["u1/avatar.webp"]);
  assertEquals(manPerfil2.quarentena.length, 2);
  assert(
    manPerfil2.quarentena.some(
      (q) => q.chave_origem === "u1/avatar.webp" && q.motivo === "substituido_na_origem",
    ),
  );
  assert(
    manPerfil2.quarentena.some(
      (q) => q.chave_origem === "u2/avatar.webp" && q.motivo === "removido_na_origem",
    ),
  );
  // Warnings calibrados no Sentry (aresta-perfil 50% + feedback_anexos 1 remoção; ZERO para fixalog!)
  assertEquals(sentry.eventos.length, 2);
  assert(sentry.eventos.every((e) => e.nivel === "warning" && e.servico === SERVICO_SENTRY_BACKUP_DRIVE));

  // 4) Dia +32 (2027-01-30): itens em quarentena de 2026-12-29 expiram (> 30d) e são excluídos definitivamente
  const dia32 = await orquestrarBackupsDiariosDrive({
    pastaRaizDriveId: raiz.id,
    chavesPublicasAgeTexto: CHAVE_PQ_1,
    postgresDbUrl: "postgresql://postgres:senha@localhost:5432/postgres",
    clienteDrive: drive,
    clienteD1: d1,
    clienteR2: r2,
    obterClienteStorage: () => Promise.resolve(storage),
    relatorSentry: sentry,
    clienteSentryCrons: crons,
    dsnSentry: DSN_FAKE,
    executarComando: exec,
    agoraUtc: new Date("2027-01-30T05:00:00Z"),
    dryRun: false,
  });
  assertEquals(dia32.sucessoTotal, true);
  const metaManPerfil32 = await drive.buscarArquivoPorNome(
    pastaPerfil,
    NOME_ARQUIVO_MANIFESTO,
  );
  const manPerfil32 = analisarManifestoBackup(
    DECODER.decode(await drive.baixarArquivo(metaManPerfil32!.id)),
    "r2_aresta_perfil",
  );
  assertEquals(manPerfil32.quarentena.length, 0);
});

Deno.test("orquestrador_backups_drive (Caos e Retomada Idempotente): isola falha de 1 alvo (incl. lazy Alvo 5), congela rotação do falho e retoma pós-falha parcial no Drive sem loop", async () => {
  const drive = new ClienteGoogleDriveFake();
  const raiz = await drive.criarPastaRaiz("aresta-backups");
  const r2 = new ClienteR2S3Fake();
  const d1 = new ClienteD1ExportFake(ENCODER.encode("CREATE TABLE t(id INT);"));
  const storage = new ClienteStorageSupabaseFake();
  const sentry = new RelatorSentryFake();
  const crons = new ClienteSentryCronsFake();
  const exec = criarExecutorSimuladoSucesso();

  await r2.publicarObjeto({
    bucket: BUCKET_R2_PERFIL,
    chave: "u1/avatar.webp",
    corpo: ENCODER.encode("a1"),
    contentType: "image/webp",
  });
  await r2.publicarObjeto({
    bucket: BUCKET_R2_FIXALOG_LAUDOS,
    chave: "laudos/l1/v1.epub",
    corpo: ENCODER.encode("l1"),
    contentType: "application/epub+zip",
  });

  // 1) Falha lazy no Alvo 5 (resolverChaveSecretaSupabase offline) -> outros 4 alvos concluem 100%, check-in = error
  const resFalhaAlvo5 = await orquestrarBackupsDiariosDrive({
    pastaRaizDriveId: raiz.id,
    chavesPublicasAgeTexto: CHAVE_PQ_1,
    postgresDbUrl: "postgresql://postgres:senha@localhost:5432/postgres",
    clienteDrive: drive,
    clienteD1: d1,
    clienteR2: r2,
    obterClienteStorage: () =>
      Promise.reject(new Error("Management API HTTP 503")),
    relatorSentry: sentry,
    clienteSentryCrons: crons,
    dsnSentry: DSN_FAKE,
    executarComando: exec,
    agoraUtc: new Date("2026-12-28T05:00:00Z"),
    dryRun: false,
  });
  assertEquals(resFalhaAlvo5.sucessoTotal, false);
  assertEquals(resFalhaAlvo5.falhas.length, 1);
  assertEquals(resFalhaAlvo5.falhas[0].alvo, "supabase_storage_feedback");
  assertEquals(
    resFalhaAlvo5.resultados.filter((r) => r.sucesso).length,
    4,
  );
  assertEquals(crons.checkIns[crons.checkIns.length - 1].status, "error");
  assert(sentry.eventos.some((e) => e.tags.alvo === "supabase_storage_feedback"));

  // 2) Simula falha parcial no Drive: move arquivo de ativos/ -> _quarentena/ e deleta um item expirado
  //    mas falha ANTES de atualizar manifesto.json (simulando queda de rede após mutações no Drive)
  const pastaPerfil = await drive.garantirPasta(raiz.id, [
    "objetos",
    "r2_aresta_perfil",
  ]);
  const pastaAtivos = await drive.garantirPasta(pastaPerfil, ["ativos"]);
  const pastaQuar = await drive.garantirPasta(pastaPerfil, [
    "_quarentena",
    "2026-12-29",
  ]);
  const metaManAntes = await drive.buscarArquivoPorNome(
    pastaPerfil,
    NOME_ARQUIVO_MANIFESTO,
  );
  const manAntes = analisarManifestoBackup(
    DECODER.decode(await drive.baixarArquivo(metaManAntes!.id)),
    "r2_aresta_perfil",
  );
  const idU1 = manAntes.ativos["u1/avatar.webp"].drive_file_id;
  // Pré-move u1 para quarentena e insere uma entrada já deletada na quarentena antiga do manifesto
  await drive.moverArquivo(idU1, pastaAtivos, pastaQuar);
  manAntes.quarentena.push({
    chave_origem: "u0/ja-deletado.webp",
    drive_file_id: "id-ja-excluido-anteriormente",
    nome_arquivo_drive: `${await calcularNomeArquivoDrivePorChave("u0/ja-deletado.webp")}`,
    sha256_origem: "a".repeat(64),
    sha256_age: "b".repeat(64),
    quarentena_em: "2026-11-01",
    motivo: "removido_na_origem",
  });
  const bytesManSim = ENCODER.encode(JSON.stringify(manAntes));
  await drive.enviarArquivoResumable({
    pastaPaiId: pastaPerfil,
    nomeArquivo: NOME_ARQUIVO_MANIFESTO,
    contentType: "application/json",
    bytes: bytesManSim,
    sha256Esperado: await calcularSha256Hex(bytesManSim),
  });

  // Atualiza u1 na origem (substituição cujo arquivo anterior já foi movido) e garante retomada sem loop
  await r2.publicarObjeto({
    bucket: BUCKET_R2_PERFIL,
    chave: "u1/avatar.webp",
    corpo: ENCODER.encode("a1-v2-apos-retomada"),
    contentType: "image/webp",
  });

  const resRetomada = await orquestrarBackupsDiariosDrive({
    pastaRaizDriveId: raiz.id,
    chavesPublicasAgeTexto: CHAVE_PQ_1,
    postgresDbUrl: "postgresql://postgres:senha@localhost:5432/postgres",
    clienteDrive: drive,
    clienteD1: d1,
    clienteR2: r2,
    obterClienteStorage: () => Promise.resolve(storage),
    relatorSentry: sentry,
    clienteSentryCrons: crons,
    dsnSentry: DSN_FAKE,
    executarComando: exec,
    agoraUtc: new Date("2026-12-29T05:00:00Z"),
    dryRun: false,
  });
  assertEquals(resRetomada.sucessoTotal, true);
  const manDepois = analisarManifestoBackup(
    DECODER.decode(await drive.baixarArquivo(metaManAntes!.id)),
    "r2_aresta_perfil",
  );
  assertEquals(manDepois.quarentena.length, 1);
  assertEquals(manDepois.quarentena[0].drive_file_id, idU1);

  // 3) Objeto que desaparece entre list e download (404 -> null) falha Fail-Fast no alvo sem quebrar os outros 4
  r2.ocultarNoDownload("u1/avatar.webp");
  await r2.publicarObjeto({
    bucket: BUCKET_R2_PERFIL,
    chave: "u1/avatar.webp",
    corpo: ENCODER.encode("a1-v3-falha-download"),
    contentType: "image/webp",
  });
  const resFalhaDownload = await orquestrarBackupsDiariosDrive({
    pastaRaizDriveId: raiz.id,
    chavesPublicasAgeTexto: CHAVE_PQ_1,
    postgresDbUrl: "postgresql://postgres:senha@localhost:5432/postgres",
    clienteDrive: drive,
    clienteD1: d1,
    clienteR2: r2,
    obterClienteStorage: () => Promise.resolve(storage),
    relatorSentry: sentry,
    clienteSentryCrons: crons,
    dsnSentry: DSN_FAKE,
    executarComando: exec,
    agoraUtc: new Date("2026-12-30T05:00:00Z"),
    dryRun: false,
  });
  assertEquals(resFalhaDownload.sucessoTotal, false);
  assertEquals(resFalhaDownload.falhas.map((f) => f.alvo), ["r2_aresta_perfil"]);
  r2.limparFalhas();

  // 4) Falha no Alvo 1 (Postgres) congela rotação do Postgres e mantém D1/R2/Storage verdes
  const pastaPg = await drive.garantirPasta(raiz.id, [
    "snapshots",
    "supabase_postgres",
  ]);
  const qtdSnapsAntes = (await drive.listarArquivosEmPasta(pastaPg)).length;
  const resFalhaPg = await orquestrarBackupsDiariosDrive({
    pastaRaizDriveId: raiz.id,
    chavesPublicasAgeTexto: CHAVE_PQ_1,
    postgresDbUrl: "postgresql://postgres:senha@localhost:5432/postgres",
    clienteDrive: drive,
    clienteD1: d1,
    clienteR2: r2,
    obterClienteStorage: () => Promise.resolve(storage),
    relatorSentry: sentry,
    clienteSentryCrons: crons,
    dsnSentry: DSN_FAKE,
    executarComando: criarExecutorSimuladoSucesso({
      falharPgDump: "timeout postgres",
    }),
    agoraUtc: new Date("2027-03-01T05:00:00Z"),
    dryRun: false,
  });
  assertEquals(resFalhaPg.sucessoTotal, false);
  assertEquals(resFalhaPg.falhas.map((f) => f.alvo), ["supabase_postgres"]);
  assertEquals(
    (await drive.listarArquivosEmPasta(pastaPg)).length,
    qtdSnapsAntes,
  );

  // 5) Erro real HTTP 500 na exclusão definitiva NÃO é engolido pela idempotência 404
  drive.falharAoExcluirId(idU1, "Google Drive DELETE falhou: HTTP 500");
  const pastaPerfil500 = await drive.garantirPasta(raiz.id, [
    "objetos",
    "r2_aresta_perfil",
  ]);
  const meta500 = await drive.buscarArquivoPorNome(
    pastaPerfil500,
    NOME_ARQUIVO_MANIFESTO,
  );
  const man500 = analisarManifestoBackup(
    DECODER.decode(await drive.baixarArquivo(meta500!.id)),
    "r2_aresta_perfil",
  );
  man500.quarentena.push({
    chave_origem: "u9/erro500.webp",
    drive_file_id: idU1,
    nome_arquivo_drive: "x.age",
    sha256_origem: "a".repeat(64),
    sha256_age: "b".repeat(64),
    quarentena_em: "2026-10-01",
    motivo: "removido_na_origem",
  });
  const bytesMan500 = ENCODER.encode(JSON.stringify(man500));
  await drive.enviarArquivoResumable({
    pastaPaiId: pastaPerfil500,
    nomeArquivo: NOME_ARQUIVO_MANIFESTO,
    contentType: "application/json",
    bytes: bytesMan500,
    sha256Esperado: await calcularSha256Hex(bytesMan500),
  });
  const resErro500 = await orquestrarBackupsDiariosDrive({
    pastaRaizDriveId: raiz.id,
    chavesPublicasAgeTexto: CHAVE_PQ_1,
    postgresDbUrl: "postgresql://postgres:senha@localhost:5432/postgres",
    clienteDrive: drive,
    clienteD1: d1,
    clienteR2: r2,
    obterClienteStorage: () => Promise.resolve(storage),
    relatorSentry: sentry,
    clienteSentryCrons: crons,
    dsnSentry: DSN_FAKE,
    executarComando: exec,
    agoraUtc: new Date("2026-12-30T05:00:00Z"),
    dryRun: false,
  });
  assertEquals(resErro500.sucessoTotal, false);
  assert(resErro500.falhas.some((f) => f.alvo === "r2_aresta_perfil"));
});

Deno.test("orquestrador_backups_drive (CLI + Subprocesso): isola variáveis de ambiente, reporta erro fatal ao Sentry/Crons e cobre if (import.meta.main)", async () => {
  const sentry = new RelatorSentryFake();
  const crons = new ClienteSentryCronsFake();
  const logs: string[] = [];

  // Sem variáveis obrigatórias (mesmo com GOOGLE_DRIVE_* do Data Lake presentes -> ZERO fallback!)
  const rcSemEnv = await executarCliOrquestradorBackups(
    [],
    {
      GOOGLE_DRIVE_CLIENT_ID: "datalake-nao-usar",
      GOOGLE_DRIVE_CLIENT_SECRET: "datalake-nao-usar",
      GOOGLE_DRIVE_REFRESH_TOKEN: "datalake-nao-usar",
      GOOGLE_DRIVE_PASTA_RAIZ_ID: "datalake-nao-usar",
      SENTRY_DSN: DSN_FAKE,
    },
    {
      relatorSentry: sentry,
      clienteSentryCrons: crons,
      imprimir: (m) => logs.push(m),
    },
  );
  assertEquals(rcSemEnv, 1);
  assert(sentry.eventos.length >= 1);
  assertEquals(crons.checkIns[crons.checkIns.length - 1].status, "error");

  // Em dry-run com env faltando não polui Sentry Crons
  const cronsAntesDry = crons.checkIns.length;
  const rcDryErro = await executarCliOrquestradorBackups(
    ["--dry-run"],
    { SENTRY_DSN: DSN_FAKE },
    {
      relatorSentry: sentry,
      clienteSentryCrons: crons,
      imprimir: (m) => logs.push(m),
    },
  );
  assertEquals(rcDryErro, 1);
  assertEquals(crons.checkIns.length, cronsAntesDry);

  // CLI bem-sucedida com dependências injetadas via env completo (inclui DRY_RUN=true)
  const drive = new ClienteGoogleDriveFake();
  const raiz = await drive.criarPastaRaiz("aresta-backups");
  const rcOk = await executarCliOrquestradorBackups(
    [],
    {
      DRY_RUN: "true",
      GOOGLE_DRIVE_BACKUP_CLIENT_ID: "cid",
      GOOGLE_DRIVE_BACKUP_CLIENT_SECRET: "csec",
      GOOGLE_DRIVE_BACKUP_REFRESH_TOKEN: "rtok",
      GOOGLE_DRIVE_BACKUP_PASTA_RAIZ_ID: raiz.id,
      BACKUP_AGE_PUBLIC_KEYS: CHAVE_PQ_1,
      SUPABASE_DB_POOLER_URL: "postgresql://postgres:senha@localhost:5432/postgres",
      SUPABASE_ACCESS_TOKEN: "sbp_tok",
      SUPABASE_PROJECT_ID: "proj1",
      CLOUDFLARE_ACCOUNT_ID: "acc1",
      CLOUDFLARE_CATALOGO_D1_DATABASE_ID: "db1",
      CLOUDFLARE_BACKUP_D1_API_TOKEN: "tokd1",
      R2_BACKUP_ACCOUNT_ID: "r2acc",
      R2_BACKUP_ACCESS_KEY_ID: "r2ak",
      R2_BACKUP_SECRET_ACCESS_KEY: "r2sk",
      SENTRY_DSN: DSN_FAKE,
    },
    {
      clienteDrive: drive,
      clienteD1: new ClienteD1ExportFake(ENCODER.encode("CREATE TABLE t(id INT);")),
      clienteR2: new ClienteR2S3Fake(),
      obterClienteStorage: () => Promise.resolve(new ClienteStorageSupabaseFake()),
      relatorSentry: sentry,
      clienteSentryCrons: crons,
      executarComando: criarExecutorSimuladoSucesso(),
      imprimir: (m) => logs.push(m),
    },
  );
  assertEquals(rcOk, 0);

  // Exercita construtores reais da CLI (Google Drive, D1, R2 e lazy resolverChaveSecretaSupabase) via fetchFn local
  const fetchCliSimulado: typeof fetch = (input) => {
    const url = typeof input === "string"
      ? input
      : input instanceof URL
      ? input.toString()
      : input.url;
    if (url.includes("api.supabase.com/v1/projects/")) {
      return Promise.resolve(
        new Response(
          JSON.stringify([
            { name: "default", type: "secret", api_key: "sb_secret_cli_ok" },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }
    return Promise.resolve(new Response("erro simulado", { status: 503 }));
  };
  const rcConstrutores = await executarCliOrquestradorBackups(
    ["--dry-run"],
    {
      GOOGLE_DRIVE_BACKUP_CLIENT_ID: "cid",
      GOOGLE_DRIVE_BACKUP_CLIENT_SECRET: "csec",
      GOOGLE_DRIVE_BACKUP_REFRESH_TOKEN: "rtok",
      GOOGLE_DRIVE_BACKUP_PASTA_RAIZ_ID: raiz.id,
      BACKUP_AGE_PUBLIC_KEYS: CHAVE_PQ_1,
      SUPABASE_DB_POOLER_URL: "postgresql://postgres:senha@localhost:5432/postgres",
      SUPABASE_ACCESS_TOKEN: "sbp_tok",
      SUPABASE_PROJECT_ID: "proj1",
      CLOUDFLARE_ACCOUNT_ID: "acc1",
      CLOUDFLARE_CATALOGO_D1_DATABASE_ID: "db1",
      CLOUDFLARE_BACKUP_D1_API_TOKEN: "tokd1",
      R2_BACKUP_ACCOUNT_ID: "r2acc",
      R2_BACKUP_ACCESS_KEY_ID: "r2ak",
      R2_BACKUP_SECRET_ACCESS_KEY: "r2sk",
    },
    {
      relatorSentry: sentry,
      clienteSentryCrons: crons,
      executarComando: criarExecutorSimuladoSucesso(),
      fetchFn: fetchCliSimulado,
      imprimir: (m) => logs.push(m),
    },
  );
  assertEquals(rcConstrutores, 1);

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
      "scripts/backups/orquestrador_backups_drive.ts",
      "--dry-run",
    ],
    env: envSub,
    clearEnv: true,
    stdout: "piped",
    stderr: "piped",
  }).output();
  assertEquals(proc.code, 1);
});
