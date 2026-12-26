// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Drenagem diária da camada quente (`14 dias` no R2 Privado `aresta-clima-historico`) para
 * a camada fria no Google Drive em pacotes `.tar` POSIX `ustar` indexáveis por byte via HTTP
 * `Range` (`IndiceTarArquivoFrio`, PEA-0040 / PEA-0044).
 *
 * Garantias anti-perda:
 * - Jamais empacota ou remove objetos sob `v2/meta/`.
 * - Retomada segura pós-falha parcial de `DeleteObject`: verifica previamente
 *   `v2/meta/indices_frio/ano=AAAA/mes=MM/indice_{data}.json` e `sha256Checksum` no Drive
 *   antes de remontar, impedindo sobrescrita de `.tar` completo por pacote truncado.
 * - Somente executa `DeleteObject` no R2 após 100% dos `.tar` e `indice_{data}.json`
 *   validados por `SHA-256` no Drive e cópia gravada em `v2/meta/indices_frio/`.
 */

import type {
  EstadoArquivamentoFrioR2,
  IndiceTarArquivoFrio,
  PacoteTarArquivoFrio,
} from "../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import { calcularSha256Hex } from "../../supabase/functions/atualizar-dados-dinamicos/publicador_r2_sigv4.ts";
import {
  type InterfaceRelatorSentry,
  obterDsnSentryPadrao,
  relatarErroSentry,
} from "../../supabase/functions/compartilhado/relator_sentry.ts";
import {
  ClienteGoogleDriveOAuth,
  type InterfaceClienteGoogleDrive,
} from "./cliente_google_drive.ts";
import {
  ClienteR2DataLakeSigV4,
  type InterfaceClienteR2DataLake,
} from "./cliente_r2_s3_datalake.ts";
import {
  empacotarTarUstar,
  type EntradaArquivoTar,
} from "./empacotador_tar_ustar.ts";

export const JANELA_QUENTE_R2_DIAS = 14;
export const BUCKET_HISTORICO_PADRAO = "aresta-clima-historico";
export const CHAVE_ESTADO_ARQUIVAMENTO_FRIO =
  "v2/meta/estado_arquivamento_frio.json";
export const PREFIXO_INDICES_FRIO_R2 = "v2/meta/indices_frio";
export const SERVICO_SENTRY_ARQUIVAR_DRIVE =
  "aresta-backend-arquivar-datalake-drive";

const ENCODER_UTF8 = new TextEncoder();
const DECODER_UTF8 = new TextDecoder();
const REGEX_DATA_PARTICAO = /\/ano=(\d{4})\/mes=(\d{2})\/dia=(\d{2})\//;
const CONCORRENCIA_R2_PADRAO = 8;

export type NomePacoteArquivoFrio = "previsoes" | "observacoes" | "calibracao";

export interface OpcoesArquivarDataLakeDrive {
  clienteR2: InterfaceClienteR2DataLake;
  clienteDrive: InterfaceClienteGoogleDrive;
  bucketHistorico?: string;
  pastaRaizDriveId: string;
  agora?: Date;
  janelaQuenteDias?: number;
  dryRun?: boolean;
  concorrenciaR2?: number;
  relatorSentry?: InterfaceRelatorSentry;
  dsnSentry?: string;
  ambienteSentry?: string;
}

export interface ResumoArquivamentoFrio {
  dataLimiteUtc: string;
  dryRun: boolean;
  datasArquivadas: string[];
  datasRetomadasSemUpload: string[];
  totalMicroArquivosRemovidos: number;
}

/** Calcula a data UTC máxima (`YYYY-MM-DD`) elegível para drenagem (`hojeUtc - janelaDias`). */
export function calcularDataLimiteArquivamentoUtc(
  agora: Date,
  janelaDias: number = JANELA_QUENTE_R2_DIAS,
): string {
  const baseUtcMs = Date.UTC(
    agora.getUTCFullYear(),
    agora.getUTCMonth(),
    agora.getUTCDate(),
  );
  const limiteMs = baseUtcMs - Math.max(0, janelaDias) * 86_400_000;
  return new Date(limiteMs).toISOString().slice(0, 10);
}

/** Gera a chave canônica da cópia leve de `IndiceTarArquivoFrio` em `v2/meta/indices_frio/`. */
export function chaveIndiceFrioR2(dataUtc: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dataUtc.trim());
  if (!m) {
    throw new Error(`Data UTC inválida para índice frio: '${dataUtc}'.`);
  }
  return `${PREFIXO_INDICES_FRIO_R2}/ano=${m[1]}/mes=${m[2]}/indice_${dataUtc}.json`;
}

