// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0
//
// Smoke Test End-to-End de Backup e Restauração PQC (`PMA-0058`)
// Executa contra uma instância real do Supabase CLI (`supabase start`, PostgreSQL 17 +
// GoTrue + Storage reais + 100% das migrations aplicadas) com `age v1.4.0` (`age-keygen -pq`),
// `zstd`, `postgresql-client-17` e `sqlite3` reais, validando ida e volta completas para
// Postgres, SQLite/D1 (`DDL_COMPLETO` gerado de `aresta_api`), Storage e purga emergencial.

import { assert, assertEquals } from "@std/assert";
import { DDL_COMPLETO as DDL_CATALOGO_D1 } from "../../aresta_api/sql/generated/ts/catalogo_d1_sql.ts";
import { DDL_COMPLETO as DDL_FIXALOG_D1 } from "../../aresta_api/sql/generated/ts/fixalog_d1_sql.ts";
import { RelatorSentryFake } from "../functions/compartilhado/relator_sentry_fake.ts";
import { ClienteGoogleDriveFake } from "../../scripts/compartilhado/cliente_google_drive_fake.ts";
import { ClienteR2S3Fake } from "../../scripts/compartilhado/cliente_r2_s3_fake.ts";
import { ClienteD1ExportFake } from "../../scripts/backups/cliente_d1_export_fake.ts";
import { ClienteSentryCronsFake } from "../../scripts/backups/cliente_sentry_crons_fake.ts";
import { ClienteStorageSupabaseHttp } from "../../scripts/backups/cliente_storage_supabase.ts";
import {
  descomprimirBytesComZstd,
  descriptografarBytesComAge,
  executarSubprocessoDeno,
  REGEX_CHAVE_PUBLICA_AGE_PQC,
} from "../../scripts/backups/criptografador_age.ts";
import {
  BUCKET_R2_FIXALOG_LAUDOS,
  BUCKET_R2_PERFIL,
  BUCKET_STORAGE_FEEDBACK,
  filtrarListaRestauracaoPostgres,
  orquestrarBackupsDiariosDrive,
  PREFIXO_SNAPSHOT_D1,
  PREFIXO_SNAPSHOT_POSTGRES,
  SUFIXO_SNAPSHOT_D1,
  SUFIXO_SNAPSHOT_POSTGRES,
} from "../../scripts/backups/orquestrador_backups_drive.ts";
import { purgarObjetoEmergencialDrive } from "../../scripts/backups/purgar_emergencia_drive.ts";
import { restaurarObjetosDoBackup } from "../../scripts/backups/restaurar_objetos_backup.ts";

const ROTA_ADMIN_CRIAR_USUARIO = "/auth/v1/admin/users";
const DECODER = new TextDecoder();
const ENCODER = new TextEncoder();

// PNG 1x1 válido aceito pela política allowed_mime_types do bucket feedback_anexos
const PNG_VALIDO_MINIMO = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

function exigirEnv(nome: string): string {
  const valor = (Deno.env.get(nome) ?? "").trim();
  if (!valor) {
    throw new Error(
      `Variável obrigatória ausente no smoke test E2E de backup PQC: ${nome}.`,
    );
  }
  return valor;
}

async function executarPsql(
  dbUrl: string,
  sql: string,
  argsExtras: string[] = [],
): Promise<string> {
  const res = await executarSubprocessoDeno("psql", [
    dbUrl,
    "-v",
    "ON_ERROR_STOP=1",
    "-tA",
    ...argsExtras,
    "-c",
    sql,
  ]);
  if (!res.sucesso) {
    throw new Error(
      `psql falhou (exit ${res.codigo}): ${DECODER.decode(res.stderr).trim()}`,
    );
  }
  return DECODER.decode(res.stdout).trim();
}

