// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0
//
// Supabase Edge Function: atualizar-dados-dinamicos (PEA-0015 + PEA-0017 + PEA-0035 + PEA-0037 + PEA-0040)
//
// Orquestrador declarativo unificado do pipeline dinâmico (comunidade ODbL 1.0 + clima) do Aresta Climb:
// 1. Valida credenciais Supabase + R2 sob Fail-Fast e emite check-ins no Sentry Crons.
// 2. Lê coordenadas oficiais de `indice.binarypb`, estado leve em `estado_orquestrador_clima`,
//    células públicas paginadas em `estado_celulas_clima` e pontos privados em `pontos_calibracao_privados`.
// 2b. Publica `LICENCA.txt` bipartido e processa até 50 picos de `picos_comunidade_pendentes`
//     (publicando/removendo `v1/picos/{pico_id}/comunidade.{binarypb,yaml}` sob ODbL 1.0)
//     antes das fontes climáticas pesadas sob o mesmo guarda de orçamento.
// 3. Executa deduplicação por grade nativa nos 8 modelos, limpa células órfãs em mudança de catálogo
//    e grava catálogos diários `v2` (público e calibração) somente quando o hash muda ou vira o dia UTC.
// 4. Executa medições em tempo real (CEMADEN nacional 27 UFs + cadastro diário completo, RainViewer
//    público + amostragem pontual para calibração, NASA FIRMS/INPE sem falso zero), grava micro-arquivos
//    `v2/observacoes/tempo_real/` e `v2/calibracao/observacoes/tempo_real/` e preserva `historico_chuva_picos` (PEA-0015).
// 5. Escala fontes de previsão multimodelo por célula (6 Open-Meteo com ECMWF IFS 9 km + Met Norway),
//    alertas INMET deduplicados por hash e satélite PARDIG-NRT (público + calibração na mesma Zstd,
//    avanço contíguo item a item) sob backoff e guarda de orçamento.
// 6. Publica `v1/picos/{pico_id}/previsao.{binarypb,yaml}` (com ajuste de altitude SRTM individual por
//    pico na fronteira pública, somente quando SHA-256 mudar) e `v1/indice.{binarypb,yaml}` no R2 público.
// 7. Coleta Google DeepMind WeatherNext 3 (`0.10°`, público + calibração) gravando micro-arquivos `v2/`
//    diretamente no R2 privado (`aresta-clima-historico`) com avanço contíguo item a item.

import {
  type EstadoFonteJson,
  type LinhaHistoricoChuvaPico,
  type ParametrosRegistrarHistoricoChuva,
  type ParametrosRotacionarAltimetria,
  type ParametrosRotacionarMalhaViaria,
  type RespostaAtualizarDadosDinamicos,
  ROTA_REGISTRAR_HISTORICO_CHUVA_PICOS,
  ROTA_ROTACIONAR_SNAPSHOT_ALTIMETRIA_PICOS,
  ROTA_ROTACIONAR_SNAPSHOT_MALHA_VIARIA_PICOS,
} from "../../../aresta_api/openapi/generated/ts/clima.ts";
import {
  type ObservacaoRadarPicoR2,
  type PontoCatalogoDiaR2,
  type ResumoBolhasIncendioR2,
  ROTA_OBTER_INDICE_DINAMICO,
  ROTA_OBTER_PREVISAO_PICO,
  type SerieCelulaPrevisaoR2,
} from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import {
  type InterfaceRelatorSentry,
  obterDsnSentryPadrao,
  relatarErroSentry,
} from "../compartilhado/relator_sentry.ts";
import {
  enviarCheckInSentryCrons,
  gerarIdCheckInSentry,
  type InterfaceRelatorSentryCrons,
} from "../compartilhado/sentry_crons.ts";
import { extrairCotasSrtm30m } from "./altimetria_srtm.ts";
import {
  calcularHashAvisosInmetV2,
  calcularHashPontosCatalogoV2,
  type ContextoPublicacaoDataLakeV2,
  montarSnapshotCemadenNacionalV2,
  publicarCatalogoPontosV2,
  publicarMicroArquivoAvisosInmetV2,
  publicarMicroArquivoPardigV2,
  publicarMicroArquivoPrevisaoV2,
  publicarMicroArquivoRadarCalibracaoV2,
  publicarMicroArquivoTempoRealV2,
  publicarSnapshotCadastroCemadenV2,
} from "./arquivador_datalake_r2.ts";
import {
  auditarSaudeInfraClimaSupabase,
  type CacheCadastroCemaden,
  type EstadoCelulasClimaPorFonte,
  type EstadoOrquestradorClima,
  type EstadoPicoPersistido,
  lerCacheCadastroCemadenSupabase,
  lerEstadoCelulasClimaSupabase,
  lerEstadoOrquestradorSupabase,
  lerPontosCalibracaoPrivadosSupabase,
  limparCelulasOrfasClimaSupabase,
  type LinhaEstadoCelulaClima,
  type PontoCalibracaoPrivado,
  salvarCacheCadastroCemadenSupabase,
  salvarEstadoOrquestradorSupabase,
  upsertEstadoCelulasClimaSupabase,
} from "./cliente_estado_orquestrador.ts";
import {
  chamarRotaRpcSupabase,
  deveVerificarSnapshotEstatico,
  lerAltimetriaExistenteSupabase,
  lerHistoricoChuvaRecenteSupabase,
  lerVersaoMalhaViariaSupabase,
} from "./cliente_supabase_slots.ts";
import { coletarAlertasInmet } from "./coletor_alertas_inmet.ts";
import { coletarQuadrosPardig } from "./coletor_pardig_zarr.ts";
import { coletarPrevisaoMetNorway } from "./coletor_previsao_met_norway.ts";
import { coletarPrevisaoOpenMeteo } from "./coletor_previsao_open_meteo.ts";
import {
  acumularCotaMensalBigQuery,
  coletarPrevisaoWeatherNext,
} from "./coletor_previsao_weathernext.ts";
import {
  enviarSaudeClimaPainel,
  montarPayloadSaudeClimaPainel,
} from "./emissor_saude_clima_painel.ts";
import { filtrarPicosElegiveisWeatherNext } from "./filtro_paises_restritos.ts";
import { coletarContornosChuvaAoVivo } from "./fusao_contornos_chuva.ts";
import {
  deduplicarPontosPorGrade,
  type PontoGeograficoGrade,
  type ResultadoDeduplicacaoGrade,
} from "./grade_celulas_clima.ts";
import {
  associarPluviometrosAosPicos,
  contarPicosComChuvaRecente,
  dataCivilSaoPaulo,
  deslocarDataIso,
  identificarPicosSobRadar,
  montarRegistrosHistoricoDiario,
  paraChuva24hJson,
} from "./historico_chuva_cemaden.ts";
import { coletarIncendiosFlorestaisContornos } from "./incendios_satelite.ts";
import { buscarPicosDoIndiceProtobuf } from "./leitor_indice_catalogo.ts";
import {
  calcularHashCatalogoViario,
  coletarMalhaViariaHierarquicaOsm,
} from "./malha_viaria_osm.ts";
import {
  alertasInmetIguais,
  montarIndiceDinamicoCompleto,
  montarPrevisaoPicoDetalhadaBinario,
  recortarSerieParaPublicacaoPublica,
  type SeriePrevisaoEntradaPublica,
} from "./montador_dinamico_protobuf.ts";
import {
  coletarPluviometrosCemadenAoVivo,
  UFS_BRASIL_27,
} from "./pluviometros_cemaden.ts";
import {
  garantirLicencaDinamicoPublicada,
  limparPicosComunidadeConfirmados,
  publicarComunidadePicosPendentes,
  type ResultadoPublicacaoComunidade,
} from "./publicador_comunidade_dinamico.ts";
import type { InterfacePublicadorR2 } from "./publicador_r2_sigv4.ts";
import { PublicadorR2SigV4 } from "./publicador_r2_sigv4.ts";
import {
  atualizarBackoffAposFalha,
  ehFontePublicaDinamica,
  FONTES_CLIMA_REGISTRADAS,
  FONTES_PREVISAO_PUBLICAS,
  FONTES_PREVISAO_TODAS,
  GuardaOrcamentoExecucao,
  type IdFonteClima,
  type IdFonteOpenMeteo,
  type IdFontePrevisaoClima,
  type IdFontePrevisaoPublica,
  limparBackoffFonte,
  obterDefinicaoFonte,
  selecionarFontesParaTick,
} from "./registro_fontes_clima.ts";
import { AcumuladorAnomaliasFisicas } from "./sanitizador_fisico_previsao.ts";
import {
  INTERVALO_BATIMENTO_PERSISTENCIA_SENTRY_MS,
  RegistroSaudeFontes,
  reportarTransicoesSaudeSentry,
} from "./saude_fontes.ts";
import {
  serializarIndiceDinamicoParaYaml,
  serializarPrevisaoPicoParaYaml,
} from "./serializador_yaml.ts";
import {
  type BolhaChuvaJson,
  type BolhaIncendioJson,
  type Chuva24hPicoJson,
  type CotaAltimetricaDem,
  type PicoCoordenada,
  URL_PADRAO_INDICE_BINARYPB,
} from "./tipos_clima.ts";

const NOME_SERVICO_SENTRY = "supabase-atualizar-dados-dinamicos";
const EXPRESSAO_CRON_CLIMA = "3-59/10 * * * *";
const BUCKET_DINAMICO_PADRAO = "aresta-dinamico";
const BUCKET_HISTORICO_PADRAO = "aresta-clima-historico";
const CHAVE_INDICE_DINAMICO = ROTA_OBTER_INDICE_DINAMICO.replace(/^\/+/, "");
const CONCORRENCIA_PUBLICACAO_R2_PICOS = 6;
const LIMIAR_ALERTA_BANCO_BYTES = 400 * 1024 * 1024;
/** Janela máxima de continuação de um ciclo multi-tick do MET Norway (< 6 h do ciclo completo). */
const MAX_IDADE_CICLO_MET_NORWAY_MS = 5 * 60 * 60 * 1000;

export interface OpcoesManipuladorAtualizarDadosDinamicos {
  obterVariavelAmbiente?: (chave: string) => string | undefined;
  relatorSentry?: InterfaceRelatorSentry;
  relatorSentryCrons?: InterfaceRelatorSentryCrons;
  publicadorR2?: InterfacePublicadorR2;
  relogio?: () => Date;
  agoraWallClockMs?: () => number;
  limiteWallClockMs?: number;
  limiteCpuMs?: number;
  lerCpuMs?: () => number;
  urlBaseR2?: string;
  urlRainViewerMapas?: string;
  urlBaseNasaFirms?: string;
  urlBaseInpe?: string;
  urlCemadenCadastroJsonp?: string;
  urlCemadenLeiturasUfBase?: string;
  urlProxyCemaden?: string;
  tokenProxyCemaden?: string;
  cfAccessClientIdProxyCemaden?: string;
  cfAccessClientSecretProxyCemaden?: string;
  urlBaseOpenMeteo?: string;
  urlProxyOpenMeteo?: string;
  tokenProxyOpenMeteo?: string;
  cfAccessClientIdProxyOpenMeteo?: string;
  cfAccessClientSecretProxyOpenMeteo?: string;
  urlBaseMetNorway?: string;
  maxCelulasMetNorwayPorTick?: number;
  urlAlertasInmet?: string;
  urlBasePardig?: string;
  urlBaseBigQuery?: string;
  urlBasePainelIngestao?: string;
  fetchIngestaoPainel?: typeof fetch;
  endpointsOverpass?: ReadonlyArray<string>;
}

function chavePrevisaoPicoR2(picoId: string): string {
  return ROTA_OBTER_PREVISAO_PICO.replace(/^\/+/, "").replace(
    "{pico_id}",
    picoId,
  );
}

function chaveYamlCorrespondente(chaveBinaria: string): string {
  return chaveBinaria.replace(/\.binarypb$/, ".yaml");
}

function extrairAltitudesPorPico(
  picos: ReadonlyArray<PicoCoordenada>,
  altimetria: Readonly<Record<string, CotaAltimetricaDem>>,
): Record<string, number | null> {
  const saida: Record<string, number | null> = {};
  for (const pico of picos) {
    const cota = altimetria[pico.id];
    const valor = cota?.altitude_ponto_m ?? cota?.altitude_pico_m ?? null;
    saida[pico.id] = typeof valor === "number" && Number.isFinite(valor)
      ? valor
      : null;
  }
  return saida;
}