/** Cria a estrutura inicial vazia de `EstadoArquivamentoFrioR2`. */
export function criarEstadoArquivamentoFrioVazio(
  atualizadoEm: string,
): EstadoArquivamentoFrioR2 {
  return {
    versao_schema: 2,
    atualizado_em: atualizadoEm,
    ultima_data_arquivada_drive_utc: null,
    datas_arquivadas_drive: [],
    inmet_por_ano: {},
  };
}

/** Lê `v2/meta/estado_arquivamento_frio.json` do R2 Privado (retorna estrutura vazia em `404`). */
export async function lerEstadoArquivamentoFrio(
  clienteR2: InterfaceClienteR2DataLake,
  bucketHistorico: string,
  agoraIso: string = new Date().toISOString(),
): Promise<EstadoArquivamentoFrioR2> {
  const bytes = await clienteR2.baixarObjeto(
    bucketHistorico,
    CHAVE_ESTADO_ARQUIVAMENTO_FRIO,
  );
  if (!bytes) {
    return criarEstadoArquivamentoFrioVazio(agoraIso);
  }
  const bruto = JSON.parse(DECODER_UTF8.decode(bytes)) as Partial<
    EstadoArquivamentoFrioR2
  >;
  return {
    versao_schema: 2,
    atualizado_em: typeof bruto.atualizado_em === "string"
      ? bruto.atualizado_em
      : agoraIso,
    ultima_data_arquivada_drive_utc:
      typeof bruto.ultima_data_arquivada_drive_utc === "string"
        ? bruto.ultima_data_arquivada_drive_utc
        : null,
    datas_arquivadas_drive: Array.isArray(bruto.datas_arquivadas_drive)
      ? [...bruto.datas_arquivadas_drive]
      : [],
    inmet_por_ano: bruto.inmet_por_ano && typeof bruto.inmet_por_ano === "object"
      ? { ...bruto.inmet_por_ano }
      : {},
  };
}

/** Grava `v2/meta/estado_arquivamento_frio.json` no R2 Privado. */
export async function salvarEstadoArquivamentoFrio(
  clienteR2: InterfaceClienteR2DataLake,
  bucketHistorico: string,
  estado: EstadoArquivamentoFrioR2,
): Promise<void> {
  await clienteR2.publicarObjeto({
    bucket: bucketHistorico,
    chave: CHAVE_ESTADO_ARQUIVAMENTO_FRIO,
    corpo: ENCODER_UTF8.encode(JSON.stringify(estado, null, 2)),
    contentType: "application/json; charset=utf-8",
  });
}

function classificarChaveV2(
  chave: string,
): { dataUtc: string; pacote: NomePacoteArquivoFrio } {
  const mData = REGEX_DATA_PARTICAO.exec(chave);
  if (!mData) {
    throw new Error(
      `Chave sob v2/ sem partição Hive ano=AAAA/mes=MM/dia=DD: '${chave}'.`,
    );
  }
  const dataUtc = `${mData[1]}-${mData[2]}-${mData[3]}`;
  if (chave.startsWith("v2/calibracao/")) {
    return { dataUtc, pacote: "calibracao" };
  }
  if (chave.startsWith("v2/previsoes/") || chave.startsWith("v2/catalogo/")) {
    return { dataUtc, pacote: "previsoes" };
  }
  if (chave.startsWith("v2/observacoes/")) {
    return { dataUtc, pacote: "observacoes" };
  }
  throw new Error(`Prefixo v2 desconhecido fora de v2/meta/: '${chave}'.`);
}

async function mapearComConcorrencia<T, R>(
  itens: ReadonlyArray<T>,
  limite: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const resultados = new Array<R>(itens.length);
  let proximo = 0;
  const workers = Array.from(
    { length: Math.min(Math.max(1, limite), itens.length) },
    async () => {
      while (proximo < itens.length) {
        const idx = proximo++;
        resultados[idx] = await fn(itens[idx]);
      }
    },
  );
  await Promise.all(workers);
  return resultados;
}

