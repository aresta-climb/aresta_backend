// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0
//
// Supabase Edge Function: sincronizar-clima-picos
//
// Orquestrador declarativo do pipeline servidor-a-servidor de clima, incêndios e altimetria:
// 1. Lê as coordenadas oficiais de `indice.binarypb` (`decodificador_indice_protobuf.ts`).
// 2. Amostra incrementalmente a altimetria real de 30m (`altimetria_srtm.ts`) apenas para picos novos.
// 3. Coleta pluviômetros CEMADEN, contornos de chuva observados por radar com deslocamento medido entre quadros
//    (`fusao_contornos_chuva.ts`) e perímetros orbitais de incêndios (`incendios_satelite.ts`), sem Open-Meteo.
// 4. Fecha o histórico diário de chuva medida (`historico_chuva_cemaden.ts`), reporta anomalias deduplicadas ao Sentry
//    e rotaciona atomicamente os slots `atual` -> `copia_seguranca` via RPCs PostgREST (`cliente_supabase_slots.ts`).

import {
  type EstadoFonteJson,
  type LinhaHistoricoChuvaPico,
  type ParametrosRegistrarHistoricoChuva,
  type ParametrosRotacionarAltimetria,
  type ParametrosRotacionarEstadoClima,
  type ParametrosRotacionarMalhaViaria,
  type RespostaSincronizarClimaPicos,
  ROTA_REGISTRAR_HISTORICO_CHUVA_PICOS,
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
  chamarRotaRpcSupabase,
  lerAltimetriaExistenteSupabase,
  lerHistoricoChuvaRecenteSupabase,
  lerSaudeFontesAnteriorSupabase,
  lerVersaoMalhaViariaSupabase,
} from "./cliente_supabase_slots.ts";
import { coletarContornosChuvaAoVivo } from "./fusao_contornos_chuva.ts";
import {
  associarPluviometrosAosPicos,
  dataCivilSaoPaulo,
  deslocarDataIso,
  identificarPicosSobRadar,
  montarRegistrosHistoricoDiario,
  paraChuva24hJson,
  projetarChuvaPorPicoLegada,
} from "./historico_chuva_cemaden.ts";
import { coletarIncendiosFlorestaisContornos } from "./incendios_satelite.ts";
import { buscarPicosDoIndiceProtobuf } from "./leitor_indice_catalogo.ts";
import {
  calcularHashCatalogoViario,
  coletarMalhaViariaHierarquicaOsm,
} from "./malha_viaria_osm.ts";
import { coletarPluviometrosCemadenAoVivo } from "./pluviometros_cemaden.ts";
import {
  RegistroSaudeFontes,
  reportarTransicoesSaudeSentry,
} from "./saude_fontes.ts";
import {
  type CotaAltimetricaDem,
  URL_PADRAO_INDICE_BINARYPB,
} from "./tipos_clima.ts";

const NOME_SERVICO_SENTRY = "supabase-sincronizar-clima-picos";

export interface OpcoesManipuladorSincronizarClimaPicos {
  obterVariavelAmbiente?: (chave: string) => string | undefined;
  relatorSentry?: InterfaceRelatorSentry;
  relogio?: () => Date;
  urlRainViewerMapas?: string;
  urlBaseNasaFirms?: string;
  urlBaseInpe?: string;
  urlCemadenCadastroJsonp?: string;
  urlCemadenLeiturasUfBase?: string;
  endpointsOverpass?: ReadonlyArray<string>;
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

      // 2. Pluviômetros CEMADEN (leituras de 10 min e cadastro de estações) e radar Doppler observado
      const chaveNasaFirms = (obterEnv("NASA_FIRMS_MAP_KEY") ?? "").trim();
      let saudeFontesAnterior: Record<string, EstadoFonteJson> = {};
      try {
        saudeFontesAnterior = await lerSaudeFontesAnteriorSupabase(
          supabaseUrl,
          chaveServiceRole,
        );
      } catch (erroLeituraClima) {
        saude.registrarFalha("leitura_clima_supabase", erroLeituraClima);
      }

      const coletaCemaden = await coletarPluviometrosCemadenAoVivo(picos, {
        urlCadastroJsonp: opcoes.urlCemadenCadastroJsonp,
        urlLeiturasUfBase: opcoes.urlCemadenLeiturasUfBase,
        agoraUtc: agora,
        saude,
      });
      const bolhasChuva = await coletarContornosChuvaAoVivo(picos, {
        urlRainViewerMapas: opcoes.urlRainViewerMapas,
        estacoesCemaden: coletaCemaden.validas,
        saude,
      });
      const bolhasIncendio = await coletarIncendiosFlorestaisContornos(
        picos,
        chaveNasaFirms,
        bolhasChuva,
        saude,
        {
          urlBaseNasaFirms: opcoes.urlBaseNasaFirms,
          urlBaseInpe: opcoes.urlBaseInpe,
        },
      );

      // 3. Histórico diário observado (PEA-0015): fechamento à meia-noite de São Paulo
      const dataLocalHoje = dataCivilSaoPaulo(agora);
      const dataOntem = deslocarDataIso(dataLocalHoje, -1);
      const associacoes = associarPluviometrosAosPicos(
        picos,
        coletaCemaden.cadastradas,
        coletaCemaden.validas,
      );
      const chuva24hPorPico = Object.fromEntries(
        Object.entries(associacoes).map(([id, a]) => [id, paraChuva24hJson(a)]),
      );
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

      // Campo depreciado (Etapa 1): apenas dias medidos do histórico, para versões antigas do app
      const chuvaPorPico = projetarChuvaPorPicoLegada(
        historicoRecente,
        dataLocalHoje,
      );
      const picosSobRadar = identificarPicosSobRadar(picos, bolhasChuva);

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
      const payloadClima: ParametrosRotacionarEstadoClima = {
        p_gerado_em: geradoEm,
        p_bolhas_chuva: bolhasChuva,
        p_chuva_por_pico: chuvaPorPico,
        p_chuva_24h_por_pico: chuva24hPorPico,
        p_picos_sob_radar: picosSobRadar,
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
        picos_sem_pluviometro: picosSemPluviometro,
        dias_historico_registrados: diasHistoricoRegistrados,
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
