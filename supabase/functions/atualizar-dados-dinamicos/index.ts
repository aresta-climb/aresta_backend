// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0
//
// Supabase Edge Function: atualizar-dados-dinamicos (PEA-0015 + PEA-0017 + PEA-0035 + PEA-0037 + PEA-0040 + PMA-0068)
//
// Orquestrador declarativo de 10 minutos para tempo real, alertas oficiais, comunidade ODbL 1.0
// e composição dual dos índices globais na borda Cloudflare R2:
// 1. Valida credenciais Supabase + R2 sob Fail-Fast e emite check-ins no Sentry Crons.
// 2. Lê coordenadas oficiais de `indice.binarypb`, estado leve em `estado_orquestrador_clima`
//    (podando chaves de fontes migradas para `aresta_pipelines`) e pontos privados de calibração.
// 3. Publica `LICENCA.txt` e processa picos de `picos_comunidade_pendentes` sob ODbL 1.0.
// 4. Mantém snapshots estáticos incrementais (altimetria SRTM, malha viária OSM) e catálogos
//    diários `v2` (preservando `celulas_por_fonte` / `escopo_por_fonte` para camadas `hot`/`cold`).
// 5. Coleta exclusivamente as 4 fontes em tempo real/alerta (`cemaden`, `rainviewer`,
//    `nasa_firms_inpe`, `inmet_avisos`), grava micro-arquivos `v2` e atualiza `historico_chuva_picos`.
// 6. Lê os manifestos internos de consenso ONNX (`v2/meta/estado_consenso{,_sem_wn3}.binarypb`)
//    gravados pelo `aresta_pipelines`, compõe e publica atomicamente `v1/indice.{binarypb,yaml}`
//    e `v1/sem_wn3/indice.binarypb` (`max-age=60, stale-while-revalidate=300`), preservando a
//    borda em erro ou 404 pós-bootstrap e limpando `picos_comunidade_pendentes` somente após
//    ambos os índices e o estado persistido confirmarem commit.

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
  ROTA_OBTER_INDICE_DINAMICO_SEM_WN3,
} from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import type { EstadoConsensoClima } from "../../../aresta_api/proto/generated/ts/dinamico.ts";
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
  publicarMicroArquivoRadarCalibracaoV2,
  publicarMicroArquivoTempoRealV2,
  publicarSnapshotCadastroCemadenV2,
} from "./arquivador_datalake_r2.ts";
import {
  auditarSaudeInfraClimaSupabase,
  type CacheCadastroCemaden,
  type EstadoOrquestradorClima,
  type EstadoPicoPersistido,
  lerCacheCadastroCemadenSupabase,
  lerEstadoOrquestradorSupabase,
  lerPontosCalibracaoPrivadosSupabase,
  type PontoCalibracaoPrivado,
  salvarCacheCadastroCemadenSupabase,
  salvarEstadoOrquestradorSupabase,
} from "./cliente_estado_orquestrador.ts";
import {
  chamarRotaRpcSupabase,
  deveVerificarSnapshotEstatico,
  lerAltimetriaExistenteSupabase,
  lerHistoricoChuvaRecenteSupabase,
  lerVersaoMalhaViariaSupabase,
} from "./cliente_supabase_slots.ts";
import { coletarAlertasInmet } from "./coletor_alertas_inmet.ts";
import {
  enviarSaudeClimaPainel,
  montarPayloadSaudeClimaPainel,
} from "./emissor_saude_clima_painel.ts";
import { coletarContornosChuvaAoVivo } from "./fusao_contornos_chuva.ts";
import {
  deduplicarPontosPorGrade,
  GRADES_CATALOGO_DATALAKE_V2,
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
import {
  lerEstadoConsensoR2,
  type VarianteConsensoClima,
} from "./leitor_estado_consenso_r2.ts";
import { buscarPicosDoIndiceProtobuf } from "./leitor_indice_catalogo.ts";
import {
  calcularHashCatalogoViario,
  coletarMalhaViariaHierarquicaOsm,
} from "./malha_viaria_osm.ts";
import {
  alertasInmetIguais,
  montarIndiceDinamicoCompleto,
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
  FONTES_CLIMA_REGISTRADAS,
  FONTES_MIGRADAS_PIPELINES,
  GuardaOrcamentoExecucao,
  limparBackoffFonte,
  selecionarFontesParaTick,
} from "./registro_fontes_clima.ts";
import {
  INTERVALO_BATIMENTO_PERSISTENCIA_SENTRY_MS,
  RegistroSaudeFontes,
  reportarTransicoesSaudeSentry,
} from "./saude_fontes.ts";
import { serializarIndiceDinamicoParaYaml } from "./serializador_yaml.ts";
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
const CHAVE_INDICE_DINAMICO_SEM_WN3 = ROTA_OBTER_INDICE_DINAMICO_SEM_WN3
  .replace(/^\/+/, "");
const CACHE_CONTROL_INDICE_DINAMICO =
  "public, max-age=60, stale-while-revalidate=300";
const LIMIAR_ALERTA_BANCO_BYTES = 400 * 1024 * 1024;
const FONTES_CATALOGO_V2 = Object.keys(GRADES_CATALOGO_DATALAKE_V2);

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
  urlAlertasInmet?: string;
  urlBasePainelIngestao?: string;
  fetchIngestaoPainel?: typeof fetch;
  endpointsOverpass?: ReadonlyArray<string>;
}

