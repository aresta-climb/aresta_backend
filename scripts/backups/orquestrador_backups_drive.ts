// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Orquestrador diário dos 5 alvos independentes de backup criptografados em PQC (`age` X-Wing)
 * para o Google Drive (`PMA-0058`):
 * 1. `supabase_postgres` (`pg_dump --format=custom` → `pg_restore --list` → `zstd -3` → `age` PQC → rotação 30d/piso 7)
 * 2. `cloudflare_d1` (`aresta-catalogo` → validação SQLite `:memory:` → `zstd -3` → `age` PQC → rotação 30d/piso 7)
 * 3. `r2_aresta_perfil` (sync incremental + quarentena anti-sobrescrita 30d + alerta em massa)
 * 4. `r2_fixalog_laudos` (prefixo estrito `laudos/` isolando `staging/` + quarentena 30d + alerta >= 1)
 * 5. `supabase_storage_feedback` (`sb_secret_*` lazy via Management API + quarentena 30d + alerta >= 1)
 */

import { calcularSha256Hex } from "../../supabase/functions/atualizar-dados-dinamicos/publicador_r2_sigv4.ts";
import {
  type InterfaceRelatorSentry,
  RelatorSentry,
} from "../../supabase/functions/compartilhado/relator_sentry.ts";
import {
  ClienteGoogleDriveOAuth,
  type InterfaceClienteGoogleDrive,
} from "../compartilhado/cliente_google_drive.ts";
import {
  ClienteR2S3SigV4,
  type InterfaceClienteR2S3,
} from "../compartilhado/cliente_r2_s3.ts";
import {
  ClienteD1ExportHttp,
  type InterfaceClienteD1Export,
  validarDumpSqlD1ComSqlite,
} from "./cliente_d1_export.ts";
import {
  ClienteSentryCrons,
  type InterfaceClienteSentryCrons,
} from "./cliente_sentry_crons.ts";
import {
  ClienteStorageSupabaseHttp,
  type InterfaceClienteStorageSupabase,
  resolverChaveSecretaSupabase,
} from "./cliente_storage_supabase.ts";
import {
  comprimirBytesComZstd,
  criptografarBytesComAge,
  executarSubprocessoDeno,
  type ExecutorComandoSubprocesso,
  interpretarChavesPublicasAgePqc,
} from "./criptografador_age.ts";
import {
  type AlvoBackupObjetos,
  analisarManifestoBackup,
  calcularNomeArquivoDrivePorChave,
  criarManifestoVazio,
  type ManifestoBackupObjetos,
  type ObjetoOrigemSync,
  planejarSincronizacaoObjetos,
  selecionarSnapshotsExpiradosParaRotacao,
} from "./manifesto_backup.ts";

export const SERVICO_SENTRY_BACKUP_DRIVE = "aresta-backend-backup-diario-drive";
export const MONITOR_SLUG_SENTRY_CRON_BACKUP =
  "aresta-backend-backup-diario-drive";
export const CRON_BACKUP_DIARIO_UTC = "0 5 * * *";
export const MARGEM_CHECKIN_SENTRY_MINUTOS = 120;
export const DURACAO_MAXIMA_SENTRY_MINUTOS = 60;

export const BUCKET_R2_PERFIL = "aresta-perfil";
export const BUCKET_R2_FIXALOG_LAUDOS = "fixalog-laudos";
export const PREFIXO_R2_FIXALOG_LAUDOS = "laudos/";
export const BUCKET_STORAGE_FEEDBACK = "feedback_anexos";

export const PREFIXO_SNAPSHOT_POSTGRES = "supabase_pg_";
export const SUFIXO_SNAPSHOT_POSTGRES = ".dump.zst.age";
export const PREFIXO_SNAPSHOT_D1 = "d1_aresta_catalogo_";
export const SUFIXO_SNAPSHOT_D1 = ".sql.zst.age";
export const NOME_ARQUIVO_MANIFESTO = "manifesto.json";

const ENCODER_UTF8 = new TextEncoder();
const DECODER_UTF8 = new TextDecoder();

export type AlvoBackupDiario =
  | "supabase_postgres"
  | "cloudflare_d1"
  | AlvoBackupObjetos;

export interface ResultadoAlvoBackup {
  alvo: AlvoBackupDiario;
  sucesso: boolean;
  dryRun: boolean;
  detalhes: string;
  erro?: string;
}

export interface ResumoOrquestracaoBackups {
  sucessoTotal: boolean;
  dataUtc: string;
  dryRun: boolean;
  resultados: ResultadoAlvoBackup[];
  falhas: ResultadoAlvoBackup[];
}

