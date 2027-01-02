// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Sincronização diária (ping `HEAD` 24h) dos ZIPs históricos oficiais do INMET para o
 * Google Drive (`aresta-clima-historico/inmet/ano=AAAA/inmet_AAAA_AAAAMMDD.zip`, PEA-0040).
 *
 * Garantias:
 * - Em janeiro e fevereiro UTC consulta também `{ano - 1}.zip` para capturar o fechamento de dezembro.
 * - Rejeita `HEAD 200` sem nenhum metadado identificador (`Last-Modified`/`ETag`/`Content-Length`).
 * - Valida integridade ZIP completa (`PK\x03\x04`, EOCD `PK\x05\x06` e `Content-Length`) antes de
 *   enviar ao Drive validando `sha256Checksum`.
 * - Persiste `v2/meta/estado_arquivamento_frio.json` logo após cada ano concluído preservando os
 *   campos do arquivador D-14.
 */

import { calcularSha256Hex } from "../../supabase/functions/atualizar-dados-dinamicos/publicador_r2_sigv4.ts";
import {
  type InterfaceRelatorSentry,
  obterDsnSentryPadrao,
  relatarErroSentry,
} from "../../supabase/functions/compartilhado/relator_sentry.ts";
import {
  BUCKET_HISTORICO_PADRAO,
  lerEstadoArquivamentoFrio,
  salvarEstadoArquivamentoFrio,
} from "./arquivar_datalake_google_drive.ts";
import {
  ClienteGoogleDriveOAuth,
  type InterfaceClienteGoogleDrive,
} from "./cliente_google_drive.ts";
import {
  ClienteR2DataLakeSigV4,
  type InterfaceClienteR2DataLake,
} from "./cliente_r2_s3_datalake.ts";

export const URL_BASE_INMET_DADOS_HISTORICOS =
  "https://portal.inmet.gov.br/uploads/dadoshistoricos";
export const SERVICO_SENTRY_INMET = "aresta-backend-sincronizar-inmet";
export const TIMEOUT_INMET_PADRAO_MS = 120_000;

export interface OpcoesSincronizarInmet {
  clienteR2: InterfaceClienteR2DataLake;
  clienteDrive: InterfaceClienteGoogleDrive;
  bucketHistorico?: string;
  pastaRaizDriveId: string;
  agora?: Date;
  urlBaseInmet?: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  relatorSentry?: InterfaceRelatorSentry;
  dsnSentry?: string;
  ambienteSentry?: string;
}

export interface ResumoSincronizacaoInmet {
  anosConsultados: number[];
  anosBaixados: number[];
  anosInalterados: number[];
  anosPendentesPublicacao: number[];
}

/** Retorna `[ano - 1, ano]` em janeiro/fevereiro UTC e `[ano]` nos demais meses. */
export function anosAlvoSincronizacaoInmet(agora: Date): number[] {
  const ano = agora.getUTCFullYear();
  const mesUtc = agora.getUTCMonth() + 1;
  return mesUtc === 1 || mesUtc === 2 ? [ano - 1, ano] : [ano];
}

/**
 * Retorna `true` exclusivamente quando um `HTTP 404` ocorre para o arquivo do ano civil
 * recém-iniciado (`ano === agora.getUTCFullYear()`) durante janeiro ou fevereiro UTC e esse
 * ano ainda nunca foi publicado anteriormente no portal INMET (evita alarme falso na virada
 * de ano sem mascarar remoção de arquivos já publicados nem falhas a partir de março).
 */
export function ehAnoNovoAindaNaoPublicadoInmet(
  ano: number,
  agora: Date,
  jaSincronizadoAntes: boolean,
): boolean {
  const mesUtc = agora.getUTCMonth() + 1;
  return (
    ano === agora.getUTCFullYear() &&
    (mesUtc === 1 || mesUtc === 2) &&
    !jaSincronizadoAntes
  );
}

/**
 * Valida a integridade estrutural de um arquivo ZIP baixado: tamanho exato contra
 * `Content-Length`, assinatura inicial `PK\x03\x04` e assinatura final *End of Central Directory*
 * (`PK\x05\x06`) nos últimos `65.557` bytes (impedindo upload de HTML 200 ou download TCP truncado).
 */
export function validarIntegridadeZip(
  bytes: Uint8Array,
  contentLengthEsperado: number | null,
): void {
  if (
    contentLengthEsperado !== null &&
    bytes.byteLength !== contentLengthEsperado
  ) {
    throw new Error(
      `Download ZIP do INMET truncado: esperado ${contentLengthEsperado} bytes, recebido ${bytes.byteLength}.`,
    );
  }
  if (
    bytes.byteLength < 22 ||
    bytes[0] !== 0x50 ||
    bytes[1] !== 0x4b ||
    bytes[2] !== 0x03 ||
    bytes[3] !== 0x04
  ) {
    throw new Error(
      "Arquivo baixado do portal INMET não possui assinatura ZIP válida (PK\\x03\\x04).",
    );
  }
  const inicioBusca = Math.max(0, bytes.byteLength - 65_557);
  let encontrouEocd = false;
  for (let i = bytes.byteLength - 22; i >= inicioBusca; i--) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x05 &&
      bytes[i + 3] === 0x06
    ) {
      encontrouEocd = true;
      break;
    }
  }
  if (!encontrouEocd) {
    throw new Error(
      "Arquivo ZIP do INMET truncado ou corrompido: assinatura final EOCD (PK\\x05\\x06) ausente.",
    );
  }
}