type ResultadoLeituraConsensoVariante =
  | { status: "ok"; estado: EstadoConsensoClima }
  | { status: "ausente_bootstrap" }
  | { status: "erro_preservar_borda"; detalhe: string };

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

function montarCatalogoPublicoPontosV2(
  picos: ReadonlyArray<PicoCoordenada>,
  altitudesPorPico: Readonly<Record<string, number | null>>,
  dedupPorFonte: Readonly<Record<string, ResultadoDeduplicacaoGrade>>,
): PontoCatalogoDiaR2[] {
  return [...picos]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((pico) => {
      const celulasPorFonte: Record<string, string> = {};
      for (const fonteId of FONTES_CATALOGO_V2) {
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
  dedupPorFonte: Readonly<Record<string, ResultadoDeduplicacaoGrade>>,
): PontoCatalogoDiaR2[] {
  return [...pontosCalibracao]
    .sort((a, b) => a.ponto_id.localeCompare(b.ponto_id))
    .map((pt) => {
      const celulasPorFonte: Record<string, string> = {};
      const escopoPorFonte: Record<string, "publico" | "calibracao"> = {};
      for (const fonteId of FONTES_CATALOGO_V2) {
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

function podarFontesMigradasNoEstado(estadoOrq: EstadoOrquestradorClima): void {
  for (const fonteMigrada of FONTES_MIGRADAS_PIPELINES) {
    delete estadoOrq.ultima_atualizacao_por_fonte[fonteMigrada];
    delete estadoOrq.backoff_por_fonte[fonteMigrada];
    delete estadoOrq.saude_fontes[fonteMigrada];
  }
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

      // Leitura Fail-Fast do estado leve do orquestrador e poda das chaves migradas para aresta_pipelines
      const estadoOrq = await lerEstadoOrquestradorSupabase(
        supabaseUrl,
        chaveServiceRole,
      );
      podarFontesMigradasNoEstado(estadoOrq);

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

      // Deduplicação em memória para catálogos diários v2 (preserva camadas históricas hot/cold)
      const dedupPorFonte: Record<string, ResultadoDeduplicacaoGrade> = {};
      for (const [fonteId, passoGraus] of Object.entries(GRADES_CATALOGO_DATALAKE_V2)) {
        dedupPorFonte[fonteId] = deduplicarPontosPorGrade({
          picosPublicos: picos,
          pontosCalibracao: pontosCalibracaoGrade,
          passoGraus,
        });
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

      // 0.5. Camada Comunitária Aberta ODbL 1.0 + LICENCA.txt (PEA-0037 + PMA-0068)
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

      // 1. Altimetria incremental (24 h, mudança de catálogo ou após falha)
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
          altitudesPorPico = extrairAltitudesPorPico(picos, altimetriaExistente);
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

      // 3. Planejamento declarativo das 4 fontes de tempo real e alertas da Edge Function
      const planoTick = selecionarFontesParaTick({
        agora,
        ultimaAtualizacaoPorFonte: estadoOrq.ultima_atualizacao_por_fonte,
        backoffPorFonte: estadoOrq.backoff_por_fonte,
      });
      const executarSet = new Set<string>(planoTick.executar);

      const chaveNasaFirms = (obterEnv("NASA_FIRMS_MAP_KEY") ?? "").trim();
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

      // 3a. Tempo real: CEMADEN nacional (27 UFs + cadastro diário) e RainViewer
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

      // 3b. Incêndios (ciclo 58 min)
      let bolhasIncendio: BolhaIncendioJson[] =
        estadoOrq.cache_estado_tempo_real.bolhas_incendio ?? [];
      let resumoIncendiosNoTick: ResumoBolhasIncendioR2 | null = null;
      if (executarSet.has("nasa_firms_inpe")) {
        try {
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

      // 3c. Gravação imediata do micro-arquivo de tempo real v2 + radar privado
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

      // 4. Histórico diário observado (PEA-0015 — estritamente CEMADEN)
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

      const garantirEstadoPico = (picoId: string): EstadoPicoPersistido => {
        if (!estadoOrq.estado_picos[picoId]) {
          estadoOrq.estado_picos[picoId] = {
            atualizado_em: "",
            alertas_atualizados_em: "",
            alertas_inmet: [],
          };
        }
        return estadoOrq.estado_picos[picoId];
      };
      for (const pico of picos) garantirEstadoPico(pico.id);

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

      // 5. Alertas oficiais INMET (ciclo 28 min + micro-arquivo v2 deduplicado por hash)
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
              ep.atualizado_em = geradoEm;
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

      // 6. Propaga saúde preservada das 4 fontes da Edge Function e consolida Data Lake v2
      saude.propagarNaoExecutadas(
        saudeFontesAnterior,
        FONTES_CLIMA_REGISTRADAS.map((f) => f.fonteId),
      );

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

      // 7. Leitura dos manifestos de consenso ONNX (com_wn3 e sem_wn3) e publicação dual dos índices
      const lerVarianteConsenso = async (
        variante: VarianteConsensoClima,
        ultimoGeradoEmAnterior?: string,
      ): Promise<ResultadoLeituraConsensoVariante> => {
        try {
          const estado = await lerEstadoConsensoR2({
            publicadorR2,
            bucketDinamico,
            variante,
          });
          if (estado) {
            return { status: "ok", estado };
          }
          if (ultimoGeradoEmAnterior && ultimoGeradoEmAnterior.length > 0) {
            const msg =
              `Manifesto de consenso (${variante}) retornou HTTP 404 após bootstrap prévio (${ultimoGeradoEmAnterior}); preservando índice na borda.`;
            await relatarErroSentry(
              new Error(msg),
              {
                dsn: dsnSentry,
                servico: NOME_SERVICO_SENTRY,
                ambiente: ambienteSentry,
                nivel: "error",
                fingerprint: [
                  "leitor-estado-consenso-r2-ausente-pos-bootstrap",
                  variante,
                ],
                tags: { origem: "leitor_estado_consenso_r2", variante },
              },
              opcoes.relatorSentry,
            );
            return { status: "erro_preservar_borda", detalhe: msg };
          }
          return { status: "ausente_bootstrap" };
        } catch (erroLeitura) {
          const detalhe = erroLeitura instanceof Error
            ? erroLeitura.message
            : String(erroLeitura);
          await relatarErroSentry(
            erroLeitura,
            {
              dsn: dsnSentry,
              servico: NOME_SERVICO_SENTRY,
              ambiente: ambienteSentry,
              nivel: "error",
              fingerprint: ["leitor-estado-consenso-r2-erro", variante],
              tags: { origem: "leitor_estado_consenso_r2", variante },
            },
            opcoes.relatorSentry,
          );
          return { status: "erro_preservar_borda", detalhe };
        }
      };

      const ultimoConsensoComWn3Anterior =
        estadoOrq.cache_estado_tempo_real.ultimo_consenso_gerado_em;
      const ultimoConsensoSemWn3Anterior =
        estadoOrq.cache_estado_tempo_real.ultimo_consenso_sem_wn3_gerado_em;

      const [resConsensoComWn3, resConsensoSemWn3] = await Promise.all([
        lerVarianteConsenso("com_wn3", ultimoConsensoComWn3Anterior),
        lerVarianteConsenso("sem_wn3", ultimoConsensoSemWn3Anterior),
      ]);

      if (
        resConsensoComWn3.status === "ok" &&
        resConsensoSemWn3.status === "ausente_bootstrap"
      ) {
        await relatarErroSentry(
          new Error(
            "Manifesto estado_consenso_sem_wn3.binarypb ausente (404) enquanto estado_consenso.binarypb existe; publicando v1/sem_wn3/indice.binarypb sem consenso (sem copiar com_wn3).",
          ),
          {
            dsn: dsnSentry,
            servico: NOME_SERVICO_SENTRY,
            ambiente: ambienteSentry,
            nivel: "warning",
            fingerprint: ["consenso-sem-wn3-ausente"],
            tags: { origem: "leitor_estado_consenso_r2", variante: "sem_wn3" },
          },
          opcoes.relatorSentry,
        );
      }

      const saudeParaIndicePublico: Record<string, EstadoFonteJson> = {
        ...saude.paraJson(),
      };
      let indiceComWn3Publicado = false;
      let indiceSemWn3Publicado = false;
      let consensoAtualizadoNoTick = false;
      const falhasPublicacaoDetalhes: string[] = [];

      if (resConsensoComWn3.status === "erro_preservar_borda") {
        falhasPublicacaoDetalhes.push(`com_wn3: ${resConsensoComWn3.detalhe}`);
      } else {
        try {
          const estadoComWn3 = resConsensoComWn3.status === "ok"
            ? resConsensoComWn3.estado
            : null;
          const indiceMontado = montarIndiceDinamicoCompleto({
            geradoEm,
            picos,
            bolhasChuva,
            bolhasIncendio,
            chuva24hPorPico,
            picosSobRadar,
            saudeFontes: saudeParaIndicePublico,
            ultimaAtualizacaoPorFonte: estadoOrq.ultima_atualizacao_por_fonte,
            estadoPicos: estadoOrq.estado_picos,
            estadoConsenso: estadoComWn3,
            variante: "com_wn3",
          });
          await Promise.all([
            publicadorR2.publicarObjeto({
              bucket: bucketDinamico,
              chave: CHAVE_INDICE_DINAMICO,
              corpo: indiceMontado.bytes,
              contentType: "application/x-protobuf",
              cacheControl: CACHE_CONTROL_INDICE_DINAMICO,
            }),
            publicadorR2.publicarObjeto({
              bucket: bucketDinamico,
              chave: chaveYamlCorrespondente(CHAVE_INDICE_DINAMICO),
              corpo: serializarIndiceDinamicoParaYaml(indiceMontado.mensagem),
              contentType: "text/yaml; charset=utf-8",
              cacheControl: CACHE_CONTROL_INDICE_DINAMICO,
            }),
          ]);
          indiceComWn3Publicado = true;
          if (estadoComWn3) {
            consensoAtualizadoNoTick =
              estadoComWn3.gerado_em !== ultimoConsensoComWn3Anterior;
            estadoOrq.cache_estado_tempo_real.ultimo_consenso_gerado_em =
              estadoComWn3.gerado_em;
          }
        } catch (erroPubComWn3) {
          await relatarErroSentry(
            erroPubComWn3,
            {
              dsn: dsnSentry,
              servico: NOME_SERVICO_SENTRY,
              ambiente: ambienteSentry,
              nivel: "error",
              fingerprint: ["publicacao-r2-indice-dinamico-erro", "com_wn3"],
              tags: { origem: "publicacao_r2_dinamico", variante: "com_wn3" },
            },
            opcoes.relatorSentry,
          );
          falhasPublicacaoDetalhes.push(
            `com_wn3: ${
              erroPubComWn3 instanceof Error
                ? erroPubComWn3.message
                : String(erroPubComWn3)
            }`,
          );
        }
      }

      if (resConsensoSemWn3.status === "erro_preservar_borda") {
        falhasPublicacaoDetalhes.push(`sem_wn3: ${resConsensoSemWn3.detalhe}`);
      } else {
        try {
          const estadoSemWn3 = resConsensoSemWn3.status === "ok"
            ? resConsensoSemWn3.estado
            : null;
          const indiceSemWn3Montado = montarIndiceDinamicoCompleto({
            geradoEm,
            picos,
            bolhasChuva,
            bolhasIncendio,
            chuva24hPorPico,
            picosSobRadar,
            saudeFontes: saudeParaIndicePublico,
            ultimaAtualizacaoPorFonte: estadoOrq.ultima_atualizacao_por_fonte,
            estadoPicos: estadoOrq.estado_picos,
            estadoConsenso: estadoSemWn3,
            variante: "sem_wn3",
          });
          await publicadorR2.publicarObjeto({
            bucket: bucketDinamico,
            chave: CHAVE_INDICE_DINAMICO_SEM_WN3,
            corpo: indiceSemWn3Montado.bytes,
            contentType: "application/x-protobuf",
            cacheControl: CACHE_CONTROL_INDICE_DINAMICO,
          });
          indiceSemWn3Publicado = true;
          if (estadoSemWn3) {
            estadoOrq.cache_estado_tempo_real
              .ultimo_consenso_sem_wn3_gerado_em = estadoSemWn3.gerado_em;
          }
        } catch (erroPubSemWn3) {
          await relatarErroSentry(
            erroPubSemWn3,
            {
              dsn: dsnSentry,
              servico: NOME_SERVICO_SENTRY,
              ambiente: ambienteSentry,
              nivel: "error",
              fingerprint: ["publicacao-r2-indice-dinamico-erro", "sem_wn3"],
              tags: { origem: "publicacao_r2_dinamico", variante: "sem_wn3" },
            },
            opcoes.relatorSentry,
          );
          falhasPublicacaoDetalhes.push(
            `sem_wn3: ${
              erroPubSemWn3 instanceof Error
                ? erroPubSemWn3.message
                : String(erroPubSemWn3)
            }`,
          );
        }
      }

      if (indiceComWn3Publicado && indiceSemWn3Publicado) {
        saude.registrarSucesso(
          "publicacao_r2_dinamico",
          "v1/indice.{binarypb,yaml} e v1/sem_wn3/indice.binarypb publicados",
        );
        estadoOrq.ultima_atualizacao_por_fonte.publicacao_r2_dinamico = geradoEm;
      } else if (indiceComWn3Publicado || indiceSemWn3Publicado) {
        saude.registrarParcial(
          "publicacao_r2_dinamico",
          `publicação parcial (${falhasPublicacaoDetalhes.join("; ")})`,
        );
      } else {
        saude.registrarFalha(
          "publicacao_r2_dinamico",
          falhasPublicacaoDetalhes.join("; ") ||
            "falha ao publicar índices dinâmicos",
        );
      }

      // 8. Auditoria leve de saúde de infraestrutura Supabase (`net._http_response`, `cron.job_run_details`, tamanho do banco)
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

      // 9. Reporta transições de saúde deduplicadas ao Sentry e grava estado consolidado leve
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

      // Limpeza condicional de `picos_comunidade_pendentes` SOMENTE após AMBOS os índices R2 + estado salvos
      if (
        indiceComWn3Publicado &&
        indiceSemWn3Publicado &&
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
          estadoConsenso: indiceComWn3Publicado &&
              resConsensoComWn3.status === "ok"
            ? resConsensoComWn3.estado
            : null,
          consensoAtualizadoNoTick,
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