interface AdaptadorOrigemObjetos {
  listar(): Promise<ObjetoOrigemSync[]>;
  baixar(chave: string): Promise<Uint8Array | null>;
}

export interface OpcoesOrquestrarBackups {
  pastaRaizDriveId: string;
  chavesPublicasAgeTexto: string;
  postgresDbUrl: string;
  clienteDrive: InterfaceClienteGoogleDrive;
  clienteD1: InterfaceClienteD1Export;
  clienteR2: InterfaceClienteR2S3;
  obterClienteStorage: () => Promise<InterfaceClienteStorageSupabase>;
  relatorSentry: InterfaceRelatorSentry;
  clienteSentryCrons: InterfaceClienteSentryCrons;
  dsnSentry?: string;
  ambienteSentry?: string;
  executarComando?: ExecutorComandoSubprocesso;
  agoraUtc?: Date;
  dryRun?: boolean;
}

export interface DependenciasCliOrquestrador {
  clienteDrive?: InterfaceClienteGoogleDrive;
  clienteD1?: InterfaceClienteD1Export;
  clienteR2?: InterfaceClienteR2S3;
  obterClienteStorage?: () => Promise<InterfaceClienteStorageSupabase>;
  relatorSentry?: InterfaceRelatorSentry;
  clienteSentryCrons?: InterfaceClienteSentryCrons;
  executarComando?: ExecutorComandoSubprocesso;
  fetchFn?: typeof fetch;
  agoraUtc?: Date;
  imprimir?: (mensagem: string) => void;
}

/**
 * Remove `dbUrl` literal e qualquer URI `postgres://` / `postgresql://` de mensagens de erro
 * ou `stderr` do `pg_dump`/`pg_restore` antes de registrar logs ou enviar ao Sentry.
 */
