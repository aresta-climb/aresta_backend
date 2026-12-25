// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0
//
// Supabase Edge Function: atualizar-dados-dinamicos (PEA-0015 + PEA-0017 + PEA-0037)
//
// Orquestrador declarativo unificado do pipeline dinâmico (comunidade ODbL 1.0 + clima) do Aresta Climb:
// 1. Valida credenciais Supabase + R2 sob Fail-Fast e emite check-ins no Sentry Crons.
// 2. Lê coordenadas oficiais de `indice.binarypb` e estado privado em `estado_orquestrador_clima`.
// 2b. Publica `LICENCA.txt` bipartido e processa até 50 picos de `picos_comunidade_pendentes`
//     (publicando/removendo `v1/picos/{pico_id}/comunidade.{binarypb,yaml}` sob ODbL 1.0)
//     antes das fontes climáticas pesadas sob o mesmo guarda de orçamento.
// 3. Executa medições em tempo real (CEMADEN, RainViewer, NASA FIRMS/INPE em 58 min com cache)
//    e preserva o histórico diário de chuva medida (`historico_chuva_picos`, PEA-0015).
// 4. Escala fontes de previsão multimodelo (6 Open-Meteo + Met Norway), alertas INMET e
//    satélite PARDIG-NRT (Zarr v3 + zstd, <= 2 quadros/tick) sob backoff e guarda de orçamento.
// 5. Publica `v1/picos/{pico_id}/previsao.binarypb` (somente quando SHA-256 mudar) e
//    `v1/indice.binarypb` (com `PREVISAO` e `COMUNIDADE`) no bucket R2 público `aresta-dinamico`,
//    limpando `picos_comunidade_pendentes` somente após índice e estado confirmados.
// 6. Acumula `buffer_historico_clima_diario` e fecha diariamente `.json.gz` imutáveis no bucket
//    R2 privado `aresta-clima-historico` (`08:00`–`12:00 UTC`, proteção de retenção de 7 dias).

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
  type AlertaInmetHistoricoR2,
  type CoordenadaPicoSnapshotR2,
  type ObservacaoCemadenPicoR2,
  type ObservacaoRadarPicoR2,
  type QuadroPardigObservacaoR2,
  type RodadaPrevisaoPicoR2,
  ROTA_OBTER_INDICE_DINAMICO,
  ROTA_OBTER_PREVISAO_PICO,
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
import { arquivarDiasPendentesDataLakeR2 } from "./arquivador_datalake_r2.ts";
import {
  acumularBufferHistoricoClimaSupabase,
  auditarSaudeInfraClimaSupabase,
  type CacheCadastroCemaden,
  type EstadoOrquestradorClima,
  type EstadoPicoPersistido,
  lerBufferHistoricoDiaSupabase,
  lerCacheCadastroCemadenSupabase,
  lerEstadoOrquestradorSupabase,
  listarDatasBufferHistoricoSupabase,
  removerDatasBufferHistoricoSupabase,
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
import { coletarQuadrosPardig } from "./coletor_pardig_zarr.ts";
import { coletarPrevisaoMetNorway } from "./coletor_previsao_met_norway.ts";
import { coletarPrevisaoOpenMeteo } from "./coletor_previsao_open_meteo.ts";
import {
  acumularCotaMensalBigQuery,
  coletarPrevisaoWeatherNext,
} from "./coletor_previsao_weathernext.ts";
import { coletarContornosChuvaAoVivo } from "./fusao_contornos_chuva.ts";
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
} from "./montador_dinamico_protobuf.ts";
import {
  serializarIndiceDinamicoParaYaml,
  serializarPrevisaoPicoParaYaml,
} from "./serializador_yaml.ts";
import {
  coletarPluviometrosCemadenAoVivo,
  type EstacaoPluviometricaCemaden,
} from "./pluviometros_cemaden.ts";
import type { InterfacePublicadorR2 } from "./publicador_r2_fake.ts";
import { PublicadorR2SigV4 } from "./publicador_r2_sigv4.ts";
import {
  garantirLicencaDinamicoPublicada,
  limparPicosComunidadeConfirmados,
  publicarComunidadePicosPendentes,
  type ResultadoPublicacaoComunidade,
} from "./publicador_comunidade_dinamico.ts";
import {
  atualizarBackoffAposFalha,
  ehFontePublicaDinamica,
  FONTES_CLIMA_REGISTRADAS,
  GuardaOrcamentoExecucao,
  type IdFonteOpenMeteo,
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
  urlBaseOpenMeteo?: string;
  urlProxyOpenMeteo?: string;
  tokenProxyOpenMeteo?: string;
  cfAccessClientIdProxyOpenMeteo?: string;
  cfAccessClientSecretProxyOpenMeteo?: string;
  urlBaseMetNorway?: string;
  urlAlertasInmet?: string;
  urlBasePardig?: string;
  urlBaseBigQuery?: string;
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

function montarObservacoesCemadenR2(
  associacoes: Readonly<
    Record<string, ReturnType<typeof associarPluviometrosAosPicos>[string]>
  >,
  validas: ReadonlyArray<EstacaoPluviometricaCemaden>,
): Record<string, ObservacaoCemadenPicoR2> {
  const validasPorId = new Map(validas.map((e) => [e.idEstacao, e]));
  const saida: Record<string, ObservacaoCemadenPicoR2> = {};
  for (const [picoId, assoc] of Object.entries(associacoes)) {
    const leitura = assoc.estacaoId !== undefined
      ? validasPorId.get(assoc.estacaoId)
      : undefined;
    // Se há leitura ativa de 10 min da estação, o tick é "medido" mesmo se acc24hr estiver nulo
    const statusObservacao: ObservacaoCemadenPicoR2["status"] = leitura
      ? "medido"
      : assoc.status;
    saida[picoId] = {
      status: statusObservacao,
      mm_10m: leitura?.ultimos10mMm ?? null,
      acc_1h: leitura?.acumulado1hBrutoMm ?? null,
      acc_24h: assoc.mm ?? null,
      idade_min: leitura?.idadeMinutos ?? null,
      estacao_id: assoc.estacaoId ?? null,
      estacao_nome: assoc.estacaoNome ?? null,
      distancia_km: assoc.distanciaKm ?? null,
      leitura_em: leitura?.leituraEm ?? assoc.leituraEm ?? null,
    };
  }
  return saida;
}

function maiorTimestampConteudoPico(ep: EstadoPicoPersistido): string {
  let maior = ep.alertas_atualizados_em || "";
  for (const serie of Object.values(ep.series_por_fonte)) {
    if (serie.coletado_em && serie.coletado_em > maior) {
      maior = serie.coletado_em;
    }
  }
  return maior;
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
  const obterEnv =
    opcoes.obterVariavelAmbiente ?? ((chave: string) => Deno.env.get(chave));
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
      const r2SecretAccessKey = (obterEnv("R2_DINAMICO_SECRET_ACCESS_KEY") ?? "").trim();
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
      const urlIndice =
        obterEnv("ARESTA_SERVING_INDICE_URL") ?? URL_PADRAO_INDICE_BINARYPB;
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

      // Carrega estado privado do orquestrador sob Fail-Fast: falha de leitura aborta o tick
      // preservando banco e R2 intactos (primeiro boot legítimo retorna 200 [] -> estado vazio).
      const estadoOrq: EstadoOrquestradorClima =
        await lerEstadoOrquestradorSupabase(supabaseUrl, chaveServiceRole);

      // Saúde anterior consolidada exclusivamente a partir do estado do orquestrador
      const saudeFontesAnterior: Record<string, EstadoFonteJson> = {
        ...estadoOrq.saude_fontes,
      };
      const hashCatalogoPicos = calcularHashCatalogoViario(picos);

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

      // 1b. Malha viária hierárquica OSM incremental (reconsultada a cada 24 h, em mudança de catálogo ou após falha)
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

      // 3. Planejamento declarativo do tick (12 fontes, slots, backoff)
      const planoTick = selecionarFontesParaTick({
        agora,
        ultimaAtualizacaoPorFonte: estadoOrq.ultima_atualizacao_por_fonte,
        backoffPorFonte: estadoOrq.backoff_por_fonte,
      });
      const executarSet = new Set<string>(planoTick.executar);

      const chaveNasaFirms = (obterEnv("NASA_FIRMS_MAP_KEY") ?? "").trim();
      const urlProxyOpenMeteo =
        opcoes.urlProxyOpenMeteo ??
        ((obterEnv("OPEN_METEO_PROXY_URL") ?? "").trim() || undefined);
      const tokenProxyOpenMeteo =
        opcoes.tokenProxyOpenMeteo ??
        ((obterEnv("OPEN_METEO_PROXY_TOKEN") ?? "").trim() || undefined);
      const cfAccessClientIdProxyOpenMeteo =
        opcoes.cfAccessClientIdProxyOpenMeteo ??
        ((obterEnv("OPEN_METEO_PROXY_CF_ACCESS_CLIENT_ID") ?? "").trim() ||
          undefined);
      const cfAccessClientSecretProxyOpenMeteo =
        opcoes.cfAccessClientSecretProxyOpenMeteo ??
        ((obterEnv("OPEN_METEO_PROXY_CF_ACCESS_CLIENT_SECRET") ?? "").trim() ||
          undefined);
      const observacoesRadarPorPico: Record<string, ObservacaoRadarPicoR2> = {};

      // 3a. Tempo real: CEMADEN (com cache de 24 h de 311_24.json) e RainViewer
      let cacheCemadenAnterior: CacheCadastroCemaden | null = null;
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

      const coletaCemaden = executarSet.has("cemaden")
        ? await coletarPluviometrosCemadenAoVivo(picos, {
          urlCadastroJsonp: opcoes.urlCemadenCadastroJsonp,
          urlLeiturasUfBase: opcoes.urlCemadenLeiturasUfBase,
          agoraUtc: agora,
          saude,
          cacheCadastroAnterior: cacheCemadenAnterior,
          relatorSentry: opcoes.relatorSentry,
          dsnSentry,
          ambienteSentry,
        })
        : { validas: [], cadastradas: null };

      if (executarSet.has("cemaden")) {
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
          estadoOrq.ultima_atualizacao_por_fonte.rainviewer = geradoEm;
          estadoOrq.backoff_por_fonte = limparBackoffFonte(
            estadoOrq.backoff_por_fonte,
            "rainviewer",
          );
        }
      } else {
        for (const pico of picos) {
          observacoesRadarPorPico[pico.id] = {
            coberto: false,
            baixa_altitude: false,
            taxa_mm_h: null,
            deslocamento_rumo_graus: null,
            deslocamento_kmh: null,
          };
        }
      }

      const bolhasChuva: BolhaChuvaJson[] =
        radarValidoNoTick || bolhasChuvaColetadas.length > 0
          ? bolhasChuvaColetadas
          : (estadoOrq.cache_estado_tempo_real.bolhas_chuva ?? []);

      // 3b. Incêndios (ciclo 58 min; nos demais slots ou em falha preserva cache persistido)
      let bolhasIncendio: BolhaIncendioJson[] =
        estadoOrq.cache_estado_tempo_real.bolhas_incendio ?? [];
      if (executarSet.has("nasa_firms_inpe")) {
        try {
          bolhasIncendio = await coletarIncendiosFlorestaisContornos(
            picos,
            chaveNasaFirms,
            bolhasChuva,
            saude,
            {
              urlBaseNasaFirms: opcoes.urlBaseNasaFirms,
              urlBaseInpe: opcoes.urlBaseInpe,
            },
          );
          const saudeInc = saude.paraJson();
          const degradacaoIncendios = [
            saudeInc.nasa_firms && saudeInc.nasa_firms.status !== "ok"
              ? `nasa_firms: ${saudeInc.nasa_firms.detalhe ?? saudeInc.nasa_firms.status}`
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
          estadoOrq.ultima_atualizacao_por_fonte.nasa_firms_inpe = geradoEm;
          estadoOrq.backoff_por_fonte = limparBackoffFonte(
            estadoOrq.backoff_por_fonte,
            "nasa_firms_inpe",
          );
          estadoOrq.cache_estado_tempo_real.bolhas_incendio = bolhasIncendio;
        } catch (erroIncendios) {
          saude.registrarFalha("nasa_firms_inpe", erroIncendios);
          estadoOrq.backoff_por_fonte = atualizarBackoffAposFalha(
            estadoOrq.backoff_por_fonte,
            "nasa_firms_inpe",
            agora,
            erroIncendios,
          );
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
          Object.entries(associacoes).map(([id, a]) => [id, paraChuva24hJson(a)]),
        );
      const cacheChuva24hAnterior =
        estadoOrq.cache_estado_tempo_real.chuva_24h_por_pico;
      const chuva24hPorPico: Record<string, Chuva24hPicoJson> =
        coletaCemaden.cadastradas !== null
          ? chuva24hColetada
          : (cacheChuva24hAnterior && Object.keys(cacheChuva24hAnterior).length > 0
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
      const picosSobRadar = radarValidoNoTick || bolhasChuvaColetadas.length > 0
        ? identificarPicosSobRadar(picos, bolhasChuva)
        : (estadoOrq.cache_estado_tempo_real.picos_sob_radar ?? []);

      // Só atualiza o cache de tempo real com dados efetivamente coletados com sucesso
      if (radarValidoNoTick) {
        estadoOrq.cache_estado_tempo_real.bolhas_chuva = bolhasChuva;
        estadoOrq.cache_estado_tempo_real.picos_sob_radar = picosSobRadar;
      }
      if (coletaCemaden.cadastradas !== null) {
        estadoOrq.cache_estado_tempo_real.chuva_24h_por_pico = chuva24hPorPico;
      }

      // Garante estrutura base para cada pico em estadoOrq.estado_picos
      const garantirEstadoPico = (picoId: string): EstadoPicoPersistido => {
        if (!estadoOrq.estado_picos[picoId]) {
          estadoOrq.estado_picos[picoId] = {
            checksum_sha256_previsao_publicado: "",
            atualizado_em: "",
            alertas_atualizados_em: "",
            series_por_fonte: {},
            alertas_inmet: [],
          };
        }
        return estadoOrq.estado_picos[picoId];
      };
      for (const pico of picos) garantirEstadoPico(pico.id);

      const picosComAlteracaoPrevisao = new Set<string>();
      const acumuladorAnomaliasFisicas = new AcumuladorAnomaliasFisicas();
      const rodadasColetadasHoje: RodadaPrevisaoPicoR2[] = [];
      let alertasHistoricoHoje: AlertaInmetHistoricoR2[] = [];
      let quadrosPardigColetados: QuadroPardigObservacaoR2[] = [];
      let orcamentoEstouradoReportado = false;

      const checarOrcamentoOuAlertar = async (etapa: string): Promise<boolean> => {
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

      // 5a. Alertas oficiais INMET (ciclo 28 min)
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
          estadoOrq.ultima_atualizacao_por_fonte.inmet_avisos = geradoEm;
          estadoOrq.backoff_por_fonte = limparBackoffFonte(
            estadoOrq.backoff_por_fonte,
            "inmet_avisos",
          );
          alertasHistoricoHoje = resInmet.alertasHistoricoR2;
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

      // 5b. Previsões públicas multimodelo selecionadas para este tick (Open-Meteo em lote + Met Norway)
      // Barreira estrutural: fontes PRIVADO_DATALAKE jamais entram neste loop nem em estado_picos.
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

        if (fonteId === "met_norway") {
          const seriesAnteriores: Record<string, EstadoPicoPersistido["series_por_fonte"][string]> = {};
          for (const pico of picos) {
            const sAnt = estadoOrq.estado_picos[pico.id]?.series_por_fonte.met_norway;
            if (sAnt) seriesAnteriores[pico.id] = sAnt;
          }
          const resMet = await coletarPrevisaoMetNorway({
            picos,
            altitudesPorPico,
            cacheAnterior: estadoOrq.cache_met_norway_por_pico,
            seriesAnterioresPorPico: seriesAnteriores,
            agora,
            urlBase: opcoes.urlBaseMetNorway,
            saude,
          });
          estadoOrq.cache_met_norway_por_pico = resMet.cacheAtualizado;
          for (const [picoId, serie] of Object.entries(resMet.seriesPorPico)) {
            garantirEstadoPico(picoId).series_por_fonte.met_norway =
              recortarSerieParaPublicacaoPublica(serie, {
                acumulador: acumuladorAnomaliasFisicas,
                picoId,
              });
          }
          for (const picoId of Object.keys(resMet.seriesAtualizadasPorPico)) {
            picosComAlteracaoPrevisao.add(picoId);
          }
          if (resMet.atualizadosNaRodada > 0) {
            rodadasColetadasHoje.push({
              coletado_em: geradoEm,
              fonte_id: "met_norway",
              previsoes_por_pico: resMet.seriesAtualizadasPorPico,
            });
          }
          if (resMet.status === "falha") {
            estadoOrq.backoff_por_fonte = atualizarBackoffAposFalha(
              estadoOrq.backoff_por_fonte,
              "met_norway",
              agora,
              resMet.erroResumo ?? "MET Norway falhou",
            );
          } else {
            estadoOrq.ultima_atualizacao_por_fonte.met_norway = geradoEm;
            estadoOrq.backoff_por_fonte = limparBackoffFonte(
              estadoOrq.backoff_por_fonte,
              "met_norway",
            );
          }
          continue;
        }

        const resOm = await coletarPrevisaoOpenMeteo({
          fonteId: fonteId as IdFonteOpenMeteo,
          picos,
          altitudesPorPico,
          agora,
          urlBase: opcoes.urlBaseOpenMeteo,
          urlProxy: urlProxyOpenMeteo,
          tokenProxy: tokenProxyOpenMeteo,
          cfAccessClientId: cfAccessClientIdProxyOpenMeteo,
          cfAccessClientSecret: cfAccessClientSecretProxyOpenMeteo,
          saude,
          relatorSentry: opcoes.relatorSentry,
          dsnSentry,
          ambienteSentry,
        });
        for (const [picoId, serie] of Object.entries(resOm.seriesPorPico)) {
          garantirEstadoPico(picoId).series_por_fonte[fonteId] =
            recortarSerieParaPublicacaoPublica(serie, {
              acumulador: acumuladorAnomaliasFisicas,
              picoId,
            });
          picosComAlteracaoPrevisao.add(picoId);
        }
        if (Object.keys(resOm.seriesPorPico).length > 0) {
          rodadasColetadasHoje.push({
            coletado_em: geradoEm,
            fonte_id: fonteId,
            previsoes_por_pico: resOm.seriesPorPico,
          });
        }
        if (resOm.status === "falha") {
          estadoOrq.backoff_por_fonte = atualizarBackoffAposFalha(
            estadoOrq.backoff_por_fonte,
            fonteId,
            agora,
            resOm.erroResumo ?? "Open-Meteo falhou",
            { retryAfterSegundos: resOm.retryAfterSegundos },
          );
        } else {
          estadoOrq.ultima_atualizacao_por_fonte[fonteId] = geradoEm;
          estadoOrq.backoff_por_fonte = limparBackoffFonte(
            estadoOrq.backoff_por_fonte,
            fonteId,
          );
        }
      }

      // 5c. PARDIG-NRT (Zarr v3 + zstd, <= 2 quadros sequenciais por tick; ponteiro só confirma pós-acumular)
      let ultimoQuadroPardigCandidato: string | null =
        estadoOrq.ultimo_quadro_pardig_utc;
      if (
        executarSet.has("pardig") &&
        (await checarOrcamentoOuAlertar("pardig"))
      ) {
        const resPardig = await coletarQuadrosPardig({
          picos,
          ultimoQuadroPardigUtc: estadoOrq.ultimo_quadro_pardig_utc,
          agora,
          urlBase: opcoes.urlBasePardig,
          saude,
          relatorSentry: opcoes.relatorSentry,
          dsnSentry,
          ambienteSentry,
        });
        quadrosPardigColetados = resPardig.quadrosColetados;
        ultimoQuadroPardigCandidato = resPardig.ultimoQuadroPardigUtc;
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

      // 6. Propaga saúde preservada das fontes já processadas (exclui weathernext_3 que roda após passo 7)
      saude.propagarNaoExecutadas(
        saudeFontesAnterior,
        FONTES_CLIMA_REGISTRADAS
          .filter((f) => f.fonteId !== "weathernext_3")
          .map((f) => f.fonteId),
      );

      // 7. Publicação em borda no R2 público (`aresta-dinamico`) em paralelo apenas para picos alterados/pendentes
      let falhasPublicacaoPrevisao = 0;
      let previsoesPublicadas = 0;
      const picosParaPublicar = picos.filter((pico) => {
        const ep = garantirEstadoPico(pico.id);
        const possuiConteudo =
          Object.keys(ep.series_por_fonte).length > 0 ||
          ep.alertas_inmet.length > 0 ||
          ep.checksum_sha256_previsao_publicado.length > 0;
        if (!possuiConteudo) return false;
        return (
          picosComAlteracaoPrevisao.has(pico.id) ||
          ep.checksum_sha256_previsao_publicado.length === 0 ||
          maiorTimestampConteudoPico(ep) !== ep.atualizado_em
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
              try {
                const serializada = await montarPrevisaoPicoDetalhadaBinario({
                  picoId: pico.id,
                  seriesPorFonte: ep.series_por_fonte,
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
                // Atualiza o checksum publicado SOMENTE após HTTP 200 confirmado no binário e espelho YAML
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
        // Visão somente-leitura para o índice público incluindo saúde anterior de weathernext_3 sem mutar `saude`
        const saudeParaIndicePublico: Record<string, EstadoFonteJson> = {
          ...saude.paraJson(),
          ...(saudeFontesAnterior.weathernext_3
            ? { weathernext_3: saudeFontesAnterior.weathernext_3 }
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

      // 7b. Google DeepMind WeatherNext 3 (PRIVADO_DATALAKE — executa após R2 público para nunca atrasar celulares)
      let rodadasWeatherNextColetadas: RodadaPrevisaoPicoR2[] = [];
      let ultimoInitWeatherNextCandidato: string | null =
        estadoOrq.cache_estado_tempo_real.ultimo_init_weathernext_utc ?? null;
      if (
        executarSet.has("weathernext_3") &&
        (await checarOrcamentoOuAlertar("weathernext_3"))
      ) {
        const resWn = await coletarPrevisaoWeatherNext({
          picos,
          credenciaisJson: obterEnv("GCP_WEATHERNEXT_SA_JSON"),
          projectId: (obterEnv("GCP_WEATHERNEXT_PROJECT_ID") ?? "").trim() ||
            undefined,
          dataset: (obterEnv("GCP_WEATHERNEXT_DATASET") ?? "").trim() ||
            undefined,
          ultimoInitWeatherNextUtc: ultimoInitWeatherNextCandidato,
          ultimaDataArquivadaUtc: estadoOrq.ultima_data_arquivada_utc,
          agora,
          urlBaseBigQuery: opcoes.urlBaseBigQuery,
          saude,
          guardaOrcamento,
          relatorSentry: opcoes.relatorSentry,
          dsnSentry,
          ambienteSentry,
        });
        rodadasWeatherNextColetadas = resWn.rodadasColetadas;
        ultimoInitWeatherNextCandidato = resWn.ultimoInitCandidatoUtc;

        // Bytes já faturados no BigQuery são sempre contabilizados mesmo se o buffer falhar depois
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
      // Propaga saúde anterior de weathernext_3 somente se ela não executou neste tick (backoff ou guarda)
      saude.propagarNaoExecutadas(saudeFontesAnterior, ["weathernext_3"]);

      // 8. Acumulação no buffer diário UTC e fechamento diário no R2 privado (`aresta-clima-historico`)
      try {
        const picosCoordenadas: CoordenadaPicoSnapshotR2[] = picos.map((p) => ({
          pico_id: p.id,
          latitude: p.latitude,
          longitude: p.longitude,
          altitude_m: altitudesPorPico[p.id] ?? null,
        }));
        const obsCemaden = montarObservacoesCemadenR2(
          associacoes,
          coletaCemaden.validas,
        );
        const quadrosPorData = new Map<string, QuadroPardigObservacaoR2[]>();
        for (const q of quadrosPardigColetados) {
          const d = q.quadro_utc.slice(0, 10);
          (quadrosPorData.get(d) ?? quadrosPorData.set(d, []).get(d)!).push(q);
        }
        const rodadasWnPorData = new Map<string, RodadaPrevisaoPicoR2[]>();
        for (const r of rodadasWeatherNextColetadas) {
          const d = Object.values(r.previsoes_por_pico)[0].rodada_modelo_utc!
            .slice(0, 10);
          (rodadasWnPorData.get(d) ?? rodadasWnPorData.set(d, []).get(d)!).push(r);
        }

        const bloqueadaPorImutabilidade = (dataUtc: string): boolean =>
          Boolean(
            estadoOrq.ultima_data_arquivada_utc &&
              dataUtc <= estadoOrq.ultima_data_arquivada_utc,
          );

        if (!bloqueadaPorImutabilidade(dataUtcHoje)) {
          await acumularBufferHistoricoClimaSupabase(
            supabaseUrl,
            chaveServiceRole,
            {
              data_utc: dataUtcHoje,
              picos_coordenadas: picosCoordenadas,
              rodadas: [
                ...rodadasColetadasHoje,
                ...(rodadasWnPorData.get(dataUtcHoje) ?? []),
              ],
              ticks_tempo_real: [
                {
                  coletado_em: geradoEm,
                  cemaden_por_pico: obsCemaden,
                  radar_por_pico: observacoesRadarPorPico,
                },
              ],
              quadros_pardig: quadrosPorData.get(dataUtcHoje) ?? [],
              alertas_inmet: alertasHistoricoHoje,
            },
          );
        }

        // Quadros PARDIG e rodadas WeatherNext 3 atrasadas de datas UTC anteriores abertas vão para sua data real
        const datasExtras = new Set<string>([
          ...quadrosPorData.keys(),
          ...rodadasWnPorData.keys(),
        ]);
        for (const dataExtra of [...datasExtras].sort()) {
          if (dataExtra === dataUtcHoje || bloqueadaPorImutabilidade(dataExtra)) {
            continue;
          }
          await acumularBufferHistoricoClimaSupabase(
            supabaseUrl,
            chaveServiceRole,
            {
              data_utc: dataExtra,
              picos_coordenadas: picosCoordenadas,
              rodadas: rodadasWnPorData.get(dataExtra) ?? [],
              ticks_tempo_real: [],
              quadros_pardig: quadrosPorData.get(dataExtra) ?? [],
              alertas_inmet: [],
            },
          );
        }

        // Confirmação transacional de ponteiros SOMENTE após todas as acumulações no buffer sucederem
        estadoOrq.ultimo_quadro_pardig_utc = ultimoQuadroPardigCandidato;
        if (ultimoInitWeatherNextCandidato) {
          estadoOrq.cache_estado_tempo_real.ultimo_init_weathernext_utc =
            ultimoInitWeatherNextCandidato;
        }

        const resArq = await arquivarDiasPendentesDataLakeR2({
          agora,
          bucketHistorico,
          ultimaDataArquivadaUtc: estadoOrq.ultima_data_arquivada_utc,
          ultimoQuadroPardigUtc: estadoOrq.ultimo_quadro_pardig_utc,
          ultimoInitWeatherNextUtc:
            estadoOrq.cache_estado_tempo_real.ultimo_init_weathernext_utc ??
              null,
          datasIncompletasAteTeto:
            estadoOrq.cache_estado_tempo_real
              .datas_buffer_incompletas_ate_teto,
          listarDatasPendentes: () =>
            listarDatasBufferHistoricoSupabase(supabaseUrl, chaveServiceRole),
          carregarDia: (d) =>
            lerBufferHistoricoDiaSupabase(supabaseUrl, chaveServiceRole, d),
          removerDatas: (ds) =>
            removerDatasBufferHistoricoSupabase(
              supabaseUrl,
              chaveServiceRole,
              ds,
            ),
          publicadorR2,
          guardaOrcamento,
          saude,
          relatorSentry: opcoes.relatorSentry,
          dsnSentry,
          ambienteSentry,
        });
        estadoOrq.ultima_data_arquivada_utc = resArq.ultimaDataArquivadaUtc;
        estadoOrq.ultimo_quadro_pardig_utc = resArq.ultimoQuadroPardigUtc;
        if (resArq.ultimoInitWeatherNextUtc) {
          estadoOrq.cache_estado_tempo_real.ultimo_init_weathernext_utc =
            resArq.ultimoInitWeatherNextUtc;
        }
        estadoOrq.cache_estado_tempo_real.datas_buffer_incompletas_ate_teto =
          resArq.datasIncompletasAteTeto;
        if (!resArq.houveFalhaR2) {
          estadoOrq.ultima_atualizacao_por_fonte.arquivamento_r2_historico =
            geradoEm;
        }
      } catch (erroDataLake) {
        saude.registrarFalha("arquivamento_r2_historico", erroDataLake);
      }

      // 9. Auditoria leve de saúde de infraestrutura Supabase (`net._http_response` >= 400, `cron.job_run_details` failed + tamanho do banco)
      try {
        const cursorAnterior =
          estadoOrq.cache_estado_tempo_real.ultimo_http_response_auditado_id ??
          0;
        const cursorCronAnterior =
          estadoOrq.cache_estado_tempo_real.ultimo_cron_run_auditado_id;
        // Em upgrade de banco já operacional (cursor HTTP > 0 sem cursor cron), faz bootstrap sem reenviar falhas históricas já resolvidas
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

      // 10. Reporta transições de saúde deduplicadas ao Sentry e grava estado consolidado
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

      const duracaoSegundos =
        Math.max(0, (opcoes.agoraWallClockMs ?? Date.now)() - inicioWallMs) /
        1000;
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
