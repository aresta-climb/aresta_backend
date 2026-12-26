// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import type { SeriePrevisaoHistoricoR2 } from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import {
  decodificarIndiceDinamico,
  decodificarPrevisaoPicoDetalhada,
  FonteDeslocamentoChuva_Enum,
  NivelAlertaInmet_Enum,
  StatusMedicaoChuvaDinamico_Enum,
  StatusSaudeFonteDinamica_Enum,
  TipoArtefatoDinamico_Enum,
} from "../../../aresta_api/proto/generated/ts/dinamico.ts";
import {
  alertasInmetIguais,
  calcularResumoDiasPrevisao,
  HORIZONTE_PUBLICO_MAX_HORAS,
  montarIndiceDinamicoBinario,
  montarIndiceDinamicoCompleto,
  montarPrevisaoPicoDetalhadaBinario,
  recortarSerieParaPublicacaoPublica,
  resolverFusoHorarioPico,
} from "./montador_dinamico_protobuf.ts";
import { AcumuladorAnomaliasFisicas } from "./sanitizador_fisico_previsao.ts";

Deno.test("montador_dinamico_protobuf: resolve fuso horário IANA pelo prefixo UF do pico", () => {
  assertEquals(resolverFusoHorarioPico("br_mg_serra_do_cipo"), "America/Sao_Paulo");
  assertEquals(resolverFusoHorarioPico("br_mt_chapada"), "America/Cuiaba");
  assertEquals(resolverFusoHorarioPico("br_ms_bonito"), "America/Campo_Grande");
  assertEquals(resolverFusoHorarioPico("br_am_presidente"), "America/Manaus");
  assertEquals(resolverFusoHorarioPico("br_ac_rio_branco"), "America/Rio_Branco");
  assertEquals(resolverFusoHorarioPico("br_fn_noronha"), "America/Noronha");
  assertEquals(resolverFusoHorarioPico("pico_internacional"), "America/Sao_Paulo");
});

Deno.test("montador_dinamico_protobuf: monta PrevisaoPicoDetalhada determinística com NaN/-1/[] e checksum SHA-256 estável", async () => {
  const serieA: SeriePrevisaoHistoricoR2 = {
    fonte_id: "open_meteo_gfs",
    nome_fonte: "NOAA GFS Seamless",
    coletado_em: "2026-12-19T12:23:00.000Z",
    rodada_modelo_utc: "",
    inicio_utc: "2026-12-19T12:00:00Z",
    passo_horas: 1,
    horizonte_horas: 2,
    resolucao_nativa_horas: 1,
    temp_c: [25.0, null],
    chuva_mm: [0.0, 2.5],
    codigo_wmo: [3, null],
    indice_uv: [6.5, 4.0],
  };
  const serieB: SeriePrevisaoHistoricoR2 = {
    fonte_id: "met_norway",
    nome_fonte: "MET Norway Locationforecast",
    coletado_em: "2026-12-19T11:53:00.000Z",
    rodada_modelo_utc: "2026-12-19T11:30:00Z",
    inicio_utc: "2026-12-19T12:00:00Z",
    passo_horas: 1,
    horizonte_horas: 2,
    resolucao_nativa_horas: 1,
    temp_c: [24.0, 23.0],
    chuva_mm: [0.2, 0.3],
  };

  const alerta1 = {
    id_aviso: "200",
    nivel: NivelAlertaInmet_Enum.PERIGO,
    evento: "Tempestade",
    inicio_utc: "2026-12-19T11:00:00.000Z",
    fim_utc: "2026-12-20T02:59:00.000Z",
    descricao: "Evite locais abertos.",
    riscos: ["Chuva intensa"],
  };

  assertEquals(alertasInmetIguais([alerta1], [{ ...alerta1 }]), true);
  assertEquals(
    alertasInmetIguais([alerta1], [{ ...alerta1, nivel: NivelAlertaInmet_Enum.GRANDE_PERIGO }]),
    false,
  );

  // Ordem de entrada invertida produz exatamente os mesmos bytes e SHA-256
  const r1 = await montarPrevisaoPicoDetalhadaBinario({
    picoId: "br_mg_cipo",
    seriesPorFonte: { open_meteo_gfs: serieA, met_norway: serieB },
    alertasInmet: [alerta1],
    alertasAtualizadosEm: "2026-12-19T12:00:00.000Z",
  });
  const r2 = await montarPrevisaoPicoDetalhadaBinario({
    picoId: "br_mg_cipo",
    seriesPorFonte: { met_norway: serieB, open_meteo_gfs: serieA },
    alertasInmet: [alerta1],
    alertasAtualizadosEm: "2026-12-19T12:00:00.000Z",
  });
  assertEquals(r1.checksumSha256, r2.checksumSha256);
  assertEquals(r1.bytes, r2.bytes);

  const dec = decodificarPrevisaoPicoDetalhada(r1.bytes);
  assertEquals(dec.pico_id, "br_mg_cipo");
  assertEquals(dec.gerado_em, "2026-12-19T12:23:00.000Z"); // max coletado_em
  assertEquals(dec.series.map((s) => s.fonte_id), ["met_norway", "open_meteo_gfs"]);
  assert(Number.isNaN(dec.series[1].temp_c[1]));
  assertEquals(dec.series[1].codigo_wmo, [3, -1]);
  assertEquals(dec.series[0].codigo_wmo, []); // omitido pelo met_norway
  assertEquals(dec.alertas_inmet.length, 1);
});

