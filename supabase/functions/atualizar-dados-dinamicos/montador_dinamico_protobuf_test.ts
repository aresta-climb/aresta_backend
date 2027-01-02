// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  decodificarIndiceDinamico,
  type EstadoConsensoClima,
  FonteDeslocamentoChuva_Enum,
  NivelAlertaInmet_Enum,
  StatusMedicaoChuvaDinamico_Enum,
  StatusSaudeFonteDinamica_Enum,
  TipoArtefatoDinamico_Enum,
} from "../../../aresta_api/proto/generated/ts/dinamico.ts";
import {
  alertasInmetIguais,
  montarIndiceDinamicoBinario,
  montarIndiceDinamicoCompleto,
} from "./montador_dinamico_protobuf.ts";
import { serializarIndiceDinamicoParaYaml } from "./serializador_yaml.ts";

const SHA_S00 = "a".repeat(64);
const SHA_S01 = "b".repeat(64);

function criarEstadoConsensoFixture(incluiWn3: boolean): EstadoConsensoClima {
  const prefixo = incluiWn3 ? "v2/consenso/shards" : "v2/consenso/sem_wn3/shards";
  return {
    gerado_em: "2026-12-26T15:00:00Z",
    data_inicial_local: "2026-12-26",
    inclui_weathernext_3: incluiWn3,
    degradado: false,
    total_pilares_ativos: incluiWn3 ? 12 : 11,
    fontes_ausentes: [],
    saude_fontes: [
      {
        fonte_id: "weathernext_3",
        status: StatusSaudeFonteDinamica_Enum.OK,
        verificado_em: "2026-12-26T15:00:00Z",
        ultima_coleta_valida_em: "2026-12-26T12:00:00Z",
        detalhe: "rodada 06Z",
      },
      {
        fonte_id: "ecmwf_ifs",
        status: StatusSaudeFonteDinamica_Enum.OK,
        verificado_em: "2026-12-26T15:00:00Z",
        ultima_coleta_valida_em: "2026-12-26T12:00:00Z",
        detalhe: "rodada 06Z",
      },
      {
        // Colisão proposital para provar que a Edge Function tem precedência sobre suas 4 fontes
        fonte_id: "rainviewer",
        status: StatusSaudeFonteDinamica_Enum.INDISPONIVEL,
        verificado_em: "2026-12-26T14:00:00Z",
        ultima_coleta_valida_em: "",
        detalhe: "antigo",
      },
    ],
    shards: [
      {
        shard_id: 1,
        caminho_relativo_versionado: `${prefixo}/s01.binarypb?v=${SHA_S01}`,
      },
      {
        shard_id: 0,
        caminho_relativo_versionado: `${prefixo}/s00.binarypb?v=${SHA_S00}`,
      },
    ],
    resumos_picos: [
      {
        croqui_uid: "UID_URCA_02",
        shard_id: 1,
        chuva_passada_24h_mm: Number.NaN,
        chuva_passada_72h_mm: 5.2,
        dias: [
          {
            prob_chuva_2mm: 0.1,
            chuva_mm: 0.0,
            prob_raio_25km_n2: Number.NaN,
            temp_min_c: Number.NaN,
            temp_max_c: Number.NaN,
          },
        ],
      },
      {
        croqui_uid: "UID_CIPO_01",
        shard_id: 0,
        chuva_passada_24h_mm: 1.5,
        chuva_passada_72h_mm: 8.0,
        dias: [
          {
            prob_chuva_2mm: 0.65,
            chuva_mm: 4.2,
            prob_raio_25km_n2: 0.3,
            temp_min_c: 16.5,
            temp_max_c: 27.0,
          },
        ],
      },
    ],
  };
}