export function sanitizarCredenciaisPostgres(
  texto: string,
  dbUrl?: string,
): string {
  let resultado = texto;
  const limpa = dbUrl?.trim();
  if (limpa) {
    resultado = resultado.split(limpa).join("[URL-POSTGRES-REDIGIDA]");
  }
  return resultado.replace(
    /postgres(?:ql)?:\/\/[^\s'"]+/gi,
    "[URL-POSTGRES-REDIGIDA]",
  );
}

/**
 * Remove entradas `TABLE DATA` e `SEQUENCE SET` das tabelas internas de controle de migração
 * (`auth.schema_migrations`, `storage.migrations`, `supabase_migrations.*`) e tabelas internas
 * somente-leitura do Storage (`storage.buckets_vectors`, `storage.vector_indexes`,
 * `storage.buckets_analytics`) da listagem de `pg_restore --list`, permitindo restauração limpa
 * pós-`supabase db push`/`reset`. Quando `tabelasRestauraveis` (`"schema.tabela"`) é informado,
 * filtra também qualquer `TABLE DATA` fora do conjunto com privilégio `INSERT`+`DELETE`.
 */
export function filtrarListaRestauracaoPostgres(
  listagemPgRestore: string,
  tabelasRestauraveis?: ReadonlySet<string>,
): string {
  const regexIgnorar =
    /\b(?:TABLE DATA|SEQUENCE SET)\s+(?:auth\s+schema_migrations|storage\s+(?:migrations|buckets_vectors|vector_indexes|buckets_analytics)|supabase_migrations\s+\S+)\b/;
  const regexTableData = /\bTABLE DATA\s+(\S+)\s+(\S+)\b/;
  return listagemPgRestore
    .split(/\r?\n/)
    .filter((linha) => {
      if (regexIgnorar.test(linha)) return false;
      if (tabelasRestauraveis) {
        const match = regexTableData.exec(linha);
        if (match && !tabelasRestauraveis.has(`${match[1]}.${match[2]}`)) {
          return false;
        }
      }
      return true;
    })
    .join("\n");
}

/** Indica se o erro devolvido pelo cliente Google Drive corresponde a arquivo já ausente (`404`). */
export function ehErroArquivoAusenteDrive(erro: unknown): boolean {
  const msg = erro instanceof Error ? erro.message : String(erro);
  return msg.includes("HTTP 404") || msg.includes("não encontrado");
}

/**
 * Executa exclusão definitiva sem Lixeira de forma idempotente: trata `404`/já ausente como
 * já purgado (evitando deadlock pós-falha parcial antes da gravação de `manifesto.json`),
 * mas mantém erros reais (`401`/`403`/`5xx`) como Fail-Fast.
 */
export async function excluirArquivoDriveIdempotente(
  clienteDrive: InterfaceClienteGoogleDrive,
  fileId: string,
): Promise<boolean> {
  try {
    await clienteDrive.excluirArquivoDefinitivamente(fileId);
    return true;
  } catch (erro) {
    if (ehErroArquivoAusenteDrive(erro)) {
      return false;
    }
    throw erro;
  }
}

/**
 * Executa `pg_dump --format=custom --compress=0` dos schemas de negócio (`public`, `auth`,
 * `storage`, `supabase_migrations`), valida integridade via `pg_restore --list` exigindo
 * `TABLE DATA public perfis` e `TABLE DATA auth users`, e retorna os bytes do dump.
 */
export async function executarDumpPostgres(opcoes: {
  dbUrl: string;
  executarComando?: ExecutorComandoSubprocesso;
}): Promise<Uint8Array> {
  const dbUrl = opcoes.dbUrl.trim();
  if (!dbUrl) {
    throw new Error(
      "SUPABASE_DB_POOLER_URL é obrigatório para executar pg_dump.",
    );
  }
  const executar = opcoes.executarComando ?? executarSubprocessoDeno;
  const dirTemp = await Deno.makeTempDir({ prefix: "aresta_pg_dump_" });
  const arquivoDump = `${dirTemp}/supabase_pg.dump`;

  try {
    const resDump = await executar("pg_dump", [
      "--format=custom",
      "--compress=0",
      "--no-owner",
      "--no-privileges",
      "--schema=public",
      "--schema=auth",
      "--schema=storage",
      "--schema=supabase_migrations",
      `--file=${arquivoDump}`,
      dbUrl,
    ]);
    if (!resDump.sucesso) {
      const detalhe = sanitizarCredenciaisPostgres(
        DECODER_UTF8.decode(resDump.stderr).trim(),
        dbUrl,
      );
      throw new Error(
        `Falha ao executar pg_dump (exit ${resDump.codigo}): ${detalhe}`,
      );
    }

    const bytesDump = await Deno.readFile(arquivoDump);
    if (bytesDump.byteLength === 0) {
      throw new Error("Dump do Supabase PostgreSQL gerado com 0 bytes (vazio).");
    }

    const resLista = await executar("pg_restore", ["--list", arquivoDump]);
    if (!resLista.sucesso) {
      const detalhe = sanitizarCredenciaisPostgres(
        DECODER_UTF8.decode(resLista.stderr).trim(),
        dbUrl,
      );
      throw new Error(
        `Falha ao validar dump com pg_restore --list (exit ${resLista.codigo}): ${detalhe}`,
      );
    }

    const listagem = DECODER_UTF8.decode(resLista.stdout);
    if (
      !listagem.includes("TABLE DATA public perfis") ||
      !listagem.includes("TABLE DATA auth users")
    ) {
      throw new Error(
        "Dump do Supabase PostgreSQL incompleto: listagem pg_restore --list não contém TABLE DATA public perfis e TABLE DATA auth users.",
      );
    }

    return bytesDump;
  } finally {
    await Deno.remove(dirTemp, { recursive: true });
  }
}

async function executarBackupSnapshotBanco(opcoes: {
  alvo: "supabase_postgres" | "cloudflare_d1";
  prefixoArquivo: string;
  sufixoArquivo: string;
  dataUtc: string;
  agoraUtc: Date;
  dryRun: boolean;
  pastaRaizDriveId: string;
  chavesPublicas: ReadonlyArray<string>;
  clienteDrive: InterfaceClienteGoogleDrive;
  executarComando: ExecutorComandoSubprocesso;
  extrairBytesValidados: () => Promise<Uint8Array>;
}): Promise<string> {
  const bytesBrutos = await opcoes.extrairBytesValidados();
  const bytesZst = await comprimirBytesComZstd(bytesBrutos, {
    executarComando: opcoes.executarComando,
  });
  const bytesAge = await criptografarBytesComAge(
    bytesZst,
    opcoes.chavesPublicas,
    { executarComando: opcoes.executarComando },
  );
  const nomeArquivo = `${opcoes.prefixoArquivo}${opcoes.dataUtc}${opcoes.sufixoArquivo}`;

  if (opcoes.dryRun) {
    return `dry-run: ${nomeArquivo} validado (${bytesBrutos.byteLength} B -> ${bytesAge.byteLength} B .age)`;
  }

  const pastaDestinoId = await opcoes.clienteDrive.garantirPasta(
    opcoes.pastaRaizDriveId,
    ["snapshots", opcoes.alvo],
  );
  const shaAge = await calcularSha256Hex(bytesAge);
  await opcoes.clienteDrive.enviarArquivoResumable({
    pastaPaiId: pastaDestinoId,
    nomeArquivo,
    contentType: "application/octet-stream",
    bytes: bytesAge,
    sha256Esperado: shaAge,
  });

  // Rotação 30 dias com piso mínimo de 7 íntegros somente após upload verificado
  const arquivos = await opcoes.clienteDrive.listarArquivosEmPasta(
    pastaDestinoId,
  );
  const expirados = selecionarSnapshotsExpiradosParaRotacao(
    arquivos,
    opcoes.prefixoArquivo,
    opcoes.sufixoArquivo,
    opcoes.agoraUtc,
  );
  for (const exp of expirados) {
    await excluirArquivoDriveIdempotente(opcoes.clienteDrive, exp.id);
  }

  return `${nomeArquivo} enviado (${bytesAge.byteLength} B, ${expirados.length} expirado(s) removido(s))`;
}

async function sincronizarAlvoObjetosNoDrive(opcoes: {
  alvo: AlvoBackupObjetos;
  dataUtc: string;
  agoraUtc: Date;
  dryRun: boolean;
  pastaRaizDriveId: string;
  chavesPublicas: ReadonlyArray<string>;
  clienteDrive: InterfaceClienteGoogleDrive;
  obterOrigem: () => Promise<AdaptadorOrigemObjetos>;
  relatorSentry: InterfaceRelatorSentry;
  dsnSentry?: string;
  ambienteSentry: string;
  executarComando: ExecutorComandoSubprocesso;
}): Promise<string> {
  const origem = await opcoes.obterOrigem();
  const objetosAtuais = await origem.listar();

  const pastaAlvoId = await opcoes.clienteDrive.garantirPasta(
    opcoes.pastaRaizDriveId,
    ["objetos", opcoes.alvo],
  );
  const metaManifesto = await opcoes.clienteDrive.buscarArquivoPorNome(
    pastaAlvoId,
    NOME_ARQUIVO_MANIFESTO,
  );
  const manifestoAnterior: ManifestoBackupObjetos = metaManifesto
    ? analisarManifestoBackup(
      DECODER_UTF8.decode(
        await opcoes.clienteDrive.baixarArquivo(metaManifesto.id),
      ),
      opcoes.alvo,
    )
    : criarManifestoVazio(opcoes.alvo, opcoes.agoraUtc.toISOString());

  const plano = planejarSincronizacaoObjetos({
    alvo: opcoes.alvo,
    manifestoAnterior,
    objetosAtuais,
    agoraUtc: opcoes.agoraUtc,
  });

  if (opcoes.dryRun) {
    return `dry-run: ${plano.novosOuAlterados.length} novo(s)/alterado(s), ${plano.substituidosParaQuarentena.length} substituído(s), ${plano.removidosParaQuarentena.length} removido(s), ${plano.expiradosQuarentenaParaPurgar.length} expirado(s)`;
  }

  const pastaAtivosId = await opcoes.clienteDrive.garantirPasta(pastaAlvoId, [
    "ativos",
  ]);
  const precisaQuarentena = plano.substituidosParaQuarentena.length > 0 ||
    plano.removidosParaQuarentena.length > 0;
  const pastaQuarentenaDiaId = precisaQuarentena
    ? await opcoes.clienteDrive.garantirPasta(pastaAlvoId, [
      "_quarentena",
      opcoes.dataUtc,
    ])
    : "";

  const idsEmAtivos = new Set(
    (await opcoes.clienteDrive.listarArquivosEmPasta(pastaAtivosId)).map((a) =>
      a.id
    ),
  );
  const novoManifesto: ManifestoBackupObjetos = {
    versao_schema: 1,
    alvo: opcoes.alvo,
    atualizado_em: opcoes.agoraUtc.toISOString(),
    ativos: { ...manifestoAnterior.ativos },
    quarentena: [...manifestoAnterior.quarentena],
  };

  const registrarNaQuarentena = (entrada: {
    chaveOrigem: string;
    anterior: ManifestoBackupObjetos["ativos"][string];
    motivo: "removido_na_origem" | "substituido_na_origem";
  }) => {
    const jaExiste = novoManifesto.quarentena.some(
      (q) => q.drive_file_id === entrada.anterior.drive_file_id,
    );
    if (!jaExiste) {
      novoManifesto.quarentena.push({
        chave_origem: entrada.chaveOrigem,
        drive_file_id: entrada.anterior.drive_file_id,
        nome_arquivo_drive: entrada.anterior.nome_arquivo_drive,
        sha256_origem: entrada.anterior.sha256_origem,
        sha256_age: entrada.anterior.sha256_age,
        quarentena_em: opcoes.dataUtc,
        motivo: entrada.motivo,
      });
    }
  };

  // 1) Move substituídos para quarentena ANTES de enviar novos .age (anti-sobrescrita)
  for (const item of plano.substituidosParaQuarentena) {
    if (idsEmAtivos.has(item.anterior.drive_file_id)) {
      await opcoes.clienteDrive.moverArquivo(
        item.anterior.drive_file_id,
        pastaAtivosId,
        pastaQuarentenaDiaId,
      );
      idsEmAtivos.delete(item.anterior.drive_file_id);
    }
    registrarNaQuarentena(item);
  }

  // 2) Baixa, criptografa e envia novos ou alterados para ativos/
  for (const obj of plano.novosOuAlterados) {
    const bytesOrigem = await origem.baixar(obj.chave);
    if (bytesOrigem === null) {
      throw new Error(
        `Objeto '${obj.chave}' listado em '${opcoes.alvo}' não encontrado durante o download.`,
      );
    }
    const shaOrigem = await calcularSha256Hex(bytesOrigem);
    const bytesAge = await criptografarBytesComAge(
      bytesOrigem,
      opcoes.chavesPublicas,
      { executarComando: opcoes.executarComando },
    );
    const shaAge = await calcularSha256Hex(bytesAge);
    const nomeDrive = await calcularNomeArquivoDrivePorChave(obj.chave);
    const enviado = await opcoes.clienteDrive.enviarArquivoResumable({
      pastaPaiId: pastaAtivosId,
      nomeArquivo: nomeDrive,
      contentType: "application/octet-stream",
      bytes: bytesAge,
      sha256Esperado: shaAge,
    });
    novoManifesto.ativos[obj.chave] = {
      drive_file_id: enviado.id,
      nome_arquivo_drive: nomeDrive,
      etag_origem: obj.etag,
      tamanho_origem_bytes: bytesOrigem.byteLength,
      sha256_origem: shaOrigem,
      sha256_age: shaAge,
      enviado_em: opcoes.agoraUtc.toISOString(),
    };
  }

  // 3) Move removidos na origem para _quarentena/AAAA-MM-DD/
  for (const item of plano.removidosParaQuarentena) {
    if (idsEmAtivos.has(item.anterior.drive_file_id)) {
      await opcoes.clienteDrive.moverArquivo(
        item.anterior.drive_file_id,
        pastaAtivosId,
        pastaQuarentenaDiaId,
      );
      idsEmAtivos.delete(item.anterior.drive_file_id);
    }
    delete novoManifesto.ativos[item.chaveOrigem];
    registrarNaQuarentena(item);
  }

  // 4) Purga definitiva (sem Lixeira, idempotente em 404) de quarentena > 30 dias
  const idsExpirados = new Set<string>();
  for (const exp of plano.expiradosQuarentenaParaPurgar) {
    await excluirArquivoDriveIdempotente(
      opcoes.clienteDrive,
      exp.drive_file_id,
    );
    idsExpirados.add(exp.drive_file_id);
  }
  novoManifesto.quarentena = novoManifesto.quarentena.filter(
    (q) => !idsExpirados.has(q.drive_file_id),
  );

  // 5) Persiste manifesto.json SOMENTE após confirmação de todos os uploads e mutações
  const bytesManifesto = ENCODER_UTF8.encode(
    JSON.stringify(novoManifesto, null, 2),
  );
  await opcoes.clienteDrive.enviarArquivoResumable({
    pastaPaiId: pastaAlvoId,
    nomeArquivo: NOME_ARQUIVO_MANIFESTO,
    contentType: "application/json",
    bytes: bytesManifesto,
    sha256Esperado: await calcularSha256Hex(bytesManifesto),
  });

  // 6) Alerta calibrado de remoção anômala no Sentry (zero PII)
  if (plano.dispararAlertaRemocao && plano.motivoAlerta) {
    await opcoes.relatorSentry.relatarErro(new Error(plano.motivoAlerta), {
      dsn: opcoes.dsnSentry,
      servico: SERVICO_SENTRY_BACKUP_DRIVE,
      ambiente: opcoes.ambienteSentry,
      nivel: "warning",
      tags: { alvo: opcoes.alvo, tipo_alerta: "remocao_quarentena" },
      extras: {
        removidos: plano.removidosParaQuarentena.length,
        substituidos: plano.substituidosParaQuarentena.length,
        dataUtc: opcoes.dataUtc,
      },
    });
  }

  return `${plano.novosOuAlterados.length} enviado(s), ${plano.substituidosParaQuarentena.length} substituído(s), ${plano.removidosParaQuarentena.length} quarentena, ${plano.expiradosQuarentenaParaPurgar.length} expurgado(s)`;
}

/**
 * Orquestra os 5 alvos independentes de backup PQC com isolamento total de falhas por alvo,
 * check-in Sentry Crons (`in_progress` → `ok`/`error`) e alertas calibrados no Sentry.
 */
export async function orquestrarBackupsDiariosDrive(
  opcoes: OpcoesOrquestrarBackups,
): Promise<ResumoOrquestracaoBackups> {
  const chavesPublicas = interpretarChavesPublicasAgePqc(
    opcoes.chavesPublicasAgeTexto,
  );
  const agoraUtc = opcoes.agoraUtc ?? new Date();
  const dataUtc = agoraUtc.toISOString().slice(0, 10);
  const dryRun = opcoes.dryRun ?? false;
  const ambienteSentry = opcoes.ambienteSentry ?? "producao";
  const executarComando = opcoes.executarComando ?? executarSubprocessoDeno;
  const checkInId = crypto.randomUUID().replace(/-/g, "");
  const inicioMs = Date.now();

  const monitorConfig = {
    schedule: { type: "crontab" as const, value: CRON_BACKUP_DIARIO_UTC },
    checkinMarginMinutos: MARGEM_CHECKIN_SENTRY_MINUTOS,
    maxRuntimeMinutos: DURACAO_MAXIMA_SENTRY_MINUTOS,
    timezone: "Etc/UTC",
  };

  if (!dryRun) {
    await opcoes.clienteSentryCrons.enviarCheckIn({
      dsn: opcoes.dsnSentry,
      monitorSlug: MONITOR_SLUG_SENTRY_CRON_BACKUP,
      checkInId,
      status: "in_progress",
      ambiente: ambienteSentry,
      monitorConfig,
    });
  }

  const tarefas: Array<{
    alvo: AlvoBackupDiario;
    executar: () => Promise<string>;
  }> = [
    {
      alvo: "supabase_postgres",
      executar: () =>
        executarBackupSnapshotBanco({
          alvo: "supabase_postgres",
          prefixoArquivo: PREFIXO_SNAPSHOT_POSTGRES,
          sufixoArquivo: SUFIXO_SNAPSHOT_POSTGRES,
          dataUtc,
          agoraUtc,
          dryRun,
          pastaRaizDriveId: opcoes.pastaRaizDriveId,
          chavesPublicas,
          clienteDrive: opcoes.clienteDrive,
          executarComando,
          extrairBytesValidados: () =>
            executarDumpPostgres({
              dbUrl: opcoes.postgresDbUrl,
              executarComando,
            }),
        }),
    },
    {
      alvo: "cloudflare_d1",
      executar: () =>
        executarBackupSnapshotBanco({
          alvo: "cloudflare_d1",
          prefixoArquivo: PREFIXO_SNAPSHOT_D1,
          sufixoArquivo: SUFIXO_SNAPSHOT_D1,
          dataUtc,
          agoraUtc,
          dryRun,
          pastaRaizDriveId: opcoes.pastaRaizDriveId,
          chavesPublicas,
          clienteDrive: opcoes.clienteDrive,
          executarComando,
          extrairBytesValidados: async () => {
            const sqlBytes = await opcoes.clienteD1.exportarBancoSql();
            await validarDumpSqlD1ComSqlite(sqlBytes, { executarComando });
            return sqlBytes;
          },
        }),
    },
    {
      alvo: "r2_aresta_perfil",
      executar: () =>
        sincronizarAlvoObjetosNoDrive({
          alvo: "r2_aresta_perfil",
          dataUtc,
          agoraUtc,
          dryRun,
          pastaRaizDriveId: opcoes.pastaRaizDriveId,
          chavesPublicas,
          clienteDrive: opcoes.clienteDrive,
          relatorSentry: opcoes.relatorSentry,
          dsnSentry: opcoes.dsnSentry,
          ambienteSentry,
          executarComando,
          obterOrigem: () =>
            Promise.resolve({
              listar: () =>
                opcoes.clienteR2.listarObjetos(BUCKET_R2_PERFIL, ""),
              baixar: (chave) =>
                opcoes.clienteR2.baixarObjeto(BUCKET_R2_PERFIL, chave),
            }),
        }),
    },
    {
      alvo: "r2_fixalog_laudos",
      executar: () =>
        sincronizarAlvoObjetosNoDrive({
          alvo: "r2_fixalog_laudos",
          dataUtc,
          agoraUtc,
          dryRun,
          pastaRaizDriveId: opcoes.pastaRaizDriveId,
          chavesPublicas,
          clienteDrive: opcoes.clienteDrive,
          relatorSentry: opcoes.relatorSentry,
          dsnSentry: opcoes.dsnSentry,
          ambienteSentry,
          executarComando,
          obterOrigem: () =>
            Promise.resolve({
              // Prefixo estrito "laudos/" isola chunks efêmeros de upload multipart em "staging/"
              listar: () =>
                opcoes.clienteR2.listarObjetos(
                  BUCKET_R2_FIXALOG_LAUDOS,
                  PREFIXO_R2_FIXALOG_LAUDOS,
                ),
              baixar: (chave) =>
                opcoes.clienteR2.baixarObjeto(BUCKET_R2_FIXALOG_LAUDOS, chave),
            }),
        }),
    },
    {
      alvo: "supabase_storage_feedback",
      executar: () =>
        sincronizarAlvoObjetosNoDrive({
          alvo: "supabase_storage_feedback",
          dataUtc,
          agoraUtc,
          dryRun,
          pastaRaizDriveId: opcoes.pastaRaizDriveId,
          chavesPublicas,
          clienteDrive: opcoes.clienteDrive,
          relatorSentry: opcoes.relatorSentry,
          dsnSentry: opcoes.dsnSentry,
          ambienteSentry,
          executarComando,
          obterOrigem: async () => {
            const clienteStorage = await opcoes.obterClienteStorage();
            return {
              listar: () =>
                clienteStorage.listarObjetos(BUCKET_STORAGE_FEEDBACK, ""),
              baixar: (chave) =>
                clienteStorage.baixarObjeto(BUCKET_STORAGE_FEEDBACK, chave),
            };
          },
        }),
    },
  ];

  const resultados: ResultadoAlvoBackup[] = [];
  for (const tarefa of tarefas) {
    try {
      const detalhes = await tarefa.executar();
      resultados.push({ alvo: tarefa.alvo, sucesso: true, dryRun, detalhes });
    } catch (erro) {
      const mensagemLimpa = sanitizarCredenciaisPostgres(
        erro instanceof Error ? erro.message : String(erro),
        opcoes.postgresDbUrl,
      );
      await opcoes.relatorSentry.relatarErro(new Error(mensagemLimpa), {
        dsn: opcoes.dsnSentry,
        servico: SERVICO_SENTRY_BACKUP_DRIVE,
        ambiente: ambienteSentry,
        nivel: "error",
        tags: { alvo: tarefa.alvo },
        extras: { dataUtc, dryRun },
      });
      resultados.push({
        alvo: tarefa.alvo,
        sucesso: false,
        dryRun,
        detalhes: "falha isolada no alvo",
        erro: mensagemLimpa,
      });
    }
  }

  const falhas = resultados.filter((r) => !r.sucesso);
  const sucessoTotal = falhas.length === 0;

  if (!dryRun) {
    const duracaoSegundos = Math.max(0, (Date.now() - inicioMs) / 1000);
    await opcoes.clienteSentryCrons.enviarCheckIn({
      dsn: opcoes.dsnSentry,
      monitorSlug: MONITOR_SLUG_SENTRY_CRON_BACKUP,
      checkInId,
      status: sucessoTotal ? "ok" : "error",
      ambiente: ambienteSentry,
      duracaoSegundos,
      monitorConfig,
    });
  }

  return { sucessoTotal, dataUtc, dryRun, resultados, falhas };
}

function exigirVariavel(
  env: Record<string, string | undefined>,
  nome: string,
): string {
  const valor = (env[nome] ?? "").trim();
  if (!valor) {
    throw new Error(
      `Variável de ambiente obrigatória ausente para backup PQC: ${nome}.`,
    );
  }
  return valor;
}

/**
 * Entrypoint CLI do workflow diário de backups PQC (`backup-diario-google-drive.yml`).
 * Lê exclusivamente variáveis isoladas de backup sem nenhum fallback para Data Lake ou JWT legado.
 */
export async function executarCliOrquestradorBackups(
  args: ReadonlyArray<string>,
  env: Record<string, string | undefined> = Deno.env.toObject(),
  deps: DependenciasCliOrquestrador = {},
): Promise<number> {
  const dryRun = args.includes("--dry-run") ||
    (env.DRY_RUN ?? "").trim().toLowerCase() === "true";
  const relatorSentry = deps.relatorSentry ?? new RelatorSentry();
  const clienteSentryCrons = deps.clienteSentryCrons ??
    new ClienteSentryCrons();
  const dsnSentry = (env.SENTRY_DSN ?? "").trim() || undefined;
  const ambienteSentry = (env.SENTRY_ENVIRONMENT ?? "").trim() || "producao";
  const imprimir = deps.imprimir ?? console.log;

  try {
    const pastaRaizDriveId = exigirVariavel(
      env,
      "GOOGLE_DRIVE_BACKUP_PASTA_RAIZ_ID",
    );
    const chavesPublicasAgeTexto = exigirVariavel(
      env,
      "BACKUP_AGE_PUBLIC_KEYS",
    );
    const postgresDbUrl = exigirVariavel(env, "SUPABASE_DB_POOLER_URL");

    const clienteDrive = deps.clienteDrive ??
      new ClienteGoogleDriveOAuth({
        clientId: exigirVariavel(env, "GOOGLE_DRIVE_BACKUP_CLIENT_ID"),
        clientSecret: exigirVariavel(env, "GOOGLE_DRIVE_BACKUP_CLIENT_SECRET"),
        refreshToken: exigirVariavel(env, "GOOGLE_DRIVE_BACKUP_REFRESH_TOKEN"),
        fetchFn: deps.fetchFn,
      });

    const clienteD1 = deps.clienteD1 ??
      new ClienteD1ExportHttp({
        accountId: exigirVariavel(env, "CLOUDFLARE_ACCOUNT_ID"),
        databaseId: exigirVariavel(env, "CLOUDFLARE_CATALOGO_D1_DATABASE_ID"),
        apiToken: exigirVariavel(env, "CLOUDFLARE_BACKUP_D1_API_TOKEN"),
        fetchFn: deps.fetchFn,
      });

    const clienteR2 = deps.clienteR2 ??
      new ClienteR2S3SigV4({
        accountId: exigirVariavel(env, "R2_BACKUP_ACCOUNT_ID"),
        accessKeyId: exigirVariavel(env, "R2_BACKUP_ACCESS_KEY_ID"),
        secretAccessKey: exigirVariavel(env, "R2_BACKUP_SECRET_ACCESS_KEY"),
        fetchFn: deps.fetchFn,
      });

    // Resolução lazy de sb_secret_* dentro do isolamento do Alvo 5
    const obterClienteStorage = deps.obterClienteStorage ??
      (async (): Promise<InterfaceClienteStorageSupabase> => {
        const accessToken = exigirVariavel(env, "SUPABASE_ACCESS_TOKEN");
        const projectId = exigirVariavel(env, "SUPABASE_PROJECT_ID");
        const urlSupabase = (env.SUPABASE_URL ?? "").trim() ||
          `https://${projectId}.supabase.co`;
        const chaveSecreta = await resolverChaveSecretaSupabase({
          accessToken,
          projectId,
          fetchFn: deps.fetchFn,
        });
        return new ClienteStorageSupabaseHttp({
          urlSupabase,
          chaveSecreta,
          fetchFn: deps.fetchFn,
        });
      });

    const resumo = await orquestrarBackupsDiariosDrive({
      pastaRaizDriveId,
      chavesPublicasAgeTexto,
      postgresDbUrl,
      clienteDrive,
      clienteD1,
      clienteR2,
      obterClienteStorage,
      relatorSentry,
      clienteSentryCrons,
      dsnSentry,
      ambienteSentry,
      executarComando: deps.executarComando,
      agoraUtc: deps.agoraUtc,
      dryRun,
    });

    imprimir(JSON.stringify(resumo));
    return resumo.sucessoTotal ? 0 : 1;
  } catch (erro) {
    const mensagemLimpa = sanitizarCredenciaisPostgres(
      erro instanceof Error ? erro.message : String(erro),
      env.SUPABASE_DB_POOLER_URL,
    );
    await relatorSentry.relatarErro(new Error(mensagemLimpa), {
      dsn: dsnSentry,
      servico: SERVICO_SENTRY_BACKUP_DRIVE,
      ambiente: ambienteSentry,
      nivel: "fatal",
      tags: { etapa: "configuracao_cli" },
    });
    if (!dryRun) {
      await clienteSentryCrons.enviarCheckIn({
        dsn: dsnSentry,
        monitorSlug: MONITOR_SLUG_SENTRY_CRON_BACKUP,
        checkInId: crypto.randomUUID().replace(/-/g, ""),
        status: "error",
        ambiente: ambienteSentry,
      });
    }
    imprimir(`Erro fatal no orquestrador de backups PQC: ${mensagemLimpa}`);
    return 1;
  }
}

if (import.meta.main) {
  Deno.exitCode = await executarCliOrquestradorBackups(Deno.args);
}