Deno.test("montador_dinamico_protobuf: monta IndiceDinamico com consenso D+0..D+4 (>= 1 mm, D+0 filtrado pela hora atual), NaN em ausências e carimbo Sentry limpo", () => {
  // 2026-12-19T15:03:00Z = 12:03 em America/Sao_Paulo
  const agora = new Date("2026-12-19T15:03:00.000Z");

  // Modelo 1 coletado cedo (tem horas passadas 13:00Z/14:00Z que DEVEM ser ignoradas em D+0,
  // + 15:00Z=0.5mm e 16:00Z=0.6mm -> soma 1.1 mm >= 1.0 mm -> vota chuva em D+0!)
  const serie1: SeriePrevisaoHistoricoR2 = {
    fonte_id: "open_meteo_ecmwf_ifs",
    nome_fonte: "ECMWF IFS 0.25°",
    coletado_em: "2026-12-19T12:03:00.000Z",
    rodada_modelo_utc: "",
    inicio_utc: "2026-12-19T13:00:00Z",
    passo_horas: 1,
    horizonte_horas: 4,
    resolucao_nativa_horas: 3,
    temp_c: [20, 21, 26, 28],
    chuva_mm: [5.0, 5.0, 0.5, 0.6], // 13Z/14Z passadas ignoradas -> D+0 = 1.1 mm
  };

  // Modelo 2 coletado agora (15:00Z=0.2mm, 16:00Z=0.1mm -> soma 0.3 mm < 1.0 mm -> NÃO vota chuva)
  const serie2: SeriePrevisaoHistoricoR2 = {
    fonte_id: "open_meteo_gfs",
    nome_fonte: "NOAA GFS Seamless",
    coletado_em: "2026-12-19T15:03:00.000Z",
    rodada_modelo_utc: "",
    inicio_utc: "2026-12-19T15:00:00Z",
    passo_horas: 1,
    horizonte_horas: 2,
    resolucao_nativa_horas: 1,
    temp_c: [24, 30],
    chuva_mm: [0.2, 0.1],
  };

  const bytes = montarIndiceDinamicoBinario({
    geradoEm: agora.toISOString(),
    agora,
    picos: [
      { id: "br_mg_cipo", latitude: -19.34, longitude: -43.62 },
      { id: "br_rj_sem_estacao", latitude: -22.95, longitude: -43.16 },
    ],
    bolhasChuva: [
      {
        id: "t1",
        lat: -19.34,
        lon: -43.62,
        intensidade_mm_h: 3.5,
        deslocamento_rumo_graus: 90,
        deslocamento_kmh: 22,
        fonte_deslocamento: "radar",
        contorno_externo: [[-43.7, -19.4], [-43.5, -19.4], [-43.6, -19.2]],
        nucleos_intensos: [[[-43.65, -19.35], [-43.58, -19.35], [-43.62, -19.28]]],
        rastros_passados: [
          {
            horas_atras: 1,
            contorno: [[-43.8, -19.4], [-43.7, -19.4], [-43.75, -19.3]],
          },
        ],
      },
    ],
    bolhasIncendio: [
      {
        id: "fogo_1",
        lat: -19.1,
        lon: -43.2,
        potencia_frp_mw: 35.4,
        total_focos: 4,
        fonte_satelite: "NASA_FIRMS_VIIRS_375M",
        contorno_externo: [[-43.25, -19.15], [-43.15, -19.15], [-43.2, -19.05]],
        nucleos_intensos: [[[-43.22, -19.12], [-43.18, -19.12], [-43.2, -19.08]]],
      },
    ],
    chuva24hPorPico: {
      br_mg_cipo: {
        status: "medido",
        mm: 8.4,
        estacao_nome: "Cipo",
        distancia_km: 3.3,
        leitura_em: "2026-12-19T14:55:00.000Z",
      },
      br_rj_sem_estacao: {
        status: "sem_pluviometro",
      },
      br_sp_sem_leitura: {
        status: "sem_medicao",
      },
    },
    picosSobRadar: ["br_mg_cipo"],
    saudeFontes: {
      rainviewer: {
        status: "ok",
        verificado_em: agora.toISOString(),
        detalhe: "12 tiles",
      },
      open_meteo_ukmo: {
        status: "falha",
        verificado_em: agora.toISOString(),
        detalhe: "HTTP 429 [alerta_sentry_em=2026-12-19T14:00:00.000Z]",
      },
    },
    ultimaAtualizacaoPorFonte: {
      rainviewer: agora.toISOString(),
      open_meteo_ukmo: "2026-12-19T08:00:00.000Z", // tem coleta válida prévia -> DEGRADADA
    },
    estadoPicos: {
      br_mg_cipo: {
        checksum_sha256_previsao_publicado: "a".repeat(64),
        atualizado_em: "2026-12-19T15:03:00.000Z",
        alertas_atualizados_em: "",
        alertas_inmet: [],
      },
    },
    seriesPorPico: {
      br_mg_cipo: {
        open_meteo_ecmwf_ifs: serie1,
        open_meteo_gfs: serie2,
        open_meteo_icon: {
          ...serie2,
          fonte_id: "open_meteo_icon",
          inicio_utc: "data-invalida",
        },
      },
    },
  });

  const dec = decodificarIndiceDinamico(bytes);
  assertEquals(dec.bolhas_chuva.length, 1);
  assertEquals(dec.bolhas_chuva[0].fonte_deslocamento, FonteDeslocamentoChuva_Enum.RADAR);
  assertEquals(dec.bolhas_chuva[0].contorno_externo_lon_lat_graus.length, 6);

  // Sem pluviômetro -> mm = NaN e distancia_km = NaN (nunca 0)
  const c24Sem = dec.chuva_24h_por_pico.find((c) => c.pico_id === "br_rj_sem_estacao")!;
  assertEquals(c24Sem.status, StatusMedicaoChuvaDinamico_Enum.SEM_PLUVIOMETRO);
  assert(Number.isNaN(c24Sem.mm));
  assert(Number.isNaN(c24Sem.distancia_km));

  // Saúde de fonte com coleta válida anterior -> DEGRADADA e carimbo Sentry limpo
  const saudeUkmo = dec.saude_fontes.find((s) => s.fonte_id === "open_meteo_ukmo")!;
  assertEquals(saudeUkmo.status, StatusSaudeFonteDinamica_Enum.DEGRADADA);
  assertEquals(saudeUkmo.ultima_coleta_valida_em, "2026-12-19T08:00:00.000Z");
  assertEquals(saudeUkmo.detalhe, "HTTP 429");

  // Consenso 5 dias do br_mg_cipo e artefato tipado publicado
  const resumoCipo = dec.resumos_picos.find((r) => r.pico_id === "br_mg_cipo")!;
  assertEquals(resumoCipo.arquivos, [
    {
      tipo: TipoArtefatoDinamico_Enum.PREVISAO,
      caminho_relativo: "v1/picos/br_mg_cipo/previsao.binarypb",
      checksum_sha256: "a".repeat(64),
    },
  ]);
  const resumoSemPrev = dec.resumos_picos.find((r) => r.pico_id === "br_rj_sem_estacao")!;
  assertEquals(resumoSemPrev.arquivos, []);
  assertEquals(resumoCipo.dias_previsao.length, 5);
  const d0 = resumoCipo.dias_previsao[0];
  assertEquals(d0.data_local, "2026-12-19");
  assertEquals(d0.total_modelos, 2);
  assertEquals(d0.modelos_com_chuva, 1);
  assert(Math.abs(d0.chuva_min_mm - 0.3) < 0.01);
  assert(Math.abs(d0.chuva_mediana_mm - 0.7) < 0.01);
  assert(Math.abs(d0.chuva_max_mm - 1.1) < 0.01);
  assertEquals(d0.temp_min_c, 24);
  assertEquals(d0.temp_max_c, 30);

  // D+1 sem dados -> total_modelos = 0 e floats = NaN
  const d1 = resumoCipo.dias_previsao[1];
  assertEquals(d1.total_modelos, 0);
  assert(Number.isNaN(d1.chuva_mediana_mm));
  assert(Number.isNaN(d1.temp_min_c));
});

