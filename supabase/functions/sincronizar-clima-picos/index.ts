// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0
//
// Supabase Edge Function: sincronizar-clima-picos
//
// Orquestrador declarativo do pipeline servidor-a-servidor de clima, incêndios e altimetria:
// 1. Lê as coordenadas oficiais de `indice.binarypb` (`decodificador_indice_protobuf.ts`).
// 2. Amostra incrementalmente a altimetria real de 30m (`altimetria_srtm.ts`) apenas para picos novos.
// 3. Coleta precipitação diária de 5 dias (`cliente_open_meteo.ts`) + contornos de chuva ao vivo (`fusao_contornos_chuva.ts`)
//    e perímetros orbitais de incêndios florestais (`incendios_satelite.ts`) com backoff persistido de 60 min.
// 4. Poda deterministicamente a janela móvel de 5 dias, reporta anomalias deduplicadas ao Sentry (`relator_sentry.ts`)
//    e rotaciona atomicamente os slots `atual` -> `copia_seguranca` via RPCs PostgREST (`cliente_supabase_slots.ts`).

import {
  type ParametrosRotacionarAltimetria,
  type ParametrosRotacionarEstadoClima,
  type ParametrosRotacionarMalhaViaria,
  type RespostaSincronizarClimaPicos,
  ROTA_ROTACIONAR_ESTADO_CLIMA_PICOS,
  ROTA_ROTACIONAR_SNAPSHOT_ALTIMETRIA_PICOS,
  ROTA_ROTACIONAR_SNAPSHOT_MALHA_VIARIA_PICOS,
} from "../../../aresta_api/openapi/generated/ts/clima.ts";
import {
  type InterfaceRelatorSentry,
  obterDsnSentryPadrao,
  relatarErroSentry,
} from "../compartilhado/relator_sentry.ts";
import { extrairCotasSrtm30m } from "./altimetria_srtm.ts";
import {
  avaliarBackoffFalhaOpenMeteo,
  coletarHistoricoChuvaPicosOpenMeteo,
} from "./cliente_open_meteo.ts";
import {
  chamarRotaRpcSupabase,
  type EstadoClimaPersistido,
  lerAltimetriaExistenteSupabase,
  lerEstadoClimaExistenteSupabase,
  lerVersaoMalhaViariaSupabase,
} from "./cliente_supabase_slots.ts";
import {
  associarPicosAsTempestadesAtivas,
  coletarContornosChuvaAoVivo,
  podarChuvaPorPicoJanelaDias,
} from "./fusao_contornos_chuva.ts";
import { coletarIncendiosFlorestaisContornos } from "./incendios_satelite.ts";
import { buscarPicosDoIndiceProtobuf } from "./leitor_indice_catalogo.ts";
import {
  calcularHashCatalogoViario,
  coletarMalhaViariaHierarquicaOsm,
} from "./malha_viaria_osm.ts";
import {
  coletarPluviometrosCemadenAoVivo,
  mesclarPluviometrosCemadenNosPicos,
} from "./pluviometros_cemaden.ts";
import {
  RegistroSaudeFontes,
  reportarTransicoesSaudeSentry,
} from "./saude_fontes.ts";
import {
  type CotaAltimetricaDem,
  URL_OPEN_METEO_FORECAST,
  URL_PADRAO_INDICE_BINARYPB,
} from "./tipos_clima.ts";

const NOME_SERVICO_SENTRY = "supabase-sincronizar-clima-picos";

export interface OpcoesManipuladorSincronizarClimaPicos {
  obterVariavelAmbiente?: (chave: string) => string | undefined;
  relatorSentry?: InterfaceRelatorSentry;
  relogio?: () => Date;
  urlOpenMeteoForecast?: string;
  urlRainViewerMapas?: string;
  urlBaseNasaFirms?: string;
  urlBaseInpe?: string;
  urlCemadenCadastroJsonp?: string;
  urlCemadenLeiturasUfBase?: string;
  endpointsOverpass?: ReadonlyArray<string>;
  atrasoRetentativa429Ms?: number;
}

/**
 * Cria o manipulador HTTP da Edge Function `sincronizar-clima-picos`, permitindo injeção
 * determinística de relógio, servidor HTTP local e `RelatorSentryFake` nos testes de fronteira.
 */
