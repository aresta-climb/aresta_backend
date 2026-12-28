// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Utilitário CLI local para purga emergencial imediata (pré-30 dias, ex.: CSAM no Fixalog ou
 * ordem judicial) no Google Drive de backups: executa `DELETE` definitivo sem Lixeira sobre
 * todas as cópias em `ativos` e `quarentena`, atualiza `manifesto.json` confirmando
 * `sha256Checksum` e emite resumo de auditoria redigido sem PII (`PMA-0058`).
 */

import { calcularSha256Hex } from "../../supabase/functions/atualizar-dados-dinamicos/publicador_r2_sigv4.ts";
import {
  ClienteGoogleDriveOAuth,
  type InterfaceClienteGoogleDrive,
} from "../compartilhado/cliente_google_drive.ts";
import {
  type AlvoBackupObjetos,
  analisarManifestoBackup,
} from "./manifesto_backup.ts";
import {
  excluirArquivoDriveIdempotente,
  NOME_ARQUIVO_MANIFESTO,
} from "./orquestrador_backups_drive.ts";

const ENCODER_UTF8 = new TextEncoder();
const DECODER_UTF8 = new TextDecoder();
const ALVOS_VALIDOS = new Set<AlvoBackupObjetos>([
  "r2_aresta_perfil",
  "r2_fixalog_laudos",
  "supabase_storage_feedback",
]);

export interface OpcoesCliPurgaEmergencia {
  alvo: AlvoBackupObjetos;
  chave: string;
  confirmarPurgaPermanente: boolean;
  dryRun: boolean;
}

export interface OpcoesPurgarEmergencia extends OpcoesCliPurgaEmergencia {
  pastaRaizDriveId: string;
  clienteDrive: InterfaceClienteGoogleDrive;
  agoraUtc?: Date;
}

export interface ResumoPurgaEmergencia {
  alvo: AlvoBackupObjetos;
  dryRun: boolean;
  sha256Chave: string;
  arquivosRemovidos: number;
  jaAusentesNoDrive: number;
  totalEntradasManifestoRemovidas: number;
}

export interface DependenciasCliPurgaEmergencia {
  clienteDrive?: InterfaceClienteGoogleDrive;
  fetchFn?: typeof fetch;
  agoraUtc?: Date;
  imprimir?: (mensagem: string) => void;
}

/** Interpreta e valida estritamente (Fail-Fast) os argumentos da CLI de purga emergencial. */
export function interpretarArgsPurgaEmergencia(
  args: ReadonlyArray<string>,
): OpcoesCliPurgaEmergencia {
  let alvo = "";
  let chave = "";
  let confirmarPurgaPermanente = false;
  let dryRun = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--alvo") {
      alvo = (args[++i] ?? "").trim();
    } else if (arg.startsWith("--alvo=")) {
      alvo = arg.slice("--alvo=".length).trim();
    } else if (arg === "--chave") {
      chave = (args[++i] ?? "").trim();
    } else if (arg.startsWith("--chave=")) {
      chave = arg.slice("--chave=".length).trim();
    } else if (arg === "--confirmar-purga-permanente") {
      confirmarPurgaPermanente = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else {
      throw new Error(`Argumento desconhecido na purga emergencial: ${arg}`);
    }
  }

  if (!ALVOS_VALIDOS.has(alvo as AlvoBackupObjetos)) {
    throw new Error(
      "--alvo inválido ou ausente (esperado: r2_aresta_perfil, r2_fixalog_laudos ou supabase_storage_feedback).",
    );
  }
  if (!chave) {
    throw new Error(
      "--chave <chave_exata> é obrigatório para a purga emergencial.",
    );
  }
  if (!dryRun && !confirmarPurgaPermanente) {
    throw new Error(
      "Confirmação explícita obrigatória: informe --confirmar-purga-permanente (ou --dry-run para simular).",
    );
  }

  return {
    alvo: alvo as AlvoBackupObjetos,
    chave,
    confirmarPurgaPermanente,
    dryRun,
  };
}

/**
 * Remove definitivamente (sem Lixeira, de forma idempotente em 404) todas as cópias da chave
 * exata em `ativos` e `quarentena`, atualiza `manifesto.json` e retorna auditoria sem PII.
 */