Deno.test("montador_dinamico_protobuf: reutiliza cache de datas civis entre fusos distintos preservando fronteiras de meia-noite", () => {
  // 2026-12-20T03:30:00Z = 00:30 em Sao_Paulo (dia 20), 23:30 em Manaus (dia 19) e 22:30 em Rio_Branco (dia 19)
  const agora = new Date("2026-12-20T03:30:00.000Z");
  const serie: SeriePrevisaoHistoricoR2 = {
    fonte_id: "open_meteo_gfs",
    nome_fonte: "NOAA GFS Seamless",
    coletado_em: agora.toISOString(),
    rodada_modelo_utc: "",
    inicio_utc: "2026-12-20T03:00:00Z",
    passo_horas: 1,
    horizonte_horas: 3, // 03Z, 04Z, 05Z
    resolucao_nativa_horas: 1,
    temp_c: [20, 21, 22],
    chuva_mm: [2.0, 3.0, 4.0],
  };

  const cacheCompartilhado = new Map<string, string>();
  const resumoSp = calcularResumoDiasPrevisao(
    "br_sp_pedra_bela",
    { open_meteo_gfs: serie },
    agora,
    cacheCompartilhado,
  );
  const resumoAm = calcularResumoDiasPrevisao(
    "br_am_presidente",
    { open_meteo_gfs: serie },
    agora,
    cacheCompartilhado,
  );
  const resumoAc = calcularResumoDiasPrevisao(
    "br_ac_serra",
    { open_meteo_gfs: serie },
    agora,
    cacheCompartilhado,
  );

  // Em SP (UTC-3): 03Z, 04Z e 05Z pertencem todos a 2026-12-20 -> soma 9.0 mm em D+0
  assertEquals(resumoSp[0].data_local, "2026-12-20");
  assertEquals(resumoSp[0].chuva_mediana_mm, 9.0);

  // Em Manaus (UTC-4): 03Z pertence a 2026-12-19 (2.0 mm em D+0); 04Z+05Z pertencem a 2026-12-20 (7.0 mm em D+1)
  assertEquals(resumoAm[0].data_local, "2026-12-19");
  assertEquals(resumoAm[0].chuva_mediana_mm, 2.0);
  assertEquals(resumoAm[1].data_local, "2026-12-20");
  assertEquals(resumoAm[1].chuva_mediana_mm, 7.0);

  // Em Rio Branco (UTC-5): 03Z+04Z pertencem a 2026-12-19 (5.0 mm em D+0); 05Z pertence a 2026-12-20 (4.0 mm em D+1)
  assertEquals(resumoAc[0].data_local, "2026-12-19");
  assertEquals(resumoAc[0].chuva_mediana_mm, 5.0);
  assertEquals(resumoAc[1].data_local, "2026-12-20");
  assertEquals(resumoAc[1].chuva_mediana_mm, 4.0);

  // Cache compartilhado deve ter armazenado os pares (fuso:instanteMs)
  assert(cacheCompartilhado.size >= 9);
});

