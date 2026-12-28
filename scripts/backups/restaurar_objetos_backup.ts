// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Utilitário CLI local para restauração integral ou seletiva de objetos criptografados em
 * `age` PQC (`r2_aresta_perfil`, `r2_fixalog_laudos` e `supabase_storage_feedback`) a partir
 * do `manifesto.json` no Google Drive, com dupla verificação de SHA-256 (`PMA-0058`).
 */

import { calcularSha256Hex } from "../../supabase/functions/atualizar-dados-dinamicos/publicador_r2_sigv4.ts";
import {
  ClienteGoogleDriveOAuth,
  type InterfaceClienteGoogleDrive,
} from "../compartilhado/cliente_google_drive.ts";
import {
  ClienteR2S3SigV4,
  type InterfaceClienteR2S3,
} from "../compartilhado/cliente_r2_s3.ts";
import {
  ClienteStorageSupabaseHttp,
  type InterfaceClienteStorageSupabase,
  resolverChaveSecretaSupabase,
} from "./cliente_storage_supabase.ts";
import {
  descriptografarBytesComAge,
  executarSubprocessoDeno,
  type ExecutorComandoSubprocesso,
} from "./criptografador_age.ts";
import {
  type AlvoBackupObjetos,
  analisarManifestoBackup,
} from "./manifesto_backup.ts";
import {
  BUCKET_R2_FIXALOG_LAUDOS,
  BUCKET_R2_PERFIL,
  BUCKET_STORAGE_FEEDBACK,
  NOME_ARQUIVO_MANIFESTO,
} from "./orquestrador_backups_drive.ts";

const DECODER_UTF8 = new TextDecoder();
const ALVOS_VALIDOS = new Set<AlvoBackupObjetos>([
  "r2_aresta_perfil",
  "r2_fixalog_laudos",
  "supabase_storage_feedback",
]);

export interface OpcoesCliRestauracao {
  alvo: AlvoBackupObjetos;
  chave?: string;
  todos: boolean;
  incluirQuarentena: boolean;
  caminhoChavePrivada: string;
  dryRun: boolean;
}

export interface OpcoesRestaurarObjetos extends OpcoesCliRestauracao {
  pastaRaizDriveId: string;
  clienteDrive: InterfaceClienteGoogleDrive;
  enviarDestino: (
    chave: string,
    bytes: Uint8Array,
    contentType: string,
  ) => Promise<void>;
  executarComando?: ExecutorComandoSubprocesso;
}

export interface ResumoRestauracaoObjetos {
  alvo: AlvoBackupObjetos;
  dryRun: boolean;
  totalSelecionados: number;
  restaurados: number;
}

export interface DependenciasCliRestauracao {
  clienteDrive?: InterfaceClienteGoogleDrive;
  clienteR2?: InterfaceClienteR2S3;
  clienteStorage?: InterfaceClienteStorageSupabase;
  executarComando?: ExecutorComandoSubprocesso;
  fetchFn?: typeof fetch;
  imprimir?: (mensagem: string) => void;
}

/** Infere o `Content-Type` compatível com R2 e Supabase Storage a partir da extensão da chave. */
export function inferirContentTypePorChave(chave: string): string {
  const limpa = chave.trim().toLowerCase();
  if (limpa.endsWith(".webp")) return "image/webp";
  if (limpa.endsWith(".png")) return "image/png";
  if (limpa.endsWith(".jpg") || limpa.endsWith(".jpeg")) return "image/jpeg";
  if (limpa.endsWith(".epub")) return "application/epub+zip";
  if (limpa.endsWith(".pdf")) return "application/pdf";
  return "application/octet-stream";
}