function maiorTimestampConteudoPico(
  ep: EstadoPicoPersistido,
  seriesDoPico: Readonly<Record<string, SeriePrevisaoEntradaPublica>>,
): string {
  let maior = ep.alertas_atualizados_em || "";
  for (const serie of Object.values(seriesDoPico)) {
    if (serie.coletado_em && serie.coletado_em > maior) {
      maior = serie.coletado_em;
    }
  }
  return maior;
}

function separarSeriesPorEscopo(
  seriesPorCelula: Readonly<Record<string, SerieCelulaPrevisaoR2>>,
  celulasPublicasIds: ReadonlySet<string>,
  calibracaoHabilitada: boolean,
): {
  publicas: Record<string, SerieCelulaPrevisaoR2>;
  calibracao: Record<string, SerieCelulaPrevisaoR2>;
} {
  const publicas: Record<string, SerieCelulaPrevisaoR2> = {};
  const calibracao: Record<string, SerieCelulaPrevisaoR2> = {};
  for (const [celulaId, serie] of Object.entries(seriesPorCelula)) {
    if (celulasPublicasIds.has(celulaId)) {
      publicas[celulaId] = serie;
    } else if (calibracaoHabilitada) {
      calibracao[celulaId] = serie;
    }
  }
  return { publicas, calibracao };
}

function montarCatalogoPublicoPontosV2(
  picos: ReadonlyArray<PicoCoordenada>,
  altitudesPorPico: Readonly<Record<string, number | null>>,
  dedupPorFonte: Readonly<Record<IdFontePrevisaoClima, ResultadoDeduplicacaoGrade>>,
): PontoCatalogoDiaR2[] {
  return [...picos]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((pico) => {
      const celulasPorFonte: Record<string, string> = {};
      for (const fonteId of FONTES_PREVISAO_TODAS) {
        const celulaId = dedupPorFonte[fonteId].mapaPicoParaCelula[pico.id];
        if (celulaId) {
          celulasPorFonte[fonteId] = celulaId;
        }
      }
      return {
        id: pico.id,
        tipo: "pico_publico" as const,
        latitude: pico.latitude,
        longitude: pico.longitude,
        altitude_m: altitudesPorPico[pico.id] ?? null,
        celulas_por_fonte: celulasPorFonte,
      };
    });
}

function montarCatalogoCalibracaoPontosV2(
  pontosCalibracao: ReadonlyArray<PontoCalibracaoPrivado>,
  dedupPorFonte: Readonly<Record<IdFontePrevisaoClima, ResultadoDeduplicacaoGrade>>,
): PontoCatalogoDiaR2[] {
  return [...pontosCalibracao]
    .sort((a, b) => a.ponto_id.localeCompare(b.ponto_id))
    .map((pt) => {
      const celulasPorFonte: Record<string, string> = {};
      const escopoPorFonte: Record<string, "publico" | "calibracao"> = {};
      for (const fonteId of FONTES_PREVISAO_TODAS) {
        const dedup = dedupPorFonte[fonteId];
        const celulaId = dedup.mapaCalibracaoParaCelula[pt.ponto_id];
        if (celulaId) {
          celulasPorFonte[fonteId] = celulaId;
          escopoPorFonte[fonteId] = dedup.mapaEscopoCalibracao[pt.ponto_id];
        }
      }
      return {
        id: pt.ponto_id,
        tipo: pt.tipo,
        rotulo: pt.rotulo,
        uf: pt.uf,
        latitude: pt.latitude,
        longitude: pt.longitude,
        altitude_m: pt.altitude_m,
        estacao_cemaden_id: pt.estacao_cemaden_id,
        estacao_inmet_codigo: pt.estacao_inmet_codigo,
        celulas_por_fonte: celulasPorFonte,
        escopo_por_fonte: escopoPorFonte,
      };
    });
}

function extrairRodadaRepresentativa(
  series: Readonly<Record<string, SerieCelulaPrevisaoR2>>,
): string {
  for (const s of Object.values(series)) {
    if (s.rodada_modelo_utc && s.rodada_modelo_utc.length > 0) {
      return s.rodada_modelo_utc;
    }
  }
  return "";
}