Deno.test("montador_dinamico_protobuf: impoe lista de permissao PUBLICO_DINAMICO (Fail-Fast) e recorta series > 120 h internamente", async () => {
  assertEquals(HORIZONTE_PUBLICO_MAX_HORAS, 120);

  const temp360 = Array.from({ length: 360 }, (_, i) => 20 + (i % 10));
  const chuva360 = Array.from({ length: 360 }, () => 0.1);
  const serieLonga: SeriePrevisaoHistoricoR2 = {
    fonte_id: "open_meteo_gfs",
    nome_fonte: "NOAA GFS Seamless",
    coletado_em: "2026-12-22T12:00:00Z",
    rodada_modelo_utc: "",
    inicio_utc: "2026-12-22T12:00:00Z",
    passo_horas: 1,
    horizonte_horas: 360,
    resolucao_nativa_horas: 1,
    temp_c: temp360,
    chuva_mm: chuva360,
    cobertura_nuvens_pct: temp360,
    pressao_nivel_mar_hpa: temp360,
  };

  // Helper de recorte limita a 120 h e remove campos exclusivos do Data Lake
  const recortada = recortarSerieParaPublicacaoPublica(serieLonga);
  assertEquals(recortada.horizonte_horas, 120);
  assertEquals(recortada.temp_c?.length, 120);
  assertEquals(recortada.chuva_mm?.length, 120);
  assertEquals(recortada.cobertura_nuvens_pct, undefined);
  assertEquals(recortada.pressao_nivel_mar_hpa, undefined);

  // Mesmo se receber série de 360 h diretamente, o montador público recorta internamente em 120 h
  const serializada = await montarPrevisaoPicoDetalhadaBinario({
    picoId: "br_mg_cipo",
    seriesPorFonte: { open_meteo_gfs: serieLonga },
    alertasInmet: [],
    alertasAtualizadosEm: "",
  });
  const dec = decodificarPrevisaoPicoDetalhada(serializada.bytes);
  assertEquals(dec.series[0].horizonte_horas, 120);
  assertEquals(dec.series[0].temp_c.length, 120);

  // Lista de permissão rejeita PRIVADO_DATALAKE (weathernext_3), fonte desconhecida e chave divergente
  const seriePrivada: SeriePrevisaoHistoricoR2 = {
    ...serieLonga,
    fonte_id: "weathernext_3",
    nome_fonte: "Google DeepMind WeatherNext 3 (0.1°)",
  };
  await assertRejects(() =>
    montarPrevisaoPicoDetalhadaBinario({
      picoId: "br_mg_cipo",
      seriesPorFonte: { weathernext_3: seriePrivada },
      alertasInmet: [],
      alertasAtualizadosEm: "",
    })
  );
  await assertRejects(() =>
    montarPrevisaoPicoDetalhadaBinario({
      picoId: "br_mg_cipo",
      seriesPorFonte: { fonte_inexistente: { ...serieLonga, fonte_id: "fonte_inexistente" } },
      alertasInmet: [],
      alertasAtualizadosEm: "",
    })
  );
  await assertRejects(() =>
    montarPrevisaoPicoDetalhadaBinario({
      picoId: "br_mg_cipo",
      seriesPorFonte: { open_meteo_gfs: { ...serieLonga, fonte_id: "met_norway" } },
      alertasInmet: [],
      alertasAtualizadosEm: "",
    })
  );

  const agora = new Date("2026-12-22T12:03:00Z");
  assertThrows(() =>
    calcularResumoDiasPrevisao("br_mg_cipo", { weathernext_3: seriePrivada }, agora)
  );
  assertThrows(() =>
    calcularResumoDiasPrevisao(
      "br_mg_cipo",
      { desconhecida: { ...serieLonga, fonte_id: "desconhecida" } },
      agora,
    )
  );
  assertThrows(() =>
    calcularResumoDiasPrevisao(
      "br_mg_cipo",
      { open_meteo_gfs: { ...serieLonga, fonte_id: "met_norway" } },
      agora,
    )
  );
  assertThrows(() => recortarSerieParaPublicacaoPublica(seriePrivada));
});