Deno.test("smoke E2E PQC (Postgres 17 Docker + Storage + SQLite D1 + age-keygen -pq): backup completo, desastre, restauração transacional e purga emergencial", async () => {
  const supabaseUrl = exigirEnv("SUPABASE_URL");
  const chaveSecreta = exigirEnv("SUPABASE_SECRET_KEY");
  const dbUrl = exigirEnv("SUPABASE_DB_URL");

  const dirTemp = await Deno.makeTempDir({ prefix: "smoke_backup_pqc_" });
  const caminhoChavePrivada = `${dirTemp}/chave_pq_efemera.txt`;

  try {
    // 1) Gera par de chaves age híbrido pós-quântico (X-Wing) efêmero no runner
    const resKeygen = await executarSubprocessoDeno("age-keygen", [
      "-pq",
      "-o",
      caminhoChavePrivada,
    ]);
    assert(
      resKeygen.sucesso,
      `age-keygen -pq falhou: ${DECODER.decode(resKeygen.stderr)}`,
    );
    const textoChave = await Deno.readTextFile(caminhoChavePrivada);
    const matchPub = textoChave.match(/public key:\s*(age1pq1[a-z0-9]+)/);
    assert(matchPub !== null, "Chave pública age1pq1 não encontrada no arquivo.");
    const chavePublicaPq = matchPub[1];
    assert(REGEX_CHAVE_PUBLICA_AGE_PQC.test(chavePublicaPq));

    // 2) Semeia dados sintéticos reais em auth.users, public.perfis, public.cadenas,
    //    public.interacoes_comunidade, public.pontos_calibracao_privados e Storage feedback_anexos
    const emailUsuario = "backup.pqc.e2e@arestaclimb.com";
    const autorId = "BkpPqTest12345";
    const resCriar = await fetch(`${supabaseUrl}${ROTA_ADMIN_CRIAR_USUARIO}`, {
      method: "POST",
      headers: {
        apikey: chaveSecreta,
        Authorization: `Bearer ${chaveSecreta}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: emailUsuario,
        password: "SenhaForteBackupE2E!2026",
        email_confirm: true,
        user_metadata: { autor_id_publico: autorId },
      }),
    });
    assertEquals(
      resCriar.status,
      200,
      `Falha ao criar usuário GoTrue: ${await resCriar.clone().text()}`,
    );
    const usuario = (await resCriar.json()) as { id: string };

    await executarPsql(
      dbUrl,
      `
      INSERT INTO public.perfis (user_id, autor_id_publico, autor_nome_publico, clube_associacao, avatar_url, idioma_preferido)
      VALUES ('${usuario.id}', '${autorId}', 'Escalador Backup PQC', 'Clube E2E', 'https://perfil.arestaclimb.com/${autorId}/avatar.webp', 'pt-BR');

      INSERT INTO public.cadenas (user_id, escalada_uid, data_ascensao, tipo_ascensao, tipo_escalada, tentativas, notas_privadas)
      VALUES ('${usuario.id}', 'ViaBackup12345', '2026-12-28', 1, 1, 2, 'Cadena sintética E2E PQC');

      INSERT INTO public.interacoes_comunidade (pico_id, autor_id_publico, autor_nome_publico, escalada_uid, tipo, texto_comentario)
      VALUES ('br_mg_smoke_backup', '${autorId}', 'Escalador Backup PQC', 'ViaBackup12345', 'COMENTARIO', 'Beta preservado no backup PQC');

      INSERT INTO public.pontos_calibracao_privados (ponto_id, rotulo, tipo, uf, latitude, longitude, ativo, observacoes)
      VALUES ('cal_e2e_backup_pqc', 'Ponto Privado Backup E2E', 'residencia_camera', 'MG', -19.91, -43.93, true, 'Registro privado E2E PQC');
      `,
    );

    const storageReal = new ClienteStorageSupabaseHttp({
      urlSupabase: supabaseUrl,
      chaveSecreta,
    });
    const chaveAnexoFeedback = "2026/smoke_backup_pqc.png";
    await storageReal.enviarObjeto(
      BUCKET_STORAGE_FEEDBACK,
      chaveAnexoFeedback,
      PNG_VALIDO_MINIMO,
      "image/png",
    );

    // 3) Constrói banco SQLite real a partir do DDL gerado de aresta_api (4 tabelas canônicas D1) e exporta .dump
    const dbD1Origem = `${dirTemp}/d1_origem.sqlite`;
    const sqlCargaD1 = [
      DDL_FIXALOG_D1,
      DDL_CATALOGO_D1,
      `INSERT INTO chaves_usuario_fixalog VALUES ('fp-e2e-1', '${usuario.id}', 'PUB', 'CERT', 'JWT', 'google', 'Mantenedor E2E', 'Clube', '2026-12-28T05:00:00Z');`,
      `INSERT INTO laudos_fixalog VALUES ('sessao-e2e-1', '${usuario.id}', 'via', 'PROT-1', 'Laudo E2E PQC', 'ViaBackup12345', -19.9, -43.9, 1, '2026-12-28T05:00:00Z', '2026-12-28T05:00:00Z');`,
      `INSERT INTO versoes_laudo_fixalog VALUES ('sessao-e2e-1', 1, 'laudos/sessao-e2e-1/v1.epub', 128, 'hash-epub-e2e', 'fp-e2e-1', 'Mantenedor E2E', 'Clube', '{}', '[]', 'aprovado', NULL, 1, 1, '2026-12-28T05:00:00Z');`,
      `INSERT INTO deltas_catalogo (versao_hash, criado_em, upserts_json, deletes_json) VALUES ('vhash-e2e-1', '2026-12-28T05:00:00Z', '[{"id":"p1"}]', '[]');`,
    ].join("\n");

    const resInitD1 = await executarSubprocessoDeno(
      "sqlite3",
      ["-bail", dbD1Origem],
      ENCODER.encode(sqlCargaD1),
    );
    assert(
      resInitD1.sucesso,
      `Falha ao popular SQLite D1 origem: ${DECODER.decode(resInitD1.stderr)}`,
    );
    const resDumpD1 = await executarSubprocessoDeno("sqlite3", [
      dbD1Origem,
      ".dump",
    ]);
    assert(
      resDumpD1.sucesso && resDumpD1.stdout.byteLength > 0,
      `Falha ao exportar .dump SQLite D1: ${DECODER.decode(resDumpD1.stderr)}`,
    );

    // 4) Executa o ORQUESTRADOR REAL com pg_dump 17 + zstd + age PQC + sqlite3 + Storage local real
    const drive = new ClienteGoogleDriveFake();
    const raiz = await drive.criarPastaRaiz("aresta-backups");
    const r2 = new ClienteR2S3Fake();
    await r2.publicarObjeto({
      bucket: BUCKET_R2_PERFIL,
      chave: `${usuario.id}/avatar.webp`,
      corpo: ENCODER.encode("webp-smoke-e2e"),
      contentType: "image/webp",
    });
    await r2.publicarObjeto({
      bucket: BUCKET_R2_FIXALOG_LAUDOS,
      chave: "laudos/sessao-e2e-1/v1.epub",
      corpo: ENCODER.encode("epub-smoke-e2e"),
      contentType: "application/epub+zip",
    });
    const sentry = new RelatorSentryFake();
    const crons = new ClienteSentryCronsFake();
    const dataExecucao = new Date("2026-12-28T05:00:00Z");

    const resumo = await orquestrarBackupsDiariosDrive({
      pastaRaizDriveId: raiz.id,
      chavesPublicasAgeTexto: chavePublicaPq,
      postgresDbUrl: dbUrl,
      clienteDrive: drive,
      clienteD1: new ClienteD1ExportFake(resDumpD1.stdout),
      clienteR2: r2,
      obterClienteStorage: () => Promise.resolve(storageReal),
      relatorSentry: sentry,
      clienteSentryCrons: crons,
      dsnSentry: "https://chave@o123.ingest.sentry.io/456",
      agoraUtc: dataExecucao,
      dryRun: false,
    });
    assertEquals(
      resumo.sucessoTotal,
      true,
      `Falhas no orquestrador E2E: ${JSON.stringify(resumo.falhas)}`,
    );
    assertEquals(crons.checkIns.map((c) => c.status), ["in_progress", "ok"]);

    // 5) RESTAURAÇÃO REAL DO POSTGRES 17 (descriptografa age -> zstd -d -> lista filtrada -> desastre -> transação atômica psql)
    const pastaSnapPg = await drive.garantirPasta(raiz.id, [
      "snapshots",
      "supabase_postgres",
    ]);
    const metaSnapPg = await drive.buscarArquivoPorNome(
      pastaSnapPg,
      `${PREFIXO_SNAPSHOT_POSTGRES}2026-12-28${SUFIXO_SNAPSHOT_POSTGRES}`,
    );
    assert(metaSnapPg !== null);
    const bytesPgAge = await drive.baixarArquivo(metaSnapPg.id);
    const bytesPgZst = await descriptografarBytesComAge(
      bytesPgAge,
      caminhoChavePrivada,
    );
    const bytesPgDump = await descomprimirBytesComZstd(bytesPgZst);
    const caminhoDumpRestaurar = `${dirTemp}/restaurar_pg.dump`;
    await Deno.writeFile(caminhoDumpRestaurar, bytesPgDump);

    const resLista = await executarSubprocessoDeno("pg_restore", [
      "--list",
      caminhoDumpRestaurar,
    ]);
    assert(resLista.sucesso);
    const saidaTabelasRestauraveis = await executarPsql(
      dbUrl,
      `
      SELECT schemaname || '.' || tablename
      FROM pg_tables
      WHERE schemaname IN ('public', 'auth', 'storage')
        AND NOT (schemaname = 'auth' AND tablename = 'schema_migrations')
        AND NOT (schemaname = 'storage' AND tablename = 'migrations')
        AND has_table_privilege(current_user, format('%I.%I', schemaname, tablename), 'DELETE')
        AND has_table_privilege(current_user, format('%I.%I', schemaname, tablename), 'INSERT');
      `,
    );
    const tabelasRestauraveis = new Set(
      saidaTabelasRestauraveis.split(/\r?\n/).map((l) => l.trim()).filter(Boolean),
    );
    const listaFiltrada = filtrarListaRestauracaoPostgres(
      DECODER.decode(resLista.stdout),
      tabelasRestauraveis,
    );
    const caminhoLista = `${dirTemp}/lista_restauracao.txt`;
    const caminhoDadosSql = `${dirTemp}/dados_restauracao.sql`;
    await Deno.writeTextFile(caminhoLista, listaFiltrada);

    const resSqlDados = await executarSubprocessoDeno("pg_restore", [
      "--data-only",
      "--no-owner",
      "--no-privileges",
      `--use-list=${caminhoLista}`,
      `--file=${caminhoDadosSql}`,
      caminhoDumpRestaurar,
    ]);
    assert(
      resSqlDados.sucesso,
      `pg_restore --file falhou: ${DECODER.decode(resSqlDados.stderr)}`,
    );

    // Simula perda total dos dados de usuário antes da restauração
    await executarPsql(
      dbUrl,
      `
      SET LOCAL session_replication_role = 'replica';
      SET LOCAL storage.allow_delete_query = 'true';
      DELETE FROM public.pontos_calibracao_privados WHERE ponto_id = 'cal_e2e_backup_pqc';
      DELETE FROM public.interacoes_comunidade WHERE pico_id = 'br_mg_smoke_backup';
      DELETE FROM public.cadenas WHERE user_id = '${usuario.id}';
      DELETE FROM public.perfis WHERE user_id = '${usuario.id}';
      DELETE FROM auth.users WHERE id = '${usuario.id}';
      DELETE FROM storage.objects WHERE bucket_id = '${BUCKET_STORAGE_FEEDBACK}' AND name = '${chaveAnexoFeedback}';
      `,
      ["--single-transaction"],
    );
    assertEquals(
      await executarPsql(
        dbUrl,
        `SELECT count(*) FROM auth.users WHERE email = '${emailUsuario}';`,
      ),
      "0",
    );

    // Executa o EXATO procedimento do Runbook em transação atômica única (compatível com role postgres sem rolsuper)
    const caminhoScriptRestore = `${dirTemp}/executar_restore.sql`;
    const caminhoDadosSqlPosix = caminhoDadosSql.replaceAll("\\", "/");
    await Deno.writeTextFile(
      caminhoScriptRestore,
      [
        "SET LOCAL session_replication_role = 'replica';",
        "SET LOCAL storage.allow_delete_query = 'true';",
        "DO $$",
        "DECLARE r RECORD;",
        "BEGIN",
        "  FOR r IN",
        "    SELECT schemaname, tablename",
        "    FROM pg_tables",
        "    WHERE schemaname IN ('public', 'auth', 'storage')",
        "      AND NOT (schemaname = 'auth' AND tablename = 'schema_migrations')",
        "      AND NOT (schemaname = 'storage' AND tablename = 'migrations')",
        "      AND has_table_privilege(current_user, format('%I.%I', schemaname, tablename), 'DELETE')",
        "      AND has_table_privilege(current_user, format('%I.%I', schemaname, tablename), 'INSERT')",
        "  LOOP",
        "    EXECUTE format('DELETE FROM %I.%I', r.schemaname, r.tablename);",
        "  END LOOP;",
        "END $$;",
        `\\i '${caminhoDadosSqlPosix}'`,
        "SET LOCAL session_replication_role = 'origin';",
      ].join("\n"),
    );

    const resRestorePg = await executarSubprocessoDeno("psql", [
      dbUrl,
      "--single-transaction",
      "-v",
      "ON_ERROR_STOP=1",
      "-f",
      caminhoScriptRestore,
    ]);
    assert(
      resRestorePg.sucesso,
      `Restauração transacional Postgres falhou: ${DECODER.decode(resRestorePg.stderr)}`,
    );

    // Confirma 100% da integridade linha a linha nas 6 tabelas críticas após restauração
    assertEquals(
      await executarPsql(
        dbUrl,
        `SELECT email FROM auth.users WHERE id = '${usuario.id}';`,
      ),
      emailUsuario,
    );
    assertEquals(
      await executarPsql(
        dbUrl,
        `SELECT autor_id_publico || '|' || autor_nome_publico || '|' || avatar_url FROM public.perfis WHERE user_id = '${usuario.id}';`,
      ),
      `${autorId}|Escalador Backup PQC|https://perfil.arestaclimb.com/${autorId}/avatar.webp`,
    );
    assertEquals(
      await executarPsql(
        dbUrl,
        `SELECT notas_privadas FROM public.cadenas WHERE user_id = '${usuario.id}' AND escalada_uid = 'ViaBackup12345';`,
      ),
      "Cadena sintética E2E PQC",
    );
    assertEquals(
      await executarPsql(
        dbUrl,
        `SELECT texto_comentario FROM public.interacoes_comunidade WHERE pico_id = 'br_mg_smoke_backup';`,
      ),
      "Beta preservado no backup PQC",
    );
    assertEquals(
      await executarPsql(
        dbUrl,
        `SELECT rotulo || '|' || observacoes FROM public.pontos_calibracao_privados WHERE ponto_id = 'cal_e2e_backup_pqc';`,
      ),
      "Ponto Privado Backup E2E|Registro privado E2E PQC",
    );
    assertEquals(
      await executarPsql(
        dbUrl,
        `SELECT count(*) FROM storage.objects WHERE bucket_id = '${BUCKET_STORAGE_FEEDBACK}' AND name = '${chaveAnexoFeedback}';`,
      ),
      "1",
    );

    // 6) RESTAURAÇÃO REAL DO SQLITE/D1 (descriptografa age -> zstd -d -> novo banco SQLite limpo)
    const pastaSnapD1 = await drive.garantirPasta(raiz.id, [
      "snapshots",
      "cloudflare_d1",
    ]);
    const metaSnapD1 = await drive.buscarArquivoPorNome(
      pastaSnapD1,
      `${PREFIXO_SNAPSHOT_D1}2026-12-28${SUFIXO_SNAPSHOT_D1}`,
    );
    assert(metaSnapD1 !== null);
    const bytesD1Sql = await descomprimirBytesComZstd(
      await descriptografarBytesComAge(
        await drive.baixarArquivo(metaSnapD1.id),
        caminhoChavePrivada,
      ),
    );
    const dbD1Restaurado = `${dirTemp}/d1_restaurado.sqlite`;
    const resRestoreD1 = await executarSubprocessoDeno(
      "sqlite3",
      ["-bail", dbD1Restaurado],
      bytesD1Sql,
    );
    assert(
      resRestoreD1.sucesso,
      `Restauração SQLite D1 falhou: ${DECODER.decode(resRestoreD1.stderr)}`,
    );
    const resConsultaD1 = await executarSubprocessoDeno("sqlite3", [
      dbD1Restaurado,
      "SELECT (SELECT count(*) FROM chaves_usuario_fixalog), (SELECT titulo FROM laudos_fixalog WHERE id_sessao='sessao-e2e-1'), (SELECT hash_epub_sha256 FROM versoes_laudo_fixalog WHERE id_sessao='sessao-e2e-1'), (SELECT versao_hash FROM deltas_catalogo);",
    ]);
    assert(resConsultaD1.sucesso);
    assertEquals(
      DECODER.decode(resConsultaD1.stdout).trim(),
      "1|Laudo E2E PQC|hash-epub-e2e|vhash-e2e-1",
    );

    // 7) RESTAURAÇÃO REAL DE OBJETOS (remove fisicamente do Storage local, prova 404->null, restaura do .age e purga emergencial)
    const resDelStorage = await fetch(
      `${supabaseUrl}/storage/v1/object/${BUCKET_STORAGE_FEEDBACK}/${chaveAnexoFeedback}`,
      {
        method: "DELETE",
        headers: {
          apikey: chaveSecreta,
          Authorization: `Bearer ${chaveSecreta}`,
        },
      },
    );
    assertEquals(
      resDelStorage.status,
      200,
      `Falha ao remover objeto físico do Storage local: ${await resDelStorage.clone().text()}`,
    );
    assertEquals(
      await storageReal.baixarObjeto(BUCKET_STORAGE_FEEDBACK, chaveAnexoFeedback),
      null,
    );

    const resRestauracaoObj = await restaurarObjetosDoBackup({
      alvo: "supabase_storage_feedback",
      chave: chaveAnexoFeedback,
      todos: false,
      incluirQuarentena: false,
      caminhoChavePrivada,
      dryRun: false,
      pastaRaizDriveId: raiz.id,
      clienteDrive: drive,
      enviarDestino: (chave, bytes, contentType) =>
        storageReal.enviarObjeto(
          BUCKET_STORAGE_FEEDBACK,
          chave,
          bytes,
          contentType,
        ),
    });
    assertEquals(resRestauracaoObj.restaurados, 1);
    const pngRestaurado = await storageReal.baixarObjeto(
      BUCKET_STORAGE_FEEDBACK,
      chaveAnexoFeedback,
    );
    assertEquals(pngRestaurado, PNG_VALIDO_MINIMO);

    const resPurga = await purgarObjetoEmergencialDrive({
      alvo: "supabase_storage_feedback",
      chave: chaveAnexoFeedback,
      confirmarPurgaPermanente: true,
      dryRun: false,
      pastaRaizDriveId: raiz.id,
      clienteDrive: drive,
    });
    assertEquals(resPurga.arquivosRemovidos, 1);
    assertEquals(resPurga.totalEntradasManifestoRemovidas, 1);
  } finally {
    await Deno.remove(dirTemp, { recursive: true });
  }
});