function extrairContentLength(valor: string | null): number | null {
  if (!valor) return null;
  const n = Number(valor.trim());
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

/** Executa a verificação diária `HEAD` 24h e espelhamento verificado no Google Drive. */
export async function sincronizarHistoricoInmet(
  opcoes: OpcoesSincronizarInmet,
): Promise<ResumoSincronizacaoInmet> {
  const bucketHistorico = opcoes.bucketHistorico ?? BUCKET_HISTORICO_PADRAO;
  const agora = opcoes.agora ?? new Date();
  const agoraIso = agora.toISOString();
  const carimboDia = agoraIso.slice(0, 10).replace(/-/g, "");
  const urlBase = (opcoes.urlBaseInmet ?? URL_BASE_INMET_DADOS_HISTORICOS)
    .replace(/\/+$/, "");
  const timeoutMs = opcoes.timeoutMs ?? TIMEOUT_INMET_PADRAO_MS;
  const fetchFn = opcoes.fetchFn ?? fetch;
  const dsnSentry = obterDsnSentryPadrao(opcoes.dsnSentry);
  const ambienteSentry = opcoes.ambienteSentry ?? "producao";

  const anosConsultados = anosAlvoSincronizacaoInmet(agora);
  const anosBaixados: number[] = [];
  const anosInalterados: number[] = [];
  const anosPendentesPublicacao: number[] = [];

  let anoEmProcessamento: number | undefined;
  try {
    const estado = await lerEstadoArquivamentoFrio(
      opcoes.clienteR2,
      bucketHistorico,
      agoraIso,
    );

    for (const ano of anosConsultados) {
      anoEmProcessamento = ano;
      const urlZip = `${urlBase}/${ano}.zip`;
      const respHead = await fetchFn(urlZip, {
        method: "HEAD",
        headers: { "User-Agent": "ArestaDataLakeSync/2.0" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      await respHead.body?.cancel();
      const anterior = estado.inmet_por_ano[String(ano)];
      if (respHead.status !== 200) {
        if (
          respHead.status === 404 &&
          ehAnoNovoAindaNaoPublicadoInmet(
            ano,
            agora,
            Boolean(anterior?.drive_file_id),
          )
        ) {
          anosPendentesPublicacao.push(ano);
          continue;
        }
        throw new Error(
          `HEAD INMET (${urlZip}) falhou: HTTP ${respHead.status}.`,
        );
      }

      const lastModified = respHead.headers.get("last-modified")?.trim() ||
        null;
      const contentLength = extrairContentLength(
        respHead.headers.get("content-length"),
      );
      const etag = respHead.headers.get("etag")?.trim() || null;

      if (lastModified === null && contentLength === null && etag === null) {
        throw new Error(
          `HEAD INMET (${urlZip}) retornou HTTP 200 sem metadados identificadores (Last-Modified/ETag/Content-Length).`,
        );
      }

      const inalterado = Boolean(
        anterior &&
          anterior.drive_file_id &&
          anterior.sha256 &&
          anterior.last_modified === lastModified &&
          anterior.content_length === contentLength &&
          anterior.etag === etag,
      );
      if (inalterado) {
        anosInalterados.push(ano);
        continue;
      }

      const respGet = await fetchFn(urlZip, {
        method: "GET",
        headers: { "User-Agent": "ArestaDataLakeSync/2.0" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (respGet.status !== 200) {
        await respGet.body?.cancel();
        throw new Error(
          `GET INMET (${urlZip}) falhou: HTTP ${respGet.status}.`,
        );
      }
      const lengthGet =
        extrairContentLength(respGet.headers.get("content-length")) ??
          contentLength;
      const bytesZip = new Uint8Array(await respGet.arrayBuffer());
      validarIntegridadeZip(bytesZip, lengthGet);

      const sha256 = await calcularSha256Hex(bytesZip);
      const pastaAnoDriveId = await opcoes.clienteDrive.garantirPasta(
        opcoes.pastaRaizDriveId,
        ["inmet", `ano=${ano}`],
      );
      const nomeArquivo = `inmet_${ano}_${carimboDia}.zip`;
      const metaDrive = await opcoes.clienteDrive.enviarArquivoResumable({
        pastaPaiId: pastaAnoDriveId,
        nomeArquivo,
        contentType: "application/zip",
        bytes: bytesZip,
        sha256Esperado: sha256,
      });

      // Re-lê o estado fresco imediatamente antes de persistir para evitar lost update
      const estadoAtual = await lerEstadoArquivamentoFrio(
        opcoes.clienteR2,
        bucketHistorico,
        agoraIso,
      );
      estadoAtual.inmet_por_ano[String(ano)] = {
        ano,
        last_modified: lastModified,
        content_length: contentLength ?? bytesZip.byteLength,
        etag,
        sha256,
        drive_file_id: metaDrive.id,
        nome_arquivo: nomeArquivo,
        sincronizado_em: agoraIso,
      };
      estadoAtual.atualizado_em = agoraIso;
      await salvarEstadoArquivamentoFrio(
        opcoes.clienteR2,
        bucketHistorico,
        estadoAtual,
      );
      anosBaixados.push(ano);
    }

    return {
      anosConsultados,
      anosBaixados,
      anosInalterados,
      anosPendentesPublicacao,
    };
  } catch (erro) {
    await relatarErroSentry(
      erro,
      {
        dsn: dsnSentry,
        servico: SERVICO_SENTRY_INMET,
        ambiente: ambienteSentry,
        nivel: "error",
        fingerprint: [
          "datalake-inmet-sincronizacao-falha",
          String(anoEmProcessamento ?? "global"),
        ],
        tags: {
          origem: "sincronizar_inmet_historico",
          ...(anoEmProcessamento ? { ano: String(anoEmProcessamento) } : {}),
        },
      },
      opcoes.relatorSentry,
    );
    throw erro;
  }
}

function exigirEnv(
  obterEnv: (nome: string) => string | undefined,
  nome: string,
): string {
  const valor = (obterEnv(nome) ?? "").trim();
  if (!valor) {
    throw new Error(`Variável de ambiente obrigatória ausente: ${nome}.`);
  }
  return valor;
}

export interface OpcoesCliSincronizarInmet {
  obterEnv?: (nome: string) => string | undefined;
  criarClienteR2?: (
    opcoes: { accountId: string; accessKeyId: string; secretAccessKey: string },
  ) => InterfaceClienteR2DataLake;
  criarClienteDrive?: (
    opcoes: { clientId: string; clientSecret: string; refreshToken: string },
  ) => InterfaceClienteGoogleDrive;
  relatorSentry?: InterfaceRelatorSentry;
  urlBaseInmet?: string;
  agora?: Date;
}

/** Entrypoint CLI testável da sincronização INMET reportando erros de env ao Sentry. */
export async function executarCliSincronizarInmet(
  opcoes: OpcoesCliSincronizarInmet = {},
): Promise<ResumoSincronizacaoInmet> {
  const obterEnv = opcoes.obterEnv ?? ((k) => Deno.env.get(k));
  const dsnSentry = obterDsnSentryPadrao(obterEnv("SENTRY_DSN"));
  const ambienteSentry = obterEnv("SENTRY_ENVIRONMENT") ?? "producao";

  let clienteR2: InterfaceClienteR2DataLake;
  let clienteDrive: InterfaceClienteGoogleDrive;
  let pastaRaizDriveId: string;
  try {
    clienteR2 = (opcoes.criarClienteR2 ??
      ((cfg) => new ClienteR2DataLakeSigV4(cfg)))({
        accountId: exigirEnv(obterEnv, "R2_DINAMICO_ACCOUNT_ID"),
        accessKeyId: exigirEnv(obterEnv, "R2_DINAMICO_ACCESS_KEY_ID"),
        secretAccessKey: exigirEnv(obterEnv, "R2_DINAMICO_SECRET_ACCESS_KEY"),
      });
    clienteDrive = (opcoes.criarClienteDrive ??
      ((cfg) => new ClienteGoogleDriveOAuth(cfg)))({
        clientId: exigirEnv(obterEnv, "GOOGLE_DRIVE_CLIENT_ID"),
        clientSecret: exigirEnv(obterEnv, "GOOGLE_DRIVE_CLIENT_SECRET"),
        refreshToken: exigirEnv(obterEnv, "GOOGLE_DRIVE_REFRESH_TOKEN"),
      });
    pastaRaizDriveId = exigirEnv(obterEnv, "GOOGLE_DRIVE_PASTA_RAIZ_ID");
  } catch (erroConfig) {
    await relatarErroSentry(
      erroConfig,
      {
        dsn: dsnSentry,
        servico: SERVICO_SENTRY_INMET,
        ambiente: ambienteSentry,
        nivel: "error",
        fingerprint: ["datalake-inmet-config-invalida"],
        tags: { origem: "sincronizar_inmet_historico" },
      },
      opcoes.relatorSentry,
    );
    throw erroConfig;
  }

  return await sincronizarHistoricoInmet({
    clienteR2,
    clienteDrive,
    bucketHistorico: (obterEnv("R2_BUCKET_HISTORICO") ?? "").trim() ||
      BUCKET_HISTORICO_PADRAO,
    pastaRaizDriveId,
    urlBaseInmet: opcoes.urlBaseInmet,
    agora: opcoes.agora,
    relatorSentry: opcoes.relatorSentry,
    dsnSentry,
    ambienteSentry,
  });
}

if (import.meta.main) {
  console.log(JSON.stringify(await executarCliSincronizarInmet(), null, 2));
}