Deno.test("montador_dinamico_protobuf: anuncia TipoArtefatoDinamico.COMUNIDADE em resumos_picos.arquivos quando checksum comunitário publicado existe", () => {
  const agora = new Date("2026-12-24T12:03:00.000Z");
  const bytes = montarIndiceDinamicoBinario({
    geradoEm: agora.toISOString(),
    agora,
    picos: [
      { id: "br_mg_cipo", latitude: -19.34, longitude: -43.62 },
      { id: "br_rj_urca", latitude: -22.95, longitude: -43.16 },
    ],
    bolhasChuva: [],
    bolhasIncendio: [],
    chuva24hPorPico: {},
    picosSobRadar: [],
    saudeFontes: {},
    ultimaAtualizacaoPorFonte: {},
    estadoPicos: {
      br_mg_cipo: {
        checksum_sha256_previsao_publicado: "a".repeat(64),
        checksum_sha256_comunidade_publicado: "b".repeat(64),
        atualizado_em: "2026-12-24T12:00:00.000Z",
        alertas_atualizados_em: "",
        alertas_inmet: [],
      },
      br_rj_urca: {
        checksum_sha256_previsao_publicado: "",
        checksum_sha256_comunidade_publicado: "c".repeat(64),
        atualizado_em: "",
        alertas_atualizados_em: "",
        alertas_inmet: [],
      },
    },
    seriesPorPico: {},
  });

  const dec = decodificarIndiceDinamico(bytes);
  const cipo = dec.resumos_picos.find((r) => r.pico_id === "br_mg_cipo")!;
  assertEquals(cipo.arquivos, [
    {
      tipo: TipoArtefatoDinamico_Enum.PREVISAO,
      caminho_relativo: "v1/picos/br_mg_cipo/previsao.binarypb",
      checksum_sha256: "a".repeat(64),
    },
    {
      tipo: TipoArtefatoDinamico_Enum.COMUNIDADE,
      caminho_relativo: "v1/picos/br_mg_cipo/comunidade.binarypb",
      checksum_sha256: "b".repeat(64),
    },
  ]);

  const urca = dec.resumos_picos.find((r) => r.pico_id === "br_rj_urca")!;
  assertEquals(urca.arquivos, [
    {
      tipo: TipoArtefatoDinamico_Enum.COMUNIDADE,
      caminho_relativo: "v1/picos/br_rj_urca/comunidade.binarypb",
      checksum_sha256: "c".repeat(64),
    },
  ]);
});