async function validarIndiceExistenteParaRetomada(entrada: {
  dataUtc: string;
  chavesRemanescentesR2: ReadonlyArray<string>;
  bytesIndiceR2: Uint8Array;
  clienteDrive: InterfaceClienteGoogleDrive;
  pastaMesDriveId: string;
}): Promise<void> {
  const indice = JSON.parse(
    DECODER_UTF8.decode(entrada.bytesIndiceR2),
  ) as IndiceTarArquivoFrio;
  if (indice.versao_schema !== 2 || indice.data_utc !== entrada.dataUtc) {
    throw new Error(
      `Índice frio existente em R2 incompatível para ${entrada.dataUtc}.`,
    );
  }

  // 1. Confirma que o próprio indice_{dataUtc}.json existe ativo no Drive com mesmo SHA-256
  const shaIndiceLocal = await calcularSha256Hex(entrada.bytesIndiceR2);
  const nomeIndice = `indice_${entrada.dataUtc}.json`;
  const metaIndiceDrive = await entrada.clienteDrive.buscarArquivoPorNome(
    entrada.pastaMesDriveId,
    nomeIndice,
  );
  if (!metaIndiceDrive || metaIndiceDrive.sha256Checksum !== shaIndiceLocal) {
    throw new Error(
      `Retomada bloqueada para ${entrada.dataUtc}: '${nomeIndice}' ausente ou com SHA-256 divergente no Google Drive.`,
    );
  }

  // 2. Confirma no Drive todos os pacotes .tar listados e coleta todas as chaves indexadas
  const chavesIndexadas = new Set<string>();
  const pacotes = Object.values(indice.pacotes ?? {});
  if (pacotes.length === 0) {
    throw new Error(
      `Retomada bloqueada para ${entrada.dataUtc}: índice frio existente sem pacotes.`,
    );
  }
  for (const pct of pacotes) {
    const metaTarDrive = await entrada.clienteDrive.buscarArquivoPorNome(
      entrada.pastaMesDriveId,
      pct.nome_arquivo,
    );
    if (!metaTarDrive || metaTarDrive.sha256Checksum !== pct.sha256) {
      throw new Error(
        `Retomada bloqueada para ${entrada.dataUtc}: pacote '${pct.nome_arquivo}' ausente ou com SHA-256 divergente no Google Drive.`,
      );
    }
    for (const item of pct.entradas) {
      chavesIndexadas.add(item.caminho);
    }
  }

  // 3. Toda chave remanescente do dia no R2 precisa constar no índice confirmado (protege arquivos tardios!)
  for (const chave of entrada.chavesRemanescentesR2) {
    if (!chavesIndexadas.has(chave)) {
      throw new Error(
        `Retomada bloqueada para ${entrada.dataUtc}: chave '${chave}' não consta no índice frio já gravado (possível micro-arquivo tardio).`,
      );
    }
  }
}

/**
 * Executa a drenagem diária dos dias `data_utc <= hojeUtc - janelaQuenteDias` do R2 Privado
 * para o Google Drive, gravando `.tar` POSIX `ustar` + `IndiceTarArquivoFrio` duplo e removendo
 * micro-arquivos brutos do R2 somente após 100% de confirmação criptográfica.
 */