Deno.test("montador_dinamico_protobuf: compara igualdade estrutural de alertas INMET independentemente da ordem", () => {
  const alertaA = {
    id_aviso: "100",
    nivel: NivelAlertaInmet_Enum.PERIGO_POTENCIAL,
    evento: "Vendaval",
    inicio_utc: "2026-12-26T10:00:00Z",
    fim_utc: "2026-12-27T10:00:00Z",
    descricao: "Rajadas fortes",
    riscos: ["Queda de galhos"],
  };
  const alertaB = {
    id_aviso: "200",
    nivel: NivelAlertaInmet_Enum.PERIGO,
    evento: "Tempestade",
    inicio_utc: "2026-12-26T11:00:00Z",
    fim_utc: "2026-12-27T02:59:00Z",
    descricao: "Evite locais abertos.",
    riscos: ["Chuva intensa"],
  };

  assertEquals(alertasInmetIguais([alertaA, alertaB], [alertaB, alertaA]), true);
  assertEquals(
    alertasInmetIguais([alertaB], [{ ...alertaB, nivel: NivelAlertaInmet_Enum.GRANDE_PERIGO }]),
    false,
  );
});

Deno.test("montador_dinamico_protobuf: compõe IndiceDinamico com consenso ONNX (com_wn3), alertas INMET embutidos, COMUNIDADE e mescla de saúde", () => {
  const agoraIso = "2026-12-26T15:03:00.000Z";
  const alerta = {
    id_aviso: "inmet-200",
    nivel: NivelAlertaInmet_Enum.PERIGO,
    evento: "Tempestade",
    inicio_utc: "2026-12-26T12:00:00Z",
    fim_utc: "2026-12-27T02:59:00Z",
    descricao: "Atenção na parede",
    riscos: ["Raios"],
  };

  const bytes = montarIndiceDinamicoBinario({
    geradoEm: agoraIso,
    picos: [
      { id: "br_rj_urca", latitude: -22.95, longitude: -43.16 },
      { id: "br_mg_cipo", latitude: -19.34, longitude: -43.62 },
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
          { horas_atras: 1, contorno: [[-43.8, -19.4], [-43.7, -19.4], [-43.75, -19.3]] },
        ],
      },
      {
        id: "t2",
        lat: -20.0,
        lon: -44.0,
        intensidade_mm_h: 1.0,
        deslocamento_rumo_graus: 0,
        deslocamento_kmh: 0,
        fonte_deslocamento: "indisponivel",
        contorno_externo: [[-44.1, -20.1], [-43.9, -20.1], [-44.0, -19.9]],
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
        leitura_em: "2026-12-26T14:55:00.000Z",
      },
      br_rj_urca: { status: "sem_pluviometro" },
      br_sp_sem_leitura: { status: "sem_medicao" },
    },
    picosSobRadar: ["br_mg_cipo"],
    saudeFontes: {
      rainviewer: {
        status: "ok",
        verificado_em: agoraIso,
        detalhe: "12 tiles",
      },
      cemaden: {
        status: "parcial",
        verificado_em: agoraIso,
        detalhe: "UF RJ indisponível [alerta_sentry_em=2026-12-26T14:00:00Z]",
      },
      inmet_avisos: {
        status: "falha",
        verificado_em: agoraIso,
        detalhe: "HTTP 503",
      },
      nasa_firms_inpe: {
        status: "falha",
        verificado_em: agoraIso,
        detalhe: "timeout",
      },
    },
    ultimaAtualizacaoPorFonte: {
      rainviewer: agoraIso,
      inmet_avisos: "2026-12-26T10:00:00Z",
    },
    estadoPicos: {
      br_mg_cipo: {
        atualizado_em: "2026-12-26T15:00:00Z",
        alertas_atualizados_em: "2026-12-26T15:00:00Z",
        alertas_inmet: [alerta],
        checksum_sha256_comunidade_publicado: SHA_S01,
      },
    },
    estadoConsenso: criarEstadoConsensoFixture(true),
    variante: "com_wn3",
  });

  const dec = decodificarIndiceDinamico(bytes);
  assertEquals(dec.bolhas_chuva.length, 2);
  assertEquals(dec.bolhas_chuva[0].fonte_deslocamento, FonteDeslocamentoChuva_Enum.RADAR);
  assertEquals(dec.bolhas_chuva[1].fonte_deslocamento, FonteDeslocamentoChuva_Enum.INDISPONIVEL);
  assertEquals(dec.bolhas_incendio.length, 1);

  const c24Sem = dec.chuva_24h_por_pico.find((c) => c.pico_id === "br_rj_urca")!;
  assertEquals(c24Sem.status, StatusMedicaoChuvaDinamico_Enum.SEM_PLUVIOMETRO);
  assert(Number.isNaN(c24Sem.mm));

  // Saúde mesclada: Edge Function vence em rainviewer; weathernext_3 e ecmwf_ifs vêm do consenso
  const mapaSaude = new Map(dec.saude_fontes.map((s) => [s.fonte_id, s]));
  assertEquals(mapaSaude.get("rainviewer")?.status, StatusSaudeFonteDinamica_Enum.OK);
  assertEquals(mapaSaude.get("cemaden")?.status, StatusSaudeFonteDinamica_Enum.PARCIAL);
  assertEquals(mapaSaude.get("cemaden")?.detalhe, "UF RJ indisponível");
  assertEquals(mapaSaude.get("inmet_avisos")?.status, StatusSaudeFonteDinamica_Enum.DEGRADADA);
  assertEquals(mapaSaude.get("nasa_firms_inpe")?.status, StatusSaudeFonteDinamica_Enum.INDISPONIVEL);
  assertEquals(mapaSaude.get("weathernext_3")?.status, StatusSaudeFonteDinamica_Enum.OK);
  assertEquals(mapaSaude.get("ecmwf_ifs")?.status, StatusSaudeFonteDinamica_Enum.OK);

  // Resumos de picos: alertas INMET embutidos e somente COMUNIDADE em arquivos
  assertEquals(dec.resumos_picos.map((r) => r.pico_id), ["br_mg_cipo", "br_rj_urca"]);
  const cipo = dec.resumos_picos[0];
  assertEquals(cipo.alerta_inmet_maximo, NivelAlertaInmet_Enum.PERIGO);
  assertEquals(cipo.alertas_inmet.length, 1);
  assertEquals(cipo.alertas_inmet[0].id_aviso, "inmet-200");
  assertEquals(cipo.arquivos, [
    {
      tipo: TipoArtefatoDinamico_Enum.COMUNIDADE,
      caminho_relativo: "v1/picos/br_mg_cipo/comunidade.binarypb",
      checksum_sha256: SHA_S01,
    },
  ]);
  assertEquals(dec.resumos_picos[1].arquivos, []);

  // Consenso ordenado determinísticamente (shards por shard_id, picos por croqui_uid)
  assertEquals(dec.consenso_gerado_em, "2026-12-26T15:00:00Z");
  assertEquals(dec.consenso_data_inicial_local, "2026-12-26");
  assertEquals(dec.consenso_degradado, false);
  assertEquals(dec.shards_consenso.map((s) => s.shard_id), [0, 1]);
  assertEquals(dec.consensos_picos.map((p) => p.croqui_uid), ["UID_CIPO_01", "UID_URCA_02"]);
  assert(Number.isNaN(dec.consensos_picos[1].chuva_passada_24h_mm));
  assert(Number.isNaN(dec.consensos_picos[1].dias[0].prob_raio_25km_n2));
});