Deno.test("montador_dinamico_protobuf: sanitiza ruído negativo (-0.02×6 do AIFS) e anomalias grosseiras na fronteira pública sem mutar série do Data Lake", async () => {
  const agora = new Date("2026-12-25T14:03:00.000Z");
  const acumulador = new AcumuladorAnomaliasFisicas();
  const serieAifs: SeriePrevisaoHistoricoR2 = {
    fonte_id: "open_meteo_ecmwf_aifs",
    nome_fonte: "ECMWF AIFS 0.25°",
    coletado_em: "2026-12-25T10:13:01.484Z",
    rodada_modelo_utc: "",
    inicio_utc: "2026-12-25T14:00:00Z",
    passo_horas: 1,
    horizonte_horas: 8,
    resolucao_nativa_horas: 6,
    temp_c: [25, 26, 27, 28, 29, 30, 22, 21],
    chuva_mm: [-0.02, -0.02, -0.02, -0.02, -0.02, -0.02, -999, 0],
    umidade_pct: [50, 101.2, 150, 60, 60, 60, 60, 60],
    vento_dir_graus: [360, -15, 9999, 90, 90, 90, 90, 90],
    codigo_wmo: [1, 1, 250, 0, 0, 0, 0, 0],
  };

  // recortarSerieParaPublicacaoPublica sanitiza cópia pública mantendo original intacta
  const recortada = recortarSerieParaPublicacaoPublica(serieAifs, {
    acumulador,
    picoId: "br_mg_araxa_bocaina_boulders",
  });
  assertEquals(serieAifs.chuva_mm, [-0.02, -0.02, -0.02, -0.02, -0.02, -0.02, -999, 0]);
  assertEquals(recortada.chuva_mm, [0, 0, 0, 0, 0, 0, null, 0]);
  assertEquals(recortada.umidade_pct, [50, 100, null, 60, 60, 60, 60, 60]);
  assertEquals(recortada.vento_dir_graus, [360, 345, null, 90, 90, 90, 90, 90]);
  assertEquals(recortada.codigo_wmo, [1, 1, null, 0, 0, 0, 0, 0]);

  // Autocura imediata mesmo recebendo série antiga com -0.02 persistida em estado_picos
  const acumuladorMontagem = new AcumuladorAnomaliasFisicas();
  const prev = await montarPrevisaoPicoDetalhadaBinario({
    picoId: "br_mg_araxa_bocaina_boulders",
    seriesPorFonte: { open_meteo_ecmwf_aifs: serieAifs },
    alertasInmet: [],
    alertasAtualizadosEm: "",
    acumuladorAnomalias: acumuladorMontagem,
  });
  const decPrev = decodificarPrevisaoPicoDetalhada(prev.bytes);
  assertEquals(decPrev.series[0].chuva_mm.slice(0, 6), [0, 0, 0, 0, 0, 0]);
  assert(Number.isNaN(decPrev.series[0].chuva_mm[6]));
  assertEquals(decPrev.series[0].chuva_mm[7], 0);
  assertEquals(decPrev.series[0].codigo_wmo[2], -1);

  const indice = montarIndiceDinamicoCompleto({
    geradoEm: agora.toISOString(),
    agora,
    picos: [
      { id: "br_mg_araxa_bocaina_boulders", latitude: -19.59, longitude: -46.94 },
    ],
    bolhasChuva: [],
    bolhasIncendio: [],
    chuva24hPorPico: {},
    picosSobRadar: [],
    saudeFontes: {},
    ultimaAtualizacaoPorFonte: {},
    estadoPicos: {
      br_mg_araxa_bocaina_boulders: {
        checksum_sha256_previsao_publicado: prev.checksumSha256,
        atualizado_em: prev.mensagem.gerado_em,
        alertas_atualizados_em: "",
        alertas_inmet: [],
      },
    },
    seriesPorPico: {
      br_mg_araxa_bocaina_boulders: { open_meteo_ecmwf_aifs: serieAifs },
    },
    acumuladorAnomalias: acumuladorMontagem,
  });
  const decIdx = decodificarIndiceDinamico(indice.bytes);
  const d0 = decIdx.resumos_picos[0].dias_previsao[0];
  assertEquals(d0.chuva_min_mm, 0);
  assertEquals(d0.chuva_mediana_mm, 0);
  assertEquals(d0.chuva_max_mm, 0);
  assertEquals(d0.total_modelos, 1);

  assert(
    acumuladorMontagem
      .listarResumos()
      .some((r) => r.fonteId === "open_meteo_ecmwf_aifs" && r.variavel === "chuva_mm"),
  );
});