/** Interpreta e valida estritamente (Fail-Fast) os argumentos da CLI de restauração. */
export function interpretarArgsRestauracao(
  args: ReadonlyArray<string>,
): OpcoesCliRestauracao {
  let alvo = "";
  let chave: string | undefined;
  let todos = false;
  let incluirQuarentena = false;
  let caminhoChavePrivada = "";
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
    } else if (arg === "--todos") {
      todos = true;
    } else if (arg === "--incluir-quarentena") {
      incluirQuarentena = true;
    } else if (arg === "--chave-privada") {
      caminhoChavePrivada = (args[++i] ?? "").trim();
    } else if (arg.startsWith("--chave-privada=")) {
      caminhoChavePrivada = arg.slice("--chave-privada=".length).trim();
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else {
      throw new Error(`Argumento desconhecido na restauração: ${arg}`);
    }
  }

  if (!ALVOS_VALIDOS.has(alvo as AlvoBackupObjetos)) {
    throw new Error(
      `--alvo inválido ou ausente (esperado: r2_aresta_perfil, r2_fixalog_laudos ou supabase_storage_feedback).`,
    );
  }
  const informouChave = Boolean(chave);
  if (todos === informouChave) {
    throw new Error(
      "Informe exatamente uma opção de seleção: --chave <prefixo_ou_exata> OU --todos.",
    );
  }
  if (!caminhoChavePrivada) {
    throw new Error(
      "--chave-privada <caminho> é obrigatório para descriptografia local age PQC.",
    );
  }

  return {
    alvo: alvo as AlvoBackupObjetos,
    ...(informouChave ? { chave } : {}),
    todos,
    incluirQuarentena,
    caminhoChavePrivada,
    dryRun,
  };
}

/**
 * Baixa objetos selecionados do Google Drive, verifica `sha256_age`, descriptografa localmente
 * via `age -d -i`, verifica `sha256_origem` e reenvia ao destino de produção.
 */
export async function restaurarObjetosDoBackup(
  opcoes: OpcoesRestaurarObjetos,
): Promise<ResumoRestauracaoObjetos> {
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

  const candidatos = new Map<
    string,
    { driveFileId: string; sha256Age: string; sha256Origem: string }
  >();
  const correspondeFiltro = (chave: string): boolean =>
    opcoes.todos || (opcoes.chave !== undefined && chave.startsWith(opcoes.chave));

  for (const [chave, entrada] of Object.entries(manifesto.ativos)) {
    if (correspondeFiltro(chave)) {
      candidatos.set(chave, {
        driveFileId: entrada.drive_file_id,
        sha256Age: entrada.sha256_age,
        sha256Origem: entrada.sha256_origem,
      });
    }
  }

  if (opcoes.incluirQuarentena) {
    const quarentenaOrdenada = [...manifesto.quarentena].sort((a, b) =>
      a.quarentena_em < b.quarentena_em
        ? 1
        : a.quarentena_em > b.quarentena_em
        ? -1
        : 0
    );
    for (const q of quarentenaOrdenada) {
      if (!candidatos.has(q.chave_origem) && correspondeFiltro(q.chave_origem)) {
        candidatos.set(q.chave_origem, {
          driveFileId: q.drive_file_id,
          sha256Age: q.sha256_age,
          sha256Origem: q.sha256_origem,
        });
      }
    }
  }

  if (candidatos.size === 0) {
    throw new Error(
      `Nenhum objeto correspondente encontrado no manifesto de '${opcoes.alvo}'.`,
    );
  }

  if (opcoes.dryRun) {
    return {
      alvo: opcoes.alvo,
      dryRun: true,
      totalSelecionados: candidatos.size,
      restaurados: 0,
    };
  }

  const executarComando = opcoes.executarComando ?? executarSubprocessoDeno;
  let restaurados = 0;
  for (const [chave, item] of candidatos.entries()) {
    const bytesAge = await opcoes.clienteDrive.baixarArquivo(item.driveFileId);
    const shaAgeReal = await calcularSha256Hex(bytesAge);
    if (shaAgeReal !== item.sha256Age) {
      throw new Error(
        `Divergência de sha256_age ao restaurar '${chave}' (esperado ${item.sha256Age}, obtido ${shaAgeReal}).`,
      );
    }
    const bytesOrigem = await descriptografarBytesComAge(
      bytesAge,
      opcoes.caminhoChavePrivada,
      { executarComando },
    );
    const shaOrigemReal = await calcularSha256Hex(bytesOrigem);
    if (shaOrigemReal !== item.sha256Origem) {
      throw new Error(
        `Divergência de sha256_origem após descriptografar '${chave}' (esperado ${item.sha256Origem}, obtido ${shaOrigemReal}).`,
      );
    }
    await opcoes.enviarDestino(
      chave,
      bytesOrigem,
      inferirContentTypePorChave(chave),
    );
    restaurados++;
  }

  return {
    alvo: opcoes.alvo,
    dryRun: false,
    totalSelecionados: candidatos.size,
    restaurados,
  };
}