Deno.test("montador_dinamico_protobuf: variante sem_wn3 filtra weathernext_3 de saude_fontes, bootstrap nulo publica consenso vazio e rejeita mistura de variante", () => {
  const agoraIso = "2026-12-26T15:03:00.000Z";

  // 1. Variante sem_wn3 filtra weathernext_3 mesmo que esteja presente em saude_fontes
  const resSemWn3 = montarIndiceDinamicoCompleto({
    geradoEm: agoraIso,
    picos: [{ id: "br_mg_cipo", latitude: -19.34, longitude: -43.62 }],
    bolhasChuva: [],
    bolhasIncendio: [],
    chuva24hPorPico: {},
    picosSobRadar: [],
    saudeFontes: {
      cemaden: { status: "ok", verificado_em: agoraIso, detalhe: "ok" },
    },
    ultimaAtualizacaoPorFonte: { cemaden: agoraIso },
    estadoPicos: {},
    estadoConsenso: criarEstadoConsensoFixture(false),
    variante: "sem_wn3",
  });
  const decSem = decodificarIndiceDinamico(resSemWn3.bytes);
  assertEquals(
    decSem.saude_fontes.some((s) => s.fonte_id === "weathernext_3"),
    false,
  );
  assertEquals(
    decSem.saude_fontes.some((s) => s.fonte_id === "ecmwf_ifs"),
    true,
  );
  assert(decSem.shards_consenso[0].caminho_relativo_versionado.startsWith("v2/consenso/sem_wn3/shards/"));

  // 2. Bootstrap sem consenso (estadoConsenso = null) gera campos vazios válidos
  const resBoot = montarIndiceDinamicoCompleto({
    geradoEm: agoraIso,
    picos: [{ id: "br_mg_cipo", latitude: -19.34, longitude: -43.62 }],
    bolhasChuva: [],
    bolhasIncendio: [],
    chuva24hPorPico: {},
    picosSobRadar: [],
    saudeFontes: {},
    ultimaAtualizacaoPorFonte: {},
    estadoPicos: {},
    estadoConsenso: null,
    variante: "com_wn3",
  });
  const decBoot = decodificarIndiceDinamico(resBoot.bytes);
  assertEquals(decBoot.consenso_gerado_em, "");
  assertEquals(decBoot.consenso_data_inicial_local, "");
  assertEquals(decBoot.consenso_degradado, false);
  assertEquals(decBoot.shards_consenso, []);
  assertEquals(decBoot.consensos_picos, []);

  // 3. Barreira Fail-Fast impede passar EstadoConsensoClima com_wn3 na variante sem_wn3
  assertThrows(() =>
    montarIndiceDinamicoCompleto({
      geradoEm: agoraIso,
      picos: [],
      bolhasChuva: [],
      bolhasIncendio: [],
      chuva24hPorPico: {},
      picosSobRadar: [],
      saudeFontes: {},
      ultimaAtualizacaoPorFonte: {},
      estadoPicos: {},
      estadoConsenso: criarEstadoConsensoFixture(true),
      variante: "sem_wn3",
    })
  );

  // 4. Guarda pré-publicação bloqueia checksum comunitário corrompido
  assertThrows(() =>
    montarIndiceDinamicoCompleto({
      geradoEm: agoraIso,
      picos: [{ id: "br_mg_cipo", latitude: -19.34, longitude: -43.62 }],
      bolhasChuva: [],
      bolhasIncendio: [],
      chuva24hPorPico: {},
      picosSobRadar: [],
      saudeFontes: {},
      ultimaAtualizacaoPorFonte: {},
      estadoPicos: {
        br_mg_cipo: {
          checksum_sha256_comunidade_publicado: "sha-invalido",
          atualizado_em: agoraIso,
          alertas_atualizados_em: "",
          alertas_inmet: [],
        },
      },
      estadoConsenso: null,
    })
  );
});