export function criarManipuladorSincronizarClimaPicos(
  opcoes: OpcoesManipuladorSincronizarClimaPicos = {},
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
    const autorizado =
      tokenRecebido === chaveServiceRole ||
      (segredoCron.length > 0 && tokenRecebido === segredoCron);

    if (!autorizado) {
      return respostaJson({ erro: "Não autorizado." }, 401);
    }

    const dsnSentry = obterDsnSentryPadrao(obterEnv("SENTRY_DSN"));
    const ambienteSentry = obterEnv("SENTRY_ENVIRONMENT") ?? "producao";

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
      const agoraMs = agora.getTime();
      const geradoEm = agora.toISOString();
      const saude = new RegistroSaudeFontes(() => agora);

      // 1. Altimetria incremental (só baixa tiles SRTM 30m quando surgir pico novo no índice).
      let altimetriaExistente: Record<string, CotaAltimetricaDem> = {};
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
      const picosSemAltimetria = leituraAltimetriaOk
        ? picos.filter((p) => {
            const atual = altimetriaExistente[p.id];
            return (
              !atual ||
              !Array.isArray(atual.grade_dem_m) ||
              atual.grade_dem_m.length === 0
            );
          })
        : [];

      let altimetriaRotacionada = false;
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
        altimetriaRotacionada = true;
      }

      // 1b. Malha viária hierárquica OSM incremental (só regera quando o conjunto de picos muda)
      let malhaViariaRotacionada = false;
      const hashViarioAlvo = calcularHashCatalogoViario(picos);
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
          console.warn(
            `[sincronizar-clima-picos] Malha viária mantida no slot anterior: ${erroOsm}`,
          );
        }
      } else if (leituraMalhaOk) {
        saude.registrarSucesso(
          "overpass_osm",
          `malha já atualizada (${hashViarioAtual})`,
        );
      }

      // 2. Pluviômetros físicos de 10 min (CEMADEN) + radar Doppler de 10 min + histórico horário (renovado >= 55 min ou backoff 60 min)
      const chaveNasaFirms = (obterEnv("NASA_FIRMS_MAP_KEY") ?? "").trim();
      let estadoClimaAnterior: EstadoClimaPersistido = {
        chuvaPorPico: {},
        ultimoHistoricoMeteoEm: null,
        saudeFontesAnterior: {},
      };
      try {
        estadoClimaAnterior = await lerEstadoClimaExistenteSupabase(
          supabaseUrl,
          chaveServiceRole,
        );
      } catch (erroLeituraClima) {
        saude.registrarFalha("leitura_clima_supabase", erroLeituraClima);
      }

      const possuiBaseChuvaAnterior =
        Object.keys(estadoClimaAnterior.chuvaPorPico).length > 0;
      const idadeHistoricoMin = estadoClimaAnterior.ultimoHistoricoMeteoEm
        ? (agoraMs - Date.parse(estadoClimaAnterior.ultimoHistoricoMeteoEm)) /
          60_000
        : Infinity;
      const historicoFrescoDisponivel =
        Number.isFinite(idadeHistoricoMin) &&
        idadeHistoricoMin >= 0 &&
        idadeHistoricoMin < 55 &&
        possuiBaseChuvaAnterior;

      const backoffHistorico = avaliarBackoffFalhaOpenMeteo(
        estadoClimaAnterior.saudeFontesAnterior.open_meteo_historico,
        agoraMs,
      );

      const estacoesCemadenPromessa = coletarPluviometrosCemadenAoVivo(picos, {
        urlCadastroJsonp: opcoes.urlCemadenCadastroJsonp,
        urlLeiturasUfBase: opcoes.urlCemadenLeiturasUfBase,
        agoraUtc: agora,
        saude,
      });

      const urlOpenMeteo =
        opcoes.urlOpenMeteoForecast ?? URL_OPEN_METEO_FORECAST;
      let chuvaPorPicoBruta = estadoClimaAnterior.chuvaPorPico;
      if (
        historicoFrescoDisponivel &&
        estadoClimaAnterior.ultimoHistoricoMeteoEm
      ) {
        saude.registrarSucessoPreservado(
          "open_meteo_historico",
          estadoClimaAnterior.ultimoHistoricoMeteoEm,
          `reutilizado (${Math.round(idadeHistoricoMin)} min < 55 min)`,
        );
      } else if (
        backoffHistorico.emBackoff &&
        backoffHistorico.verificadoEmOriginal &&
        possuiBaseChuvaAnterior
      ) {
        saude.registrarFalhaPreservada(
          "open_meteo_historico",
          backoffHistorico.verificadoEmOriginal,
          backoffHistorico.detalhePreservado,
        );
      } else {
        try {
          chuvaPorPicoBruta = await coletarHistoricoChuvaPicosOpenMeteo(
            picos,
            urlOpenMeteo,
          );
          saude.registrarSucesso(
            "open_meteo_historico",
            `${picos.length} picos`,
          );
        } catch (erroHist) {
          if (!possuiBaseChuvaAnterior) {
            throw erroHist;
          }
          saude.registrarFalha("open_meteo_historico", erroHist);
          console.warn(
            `[sincronizar-clima-picos] Histórico Open-Meteo indisponível (${erroHist}); preservando base de 5 dias anterior.`,
          );
        }
      }

      const estacoesCemaden = await estacoesCemadenPromessa;
      const bolhasChuva = await coletarContornosChuvaAoVivo(picos, {
        urlRainViewerMapas: opcoes.urlRainViewerMapas,
        urlOpenMeteoForecast: urlOpenMeteo,
        atrasoRetentativa429Ms: opcoes.atrasoRetentativa429Ms,
        estacoesCemaden,
        saude,
        saudeFontesAnterior: estadoClimaAnterior.saudeFontesAnterior,
        agoraMs,
      });
      const bolhasIncendio = await coletarIncendiosFlorestaisContornos(
        picos,
        chaveNasaFirms,
        bolhasChuva,
        saude,
        {
          urlBaseNasaFirms: opcoes.urlBaseNasaFirms,
          urlBaseInpe: opcoes.urlBaseInpe,
          urlOpenMeteoForecast: urlOpenMeteo,
        },
      );

      // Data civil local (America/Sao_Paulo), podando sempre a janela móvel de 5 dias
      const dataLocalHoje = new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Sao_Paulo",
      }).format(agora);
      const chuvaBasePodada = podarChuvaPorPicoJanelaDias(
        chuvaPorPicoBruta,
        dataLocalHoje,
        5,
      );
      const chuvaComPluviometros = mesclarPluviometrosCemadenNosPicos(
        picos,
        chuvaBasePodada,
        estacoesCemaden,
        dataLocalHoje,
      );
      const chuvaPorPico = podarChuvaPorPicoJanelaDias(
        associarPicosAsTempestadesAtivas(
          picos,
          chuvaComPluviometros,
          bolhasChuva,
          dataLocalHoje,
        ),
        dataLocalHoje,
        5,
      );

      await reportarTransicoesSaudeSentry({
        saudeAtual: saude,
        saudeAnterior: estadoClimaAnterior.saudeFontesAnterior,
        relator: opcoes.relatorSentry,
        dsn: dsnSentry,
        servico: NOME_SERVICO_SENTRY,
        ambiente: ambienteSentry,
        agora,
      });

      const saudeJson = saude.paraJson();
      const payloadClima: ParametrosRotacionarEstadoClima = {
        p_gerado_em: geradoEm,
        p_bolhas_chuva: bolhasChuva,
        p_chuva_por_pico: chuvaPorPico,
        p_bolhas_incendio: bolhasIncendio,
        p_saude_fontes: saudeJson,
      };
      await chamarRotaRpcSupabase(
        supabaseUrl,
        chaveServiceRole,
        ROTA_ROTACIONAR_ESTADO_CLIMA_PICOS,
        payloadClima,
      );

      const respostaSucesso: RespostaSincronizarClimaPicos = {
        sucesso: true,
        gerado_em: geradoEm,
        total_picos: picos.length,
        novos_picos_altimetria: picosSemAltimetria.length,
        altimetria_rotacionada: altimetriaRotacionada,
        malha_viaria_rotacionada: malhaViariaRotacionada,
        bolhas_ativas: bolhasChuva.length,
        bolhas_incendio_ativas: bolhasIncendio.length,
        picos_com_chuva_recente: Object.keys(chuvaPorPico).length,
        fontes_degradadas: saude.fontesDegradadas(),
        saude_fontes: saudeJson,
      };
      return respostaJson(respostaSucesso);
    } catch (erro) {
      const mensagem = erro instanceof Error ? erro.message : String(erro);
      console.error(
        `[sincronizar-clima-picos] Falha abortada com segurança: ${mensagem}`,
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

if (import.meta.main) {
  Deno.serve(criarManipuladorSincronizarClimaPicos());
}

function respostaJson(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}