Deno.test("montador_dinamico_protobuf: guarda pré-publicação bloqueia IndiceDinamico ou PrevisaoPicoDetalhada com invariante violada", async () => {
  const agora = new Date("2026-12-25T14:03:00.000Z");

  // Checksum corrompido no estado persistido bloqueia montagem do IndiceDinamico antes do PutObject
  assertThrows(() =>
    montarIndiceDinamicoCompleto({
      geradoEm: agora.toISOString(),
      agora,
      picos: [{ id: "br_mg_cipo", latitude: -19.34, longitude: -43.62 }],
      bolhasChuva: [],
      bolhasIncendio: [],
      chuva24hPorPico: {},
      picosSobRadar: [],
      saudeFontes: {},
      ultimaAtualizacaoPorFonte: {},
      estadoPicos: {
        br_mg_cipo: {
          checksum_sha256_previsao_publicado: "sha-invalido",
          atualizado_em: "2026-12-25T14:00:00Z",
          alertas_atualizados_em: "",
          alertas_inmet: [],
        },
      },
      seriesPorPico: {},
    })
  );

  // PrevisaoPicoDetalhada sem gerado_em válido bloqueia antes do PutObject
  await assertRejects(() =>
    montarPrevisaoPicoDetalhadaBinario({
      picoId: "br_mg_cipo",
      seriesPorFonte: {},
      alertasInmet: [],
      alertasAtualizadosEm: "",
    })
  );
});