function exigirEnvRestauracao(
  env: Record<string, string | undefined>,
  nome: string,
): string {
  const valor = (env[nome] ?? "").trim();
  if (!valor) {
    throw new Error(`Variável obrigatória ausente para restauração: ${nome}.`);
  }
  return valor;
}

/** Entrypoint CLI local de restauração de objetos a partir do Google Drive de backups. */
export async function executarCliRestaurarObjetos(
  args: ReadonlyArray<string>,
  env: Record<string, string | undefined> = Deno.env.toObject(),
  deps: DependenciasCliRestauracao = {},
): Promise<number> {
  const imprimir = deps.imprimir ?? console.log;
  try {
    const opcoesCli = interpretarArgsRestauracao(args);
    const pastaRaizDriveId = exigirEnvRestauracao(
      env,
      "GOOGLE_DRIVE_BACKUP_PASTA_RAIZ_ID",
    );
    const clienteDrive = deps.clienteDrive ??
      new ClienteGoogleDriveOAuth({
        clientId: exigirEnvRestauracao(env, "GOOGLE_DRIVE_BACKUP_CLIENT_ID"),
        clientSecret: exigirEnvRestauracao(
          env,
          "GOOGLE_DRIVE_BACKUP_CLIENT_SECRET",
        ),
        refreshToken: exigirEnvRestauracao(
          env,
          "GOOGLE_DRIVE_BACKUP_REFRESH_TOKEN",
        ),
        fetchFn: deps.fetchFn,
      });

    let enviarDestino: OpcoesRestaurarObjetos["enviarDestino"];
    if (opcoesCli.alvo === "supabase_storage_feedback") {
      const clienteStorage = deps.clienteStorage ??
        new ClienteStorageSupabaseHttp({
          urlSupabase: exigirEnvRestauracao(env, "SUPABASE_URL"),
          chaveSecreta: await resolverChaveSecretaSupabase({
            accessToken: exigirEnvRestauracao(env, "SUPABASE_ACCESS_TOKEN"),
            projectId: exigirEnvRestauracao(env, "SUPABASE_PROJECT_ID"),
            fetchFn: deps.fetchFn,
          }),
          fetchFn: deps.fetchFn,
        });
      enviarDestino = (chave, bytes, contentType) =>
        clienteStorage.enviarObjeto(
          BUCKET_STORAGE_FEEDBACK,
          chave,
          bytes,
          contentType,
        );
    } else {
      const bucket = opcoesCli.alvo === "r2_aresta_perfil"
        ? BUCKET_R2_PERFIL
        : BUCKET_R2_FIXALOG_LAUDOS;
      const clienteR2 = deps.clienteR2 ??
        new ClienteR2S3SigV4({
          accountId: exigirEnvRestauracao(env, "R2_RESTAURACAO_ACCOUNT_ID"),
          accessKeyId: exigirEnvRestauracao(env, "R2_RESTAURACAO_ACCESS_KEY_ID"),
          secretAccessKey: exigirEnvRestauracao(
            env,
            "R2_RESTAURACAO_SECRET_ACCESS_KEY",
          ),
          fetchFn: deps.fetchFn,
        });
      enviarDestino = async (chave, bytes, contentType) => {
        await clienteR2.publicarObjeto({
          bucket,
          chave,
          corpo: bytes,
          contentType,
        });
      };
    }

    const resumo = await restaurarObjetosDoBackup({
      ...opcoesCli,
      pastaRaizDriveId,
      clienteDrive,
      enviarDestino,
      executarComando: deps.executarComando,
    });
    imprimir(JSON.stringify(resumo));
    return 0;
  } catch (erro) {
    const detalhe = erro instanceof Error ? erro.message : String(erro);
    imprimir(`Erro na restauração de objetos: ${detalhe}`);
    return 1;
  }
}

if (import.meta.main) {
  Deno.exitCode = await executarCliRestaurarObjetos(Deno.args);
}