Deno.test("montador_dinamico_protobuf: round-trip determinístico em escala de 2.000 picos distribuídos em 40 shards com NaN noturno", () => {
  const totalShards = 40;
  const picosPorShard = 50;
  const totalPicos = totalShards * picosPorShard;

  const shards = Array.from({ length: totalShards }, (_, s) => ({
    shard_id: s,
    caminho_relativo_versionado:
      `v2/consenso/shards/s${String(s).padStart(2, "0")}.binarypb?v=${s.toString(16).padStart(64, "0")}`,
  }));

  const resumosPicos = Array.from({ length: totalPicos }, (_, i) => ({
    croqui_uid: `PICO_ESCALA_${String(i).padStart(4, "0")}`,
    shard_id: Math.floor(i / picosPorShard),
    chuva_passada_24h_mm: i % 5 === 0 ? Number.NaN : (i % 10) * 0.5,
    chuva_passada_72h_mm: (i % 15) * 1.2,
    dias: Array.from({ length: 7 }, (_, d) => ({
      prob_chuva_2mm: (d * 0.1) % 1,
      chuva_mm: d * 1.25,
      prob_raio_25km_n2: d === 0 ? Number.NaN : 0.15,
      temp_min_c: d === 0 ? Number.NaN : 16.0,
      temp_max_c: d === 0 ? Number.NaN : 28.0,
    })),
  }));

  const estadoEscala: EstadoConsensoClima = {
    gerado_em: "2026-12-26T22:00:00Z",
    data_inicial_local: "2026-12-26",
    inclui_weathernext_3: true,
    degradado: false,
    total_pilares_ativos: 12,
    fontes_ausentes: [],
    saude_fontes: [],
    shards,
    resumos_picos: resumosPicos,
  };

  const picosEscala = Array.from({ length: totalPicos }, (_, i) => ({
    id: `br_mg_pico_${String(i).padStart(4, "0")}`,
    latitude: -23.0 + (i % 50) * 0.05,
    longitude: -46.0 + Math.floor(i / 50) * 0.05,
  }));
  const chuva24hEscala = Object.fromEntries(
    picosEscala.map((p, i) => [
      p.id,
      i % 2 === 0
        ? {
          status: "medido" as const,
          mm: (i % 10) * 0.5,
          estacao_nome: "Estacao",
          distancia_km: 4.2,
          leitura_em: "2026-12-26T21:50:00Z",
        }
        : { status: "sem_pluviometro" as const },
    ]),
  );
  const estadoPicosEscala = Object.fromEntries(
    picosEscala.map((p) => [
      p.id,
      {
        atualizado_em: "2026-12-26T22:00:00Z",
        alertas_atualizados_em: "",
        alertas_inmet: [],
      },
    ]),
  );

  const { bytes, mensagem } = montarIndiceDinamicoCompleto({
    geradoEm: "2026-12-26T22:03:00Z",
    picos: picosEscala,
    bolhasChuva: [],
    bolhasIncendio: [],
    chuva24hPorPico: chuva24hEscala,
    picosSobRadar: [],
    saudeFontes: {},
    ultimaAtualizacaoPorFonte: {},
    estadoPicos: estadoPicosEscala,
    estadoConsenso: estadoEscala,
    variante: "com_wn3",
  });

  const dec = decodificarIndiceDinamico(bytes);
  assertEquals(dec.resumos_picos.length, totalPicos);
  assertEquals(dec.chuva_24h_por_pico.length, totalPicos);
  assertEquals(dec.shards_consenso.length, totalShards);
  assertEquals(dec.consensos_picos.length, totalPicos);
  assertEquals(dec.consensos_picos[0].croqui_uid, "PICO_ESCALA_0000");
  assertEquals(dec.consensos_picos[totalPicos - 1].croqui_uid, "PICO_ESCALA_1999");
  assertEquals(dec.consensos_picos[totalPicos - 1].shard_id, 39);
  assertEquals(dec.consensos_picos[0].dias.length, 7);
  assert(Number.isNaN(dec.consensos_picos[0].chuva_passada_24h_mm));
  assert(Number.isNaN(dec.consensos_picos[0].dias[0].prob_raio_25km_n2));
  assert(Number.isNaN(dec.consensos_picos[0].dias[0].temp_min_c));
  assert(Number.isNaN(dec.consensos_picos[0].dias[0].temp_max_c));
  const yamlEscala = serializarIndiceDinamicoParaYaml(mensagem);
  assert(yamlEscala.byteLength > 0);
});