async function compararSegredoTempoConstante(
  a: string,
  b: string,
): Promise<boolean> {
  if (!a || !b) return false;
  const encoder = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const bytesA = new Uint8Array(hashA);
  const bytesB = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

/**
 * Cria o manipulador HTTP da Edge Function `atualizar-dados-dinamicos`, permitindo injeção
 * determinística de relógio, servidor HTTP local e Fakes testados na suíte de fronteira.
 */
export function criarManipuladorAtualizarDadosDinamicos(
  opcoes: OpcoesManipuladorAtualizarDadosDinamicos = {},
): (req: Request) => Promise<Response> {
  const obterEnv = opcoes.obterVariavelAmbiente ??
    ((chave: string) => Deno.env.get(chave));
  const relogio = opcoes.relogio ?? (() => new Date());

  return async (req: Request): Promise<Response> => {
    if (req.method !== "POST") {
      return respostaJson({ erro: "Método não permitido. Use POST." }, 405);
    }

    const supabaseUrl = (obterEnv("SUPABASE_URL") ?? "").replace(/\/+$/, "");
    const chaveServiceRole = obterEnv("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const segredoCron = obterEnv("CRON_SECRET") ?? "";

    if (!supabaseUrl || !chaveServiceRole) {
      return respostaJson(
        { erro: "Variáveis SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY ausentes." },
        500,
      );
    }

    const cabecalhoAuth = req.headers.get("authorization") ?? "";
    const tokenRecebido = cabecalhoAuth.replace(/^Bearer\s+/i, "").trim();
    const [bateServiceRole, bateCron] = await Promise.all([
      compararSegredoTempoConstante(tokenRecebido, chaveServiceRole),
      segredoCron.length > 0
        ? compararSegredoTempoConstante(tokenRecebido, segredoCron)
        : Promise.resolve(false),
    ]);
    const autorizado = bateServiceRole || bateCron;

    if (!autorizado) {
      return respostaJson({ erro: "Não autorizado." }, 401);
    }

    const dsnSentry = obterDsnSentryPadrao(obterEnv("SENTRY_DSN"));
    const ambienteSentry = obterEnv("SENTRY_ENVIRONMENT") ?? "producao";
    const monitorSlug =
      (obterEnv("SENTRY_CRONS_MONITOR_SLUG") ?? "").trim() ||
      "atualizar-dados-dinamicos";
    const checkInId = gerarIdCheckInSentry();
    const inicioWallMs = (opcoes.agoraWallClockMs ?? Date.now)();

    // Validação Fail-Fast das credenciais R2 após autenticação 401 (reportada ao Sentry + Crons)
    let publicadorR2: InterfacePublicadorR2;
    if (opcoes.publicadorR2) {
      publicadorR2 = opcoes.publicadorR2;
    } else {
      const r2AccountId = (obterEnv("R2_DINAMICO_ACCOUNT_ID") ?? "").trim();
      const r2AccessKeyId = (obterEnv("R2_DINAMICO_ACCESS_KEY_ID") ?? "").trim();
      const r2SecretAccessKey =
        (obterEnv("R2_DINAMICO_SECRET_ACCESS_KEY") ?? "").trim();
      if (!r2AccountId || !r2AccessKeyId || !r2SecretAccessKey) {
        const erroConfig = new Error(
          "Variáveis obrigatórias do Cloudflare R2 ausentes (R2_DINAMICO_ACCOUNT_ID, R2_DINAMICO_ACCESS_KEY_ID, R2_DINAMICO_SECRET_ACCESS_KEY).",
        );
        await relatarErroSentry(
          erroConfig,
          {
            dsn: dsnSentry,
            servico: NOME_SERVICO_SENTRY,
            ambiente: ambienteSentry,
            nivel: "error",
            requisicao: req,
          },
          opcoes.relatorSentry,
        );
        await enviarCheckInSentryCrons(
          {
            dsn: dsnSentry,
            monitorSlug,
            checkInId,
            status: "error",
            ambiente: ambienteSentry,
          },
          opcoes.relatorSentryCrons,
        );
        return respostaJson({ erro: erroConfig.message }, 500);
      }
      publicadorR2 = new PublicadorR2SigV4({
        accountId: r2AccountId,
        accessKeyId: r2AccessKeyId,
        secretAccessKey: r2SecretAccessKey,
        urlBaseSobrescrita: opcoes.urlBaseR2,
        relogio,
      });
    }

    const bucketDinamico =
      (obterEnv("R2_BUCKET_DINAMICO") ?? "").trim() || BUCKET_DINAMICO_PADRAO;
    const bucketHistorico =
      (obterEnv("R2_BUCKET_HISTORICO") ?? "").trim() || BUCKET_HISTORICO_PADRAO;

    await enviarCheckInSentryCrons(
      {
        dsn: dsnSentry,
        monitorSlug,
        checkInId,
        status: "in_progress",
        ambiente: ambienteSentry,
        expressaoCron: EXPRESSAO_CRON_CLIMA,
      },
      opcoes.relatorSentryCrons,
    );

    const guardaOrcamento = new GuardaOrcamentoExecucao({
      limiteWallClockMs: opcoes.limiteWallClockMs,
      limiteCpuMs: opcoes.limiteCpuMs,
      agoraMs: opcoes.agoraWallClockMs,
      lerCpuMs: opcoes.lerCpuMs,
    });

    try {
      const urlIndice = obterEnv("ARESTA_SERVING_INDICE_URL") ??
        URL_PADRAO_INDICE_BINARYPB;
      const picos = await buscarPicosDoIndiceProtobuf(urlIndice);
      if (picos.length === 0) {
        throw new Error(
          `Nenhum pico com coordenadas válidas encontrado em ${urlIndice}.`,
        );
      }

      const agora = relogio();
      const geradoEm = agora.toISOString();
      const dataUtcHoje = geradoEm.slice(0, 10);
      const saude = new RegistroSaudeFontes(() => agora);

      // Leitura Fail-Fast do estado leve e das células públicas quentes (paginado Range 1.000)
      const [estadoOrq, estadoCelulas]: [
        EstadoOrquestradorClima,
        EstadoCelulasClimaPorFonte,
      ] = await Promise.all([
        lerEstadoOrquestradorSupabase(supabaseUrl, chaveServiceRole),
        lerEstadoCelulasClimaSupabase(supabaseUrl, chaveServiceRole),
      ]);

      // Leitura isolada de pontos privados de calibração: falha reportada ao Sentry sem derrubar pipeline público
      let pontosCalibracao: PontoCalibracaoPrivado[] = [];
      let leituraCalibracaoOk = false;
      try {
        pontosCalibracao = await lerPontosCalibracaoPrivadosSupabase(
          supabaseUrl,
          chaveServiceRole,
        );
        leituraCalibracaoOk = true;
      } catch (erroCalibracao) {
        await relatarErroSentry(
          erroCalibracao,
          {
            dsn: dsnSentry,
            servico: NOME_SERVICO_SENTRY,
            ambiente: ambienteSentry,
            nivel: "error",
            fingerprint: ["pontos-calibracao-leitura-erro"],
            tags: { origem: "pontos_calibracao_privados" },
          },
          opcoes.relatorSentry,
        );
      }
      // Proteção contra sobrescrita destrutiva: em erro ou 0 pontos ativos, suprime toda escrita em v2/calibracao/*
      const calibracaoHabilitada =
        leituraCalibracaoOk && pontosCalibracao.length > 0;
      const pontosCalibracaoGrade: PontoGeograficoGrade[] = calibracaoHabilitada
        ? pontosCalibracao.map((pt) => ({
          id: pt.ponto_id,
          latitude: pt.latitude,
          longitude: pt.longitude,
        }))
        : [];

      const saudeFontesAnterior: Record<string, EstadoFonteJson> = {
        ...estadoOrq.saude_fontes,
      };
      const hashCatalogoPicos = calcularHashCatalogoViario(picos);

      // Deduplicação por grade espacial nativa para os 8 modelos de previsão
      const picosElegiveisWn = filtrarPicosElegiveisWeatherNext(picos);
      const calibracaoElegivelWn = filtrarPicosElegiveisWeatherNext(
        pontosCalibracaoGrade,
      );
      const dedupPorFonte = {} as Record<
        IdFontePrevisaoClima,
        ResultadoDeduplicacaoGrade
      >;
      for (const fonteId of FONTES_PREVISAO_TODAS) {
        const def = obterDefinicaoFonte(fonteId)!;
        const picosParaGrade = fonteId === "weathernext_3"
          ? picosElegiveisWn
          : picos;
        const calParaGrade = fonteId === "weathernext_3"
          ? calibracaoElegivelWn
          : pontosCalibracaoGrade;
        dedupPorFonte[fonteId] = deduplicarPontosPorGrade({
          picosPublicos: picosParaGrade,
          pontosCalibracao: calParaGrade,
          passoGraus: def.gradeDeduplicacaoGraus!,
        });
      }

      // Limpeza de células órfãs nas 7 fontes públicas quando hashCatalogoPicos mudar
      if (
        estadoOrq.cache_estado_tempo_real.ultimo_hash_limpeza_celulas_orfas !==
          hashCatalogoPicos
      ) {
        let limpezaOk = true;
        for (const fonteId of FONTES_PREVISAO_PUBLICAS) {
          const celulasValidas = dedupPorFonte[fonteId].celulasPublicas.map(
            (c) => c.celulaId,
          );
          if (celulasValidas.length === 0) continue;
          const conjuntoValidas = new Set(celulasValidas);
          const celulasEmMemoria = estadoCelulas[fonteId] ?? {};
          const possuiOrfasEmMemoria = Object.keys(celulasEmMemoria).some(
            (cid) => !conjuntoValidas.has(cid),
          );
          const catalogoMudou = Boolean(
            estadoOrq.cache_estado_tempo_real.ultimo_hash_limpeza_celulas_orfas,
          );
          if (possuiOrfasEmMemoria || catalogoMudou) {
            try {
              await limparCelulasOrfasClimaSupabase(
                supabaseUrl,
                chaveServiceRole,
                fonteId,
                celulasValidas,
              );
              for (const cid of Object.keys(celulasEmMemoria)) {
                if (!conjuntoValidas.has(cid)) {
                  delete celulasEmMemoria[cid];
                }
              }
            } catch (erroLimpeza) {
              limpezaOk = false;
              await relatarErroSentry(
                erroLimpeza,
                {
                  dsn: dsnSentry,
                  servico: NOME_SERVICO_SENTRY,
                  ambiente: ambienteSentry,
                  nivel: "warning",
                  fingerprint: ["limpar-celulas-orfas-clima-erro", fonteId],
                  tags: { fonte: fonteId },
                },
                opcoes.relatorSentry,
              );
            }
          }
        }
        // Poda chaves obsoletas do cache MET Norway apenas quando a leitura de calibração não falhou
        if (leituraCalibracaoOk) {
          const celulasMetAtivas = new Set(
            dedupPorFonte.met_norway.celulasTodas.map((c) => c.celulaId),
          );
          for (const cid of Object.keys(estadoOrq.cache_met_norway_por_pico)) {
            if (!celulasMetAtivas.has(cid)) {
              delete estadoOrq.cache_met_norway_por_pico[cid];
            }
          }
        }
        if (limpezaOk) {
          estadoOrq.cache_estado_tempo_real.ultimo_hash_limpeza_celulas_orfas =
            hashCatalogoPicos;
        }
      }

      const ctxDataLake: ContextoPublicacaoDataLakeV2 = {
        bucketHistorico,
        publicadorR2,
        relatorSentry: opcoes.relatorSentry,
        dsnSentry,
        ambienteSentry,
      };
      let gravacoesDataLakeV2 = 0;
      let falhasDataLakeV2 = 0;

      // 0.5. Camada Comunitária Aberta ODbL 1.0 + LICENCA.txt (PEA-0037 — antes das fontes pesadas)
      let licencaDinamicoPublicada = false;
      try {
        licencaDinamicoPublicada = await garantirLicencaDinamicoPublicada({
          bucketDinamico,
          estadoOrq,
          publicadorR2,
        });
      } catch (erroLicenca) {
        await relatarErroSentry(
          erroLicenca,
          {
            dsn: dsnSentry,
            servico: NOME_SERVICO_SENTRY,
            ambiente: ambienteSentry,
            nivel: "error",
            fingerprint: ["publicador-comunidade-licenca-erro"],
            tags: { origem: "publicador_comunidade_dinamico" },
          },
          opcoes.relatorSentry,
        );
      }

      let resultadoComunidade: ResultadoPublicacaoComunidade = {
        picosProcessados: 0,
        picosPublicados: 0,
        picosRemovidos: 0,
        picosSemMudanca: 0,
        falhas: 0,
        picosConfirmadosParaLimparFila: [],
      };
      try {
        resultadoComunidade = await publicarComunidadePicosPendentes({
          supabaseUrl,
          chaveServiceRole,
          bucketDinamico,
          geradoEm,
          picosOficiais: new Set(picos.map((p) => p.id)),
          estadoOrq,
          publicadorR2,
          guardaOrcamento,
          relatorSentry: opcoes.relatorSentry,
          dsnSentry,
          ambienteSentry,
          servicoSentry: NOME_SERVICO_SENTRY,
        });
      } catch (erroListaComunidade) {
        resultadoComunidade.falhas++;
        await relatarErroSentry(
          erroListaComunidade,
          {
            dsn: dsnSentry,
            servico: NOME_SERVICO_SENTRY,
            ambiente: ambienteSentry,
            nivel: "error",
            fingerprint: ["publicador-comunidade-lista-pendentes-erro"],
            tags: { origem: "publicador_comunidade_dinamico" },
          },
          opcoes.relatorSentry,
        );
      }

      // 1. Altimetria incremental (reconsultada a cada 24 h, em mudança de catálogo ou após falha)
      const cacheAltitudesAnterior =
        estadoOrq.cache_estado_tempo_real.altitudes_por_pico;
      const cacheAltitudesValido = Boolean(
        cacheAltitudesAnterior &&
          picos.every((p) =>
            Object.prototype.hasOwnProperty.call(cacheAltitudesAnterior, p.id)
          ),
      );
      const verificarAltimetria = deveVerificarSnapshotEstatico({
        agora,
        verificadoEmIso:
          estadoOrq.cache_estado_tempo_real.altimetria_verificada_em,
        hashCatalogoAnterior:
          estadoOrq.cache_estado_tempo_real.altimetria_hash_picos,
        hashCatalogoAtual: hashCatalogoPicos,
        saudeAnteriorStatus:
          saudeFontesAnterior.leitura_altimetria_supabase?.status,
        dadosEmCacheValidos: cacheAltitudesValido,
      });

      let altimetriaExistente: Record<string, CotaAltimetricaDem> = {};
      let picosSemAltimetria: PicoCoordenada[] = [];
      let altimetriaRotacionada = false;
      let altitudesPorPico: Record<string, number | null> =
        cacheAltitudesAnterior
          ? Object.fromEntries(
            picos.map((p) => [p.id, cacheAltitudesAnterior[p.id] ?? null]),
          )
          : Object.fromEntries(picos.map((p) => [p.id, null]));

      const picosComAlteracaoPrevisao = new Set<string>();

      if (verificarAltimetria) {
        let leituraAltimetriaOk = true;
        try {
          altimetriaExistente = await lerAltimetriaExistenteSupabase(
            supabaseUrl,
            chaveServiceRole,
          );
          saude.registrarSucesso(
            "leitura_altimetria_supabase",
            `${Object.keys(altimetriaExistente).length} picos já gravados`,
          );
        } catch (erroLeitura) {
          leituraAltimetriaOk = false;
          saude.registrarFalha("leitura_altimetria_supabase", erroLeitura);
        }
        picosSemAltimetria = leituraAltimetriaOk
          ? picos.filter((p) => {
            const atual = altimetriaExistente[p.id];
            return (
              !atual ||
              !Array.isArray(atual.grade_dem_m) ||
              atual.grade_dem_m.length === 0
            );
          })
          : [];

        if (picosSemAltimetria.length > 0) {
          const novasCotas = await extrairCotasSrtm30m(picosSemAltimetria);
          const consolidadoAltimetria: Record<string, CotaAltimetricaDem> = {
            ...altimetriaExistente,
            ...novasCotas,
          };
          const payloadAltimetria: ParametrosRotacionarAltimetria = {
            p_gerado_em: geradoEm,
            p_altimetria_por_pico: consolidadoAltimetria,
          };
          await chamarRotaRpcSupabase(
            supabaseUrl,
            chaveServiceRole,
            ROTA_ROTACIONAR_SNAPSHOT_ALTIMETRIA_PICOS,
            payloadAltimetria,
          );
          altimetriaExistente = consolidadoAltimetria;
          altimetriaRotacionada = true;
        }

        if (leituraAltimetriaOk) {
          const novasAltitudes = extrairAltitudesPorPico(
            picos,
            altimetriaExistente,
          );
          for (const pico of picos) {
            if (
              cacheAltitudesAnterior &&
              (cacheAltitudesAnterior[pico.id] ?? null) !==
                (novasAltitudes[pico.id] ?? null)
            ) {
              picosComAlteracaoPrevisao.add(pico.id);
            }
          }
          altitudesPorPico = novasAltitudes;
          estadoOrq.cache_estado_tempo_real.altimetria_verificada_em = geradoEm;
          estadoOrq.cache_estado_tempo_real.altimetria_hash_picos =
            hashCatalogoPicos;
          estadoOrq.cache_estado_tempo_real.altitudes_por_pico =
            altitudesPorPico;
          estadoOrq.ultima_atualizacao_por_fonte.leitura_altimetria_supabase =
            geradoEm;
        }
      } else {
        saude.propagarNaoExecutadas(saudeFontesAnterior, [
          "leitura_altimetria_supabase",
        ]);
      }

      // 1b. Malha viária hierárquica OSM incremental (24 h, mudança de catálogo ou após falha)
      let malhaViariaRotacionada = false;
      const hashViarioAlvo = hashCatalogoPicos;
      const saudeMalhaAnteriorOk =
        saudeFontesAnterior.leitura_malha_viaria_supabase?.status === "ok" &&
        saudeFontesAnterior.overpass_osm?.status === "ok";
      const verificarMalhaViaria = deveVerificarSnapshotEstatico({
        agora,
        verificadoEmIso:
          estadoOrq.cache_estado_tempo_real.malha_viaria_verificada_em,
        hashCatalogoAnterior:
          estadoOrq.cache_estado_tempo_real.malha_viaria_hash_picos,
        hashCatalogoAtual: hashViarioAlvo,
        saudeAnteriorStatus: saudeMalhaAnteriorOk ? "ok" : "pendente",
      });

      if (verificarMalhaViaria) {
        let hashViarioAtual: string | null = null;
        let leituraMalhaOk = true;
        try {
          hashViarioAtual = await lerVersaoMalhaViariaSupabase(
            supabaseUrl,
            chaveServiceRole,
          );
          saude.registrarSucesso(
            "leitura_malha_viaria_supabase",
            hashViarioAtual ?? "slot vazio",
          );
        } catch (erroLeitura) {
          leituraMalhaOk = false;
          saude.registrarFalha("leitura_malha_viaria_supabase", erroLeitura);
        }
        if (leituraMalhaOk && hashViarioAtual !== hashViarioAlvo) {
          try {
            const rodoviasOsm = await coletarMalhaViariaHierarquicaOsm(picos, {
              endpointsOverpass: opcoes.endpointsOverpass
                ? [...opcoes.endpointsOverpass]
                : undefined,
              saude,
            });
            if (rodoviasOsm.length > 0) {
              const payloadMalha: ParametrosRotacionarMalhaViaria = {
                p_gerado_em: geradoEm,
                p_versao_hash: hashViarioAlvo,
                p_rodovias: rodoviasOsm,
              };
              await chamarRotaRpcSupabase(
                supabaseUrl,
                chaveServiceRole,
                ROTA_ROTACIONAR_SNAPSHOT_MALHA_VIARIA_PICOS,
                payloadMalha,
              );
              malhaViariaRotacionada = true;
            }
          } catch (erroOsm) {
            saude.registrarFalha("overpass_osm", erroOsm);
          }
        } else if (leituraMalhaOk) {
          saude.registrarSucesso(
            "overpass_osm",
            `malha já atualizada (${hashViarioAtual})`,
          );
        }

        const malhaSincronizada =
          leituraMalhaOk &&
          (hashViarioAtual === hashViarioAlvo ||
            (malhaViariaRotacionada && !saude.possuiFalha("overpass_osm")));
        if (malhaSincronizada) {
          estadoOrq.cache_estado_tempo_real.malha_viaria_verificada_em =
            geradoEm;
          estadoOrq.cache_estado_tempo_real.malha_viaria_hash_picos =
            hashViarioAlvo;
          estadoOrq.ultima_atualizacao_por_fonte.leitura_malha_viaria_supabase =
            geradoEm;
        }
      } else {
        saude.propagarNaoExecutadas(saudeFontesAnterior, [
          "leitura_malha_viaria_supabase",
          "overpass_osm",
        ]);
      }

      // 2. Catálogos diários v2 no R2 Privado (grava na virada do dia UTC ou quando o hash mudar)
      const pontosCatalogoPublico = montarCatalogoPublicoPontosV2(
        picos,
        altitudesPorPico,
        dedupPorFonte,
      );
      const hashCatalogoPublicoV2 = await calcularHashPontosCatalogoV2(
        pontosCatalogoPublico,
      );
      if (
        estadoOrq.cache_estado_tempo_real.ultima_data_catalogo_publico_v2_utc !==
          dataUtcHoje ||
        estadoOrq.cache_estado_tempo_real.ultimo_hash_catalogo_publico_v2 !==
          hashCatalogoPublicoV2
      ) {
        try {
          await publicarCatalogoPontosV2(ctxDataLake, {
            escopo: "publico",
            dataUtc: dataUtcHoje,
            geradoEm,
            pontos: pontosCatalogoPublico,
          });
          gravacoesDataLakeV2++;
          estadoOrq.cache_estado_tempo_real
            .ultima_data_catalogo_publico_v2_utc = dataUtcHoje;
          estadoOrq.cache_estado_tempo_real.ultimo_hash_catalogo_publico_v2 =
            hashCatalogoPublicoV2;
        } catch {
          falhasDataLakeV2++;
        }
      }

      if (calibracaoHabilitada) {
        const pontosCatalogoCalibracao = montarCatalogoCalibracaoPontosV2(
          pontosCalibracao,
          dedupPorFonte,
        );
        const hashCatalogoCalibracaoV2 = await calcularHashPontosCatalogoV2(
          pontosCatalogoCalibracao,
        );
        if (
          estadoOrq.cache_estado_tempo_real
              .ultima_data_catalogo_calibracao_v2_utc !== dataUtcHoje ||
          estadoOrq.cache_estado_tempo_real
              .ultimo_hash_catalogo_calibracao_v2 !== hashCatalogoCalibracaoV2
        ) {
          try {
            await publicarCatalogoPontosV2(ctxDataLake, {
              escopo: "calibracao",
              dataUtc: dataUtcHoje,
              geradoEm,
              pontos: pontosCatalogoCalibracao,
            });
            gravacoesDataLakeV2++;
            estadoOrq.cache_estado_tempo_real
              .ultima_data_catalogo_calibracao_v2_utc = dataUtcHoje;
            estadoOrq.cache_estado_tempo_real
              .ultimo_hash_catalogo_calibracao_v2 = hashCatalogoCalibracaoV2;
          } catch {
            falhasDataLakeV2++;
          }
        }
      }

      // 3. Planejamento declarativo do tick (com auto-recuperação quando alguma fonte pública tem 0 células em estado_celulas_clima)
      const ultimaAtualizacaoParaPlanejamento: Record<string, string> = {
        ...estadoOrq.ultima_atualizacao_por_fonte,
      };
      for (const fonteId of FONTES_PREVISAO_PUBLICAS) {
        if (Object.keys(estadoCelulas[fonteId] ?? {}).length === 0) {
          delete ultimaAtualizacaoParaPlanejamento[fonteId];
        }
      }
      const cicloMetBruto =
        estadoOrq.cache_estado_tempo_real.met_norway_ciclo_iniciado_em;
      const cicloMetMs = cicloMetBruto ? Date.parse(cicloMetBruto) : Number.NaN;
      const cicloMetNorwayAtivo =
        Number.isFinite(cicloMetMs) &&
          agora.getTime() - cicloMetMs < MAX_IDADE_CICLO_MET_NORWAY_MS
          ? cicloMetBruto
          : undefined;
      if (cicloMetBruto && !cicloMetNorwayAtivo) {
        delete estadoOrq.cache_estado_tempo_real.met_norway_ciclo_iniciado_em;
      }
      const fontesEmContinuacao = cicloMetNorwayAtivo
        ? new Set<IdFonteClima>(["met_norway"])
        : undefined;
      const planoTick = selecionarFontesParaTick({
        agora,
        ultimaAtualizacaoPorFonte: ultimaAtualizacaoParaPlanejamento,
        backoffPorFonte: estadoOrq.backoff_por_fonte,
        fontesEmContinuacao,
      });
      const executarSet = new Set<string>(planoTick.executar);

      const chaveNasaFirms = (obterEnv("NASA_FIRMS_MAP_KEY") ?? "").trim();
      const urlProxyOpenMeteo = opcoes.urlProxyOpenMeteo ??
        ((obterEnv("OPEN_METEO_PROXY_URL") ?? "").trim() || undefined);
      const tokenProxyOpenMeteo = opcoes.tokenProxyOpenMeteo ??
        ((obterEnv("OPEN_METEO_PROXY_TOKEN") ?? "").trim() || undefined);
      const cfAccessClientIdProxyOpenMeteo =
        opcoes.cfAccessClientIdProxyOpenMeteo ??
        ((obterEnv("OPEN_METEO_PROXY_CF_ACCESS_CLIENT_ID") ?? "").trim() ||
          undefined);
      const cfAccessClientSecretProxyOpenMeteo =
        opcoes.cfAccessClientSecretProxyOpenMeteo ??
        ((obterEnv("OPEN_METEO_PROXY_CF_ACCESS_CLIENT_SECRET") ?? "").trim() ||
          undefined);
      const urlProxyCemaden = opcoes.urlProxyCemaden ??
        ((obterEnv("CEMADEN_PROXY_URL") ?? "").trim() || undefined);
      const tokenProxyCemaden = opcoes.tokenProxyCemaden ??
        ((obterEnv("CEMADEN_PROXY_TOKEN") ?? "").trim() || undefined);
      const cfAccessClientIdProxyCemaden =
        opcoes.cfAccessClientIdProxyCemaden ??
        ((obterEnv("CEMADEN_PROXY_CF_ACCESS_CLIENT_ID") ?? "").trim() ||
          undefined);
      const cfAccessClientSecretProxyCemaden =
        opcoes.cfAccessClientSecretProxyCemaden ??
        ((obterEnv("CEMADEN_PROXY_CF_ACCESS_CLIENT_SECRET") ?? "").trim() ||
          undefined);

      const observacoesRadarPorPico: Record<string, ObservacaoRadarPicoR2> = {};
      const observacoesRadarPorPontoCalibracao: Record<
        string,
        ObservacaoRadarPicoR2
      > = {};

      // 3a. Tempo real: CEMADEN nacional (27 UFs + snapshot diário completo do cadastro) e RainViewer
      let cacheCemadenAnterior: CacheCadastroCemaden | null = null;
      const precisaSnapshotCadastroCemaden =
        estadoOrq.cache_estado_tempo_real
          .ultima_data_cadastro_cemaden_v2_utc !== dataUtcHoje;
      if (executarSet.has("cemaden")) {
        try {
          cacheCemadenAnterior = await lerCacheCadastroCemadenSupabase(
            supabaseUrl,
            chaveServiceRole,
          );
        } catch (erroLeituraCache) {
          await relatarErroSentry(
            erroLeituraCache,
            {
              dsn: dsnSentry,
              servico: NOME_SERVICO_SENTRY,
              ambiente: ambienteSentry,
              nivel: "warning",
              fingerprint: ["cemaden-cache-leitura-erro"],
            },
            opcoes.relatorSentry,
          );
        }
      }

      const fontesComColetaNoTick = new Set<string>();
      const coletaCemaden = executarSet.has("cemaden")
        ? await coletarPluviometrosCemadenAoVivo(picos, {
          urlCadastroJsonp: opcoes.urlCemadenCadastroJsonp,
          urlLeiturasUfBase: opcoes.urlCemadenLeiturasUfBase,
          urlProxyBase: urlProxyCemaden,
          tokenProxy: tokenProxyCemaden,
          cfAccessClientId: cfAccessClientIdProxyCemaden,
          cfAccessClientSecret: cfAccessClientSecretProxyCemaden,
          agoraUtc: agora,
          saude,
          cacheCadastroAnterior: cacheCemadenAnterior,
          forcarRenovacaoCadastro: precisaSnapshotCadastroCemaden,
          relatorSentry: opcoes.relatorSentry,
          dsnSentry,
          ambienteSentry,
        })
        : {
          validas: [],
          cadastradas: null,
          ufsFalhas: [...UFS_BRASIL_27],
        };

      if (executarSet.has("cemaden")) {
        fontesComColetaNoTick.add("cemaden");
        if (coletaCemaden.cacheCadastroAtualizado) {
          try {
            await salvarCacheCadastroCemadenSupabase(
              supabaseUrl,
              chaveServiceRole,
              coletaCemaden.cacheCadastroAtualizado,
            );
          } catch (erroSalvarCache) {
            await relatarErroSentry(
              erroSalvarCache,
              {
                dsn: dsnSentry,
                servico: NOME_SERVICO_SENTRY,
                ambiente: ambienteSentry,
                nivel: "warning",
                fingerprint: ["cemaden-cache-escrita-erro"],
              },
              opcoes.relatorSentry,
            );
          }
        }
        if (
          coletaCemaden.cadastroCompletoNacional &&
          precisaSnapshotCadastroCemaden
        ) {
          try {
            await publicarSnapshotCadastroCemadenV2(ctxDataLake, {
              dataUtc: dataUtcHoje,
              coletadoEm: geradoEm,
              estacoes: coletaCemaden.cadastroCompletoNacional,
            });
            gravacoesDataLakeV2++;
            estadoOrq.cache_estado_tempo_real
              .ultima_data_cadastro_cemaden_v2_utc = dataUtcHoje;
          } catch {
            falhasDataLakeV2++;
          }
        }
        if (coletaCemaden.cadastradas !== null) {
          estadoOrq.ultima_atualizacao_por_fonte.cemaden = geradoEm;
          estadoOrq.backoff_por_fonte = limparBackoffFonte(
            estadoOrq.backoff_por_fonte,
            "cemaden",
          );
        } else {
          estadoOrq.backoff_por_fonte = atualizarBackoffAposFalha(
            estadoOrq.backoff_por_fonte,
            "cemaden",
            agora,
            saude.paraJson().cemaden?.detalhe ?? "CEMADEN indisponível",
          );
        }
      }

      let bolhasChuvaColetadas: BolhaChuvaJson[] = [];
      let radarValidoNoTick = false;
      if (executarSet.has("rainviewer")) {
        bolhasChuvaColetadas = await coletarContornosChuvaAoVivo(picos, {
          urlRainViewerMapas: opcoes.urlRainViewerMapas,
          estacoesCemaden: coletaCemaden.validas,
          saude,
          observacoesRadarPorPico,
          pontosCalibracao: calibracaoHabilitada
            ? pontosCalibracaoGrade
            : undefined,
          observacoesRadarPorPontoCalibracao: calibracaoHabilitada
            ? observacoesRadarPorPontoCalibracao
            : undefined,
        });
        if (saude.possuiFalha("rainviewer")) {
          estadoOrq.backoff_por_fonte = atualizarBackoffAposFalha(
            estadoOrq.backoff_por_fonte,
            "rainviewer",
            agora,
            saude.paraJson().rainviewer?.detalhe ?? "RainViewer indisponível",
          );
        } else {
          radarValidoNoTick = true;
          fontesComColetaNoTick.add("rainviewer");
          estadoOrq.ultima_atualizacao_por_fonte.rainviewer = geradoEm;
          estadoOrq.backoff_por_fonte = limparBackoffFonte(
            estadoOrq.backoff_por_fonte,
            "rainviewer",
          );
        }
      }

      const bolhasChuva: BolhaChuvaJson[] =
        radarValidoNoTick || bolhasChuvaColetadas.length > 0
          ? bolhasChuvaColetadas
          : (estadoOrq.cache_estado_tempo_real.bolhas_chuva ?? []);

      // 3b. Incêndios (ciclo 58 min; fora do slot ou em falha -> bolhas_incendio_resumo: null no Data Lake v2)
      let bolhasIncendio: BolhaIncendioJson[] =
        estadoOrq.cache_estado_tempo_real.bolhas_incendio ?? [];
      let resumoIncendiosNoTick: ResumoBolhasIncendioR2 | null = null;
      if (executarSet.has("nasa_firms_inpe")) {
        try {
          // Isola o diagnóstico das subfontes orbitais (nasa_firms / inpe_bdqueimadas)
          // para consolidar sob a chave canônica `nasa_firms_inpe` sem duplicar alertas no Sentry
          // nem perder o contador de falhas consecutivas entre ticks propagados.
          const saudeIncendios = new RegistroSaudeFontes(() => agora);
          bolhasIncendio = await coletarIncendiosFlorestaisContornos(
            picos,
            chaveNasaFirms,
            bolhasChuva,
            saudeIncendios,
            {
              urlBaseNasaFirms: opcoes.urlBaseNasaFirms,
              urlBaseInpe: opcoes.urlBaseInpe,
              agora,
              onResumoColetado: (resumo) => {
                resumoIncendiosNoTick = resumo;
              },
            },
          );
          const saudeInc = saudeIncendios.paraJson();
          const degradacaoIncendios = [
            saudeInc.nasa_firms && saudeInc.nasa_firms.status !== "ok"
              ? `nasa_firms: ${
                saudeInc.nasa_firms.detalhe ?? saudeInc.nasa_firms.status
              }`
              : null,
            saudeInc.inpe_bdqueimadas &&
              saudeInc.inpe_bdqueimadas.status !== "ok"
              ? `inpe_bdqueimadas: ${
                saudeInc.inpe_bdqueimadas.detalhe ??
                  saudeInc.inpe_bdqueimadas.status
              }`
              : null,
          ].filter((s): s is string => s !== null);

          if (degradacaoIncendios.length > 0) {
            saude.registrarParcial(
              "nasa_firms_inpe",
              `${bolhasIncendio.length} bolhas (${degradacaoIncendios.join("; ")})`,
            );
          } else {
            saude.registrarSucesso(
              "nasa_firms_inpe",
              `${bolhasIncendio.length} bolhas de incêndio ativas`,
            );
          }
          fontesComColetaNoTick.add("nasa_firms_inpe");
          estadoOrq.ultima_atualizacao_por_fonte.nasa_firms_inpe = geradoEm;
          estadoOrq.backoff_por_fonte = limparBackoffFonte(
            estadoOrq.backoff_por_fonte,
            "nasa_firms_inpe",
          );
          estadoOrq.cache_estado_tempo_real.bolhas_incendio = bolhasIncendio;
        } catch (erroIncendios) {
          resumoIncendiosNoTick = null;
          saude.registrarFalha("nasa_firms_inpe", erroIncendios);
          estadoOrq.backoff_por_fonte = atualizarBackoffAposFalha(
            estadoOrq.backoff_por_fonte,
            "nasa_firms_inpe",
            agora,
            erroIncendios,
          );
        }
      }

      // 3c. Gravação imediata do micro-arquivo de tempo real v2 + radar privado (quando válido)
      try {
        await publicarMicroArquivoTempoRealV2(ctxDataLake, {
          coletadoEm: geradoEm,
          cemadenNacional: montarSnapshotCemadenNacionalV2(
            coletaCemaden.validas,
            coletaCemaden.ufsFalhas,
          ),
          radarPorPico: observacoesRadarPorPico,
          bolhasIncendioResumo: resumoIncendiosNoTick,
        });
        gravacoesDataLakeV2++;
      } catch {
        falhasDataLakeV2++;
      }

      if (
        calibracaoHabilitada &&
        radarValidoNoTick &&
        Object.keys(observacoesRadarPorPontoCalibracao).length > 0
      ) {
        try {
          await publicarMicroArquivoRadarCalibracaoV2(ctxDataLake, {
            coletadoEm: geradoEm,
            radarPorPonto: observacoesRadarPorPontoCalibracao,
          });
          gravacoesDataLakeV2++;
        } catch {
          falhasDataLakeV2++;
        }
      }

      // 4. Histórico diário observado (PEA-0015 — estritamente CEMADEN, zero Open-Meteo)
      const dataLocalHoje = dataCivilSaoPaulo(agora);
      const dataOntem = deslocarDataIso(dataLocalHoje, -1);
      const associacoes = associarPluviometrosAosPicos(
        picos,
        coletaCemaden.cadastradas,
        coletaCemaden.validas,
      );
      const chuva24hColetada: Record<string, Chuva24hPicoJson> =
        Object.fromEntries(
          Object.entries(associacoes).map(([id, a]) => [
            id,
            paraChuva24hJson(a),
          ]),
        );
      const cacheChuva24hAnterior =
        estadoOrq.cache_estado_tempo_real.chuva_24h_por_pico;
      const chuva24hPorPico: Record<string, Chuva24hPicoJson> =
        coletaCemaden.cadastradas !== null
          ? chuva24hColetada
          : (cacheChuva24hAnterior &&
              Object.keys(cacheChuva24hAnterior).length > 0
            ? cacheChuva24hAnterior
            : chuva24hColetada);
      const picosSemPluviometro = Object.values(associacoes).filter(
        (a) => a.status === "sem_pluviometro",
      ).length;

      let historicoRecente: LinhaHistoricoChuvaPico[] = [];
      let diasHistoricoRegistrados = 0;
      try {
        historicoRecente = await lerHistoricoChuvaRecenteSupabase(
          supabaseUrl,
          chaveServiceRole,
          deslocarDataIso(dataLocalHoje, -5),
        );
        const registros = montarRegistrosHistoricoDiario({
          associacoes,
          agora,
          picosJaRegistradosOntem: new Set(
            historicoRecente
              .filter((l) => l.data === dataOntem)
              .map((l) => l.pico_id),
          ),
        });
        if (registros.length > 0) {
          const payloadHistorico: ParametrosRegistrarHistoricoChuva = {
            p_registros: registros,
          };
          await chamarRotaRpcSupabase(
            supabaseUrl,
            chaveServiceRole,
            ROTA_REGISTRAR_HISTORICO_CHUVA_PICOS,
            payloadHistorico,
          );
          historicoRecente = [...historicoRecente, ...registros];
          diasHistoricoRegistrados = registros.length;
        }
        saude.registrarSucesso(
          "historico_cemaden",
          `${diasHistoricoRegistrados} registros gravados para ${dataOntem}`,
        );
      } catch (erroHistorico) {
        saude.registrarFalha("historico_cemaden", erroHistorico);
      }

      const picosComChuvaRecente = contarPicosComChuvaRecente(
        historicoRecente,
        dataLocalHoje,
      );
      const picosSobRadar =
        radarValidoNoTick || bolhasChuvaColetadas.length > 0
          ? identificarPicosSobRadar(picos, bolhasChuva)
          : (estadoOrq.cache_estado_tempo_real.picos_sob_radar ?? []);

      if (radarValidoNoTick) {
        estadoOrq.cache_estado_tempo_real.bolhas_chuva = bolhasChuva;
        estadoOrq.cache_estado_tempo_real.picos_sob_radar = picosSobRadar;
      }
      if (coletaCemaden.cadastradas !== null) {
        estadoOrq.cache_estado_tempo_real.chuva_24h_por_pico = chuva24hPorPico;
      }

      // Garante estrutura leve (sem series_por_fonte) para cada pico em estadoOrq.estado_picos
      const garantirEstadoPico = (picoId: string): EstadoPicoPersistido => {
        if (!estadoOrq.estado_picos[picoId]) {
          estadoOrq.estado_picos[picoId] = {
            checksum_sha256_previsao_publicado: "",
            atualizado_em: "",
            alertas_atualizados_em: "",
            alertas_inmet: [],
          };
        }
        return estadoOrq.estado_picos[picoId];
      };
      for (const pico of picos) garantirEstadoPico(pico.id);

      const acumuladorAnomaliasFisicas = new AcumuladorAnomaliasFisicas();
      let orcamentoEstouradoReportado = false;

      const checarOrcamentoOuAlertar = async (
        etapa: string,
      ): Promise<boolean> => {
        if (guardaOrcamento.possuiOrcamento()) return true;
        if (!orcamentoEstouradoReportado) {
          orcamentoEstouradoReportado = true;
          const motivo = guardaOrcamento.motivoEstouro() ?? "wall_clock";
          const cpuMs = guardaOrcamento.cpuDecorridaMs();
          const wallMs = guardaOrcamento.decorridoMs();
          await relatarErroSentry(
            new Error(
              `Guarda de orçamento (${motivo}) interrompeu coletas antes de '${etapa}' (CPU ${cpuMs} ms, wall ${wallMs} ms).`,
            ),
            {
              dsn: dsnSentry,
              servico: NOME_SERVICO_SENTRY,
              ambiente: ambienteSentry,
              nivel: "warning",
              fingerprint: ["orquestrador-clima-guarda-orcamento", motivo],
              tags: { motivo_orcamento: motivo },
              extras: {
                etapa_interrompida: etapa,
                motivo,
                cpu_ms: cpuMs,
                decorrido_ms: wallMs,
              },
            },
            opcoes.relatorSentry,
          );
        }
        return false;
      };

      // 5a. Alertas oficiais INMET (ciclo 28 min + micro-arquivo v2 deduplicado por hash sem coletado_em)
      if (
        executarSet.has("inmet_avisos") &&
        (await checarOrcamentoOuAlertar("inmet_avisos"))
      ) {
        const resInmet = await coletarAlertasInmet({
          picos,
          agora,
          urlEndpoint: opcoes.urlAlertasInmet,
          saude,
        });
        if (resInmet.ok) {
          fontesComColetaNoTick.add("inmet_avisos");
          estadoOrq.ultima_atualizacao_por_fonte.inmet_avisos = geradoEm;
          estadoOrq.backoff_por_fonte = limparBackoffFonte(
            estadoOrq.backoff_por_fonte,
            "inmet_avisos",
          );
          const hashAvisos = await calcularHashAvisosInmetV2(
            resInmet.alertasHistoricoR2,
          );
          if (
            hashAvisos !==
              estadoOrq.cache_estado_tempo_real.ultimo_hash_avisos_inmet_v2
          ) {
            try {
              await publicarMicroArquivoAvisosInmetV2(ctxDataLake, {
                coletadoEm: geradoEm,
                hashAvisos,
                alertas: resInmet.alertasHistoricoR2,
              });
              gravacoesDataLakeV2++;
              estadoOrq.cache_estado_tempo_real.ultimo_hash_avisos_inmet_v2 =
                hashAvisos;
            } catch {
              falhasDataLakeV2++;
            }
          }
          for (const pico of picos) {
            const ep = garantirEstadoPico(pico.id);
            const novosAlertas = resInmet.alertasPorPico[pico.id] ?? [];
            if (!alertasInmetIguais(ep.alertas_inmet, novosAlertas)) {
              ep.alertas_inmet = novosAlertas;
              ep.alertas_atualizados_em = geradoEm;
              picosComAlteracaoPrevisao.add(pico.id);
            }
          }
        } else {
          estadoOrq.backoff_por_fonte = atualizarBackoffAposFalha(
            estadoOrq.backoff_por_fonte,
            "inmet_avisos",
            agora,
            resInmet.erroResumo ?? "INMET indisponível",
          );
        }
      }

      // 5b. Previsões públicas multimodelo por célula (6 Open-Meteo + MET Norway)
      // Barreira estrutural: fontes PRIVADO_DATALAKE jamais entram neste loop nem em estado_celulas_clima.
      for (const fonteId of planoTick.executar) {
        const def = obterDefinicaoFonte(fonteId);
        if (
          !def ||
          def.categoria !== "PREVISAO" ||
          !ehFontePublicaDinamica(fonteId)
        ) {
          continue;
        }
        if (!(await checarOrcamentoOuAlertar(fonteId))) break;

        const fontePublicaId = fonteId as IdFontePrevisaoPublica;
        const dedup = dedupPorFonte[fontePublicaId];
        const celulasPublicasIds = new Set(
          dedup.celulasPublicas.map((c) => c.celulaId),
        );
        const picosPorCelula = new Map<string, string[]>();
        for (const [picoId, cid] of Object.entries(dedup.mapaPicoParaCelula)) {
          (picosPorCelula.get(cid) ?? picosPorCelula.set(cid, []).get(cid)!)
            .push(picoId);
        }

        const persistirCelulasPublicasEArquivarV2 = async (
          seriesBrutasParaArquivar: Record<string, SerieCelulaPrevisaoR2>,
        ): Promise<void> => {
          const { publicas, calibracao } = separarSeriesPorEscopo(
            seriesBrutasParaArquivar,
            celulasPublicasIds,
            calibracaoHabilitada,
          );

          const linhasUpsert: LinhaEstadoCelulaClima[] = [];
          const mapaFonteEmMemoria = estadoCelulas[fontePublicaId] ??
            (estadoCelulas[fontePublicaId] = {});
          for (const [celulaId, serieBruta] of Object.entries(publicas)) {
            const picosDaCelula = picosPorCelula.get(celulaId) ?? [];
            const serieRecortada120 = recortarSerieParaPublicacaoPublica(
              serieBruta,
              {
                acumulador: acumuladorAnomaliasFisicas,
                picoId: picosDaCelula[0],
              },
            );
            const serieQuente: SerieCelulaPrevisaoR2 = {
              ...serieRecortada120,
              fonte_id: fontePublicaId,
              latitude_celula: serieBruta.latitude_celula,
              longitude_celula: serieBruta.longitude_celula,
              altitude_modelo_m: serieBruta.altitude_modelo_m,
            };
            mapaFonteEmMemoria[celulaId] = serieQuente;
            linhasUpsert.push({
              fonte_id: fontePublicaId,
              celula_id: celulaId,
              grade_graus: def.gradeDeduplicacaoGraus!,
              latitude_celula: serieBruta.latitude_celula,
              longitude_celula: serieBruta.longitude_celula,
              altitude_modelo_m: serieBruta.altitude_modelo_m,
              rodada_modelo_utc: serieBruta.rodada_modelo_utc || null,
              serie_120h: serieRecortada120,
            });
            for (const picoId of picosDaCelula) {
              picosComAlteracaoPrevisao.add(picoId);
            }
          }

          if (linhasUpsert.length > 0) {
            await upsertEstadoCelulasClimaSupabase(
              supabaseUrl,
              chaveServiceRole,
              linhasUpsert,
            );
          }

          // Micro-arquivos v2 recebem as séries BRUTAS completas (sem recorte 120 h nem ajuste SRTM)
          if (Object.keys(publicas).length > 0) {
            try {
              await publicarMicroArquivoPrevisaoV2(ctxDataLake, {
                escopo: "publico",
                fonteId: fontePublicaId,
                gradeGraus: def.gradeDeduplicacaoGraus!,
                coletadoEm: geradoEm,
                rodadaModeloUtc: extrairRodadaRepresentativa(publicas),
                previsoesPorCelula: publicas,
              });
              gravacoesDataLakeV2++;
            } catch {
              falhasDataLakeV2++;
            }
          }
          if (Object.keys(calibracao).length > 0) {
            try {
              await publicarMicroArquivoPrevisaoV2(ctxDataLake, {
                escopo: "calibracao",
                fonteId: fontePublicaId,
                gradeGraus: def.gradeDeduplicacaoGraus!,
                coletadoEm: geradoEm,
                rodadaModeloUtc: extrairRodadaRepresentativa(calibracao),
                previsoesPorCelula: calibracao,
              });
              gravacoesDataLakeV2++;
            } catch {
              falhasDataLakeV2++;
            }
          }
        };

        if (fontePublicaId === "met_norway") {
          const resMet = await coletarPrevisaoMetNorway({
            celulas: dedup.celulasTodas,
            cacheAnterior: estadoOrq.cache_met_norway_por_pico,
            seriesAnterioresPorCelula: estadoCelulas.met_norway ?? {},
            agora,
            urlBase: opcoes.urlBaseMetNorway,
            maxCelulasRequisicaoPorTick: opcoes.maxCelulasMetNorwayPorTick,
            cicloIniciadoEm: cicloMetNorwayAtivo,
            saude,
          });
          estadoOrq.cache_met_norway_por_pico = resMet.cacheAtualizado;
          if (resMet.atualizadosNaRodada > 0) {
            fontesComColetaNoTick.add("met_norway");
            await persistirCelulasPublicasEArquivarV2(
              resMet.seriesAtualizadasPorCelula,
            );
          }
          if (resMet.status === "ok") {
            estadoOrq.backoff_por_fonte = limparBackoffFonte(
              estadoOrq.backoff_por_fonte,
              "met_norway",
            );
            if (resMet.celulasPendentesRestantes > 0) {
              estadoOrq.cache_estado_tempo_real.met_norway_ciclo_iniciado_em =
                cicloMetNorwayAtivo ?? geradoEm;
            } else {
              delete estadoOrq.cache_estado_tempo_real
                .met_norway_ciclo_iniciado_em;
              estadoOrq.ultima_atualizacao_por_fonte.met_norway = geradoEm;
            }
          } else {
            if (
              resMet.celulasPendentesRestantes > 0 ||
              resMet.status === "parcial"
            ) {
              estadoOrq.cache_estado_tempo_real.met_norway_ciclo_iniciado_em =
                cicloMetNorwayAtivo ?? geradoEm;
            }
            estadoOrq.backoff_por_fonte = atualizarBackoffAposFalha(
              estadoOrq.backoff_por_fonte,
              "met_norway",
              agora,
              resMet.erroResumo ?? "MET Norway degradado",
            );
          }
          continue;
        }

        // Consulta exclusivamente células públicas em 120 h na API Open-Meteo (-96% de cota);
        // células privadas de calibração e horizontes longos (168 h) são coletados sem cota via
        // s3://openmeteo/data/ no repositório aresta_pipelines.
        const resOm = await coletarPrevisaoOpenMeteo({
          fonteId: fontePublicaId as IdFonteOpenMeteo,
          celulas: dedup.celulasPublicas,
          agora,
          urlBase: opcoes.urlBaseOpenMeteo,
          urlProxy: urlProxyOpenMeteo,
          tokenProxy: tokenProxyOpenMeteo,
          cfAccessClientId: cfAccessClientIdProxyOpenMeteo,
          cfAccessClientSecret: cfAccessClientSecretProxyOpenMeteo,
          guardaOrcamento,
          saude,
          relatorSentry: opcoes.relatorSentry,
          dsnSentry,
          ambienteSentry,
        });
        if (Object.keys(resOm.seriesPorCelula).length > 0) {
          fontesComColetaNoTick.add(fontePublicaId);
          await persistirCelulasPublicasEArquivarV2(resOm.seriesPorCelula);
        }
        // Coletas "parcial" preservam as células já obtidas acima, mas entram em backoff sem
        // avançar `ultima_atualizacao_por_fonte` para re-coletar os lotes faltantes sem esperar
        // o ciclo completo de 6–12 h.
        if (resOm.status !== "ok") {
          estadoOrq.backoff_por_fonte = atualizarBackoffAposFalha(
            estadoOrq.backoff_por_fonte,
            fontePublicaId,
            agora,
            resOm.erroResumo ?? "Open-Meteo degradado",
            { retryAfterSegundos: resOm.retryAfterSegundos },
          );
        } else {
          estadoOrq.ultima_atualizacao_por_fonte[fontePublicaId] = geradoEm;
          estadoOrq.backoff_por_fonte = limparBackoffFonte(
            estadoOrq.backoff_por_fonte,
            fontePublicaId,
          );
        }
      }

      // 5c. PARDIG-NRT (Zarr v3 + zstd, público + calibração na mesma descompressão; avanço contíguo item a item)
      if (
        executarSet.has("pardig") &&
        (await checarOrcamentoOuAlertar("pardig"))
      ) {
        const resPardig = await coletarQuadrosPardig({
          picos,
          pontosCalibracao: calibracaoHabilitada
            ? pontosCalibracaoGrade
            : undefined,
          ultimoQuadroPardigUtc: estadoOrq.ultimo_quadro_pardig_utc,
          agora,
          urlBase: opcoes.urlBasePardig,
          saude,
          relatorSentry: opcoes.relatorSentry,
          dsnSentry,
          ambienteSentry,
        });

        if (resPardig.quadrosColetados.length === 0) {
          // Avança apenas sobre eventuais lacunas permanentes (> 12h) puladas sem quadros a gravar
          estadoOrq.ultimo_quadro_pardig_utc = resPardig.ultimoQuadroPardigUtc;
        } else {
          fontesComColetaNoTick.add("pardig");
          for (const quadro of resPardig.quadrosColetados) {
            try {
              await publicarMicroArquivoPardigV2(ctxDataLake, {
                escopo: "publico",
                quadroUtc: quadro.quadro_utc,
                coletadoEm: quadro.coletado_em,
                precipitacaoMmPorPonto: quadro.precipitacao_mm_por_pico,
              });
              gravacoesDataLakeV2++;
              if (
                calibracaoHabilitada &&
                Object.keys(quadro.precipitacao_mm_por_calibracao).length > 0
              ) {
                await publicarMicroArquivoPardigV2(ctxDataLake, {
                  escopo: "calibracao",
                  quadroUtc: quadro.quadro_utc,
                  coletadoEm: quadro.coletado_em,
                  precipitacaoMmPorPonto: quadro.precipitacao_mm_por_calibracao,
                });
                gravacoesDataLakeV2++;
              }
              // Avança o ponteiro contiguamente somente após HTTP 200 confirmado no(s) upload(s) do quadro
              estadoOrq.ultimo_quadro_pardig_utc = quadro.quadro_utc;
            } catch {
              falhasDataLakeV2++;
              break;
            }
          }
        }

        if (resPardig.houveErroFatal) {
          estadoOrq.backoff_por_fonte = atualizarBackoffAposFalha(
            estadoOrq.backoff_por_fonte,
            "pardig",
            agora,
            "Falha ao ler PARDIG-NRT",
          );
        } else {
          estadoOrq.ultima_atualizacao_por_fonte.pardig = geradoEm;
          estadoOrq.backoff_por_fonte = limparBackoffFonte(
            estadoOrq.backoff_por_fonte,
            "pardig",
          );
        }
      }

      // 6. Propaga saúde preservada das fontes já processadas (exclui weathernext_3)
      saude.propagarNaoExecutadas(
        saudeFontesAnterior,
        FONTES_CLIMA_REGISTRADAS
          .filter((f) => f.fonteId !== "weathernext_3")
          .map((f) => f.fonteId),
      );

      // 7. Resolve séries públicas por pico a partir de `estado_celulas_clima` e publica borda R2 com ajuste SRTM
      const seriesPorPico: Record<
        string,
        Record<string, SeriePrevisaoEntradaPublica>
      > = {};
      for (const pico of picos) {
        const mapaPico: Record<string, SeriePrevisaoEntradaPublica> = {};
        for (const fonteId of FONTES_PREVISAO_PUBLICAS) {
          const cid = dedupPorFonte[fonteId].mapaPicoParaCelula[pico.id];
          const serie = cid ? estadoCelulas[fonteId]?.[cid] : undefined;
          if (serie) {
            mapaPico[fonteId] = serie;
          }
        }
        seriesPorPico[pico.id] = mapaPico;
      }

      let falhasPublicacaoPrevisao = 0;
      let previsoesPublicadas = 0;
      const picosParaPublicar = picos.filter((pico) => {
        const ep = garantirEstadoPico(pico.id);
        const seriesDoPico = seriesPorPico[pico.id] ?? {};
        const totalSeries = Object.keys(seriesDoPico).length;
        // Defesa contra republicação vazia: nunca sobrescreve previsão já publicada com 0 séries
        // (inclusive durante alerta INMET ativo, para não apagar previsões válidas da borda).
        if (
          totalSeries === 0 &&
          ep.checksum_sha256_previsao_publicado.length > 0
        ) {
          return false;
        }
        const possuiConteudo = totalSeries > 0 || ep.alertas_inmet.length > 0;
        if (!possuiConteudo) return false;
        return (
          picosComAlteracaoPrevisao.has(pico.id) ||
          ep.checksum_sha256_previsao_publicado.length === 0 ||
          maiorTimestampConteudoPico(ep, seriesDoPico) !== ep.atualizado_em
        );
      });

      let idxPub = 0;
      await Promise.all(
        Array.from(
          {
            length: Math.min(
              CONCORRENCIA_PUBLICACAO_R2_PICOS,
              picosParaPublicar.length,
            ),
          },
          async () => {
            while (idxPub < picosParaPublicar.length) {
              const pico = picosParaPublicar[idxPub++];
              const ep = garantirEstadoPico(pico.id);
              const seriesDoPico = seriesPorPico[pico.id] ?? {};
              try {
                const serializada = await montarPrevisaoPicoDetalhadaBinario({
                  picoId: pico.id,
                  seriesPorFonte: seriesDoPico,
                  altitudePicoM: altitudesPorPico[pico.id] ?? null,
                  alertasInmet: ep.alertas_inmet,
                  alertasAtualizadosEm: ep.alertas_atualizados_em,
                  acumuladorAnomalias: acumuladorAnomaliasFisicas,
                });
                if (
                  serializada.checksumSha256 ===
                    ep.checksum_sha256_previsao_publicado
                ) {
                  ep.atualizado_em = serializada.mensagem.gerado_em;
                  continue;
                }
                const chaveBinaria = chavePrevisaoPicoR2(pico.id);
                await Promise.all([
                  publicadorR2.publicarObjeto({
                    bucket: bucketDinamico,
                    chave: chaveBinaria,
                    corpo: serializada.bytes,
                    contentType: "application/x-protobuf",
                    cacheControl: "public, max-age=300",
                  }),
                  publicadorR2.publicarObjeto({
                    bucket: bucketDinamico,
                    chave: chaveYamlCorrespondente(chaveBinaria),
                    corpo: serializarPrevisaoPicoParaYaml(serializada.mensagem),
                    contentType: "text/yaml; charset=utf-8",
                    cacheControl: "public, max-age=300",
                  }),
                ]);
                ep.checksum_sha256_previsao_publicado =
                  serializada.checksumSha256;
                ep.atualizado_em = serializada.mensagem.gerado_em;
                previsoesPublicadas++;
              } catch (erroPubPrevisao) {
                falhasPublicacaoPrevisao++;
                await relatarErroSentry(
                  erroPubPrevisao,
                  {
                    dsn: dsnSentry,
                    servico: NOME_SERVICO_SENTRY,
                    ambiente: ambienteSentry,
                    nivel: "error",
                    fingerprint: ["publicacao-r2-previsao-pico-erro", pico.id],
                    tags: {
                      origem: "publicacao_r2_previsao",
                      pico_id: pico.id,
                    },
                  },
                  opcoes.relatorSentry,
                );
              }
            }
          },
        ),
      );

      let indicePublicadoComSucesso = false;
      try {
        const saudeParaIndicePublico: Record<string, EstadoFonteJson> = {
          ...saude.paraJson(),
          ...(saudeFontesAnterior.weathernext_3
            ? { weathernext_3: saudeFontesAnterior.weathernext_3 }
            : {}),
          ...(saudeFontesAnterior.arquivamento_r2_historico
            ? {
              arquivamento_r2_historico:
                saudeFontesAnterior.arquivamento_r2_historico,
            }
            : {}),
        };
        const indiceMontado = montarIndiceDinamicoCompleto({
          geradoEm,
          agora,
          picos,
          bolhasChuva,
          bolhasIncendio,
          chuva24hPorPico,
          picosSobRadar,
          saudeFontes: saudeParaIndicePublico,
          ultimaAtualizacaoPorFonte: estadoOrq.ultima_atualizacao_por_fonte,
          estadoPicos: estadoOrq.estado_picos,
          seriesPorPico,
          altitudesPorPico,
          acumuladorAnomalias: acumuladorAnomaliasFisicas,
        });
        await Promise.all([
          publicadorR2.publicarObjeto({
            bucket: bucketDinamico,
            chave: CHAVE_INDICE_DINAMICO,
            corpo: indiceMontado.bytes,
            contentType: "application/x-protobuf",
            cacheControl: "public, max-age=300",
          }),
          publicadorR2.publicarObjeto({
            bucket: bucketDinamico,
            chave: chaveYamlCorrespondente(CHAVE_INDICE_DINAMICO),
            corpo: serializarIndiceDinamicoParaYaml(indiceMontado.mensagem),
            contentType: "text/yaml; charset=utf-8",
            cacheControl: "public, max-age=300",
          }),
        ]);
        indicePublicadoComSucesso = true;
        if (falhasPublicacaoPrevisao > 0) {
          saude.registrarParcial(
            "publicacao_r2_dinamico",
            `indice publicado; ${falhasPublicacaoPrevisao} previsões falharam`,
          );
        } else {
          saude.registrarSucesso(
            "publicacao_r2_dinamico",
            `indice + ${previsoesPublicadas} previsões publicadas`,
          );
          estadoOrq.ultima_atualizacao_por_fonte.publicacao_r2_dinamico =
            geradoEm;
        }
      } catch (erroR2Dinamico) {
        saude.registrarFalha("publicacao_r2_dinamico", erroR2Dinamico);
      }

      // 7a-obs. Reporta anomalias físicas grosseiras descartadas na fronteira pública (warning deduplicado)
      for (const anomalia of acumuladorAnomaliasFisicas.listarResumos()) {
        await relatarErroSentry(
          new Error(
            `Anomalia física grosseira descartada na fronteira pública (${anomalia.fonteId}.${anomalia.variavel}: ${anomalia.ocorrencias} ocorrência(s), faixa [${anomalia.menorValor}, ${anomalia.maiorValor}]).`,
          ),
          {
            dsn: dsnSentry,
            servico: NOME_SERVICO_SENTRY,
            ambiente: ambienteSentry,
            nivel: "warning",
            fingerprint: [
              "clima-anomalia-fisica-fonte",
              anomalia.fonteId,
              anomalia.variavel,
            ],
            tags: {
              fonte: anomalia.fonteId,
              variavel: anomalia.variavel,
              origem: "sanitizador_fisico_previsao",
            },
            extras: {
              ocorrencias: anomalia.ocorrencias,
              menor_valor: anomalia.menorValor,
              maior_valor: anomalia.maiorValor,
              picos_amostra: anomalia.picosAmostra,
            },
          },
          opcoes.relatorSentry,
        );
      }

      // 7b. Google DeepMind WeatherNext 3 (PRIVADO_DATALAKE — executa após R2 público, avanço contíguo item a item)
      if (
        executarSet.has("weathernext_3") &&
        (await checarOrcamentoOuAlertar("weathernext_3"))
      ) {
        const resWn = await coletarPrevisaoWeatherNext({
          picos,
          pontosCalibracao: calibracaoHabilitada
            ? pontosCalibracaoGrade
            : undefined,
          credenciaisJson: obterEnv("GCP_WEATHERNEXT_SA_JSON"),
          projectId: (obterEnv("GCP_WEATHERNEXT_PROJECT_ID") ?? "").trim() ||
            undefined,
          dataset: (obterEnv("GCP_WEATHERNEXT_DATASET") ?? "").trim() ||
            undefined,
          ultimoInitWeatherNextUtc:
            estadoOrq.cache_estado_tempo_real.ultimo_init_weathernext_utc ??
              null,
          ultimaDataArquivadaUtc: estadoOrq.ultima_data_arquivada_utc,
          agora,
          urlBaseBigQuery: opcoes.urlBaseBigQuery,
          saude,
          guardaOrcamento,
          relatorSentry: opcoes.relatorSentry,
          dsnSentry,
          ambienteSentry,
        });

        // Bytes já faturados no BigQuery são sempre contabilizados mesmo se algum upload R2 falhar depois
        if (resWn.bytesCobrados > 0) {
          const cotaAtualizada = await acumularCotaMensalBigQuery({
            estadoAtual: {
              mes: estadoOrq.cache_estado_tempo_real.mes_cota_bigquery_utc,
              bytesMes:
                estadoOrq.cache_estado_tempo_real.bytes_cobrados_bigquery_mes,
              ultimoAlertaEm:
                estadoOrq.cache_estado_tempo_real
                  .ultimo_alerta_cota_bigquery_em,
            },
            bytesNovos: resWn.bytesCobrados,
            agora,
            relatorSentry: opcoes.relatorSentry,
            dsnSentry,
            ambienteSentry,
          });
          estadoOrq.cache_estado_tempo_real.mes_cota_bigquery_utc =
            cotaAtualizada.mes;
          estadoOrq.cache_estado_tempo_real.bytes_cobrados_bigquery_mes =
            cotaAtualizada.bytesMes;
          if (cotaAtualizada.ultimoAlertaEm) {
            estadoOrq.cache_estado_tempo_real.ultimo_alerta_cota_bigquery_em =
              cotaAtualizada.ultimoAlertaEm;
          } else {
            delete estadoOrq.cache_estado_tempo_real
              .ultimo_alerta_cota_bigquery_em;
          }
        }

        const celulasPublicasWnIds = new Set(
          dedupPorFonte.weathernext_3.celulasPublicas.map((c) => c.celulaId),
        );
        const defWn = obterDefinicaoFonte("weathernext_3")!;
        if (resWn.rodadasColetadas.length === 0) {
          if (resWn.ultimoInitCandidatoUtc) {
            estadoOrq.cache_estado_tempo_real.ultimo_init_weathernext_utc =
              resWn.ultimoInitCandidatoUtc;
          }
        } else {
          fontesComColetaNoTick.add("weathernext_3");
          for (const rodada of resWn.rodadasColetadas) {
            const { publicas, calibracao } = separarSeriesPorEscopo(
              rodada.previsoesPorCelula,
              celulasPublicasWnIds,
              calibracaoHabilitada,
            );
            try {
              if (Object.keys(publicas).length > 0) {
                await publicarMicroArquivoPrevisaoV2(ctxDataLake, {
                  escopo: "publico",
                  fonteId: "weathernext_3",
                  gradeGraus: defWn.gradeDeduplicacaoGraus!,
                  coletadoEm: rodada.coletadoEm,
                  rodadaModeloUtc: rodada.rodadaModeloUtc,
                  previsoesPorCelula: publicas,
                });
                gravacoesDataLakeV2++;
              }
              if (Object.keys(calibracao).length > 0) {
                await publicarMicroArquivoPrevisaoV2(ctxDataLake, {
                  escopo: "calibracao",
                  fonteId: "weathernext_3",
                  gradeGraus: defWn.gradeDeduplicacaoGraus!,
                  coletadoEm: rodada.coletadoEm,
                  rodadaModeloUtc: rodada.rodadaModeloUtc,
                  previsoesPorCelula: calibracao,
                });
                gravacoesDataLakeV2++;
              }
              // Avança o ponteiro contiguamente somente após confirmação HTTP 200 dos uploads da rodada
              estadoOrq.cache_estado_tempo_real.ultimo_init_weathernext_utc =
                rodada.rodadaModeloUtc;
            } catch {
              falhasDataLakeV2++;
              break;
            }
          }
        }

        if (resWn.houveErroFatal) {
          estadoOrq.backoff_por_fonte = atualizarBackoffAposFalha(
            estadoOrq.backoff_por_fonte,
            "weathernext_3",
            agora,
            resWn.erroResumo ?? "WeatherNext 3 indisponível",
          );
        } else {
          estadoOrq.ultima_atualizacao_por_fonte.weathernext_3 = geradoEm;
          estadoOrq.backoff_por_fonte = limparBackoffFonte(
            estadoOrq.backoff_por_fonte,
            "weathernext_3",
          );
        }
      }
      saude.propagarNaoExecutadas(saudeFontesAnterior, ["weathernext_3"]);

      // 8. Consolida saúde do Data Lake v2 (gravação direta em R2 Privado, zero buffer Postgres)
      if (falhasDataLakeV2 > 0 && gravacoesDataLakeV2 === 0) {
        saude.registrarFalha(
          "arquivamento_r2_historico",
          `${falhasDataLakeV2} falha(s) ao gravar micro-arquivos v2 no R2 privado`,
        );
      } else if (falhasDataLakeV2 > 0) {
        saude.registrarParcial(
          "arquivamento_r2_historico",
          `${gravacoesDataLakeV2} micro-arquivos v2 gravados; ${falhasDataLakeV2} falha(s)`,
        );
      } else {
        saude.registrarSucesso(
          "arquivamento_r2_historico",
          `${gravacoesDataLakeV2} micro-arquivos v2 gravados`,
        );
        estadoOrq.ultima_atualizacao_por_fonte.arquivamento_r2_historico =
          geradoEm;
      }

      // 9. Auditoria leve de saúde de infraestrutura Supabase (`net._http_response` >= 400, `cron.job_run_details` failed + tamanho do banco)
      try {
        const cursorAnterior =
          estadoOrq.cache_estado_tempo_real.ultimo_http_response_auditado_id ??
          0;
        const cursorCronAnterior =
          estadoOrq.cache_estado_tempo_real.ultimo_cron_run_auditado_id;
        const cursorCronConsulta = cursorCronAnterior !== undefined
          ? cursorCronAnterior
          : (cursorAnterior > 0 ? null : 0);
        const auditoriaInfra = await auditarSaudeInfraClimaSupabase(
          supabaseUrl,
          chaveServiceRole,
          cursorAnterior,
          cursorCronConsulta,
        );
        estadoOrq.cache_estado_tempo_real.ultimo_http_response_auditado_id =
          Math.max(cursorAnterior, auditoriaInfra.maior_id_http_response);
        estadoOrq.cache_estado_tempo_real.ultimo_cron_run_auditado_id =
          Math.max(cursorCronAnterior ?? 0, auditoriaInfra.maior_runid_cron);

        for (const falhaHttp of auditoriaInfra.falhas_http) {
          const codigoRotulo = falhaHttp.timed_out
            ? "timeout"
            : String(falhaHttp.status_code ?? "desconhecido");
          await relatarErroSentry(
            new Error(
              `Falha de infraestrutura Supabase pg_net (id=${falhaHttp.id}, status=${codigoRotulo}): ${
                falhaHttp.content || falhaHttp.error_msg || "sem detalhe"
              }`,
            ),
            {
              dsn: dsnSentry,
              servico: NOME_SERVICO_SENTRY,
              ambiente: ambienteSentry,
              nivel: "error",
              fingerprint: ["supabase-infra-pg-net-falha", codigoRotulo],
              tags: {
                origem: "pg_net_auditoria",
                status_code: codigoRotulo,
              },
              extras: {
                id_http_response: falhaHttp.id,
                status_code: falhaHttp.status_code,
                timed_out: falhaHttp.timed_out,
                error_msg: falhaHttp.error_msg,
                content: falhaHttp.content,
                created: falhaHttp.created,
              },
            },
            opcoes.relatorSentry,
          );
        }

        for (const falhaCron of auditoriaInfra.falhas_cron) {
          await relatarErroSentry(
            new Error(
              `Falha SQL no pg_cron '${falhaCron.jobname}' (runid=${falhaCron.runid}): ${
                falhaCron.return_message || "sem detalhe"
              }`,
            ),
            {
              dsn: dsnSentry,
              servico: NOME_SERVICO_SENTRY,
              ambiente: ambienteSentry,
              nivel: "error",
              fingerprint: ["supabase-infra-pg-cron-falha", falhaCron.jobname],
              tags: {
                origem: "pg_cron_auditoria",
                jobname: falhaCron.jobname,
              },
              extras: {
                runid: falhaCron.runid,
                jobid: falhaCron.jobid,
                jobname: falhaCron.jobname,
                status: falhaCron.status,
                return_message: falhaCron.return_message,
                start_time: falhaCron.start_time,
              },
            },
            opcoes.relatorSentry,
          );
        }

        if (auditoriaInfra.tamanho_banco_bytes >= LIMIAR_ALERTA_BANCO_BYTES) {
          const ultimoAlertaBancoIso =
            estadoOrq.cache_estado_tempo_real.ultimo_alerta_tamanho_banco_em;
          const idadeAlertaBancoMs =
            ultimoAlertaBancoIso &&
              Number.isFinite(Date.parse(ultimoAlertaBancoIso))
              ? agora.getTime() - Date.parse(ultimoAlertaBancoIso)
              : Infinity;
          if (idadeAlertaBancoMs >= INTERVALO_BATIMENTO_PERSISTENCIA_SENTRY_MS) {
            const tamanhoMb = Math.round(
              (auditoriaInfra.tamanho_banco_bytes / (1024 * 1024)) * 10,
            ) / 10;
            const enviadoBanco = await relatarErroSentry(
              new Error(
                `Banco Supabase atingiu ${tamanhoMb} MB (>= 400 MB / 80% do limite de 500 MB do plano gratuito).`,
              ),
              {
                dsn: dsnSentry,
                servico: NOME_SERVICO_SENTRY,
                ambiente: ambienteSentry,
                nivel: "warning",
                fingerprint: ["supabase-infra-banco-capacidade"],
                tags: { origem: "auditoria_tamanho_banco" },
                extras: {
                  tamanho_banco_bytes: auditoriaInfra.tamanho_banco_bytes,
                  tamanho_banco_mb: tamanhoMb,
                  limite_plano_mb: 500,
                },
              },
              opcoes.relatorSentry,
            );
            if (enviadoBanco) {
              estadoOrq.cache_estado_tempo_real.ultimo_alerta_tamanho_banco_em =
                geradoEm;
            }
          }
        }
      } catch (erroAuditoriaInfra) {
        await relatarErroSentry(
          erroAuditoriaInfra,
          {
            dsn: dsnSentry,
            servico: NOME_SERVICO_SENTRY,
            ambiente: ambienteSentry,
            nivel: "warning",
            fingerprint: ["supabase-infra-auditoria-erro"],
          },
          opcoes.relatorSentry,
        );
      }

      // 10. Reporta transições de saúde deduplicadas ao Sentry e grava estado consolidado leve
      await reportarTransicoesSaudeSentry({
        saudeAtual: saude,
        saudeAnterior: saudeFontesAnterior,
        relator: opcoes.relatorSentry,
        dsn: dsnSentry,
        servico: NOME_SERVICO_SENTRY,
        ambiente: ambienteSentry,
        agora,
      });

      const saudeJson = saude.paraJson();
      estadoOrq.saude_fontes = saudeJson;

      await salvarEstadoOrquestradorSupabase(
        supabaseUrl,
        chaveServiceRole,
        estadoOrq,
      );

      // Limpeza condicional de `picos_comunidade_pendentes` SOMENTE após índice R2 + estado salvos
      if (
        indicePublicadoComSucesso &&
        resultadoComunidade.picosConfirmadosParaLimparFila.length > 0
      ) {
        try {
          await limparPicosComunidadeConfirmados({
            supabaseUrl,
            chaveServiceRole,
            picosConfirmados: resultadoComunidade.picosConfirmadosParaLimparFila,
          });
        } catch (erroLimparFilaComunidade) {
          await relatarErroSentry(
            erroLimparFilaComunidade,
            {
              dsn: dsnSentry,
              servico: NOME_SERVICO_SENTRY,
              ambiente: ambienteSentry,
              nivel: "warning",
              fingerprint: ["publicador-comunidade-limpar-fila-erro"],
              tags: { origem: "publicador_comunidade_dinamico" },
            },
            opcoes.relatorSentry,
          );
        }
      }

      const duracaoWallMs = Math.max(
        0,
        (opcoes.agoraWallClockMs ?? Date.now)() - inicioWallMs,
      );
      const mesAtualUtc = geradoEm.slice(0, 7);
      const bytesMesBigQuery =
        estadoOrq.cache_estado_tempo_real.mes_cota_bigquery_utc === mesAtualUtc
          ? estadoOrq.cache_estado_tempo_real.bytes_cobrados_bigquery_mes ?? null
          : null;
      await enviarSaudeClimaPainel({
        urlBase: opcoes.urlBasePainelIngestao ??
          obterEnv("PAINEL_INGESTAO_URL"),
        token: obterEnv("PAINEL_INGESTAO_CLIMA_TOKEN"),
        payload: montarPayloadSaudeClimaPainel({
          geradoEm,
          duracaoMs: duracaoWallMs,
          cpuMs: guardaOrcamento.cpuDecorridaMs(),
          saudeAtual: saude,
          fontesComColetaNoTick,
          ultimaAtualizacaoPorFonte: estadoOrq.ultima_atualizacao_por_fonte,
          ultimoQuadroPardigUtc: estadoOrq.ultimo_quadro_pardig_utc ?? null,
          ultimoInitWeatherNextUtc:
            estadoOrq.cache_estado_tempo_real.ultimo_init_weathernext_utc ??
              null,
          bytesMesBigQuery,
          ufsFalhasCemaden: executarSet.has("cemaden")
            ? coletaCemaden.ufsFalhas
            : [],
        }),
        fetchFn: opcoes.fetchIngestaoPainel,
        relatorSentry: opcoes.relatorSentry,
        dsnSentry,
        ambienteSentry,
        servicoSentry: NOME_SERVICO_SENTRY,
      });

      const duracaoSegundos = duracaoWallMs / 1000;
      await enviarCheckInSentryCrons(
        {
          dsn: dsnSentry,
          monitorSlug,
          checkInId,
          status: "ok",
          ambiente: ambienteSentry,
          duracaoSegundos,
        },
        opcoes.relatorSentryCrons,
      );

      const respostaSucesso: RespostaAtualizarDadosDinamicos = {
        sucesso: true,
        gerado_em: geradoEm,
        total_picos: picos.length,
        novos_picos_altimetria: picosSemAltimetria.length,
        altimetria_rotacionada: altimetriaRotacionada,
        malha_viaria_rotacionada: malhaViariaRotacionada,
        bolhas_ativas: bolhasChuva.length,
        bolhas_incendio_ativas: bolhasIncendio.length,
        picos_com_chuva_recente: picosComChuvaRecente,
        picos_sem_pluviometro: picosSemPluviometro,
        dias_historico_registrados: diasHistoricoRegistrados,
        comunidade_picos_processados: resultadoComunidade.picosProcessados,
        comunidade_picos_publicados: resultadoComunidade.picosPublicados,
        comunidade_picos_removidos: resultadoComunidade.picosRemovidos,
        comunidade_picos_sem_mudanca: resultadoComunidade.picosSemMudanca,
        comunidade_falhas: resultadoComunidade.falhas,
        licenca_dinamico_publicada: licencaDinamicoPublicada,
        fontes_degradadas: saude.fontesDegradadas(),
        saude_fontes: saudeJson,
      };
      return respostaJson(respostaSucesso);
    } catch (erro) {
      const mensagem = erro instanceof Error ? erro.message : String(erro);
      console.error(
        `[atualizar-dados-dinamicos] Falha abortada com segurança: ${mensagem}`,
      );
      await relatarErroSentry(
        erro,
        {
          dsn: dsnSentry,
          servico: NOME_SERVICO_SENTRY,
          ambiente: ambienteSentry,
          nivel: "error",
          requisicao: req,
        },
        opcoes.relatorSentry,
      );
      const duracaoSegundos =
        Math.max(0, (opcoes.agoraWallClockMs ?? Date.now)() - inicioWallMs) /
        1000;
      await enviarCheckInSentryCrons(
        {
          dsn: dsnSentry,
          monitorSlug,
          checkInId,
          status: "error",
          ambiente: ambienteSentry,
          duracaoSegundos,
        },
        opcoes.relatorSentryCrons,
      );
      return respostaJson(
        {
          sucesso: false,
          erro: mensagem,
          detalhe:
            "Rotação abortada para preservar intactos os slots atual e copia_seguranca.",
        },
        502,
      );
    }
  };
}

const MOTIVOS_ENCERRAMENTO_NORMAIS = new Set([
  "earlydrop",
  "early_drop",
  "idle",
]);

/**
 * Determina se o motivo de encerramento recebido no evento `beforeunload` do Edge Runtime
 * indica corte abrupto de recurso (como `cpu_time`, `wall_clock` ou `memory_limit`),
 * ignorando reciclagens normais de ociosidade (`early_drop` / `EarlyDrop` / `idle`).
 */
export function deveReportarMotivoBeforeUnload(motivo?: string): boolean {
  const normalizado = motivo?.trim().toLowerCase() ?? "";
  if (!normalizado) return false;
  return !MOTIVOS_ENCERRAMENTO_NORMAIS.has(normalizado);
}

if (import.meta.main) {
  globalThis.addEventListener("beforeunload", (evento: Event) => {
    const detalhe = (evento as CustomEvent<{ reason?: string }>).detail;
    const motivo = detalhe?.reason ?? "";
    if (deveReportarMotivoBeforeUnload(motivo)) {
      console.error(
        `[atualizar-dados-dinamicos] Encerramento abrupto do isolate Edge Runtime: ${motivo}`,
      );
      void relatarErroSentry(
        new Error(
          `Encerramento abrupto do isolate Supabase Edge Runtime (beforeunload): ${motivo}`,
        ),
        {
          dsn: obterDsnSentryPadrao(),
          servico: NOME_SERVICO_SENTRY,
          ambiente: Deno.env.get("SENTRY_ENVIRONMENT") ?? "producao",
          nivel: "error",
          fingerprint: ["supabase-edge-beforeunload", motivo],
          tags: { origem: "beforeunload", motivo_encerramento: motivo },
        },
      );
    }
  });
  Deno.serve(criarManipuladorAtualizarDadosDinamicos());
}

function respostaJson(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}