Deno.test("montador_dinamico_protobuf: aplica ajuste SRTM individual por pico sem mutar série bruta e preserva sem ajuste quando altitude ausente", async () => {
  const agora = new Date("2026-12-26T15:03:00.000Z");
  const serieCelula = {
    fonte_id: "open_meteo_gfs" as const,
    nome_fonte: "NOAA GFS Seamless",
    coletado_em: "2026-12-26T15:00:00.000Z",
    rodada_modelo_utc: "",
    inicio_utc: "2026-12-26T15:00:00Z",
    passo_horas: 1,
    horizonte_horas: 2,
    resolucao_nativa_horas: 1,
    altitude_modelo_m: 1000,
    temp_c: [20.0, 22.0],
    ponto_orvalho_c: [20.5, 18.0],
    chuva_mm: [0.0, 0.0],
  };

  // Dois picos na mesma célula com altitudes distintas: cume (1400 m -> -2.6 °C) e vale (600 m -> +2.6 °C)
  const prevCume = await montarPrevisaoPicoDetalhadaBinario({
    picoId: "br_mg_cume",
    altitudePicoM: 1400,
    seriesPorFonte: { open_meteo_gfs: serieCelula },
    alertasInmet: [],
    alertasAtualizadosEm: "",
  });
  const prevVale = await montarPrevisaoPicoDetalhadaBinario({
    picoId: "br_mg_vale",
    altitudePicoM: 600,
    seriesPorFonte: { open_meteo_gfs: serieCelula },
    alertasInmet: [],
    alertasAtualizadosEm: "",
  });
  const prevSemAltitude = await montarPrevisaoPicoDetalhadaBinario({
    picoId: "br_mg_sem_srtm",
    altitudePicoM: null,
    seriesPorFonte: { open_meteo_gfs: serieCelula },
    alertasInmet: [],
    alertasAtualizadosEm: "",
  });

  // Série original da célula permanece imutável
  assertEquals(serieCelula.temp_c, [20.0, 22.0]);
  assertEquals(serieCelula.ponto_orvalho_c, [20.5, 18.0]);

  const decCume = decodificarPrevisaoPicoDetalhada(prevCume.bytes);
  const decVale = decodificarPrevisaoPicoDetalhada(prevVale.bytes);
  const decSem = decodificarPrevisaoPicoDetalhada(prevSemAltitude.bytes);
  assertEquals(prevCume.mensagem.series[0].temp_c, [17.4, 19.4]);
  // Ponto de orvalho deslocado por -2.6 °C e limitado a temp_c (20.5-2.6=17.9 -> clamp 17.4; 18.0-2.6=15.4)
  assertEquals(prevCume.mensagem.series[0].ponto_orvalho_c, [17.4, 15.4]);
  assertEquals(prevVale.mensagem.series[0].temp_c, [22.6, 24.6]);
  assertEquals(prevVale.mensagem.series[0].ponto_orvalho_c, [22.6, 20.6]);
  assertEquals(prevSemAltitude.mensagem.series[0].temp_c, [20.0, 22.0]);
  assertEquals(decCume.series[0].temp_c, [Math.fround(17.4), Math.fround(19.4)]);
  assertEquals(decCume.series[0].ponto_orvalho_c, [Math.fround(17.4), Math.fround(15.4)]);
  assertEquals(decVale.series[0].temp_c, [Math.fround(22.6), Math.fround(24.6)]);
  assertEquals(decSem.series[0].temp_c, [Math.fround(20.0), Math.fround(22.0)]);

  // IndiceDinamico aplica ajuste SRTM individual no resumo D+0 de cada pico
  const indice = montarIndiceDinamicoCompleto({
    geradoEm: agora.toISOString(),
    agora,
    picos: [
      { id: "br_mg_cume", latitude: -19.34, longitude: -43.62 },
      { id: "br_mg_vale", latitude: -19.35, longitude: -43.61 },
      { id: "br_mg_sem_srtm", latitude: -19.36, longitude: -43.60 },
    ],
    bolhasChuva: [],
    bolhasIncendio: [],
    chuva24hPorPico: {},
    picosSobRadar: [],
    saudeFontes: {},
    ultimaAtualizacaoPorFonte: {},
    estadoPicos: {},
    seriesPorPico: {
      br_mg_cume: { open_meteo_gfs: serieCelula },
      br_mg_vale: { open_meteo_gfs: serieCelula },
      br_mg_sem_srtm: {
        open_meteo_gfs: { ...serieCelula, altitude_modelo_m: null },
      },
    },
    altitudesPorPico: {
      br_mg_cume: 1400,
      br_mg_vale: 600,
      br_mg_sem_srtm: 1400,
    },
  });
  const decIdx = decodificarIndiceDinamico(indice.bytes);
  const rCume = decIdx.resumos_picos.find((r) => r.pico_id === "br_mg_cume")!;
  const rVale = decIdx.resumos_picos.find((r) => r.pico_id === "br_mg_vale")!;
  const rSem = decIdx.resumos_picos.find((r) => r.pico_id === "br_mg_sem_srtm")!;
  assertEquals(rCume.dias_previsao[0].temp_min_c, Math.fround(17.4));
  assertEquals(rCume.dias_previsao[0].temp_max_c, Math.fround(19.4));
  assertEquals(rVale.dias_previsao[0].temp_min_c, Math.fround(22.6));
  assertEquals(rVale.dias_previsao[0].temp_max_c, Math.fround(24.6));
  assertEquals(rSem.dias_previsao[0].temp_min_c, Math.fround(20.0));
  assertEquals(rSem.dias_previsao[0].temp_max_c, Math.fround(22.0));
});