export async function arquivarDataLakeParaGoogleDrive(
  opcoes: OpcoesArquivarDataLakeDrive,
): Promise<ResumoArquivamentoFrio> {
  const bucketHistorico = opcoes.bucketHistorico ?? BUCKET_HISTORICO_PADRAO;
  const agora = opcoes.agora ?? new Date();
  const agoraIso = agora.toISOString();
  const dataLimiteUtc = calcularDataLimiteArquivamentoUtc(
    agora,
    opcoes.janelaQuenteDias ?? JANELA_QUENTE_R2_DIAS,
  );
  const dryRun = Boolean(opcoes.dryRun);
  const concorrenciaR2 = opcoes.concorrenciaR2 ?? CONCORRENCIA_R2_PADRAO;
  const dsnSentry = obterDsnSentryPadrao(opcoes.dsnSentry);
  const ambienteSentry = opcoes.ambienteSentry ?? "producao";

  const datasArquivadas: string[] = [];
  const datasRetomadasSemUpload: string[] = [];
  let totalMicroArquivosRemovidos = 0;

  let dataAtualEmErro: string | undefined;
  try {
    const objetosV2 = await opcoes.clienteR2.listarObjetos(
      bucketHistorico,
      "v2/",
    );
    const gruposPorData = new Map<
      string,
      Record<NomePacoteArquivoFrio, string[]>
    >();

    for (const obj of objetosV2) {
      if (obj.chave.startsWith("v2/meta/")) {
        continue;
      }
      const { dataUtc, pacote } = classificarChaveV2(obj.chave);
      if (dataUtc > dataLimiteUtc) {
        continue;
      }
      let grupos = gruposPorData.get(dataUtc);
      if (!grupos) {
        grupos = { previsoes: [], observacoes: [], calibracao: [] };
        gruposPorData.set(dataUtc, grupos);
      }
      grupos[pacote].push(obj.chave);
    }

    const datasElegiveis = [...gruposPorData.keys()].sort();
    if (dryRun) {
      return {
        dataLimiteUtc,
        dryRun: true,
        datasArquivadas: datasElegiveis,
        datasRetomadasSemUpload: [],
        totalMicroArquivosRemovidos: 0,
      };
    }

    for (const dataUtc of datasElegiveis) {
      dataAtualEmErro = dataUtc;
      const grupos = gruposPorData.get(dataUtc)!;
      const todasChavesDia = [
        ...grupos.previsoes,
        ...grupos.observacoes,
        ...grupos.calibracao,
      ].sort();
      const [ano, mes] = dataUtc.split("-");
      const pastaMesDriveId = await opcoes.clienteDrive.garantirPasta(
        opcoes.pastaRaizDriveId,
        ["v2", `ano=${ano}`, `mes=${mes}`],
      );

      // Proteção anti-sobrescrita em retomada pós-falha parcial de DeleteObject no R2
      const chaveIndiceR2 = chaveIndiceFrioR2(dataUtc);
      const indiceExistenteBytes = await opcoes.clienteR2.baixarObjeto(
        bucketHistorico,
        chaveIndiceR2,
      );

      if (indiceExistenteBytes) {
        await validarIndiceExistenteParaRetomada({
          dataUtc,
          chavesRemanescentesR2: todasChavesDia,
          bytesIndiceR2: indiceExistenteBytes,
          clienteDrive: opcoes.clienteDrive,
          pastaMesDriveId,
        });
        datasRetomadasSemUpload.push(dataUtc);
      } else {
        const mtimeDiaSeg = Math.floor(
          Date.parse(`${dataUtc}T00:00:00.000Z`) / 1000,
        );
        const pacotesIndice: Record<string, PacoteTarArquivoFrio> = {};

        for (
          const nomePacote of [
            "previsoes",
            "observacoes",
            "calibracao",
          ] as const
        ) {
          const chavesPacote = grupos[nomePacote];
          if (chavesPacote.length === 0) {
            // Pacote vazio é omitido de IndiceTarArquivoFrio.pacotes (PEA-0040)
            continue;
          }

          const entradasTar = await mapearComConcorrencia(
            chavesPacote,
            concorrenciaR2,
            async (chave): Promise<EntradaArquivoTar> => {
              const conteudo = await opcoes.clienteR2.baixarObjeto(
                bucketHistorico,
                chave,
              );
              if (!conteudo) {
                throw new Error(
                  `Objeto listado '${chave}' não encontrado durante empacotamento de ${dataUtc}.`,
                );
              }
              if (
                chave.endsWith(".gz") &&
                (conteudo.byteLength < 2 || conteudo[0] !== 0x1f ||
                  conteudo[1] !== 0x8b)
              ) {
                throw new Error(
                  `Objeto '${chave}' sem cabeçalho gzip válido (0x1f 0x8b); empacotamento abortado para evitar arquivo descomprimido no .tar.`,
                );
              }
              return { caminho: chave, conteudo };
            },
          );

          const tarMontado = await empacotarTarUstar(entradasTar, {
            mtimeSegundos: mtimeDiaSeg,
          });
          const nomeArquivo = `${nomePacote}_${dataUtc}.tar`;
          const metaUpload = await opcoes.clienteDrive.enviarArquivoResumable({
            pastaPaiId: pastaMesDriveId,
            nomeArquivo,
            contentType: "application/x-tar",
            bytes: tarMontado.bytesTar,
            sha256Esperado: tarMontado.sha256,
          });

          pacotesIndice[nomePacote] = {
            drive_file_id: metaUpload.id,
            nome_arquivo: nomeArquivo,
            tamanho_bytes: tarMontado.tamanhoBytes,
            sha256: tarMontado.sha256,
            entradas: tarMontado.entradas,
          };
        }

        const indiceDia: IndiceTarArquivoFrio = {
          versao_schema: 2,
          data_utc: dataUtc,
          gerado_em: agoraIso,
          pacotes: pacotesIndice,
        };
        const bytesIndice = ENCODER_UTF8.encode(
          JSON.stringify(indiceDia, null, 2),
        );
        const shaIndice = await calcularSha256Hex(bytesIndice);

        // 1. Sobe indice_AAAA-MM-DD.json no Drive validando sha256Checksum
        await opcoes.clienteDrive.enviarArquivoResumable({
          pastaPaiId: pastaMesDriveId,
          nomeArquivo: `indice_${dataUtc}.json`,
          contentType: "application/json",
          bytes: bytesIndice,
          sha256Esperado: shaIndice,
        });

        // 2. Grava cópia leve em v2/meta/indices_frio/ no R2 Privado
        await opcoes.clienteR2.publicarObjeto({
          bucket: bucketHistorico,
          chave: chaveIndiceR2,
          corpo: bytesIndice,
          contentType: "application/json; charset=utf-8",
        });
      }

      // Somente após 100% dos .tar e índice duplo validados por SHA-256, remove micro-arquivos brutos do dia no R2
      await mapearComConcorrencia(
        todasChavesDia,
        concorrenciaR2,
        async (chave) => {
          await opcoes.clienteR2.removerObjeto({
            bucket: bucketHistorico,
            chave,
          });
          totalMicroArquivosRemovidos++;
        },
      );

      // Re-lê o estado fresco imediatamente antes de persistir para evitar lost update
      const estadoAtual = await lerEstadoArquivamentoFrio(
        opcoes.clienteR2,
        bucketHistorico,
        agoraIso,
      );
      const datasSet = new Set(estadoAtual.datas_arquivadas_drive ?? []);
      datasSet.add(dataUtc);
      const datasOrdenadas = [...datasSet].sort();
      estadoAtual.datas_arquivadas_drive = datasOrdenadas;
      estadoAtual.ultima_data_arquivada_drive_utc =
        datasOrdenadas[datasOrdenadas.length - 1] ?? dataUtc;
      estadoAtual.atualizado_em = agoraIso;
      await salvarEstadoArquivamentoFrio(
        opcoes.clienteR2,
        bucketHistorico,
        estadoAtual,
      );

      datasArquivadas.push(dataUtc);
    }

    return {
      dataLimiteUtc,
      dryRun: false,
      datasArquivadas,
      datasRetomadasSemUpload,
      totalMicroArquivosRemovidos,
    };
  } catch (erro) {
    await relatarErroSentry(
      erro,
      {
        dsn: dsnSentry,
        servico: SERVICO_SENTRY_ARQUIVAR_DRIVE,
        ambiente: ambienteSentry,
        nivel: "error",
        fingerprint: [
          "datalake-arquivo-frio-drive-falha",
          dataAtualEmErro ?? "global",
        ],
        tags: {
          origem: "arquivar_datalake_google_drive",
          ...(dataAtualEmErro ? { data_utc: dataAtualEmErro } : {}),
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

export interface OpcoesCliArquivarDrive {
  obterEnv?: (nome: string) => string | undefined;
  args?: ReadonlyArray<string>;
  criarClienteR2?: (
    opcoes: { accountId: string; accessKeyId: string; secretAccessKey: string },
  ) => InterfaceClienteR2DataLake;
  criarClienteDrive?: (
    opcoes: { clientId: string; clientSecret: string; refreshToken: string },
  ) => InterfaceClienteGoogleDrive;
  relatorSentry?: InterfaceRelatorSentry;
  agora?: Date;
}

/**
 * Entrypoint CLI testável: valida variáveis obrigatórias dentro do escopo Sentry Fail-Fast
 * para que credenciais ausentes no GitHub Actions também gerem alerta imediato no Sentry.
 */
export async function executarCliArquivarDataLakeDrive(
  opcoes: OpcoesCliArquivarDrive = {},
): Promise<ResumoArquivamentoFrio> {
  const obterEnv = opcoes.obterEnv ?? ((k) => Deno.env.get(k));
  const args = opcoes.args ?? Deno.args;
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
        servico: SERVICO_SENTRY_ARQUIVAR_DRIVE,
        ambiente: ambienteSentry,
        nivel: "error",
        fingerprint: ["datalake-arquivo-frio-drive-config-invalida"],
        tags: { origem: "arquivar_datalake_google_drive" },
      },
      opcoes.relatorSentry,
    );
    throw erroConfig;
  }

  const dryRun = args.includes("--dry-run") ||
    (obterEnv("DRY_RUN") ?? "").toLowerCase() === "true";
  return await arquivarDataLakeParaGoogleDrive({
    clienteR2,
    clienteDrive,
    bucketHistorico: (obterEnv("R2_BUCKET_HISTORICO") ?? "").trim() ||
      BUCKET_HISTORICO_PADRAO,
    pastaRaizDriveId,
    dryRun,
    agora: opcoes.agora,
    relatorSentry: opcoes.relatorSentry,
    dsnSentry,
    ambienteSentry,
  });
}

if (import.meta.main) {
  console.log(JSON.stringify(await executarCliArquivarDataLakeDrive(), null, 2));
}