export async function purgarObjetoEmergencialDrive(
  opcoes: OpcoesPurgarEmergencia,
): Promise<ResumoPurgaEmergencia> {
  const pastaAlvoId = await opcoes.clienteDrive.garantirPasta(
    opcoes.pastaRaizDriveId,
    ["objetos", opcoes.alvo],
  );
  const metaManifesto = await opcoes.clienteDrive.buscarArquivoPorNome(
    pastaAlvoId,
    NOME_ARQUIVO_MANIFESTO,
  );
  if (!metaManifesto) {
    throw new Error(
      `Arquivo ${NOME_ARQUIVO_MANIFESTO} não encontrado no Drive para o alvo '${opcoes.alvo}'.`,
    );
  }

  const manifesto = analisarManifestoBackup(
    DECODER_UTF8.decode(
      await opcoes.clienteDrive.baixarArquivo(metaManifesto.id),
    ),
    opcoes.alvo,
  );

  const idsParaPurgar = new Set<string>();
  let totalEntradas = 0;

  const entradaAtiva = manifesto.ativos[opcoes.chave];
  if (entradaAtiva) {
    idsParaPurgar.add(entradaAtiva.drive_file_id);
    totalEntradas++;
  }
  for (const q of manifesto.quarentena) {
    if (q.chave_origem === opcoes.chave) {
      idsParaPurgar.add(q.drive_file_id);
      totalEntradas++;
    }
  }

  if (totalEntradas === 0) {
    throw new Error(
      `Nenhuma entrada encontrada no manifesto de '${opcoes.alvo}' para a chave informada.`,
    );
  }

  const sha256Chave = await calcularSha256Hex(ENCODER_UTF8.encode(opcoes.chave));

  if (opcoes.dryRun) {
    return {
      alvo: opcoes.alvo,
      dryRun: true,
      sha256Chave,
      arquivosRemovidos: 0,
      jaAusentesNoDrive: 0,
      totalEntradasManifestoRemovidas: totalEntradas,
    };
  }

  let arquivosRemovidos = 0;
  let jaAusentesNoDrive = 0;
  for (const fileId of idsParaPurgar) {
    const excluido = await excluirArquivoDriveIdempotente(
      opcoes.clienteDrive,
      fileId,
    );
    if (excluido) {
      arquivosRemovidos++;
    } else {
      jaAusentesNoDrive++;
    }
  }

  delete manifesto.ativos[opcoes.chave];
  manifesto.quarentena = manifesto.quarentena.filter(
    (q) => q.chave_origem !== opcoes.chave,
  );
  manifesto.atualizado_em = (opcoes.agoraUtc ?? new Date()).toISOString();

  const bytesManifesto = ENCODER_UTF8.encode(JSON.stringify(manifesto, null, 2));
  await opcoes.clienteDrive.enviarArquivoResumable({
    pastaPaiId: pastaAlvoId,
    nomeArquivo: NOME_ARQUIVO_MANIFESTO,
    contentType: "application/json",
    bytes: bytesManifesto,
    sha256Esperado: await calcularSha256Hex(bytesManifesto),
  });

  return {
    alvo: opcoes.alvo,
    dryRun: false,
    sha256Chave,
    arquivosRemovidos,
    jaAusentesNoDrive,
    totalEntradasManifestoRemovidas: totalEntradas,
  };
}

function exigirEnvPurga(
  env: Record<string, string | undefined>,
  nome: string,
): string {
  const valor = (env[nome] ?? "").trim();
  if (!valor) {
    throw new Error(
      `Variável obrigatória ausente para purga emergencial: ${nome}.`,
    );
  }
  return valor;
}

/** Entrypoint CLI local de purga emergencial imediata no Google Drive de backups. */
export async function executarCliPurgarEmergencia(
  args: ReadonlyArray<string>,
  env: Record<string, string | undefined> = Deno.env.toObject(),
  deps: DependenciasCliPurgaEmergencia = {},
): Promise<number> {
  const imprimir = deps.imprimir ?? console.log;
  try {
    const opcoesCli = interpretarArgsPurgaEmergencia(args);
    const pastaRaizDriveId = exigirEnvPurga(
      env,
      "GOOGLE_DRIVE_BACKUP_PASTA_RAIZ_ID",
    );
    const clienteDrive = deps.clienteDrive ??
      new ClienteGoogleDriveOAuth({
        clientId: exigirEnvPurga(env, "GOOGLE_DRIVE_BACKUP_CLIENT_ID"),
        clientSecret: exigirEnvPurga(env, "GOOGLE_DRIVE_BACKUP_CLIENT_SECRET"),
        refreshToken: exigirEnvPurga(env, "GOOGLE_DRIVE_BACKUP_REFRESH_TOKEN"),
        fetchFn: deps.fetchFn,
      });

    const resumo = await purgarObjetoEmergencialDrive({
      ...opcoesCli,
      pastaRaizDriveId,
      clienteDrive,
      agoraUtc: deps.agoraUtc,
    });
    imprimir(JSON.stringify(resumo));
    return 0;
  } catch (erro) {
    const detalhe = erro instanceof Error ? erro.message : String(erro);
    imprimir(`Erro na purga emergencial: ${detalhe}`);
    return 1;
  }
}

if (import.meta.main) {
  Deno.exitCode = await executarCliPurgarEmergencia(Deno.args);
}
