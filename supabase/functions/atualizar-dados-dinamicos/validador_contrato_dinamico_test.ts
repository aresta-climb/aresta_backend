// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertThrows } from "@std/assert";
import {
  FonteDeslocamentoChuva_Enum,
  type IndiceDinamico,
  NivelAlertaInmet_Enum,
  StatusMedicaoChuvaDinamico_Enum,
  StatusSaudeFonteDinamica_Enum,
  TipoArtefatoDinamico_Enum,
} from "../../../aresta_api/proto/generated/ts/dinamico.ts";
import { validarIndiceDinamicoParaPublicacao } from "./validador_contrato_dinamico.ts";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

function criarIndiceValido(opcoes?: { semConsenso?: boolean; semWn3?: boolean }): IndiceDinamico {
  const prefixo = opcoes?.semWn3 ? "v2/consenso/sem_wn3/shards" : "v2/consenso/shards";
  return {
    gerado_em: "2026-12-25T14:00:00Z",
    bolhas_chuva: [
      {
        id: "chuva_1",
        lat: -19.34,
        lon: -43.62,
        intensidade_mm_h: 2.5,
        deslocamento_rumo_graus: 90,
        deslocamento_kmh: 18,
        fonte_deslocamento: FonteDeslocamentoChuva_Enum.RADAR,
        contorno_externo_lon_lat_graus: [-43.7, -19.4, -43.5, -19.4, -43.6, -19.2],
        nucleos_intensos: [
          { lon_lat_graus: [-43.65, -19.35, -43.58, -19.35, -43.62, -19.28] },
        ],
        rastros_passados: [
          {
            horas_atras: 1,
            contorno_lon_lat_graus: [-43.8, -19.4, -43.7, -19.4, -43.75, -19.3],
          },
        ],
      },
    ],
    bolhas_incendio: [
      {
        id: "fogo_1",
        lat: -19.1,
        lon: -43.2,
        potencia_frp_mw: 20,
        total_focos: 3,
        fonte_satelite: "NASA_FIRMS_VIIRS_375M",
        contorno_externo_lon_lat_graus: [-43.25, -19.15, -43.15, -19.15, -43.2, -19.05],
        nucleos_intensos: [
          { lon_lat_graus: [-43.22, -19.12, -43.18, -19.12, -43.2, -19.08] },
        ],
      },
    ],
    chuva_24h_por_pico: [
      {
        pico_id: "br_mg_cipo",
        status: StatusMedicaoChuvaDinamico_Enum.MEDIDO,
        mm: 0,
        estacao_nome: "Cipo",
        distancia_km: 4.5,
        leitura_em: "2026-12-25T13:50:00Z",
      },
      {
        pico_id: "br_rj_urca",
        status: StatusMedicaoChuvaDinamico_Enum.SEM_MEDICAO,
        mm: Number.NaN,
        estacao_nome: "",
        distancia_km: Number.NaN,
        leitura_em: "",
      },
      {
        pico_id: "br_go_remoto",
        status: StatusMedicaoChuvaDinamico_Enum.SEM_PLUVIOMETRO,
        mm: Number.NaN,
        estacao_nome: "",
        distancia_km: Number.NaN,
        leitura_em: "",
      },
    ],
    picos_sob_radar: ["br_mg_cipo"],
    saude_fontes: [
      {
        fonte_id: "rainviewer",
        status: StatusSaudeFonteDinamica_Enum.OK,
        verificado_em: "2026-12-25T14:00:00Z",
        ultima_coleta_valida_em: "2026-12-25T14:00:00Z",
        detalhe: "ok",
      },
    ],
    resumos_picos: [
      {
        pico_id: "br_mg_cipo",
        atualizado_em: "2026-12-25T13:00:00Z",
        alerta_inmet_maximo: NivelAlertaInmet_Enum.PERIGO,
        alertas_inmet: [
          {
            id_aviso: "inmet-1",
            nivel: NivelAlertaInmet_Enum.PERIGO,
            evento: "Chuvas Intensas",
            inicio_utc: "2026-12-25T12:00:00Z",
            fim_utc: "2026-12-26T12:00:00Z",
            descricao: "Atenção",
            riscos: ["Raios"],
          },
        ],
        arquivos: [
          {
            tipo: TipoArtefatoDinamico_Enum.COMUNIDADE,
            caminho_relativo: "v1/picos/br_mg_cipo/comunidade.binarypb",
            checksum_sha256: SHA_B,
          },
        ],
      },
    ],
    consenso_gerado_em: opcoes?.semConsenso ? "" : "2026-12-25T13:30:00Z",
    consenso_data_inicial_local: opcoes?.semConsenso ? "" : "2026-12-25",
    consenso_degradado: false,
    shards_consenso: opcoes?.semConsenso
      ? []
      : [
        {
          shard_id: 0,
          caminho_relativo_versionado: `${prefixo}/s00.binarypb?v=${SHA_A}`,
        },
        {
          shard_id: 100,
          caminho_relativo_versionado: `${prefixo}/s100.binarypb?v=${SHA_B}`,
        },
      ],
    consensos_picos: opcoes?.semConsenso
      ? []
      : [
        {
          croqui_uid: "CROQUI_CIPO_01",
          shard_id: 0,
          chuva_passada_24h_mm: 0.4,
          chuva_passada_72h_mm: Number.NaN,
          dias: [
            {
              // D+0 após 21:00 BRT: NaN legítimo em raio e temperaturas
              prob_chuva_2mm: 0.25,
              chuva_mm: 0.8,
              prob_raio_25km_n2: Number.NaN,
              temp_min_c: Number.NaN,
              temp_max_c: Number.NaN,
            },
            {
              prob_chuva_2mm: 0.0,
              chuva_mm: 0.0,
              prob_raio_25km_n2: 1.0,
              temp_min_c: 15.2,
              temp_max_c: 28.4,
            },
          ],
        },
      ],
  };
}

Deno.test("validador_contrato_dinamico: aceita IndiceDinamico completo (com_wn3, sem_wn3, NaN noturno) e bootstrap vazio biunívoco", () => {
  validarIndiceDinamicoParaPublicacao(criarIndiceValido());
  validarIndiceDinamicoParaPublicacao(criarIndiceValido({ semWn3: true }));
  validarIndiceDinamicoParaPublicacao(criarIndiceValido({ semConsenso: true }));
});

Deno.test("validador_contrato_dinamico: rejeita Fail-Fast violações de tempo real, comunidade e alertas INMET", () => {
  const semGerado = criarIndiceValido();
  semGerado.gerado_em = "invalido";
  assertThrows(() => validarIndiceDinamicoParaPublicacao(semGerado));

  const bolhaCoord = criarIndiceValido();
  bolhaCoord.bolhas_chuva[0].lat = 95;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(bolhaCoord));

  const bolhaIntensidade = criarIndiceValido();
  bolhaIntensidade.bolhas_chuva[0].intensidade_mm_h = -0.1;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(bolhaIntensidade));

  const bolhaFonte = criarIndiceValido();
  bolhaFonte.bolhas_chuva[0].fonte_deslocamento = FonteDeslocamentoChuva_Enum.INDEFINIDO;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(bolhaFonte));

  const bolhaAnel = criarIndiceValido();
  bolhaAnel.bolhas_chuva[0].contorno_externo_lon_lat_graus = [-43, -19, -43.1, -19.1];
  assertThrows(() => validarIndiceDinamicoParaPublicacao(bolhaAnel));

  const bolhaRastro = criarIndiceValido();
  bolhaRastro.bolhas_chuva[0].rastros_passados[0].horas_atras = 0;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(bolhaRastro));

  const fogoFrp = criarIndiceValido();
  fogoFrp.bolhas_incendio[0].potencia_frp_mw = 0;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(fogoFrp));

  const fogoFocos = criarIndiceValido();
  fogoFocos.bolhas_incendio[0].total_focos = 0;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(fogoFocos));

  const c24Pico = criarIndiceValido();
  c24Pico.chuva_24h_por_pico[0].pico_id = "";
  assertThrows(() => validarIndiceDinamicoParaPublicacao(c24Pico));

  const c24Status = criarIndiceValido();
  c24Status.chuva_24h_por_pico[0].status = StatusMedicaoChuvaDinamico_Enum.INDEFINIDO;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(c24Status));

  const c24Mm = criarIndiceValido();
  c24Mm.chuva_24h_por_pico[0].mm = -1;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(c24Mm));

  const c24Dist = criarIndiceValido();
  c24Dist.chuva_24h_por_pico[0].distancia_km = -0.1;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(c24Dist));

  const c24Leitura = criarIndiceValido();
  c24Leitura.chuva_24h_por_pico[0].leitura_em = "nao-iso";
  assertThrows(() => validarIndiceDinamicoParaPublicacao(c24Leitura));

  const radarVazio = criarIndiceValido();
  radarVazio.picos_sob_radar = [""];
  assertThrows(() => validarIndiceDinamicoParaPublicacao(radarVazio));

  const saudeIndef = criarIndiceValido();
  saudeIndef.saude_fontes[0].status = StatusSaudeFonteDinamica_Enum.INDEFINIDO;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(saudeIndef));

  const saudeTs = criarIndiceValido();
  saudeTs.saude_fontes[0].verificado_em = "";
  assertThrows(() => validarIndiceDinamicoParaPublicacao(saudeTs));

  const saudeId = criarIndiceValido();
  saudeId.saude_fontes[0].fonte_id = "";
  assertThrows(() => validarIndiceDinamicoParaPublicacao(saudeId));

  const picoInvalido = criarIndiceValido();
  picoInvalido.resumos_picos[0].pico_id = "../etc";
  assertThrows(() => validarIndiceDinamicoParaPublicacao(picoInvalido));

  const picoDup = criarIndiceValido();
  picoDup.resumos_picos.push({ ...criarIndiceValido().resumos_picos[0] });
  assertThrows(() => validarIndiceDinamicoParaPublicacao(picoDup));

  const atualizadoRuim = criarIndiceValido();
  atualizadoRuim.resumos_picos[0].atualizado_em = "invalido";
  assertThrows(() => validarIndiceDinamicoParaPublicacao(atualizadoRuim));

  const alertaIndef = criarIndiceValido();
  alertaIndef.resumos_picos[0].alerta_inmet_maximo = NivelAlertaInmet_Enum.INDEFINIDO;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(alertaIndef));

  const alertaSemEvento = criarIndiceValido();
  alertaSemEvento.resumos_picos[0].alertas_inmet[0].evento = "";
  assertThrows(() => validarIndiceDinamicoParaPublicacao(alertaSemEvento));

  const alertaTsInvalido = criarIndiceValido();
  alertaTsInvalido.resumos_picos[0].alertas_inmet[0].inicio_utc = "invalido";
  assertThrows(() => validarIndiceDinamicoParaPublicacao(alertaTsInvalido));

  // ArtefatoDinamicoPico: apenas COMUNIDADE permitido
  const artTipo = criarIndiceValido();
  artTipo.resumos_picos[0].arquivos[0].tipo = TipoArtefatoDinamico_Enum.INDEFINIDO;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(artTipo));

  const artLegado = criarIndiceValido();
  artLegado.resumos_picos[0].arquivos[0].tipo = 1; // antigo PREVISAO
  assertThrows(() => validarIndiceDinamicoParaPublicacao(artLegado));

  for (const caminhoRuim of [
    "",
    "https://evil/a.pb",
    "v1\\a.pb",
    "/v1/a.pb",
    "v1/a.pb/",
    "v1/a.pb?x=1",
    "v1/a.pb#f",
    "v1/../a.pb",
    "v1/a.tmp",
  ]) {
    const artCam = criarIndiceValido();
    artCam.resumos_picos[0].arquivos[0].caminho_relativo = caminhoRuim;
    assertThrows(() => validarIndiceDinamicoParaPublicacao(artCam));
  }

  const artSha = criarIndiceValido();
  artSha.resumos_picos[0].arquivos[0].checksum_sha256 = "abc123sha";
  assertThrows(() => validarIndiceDinamicoParaPublicacao(artSha));

  const artDupTipo = criarIndiceValido();
  artDupTipo.resumos_picos[0].arquivos.push({
    tipo: TipoArtefatoDinamico_Enum.COMUNIDADE,
    caminho_relativo: "v1/picos/br_mg_cipo/comunidade2.binarypb",
    checksum_sha256: SHA_A,
  });
  assertThrows(() => validarIndiceDinamicoParaPublicacao(artDupTipo));
});

Deno.test("validador_contrato_dinamico: impõe invariante biunívoca de bootstrap e valida shards e consensos_picos com Fail-Fast", () => {
  // Bootstrap parcial (consenso_gerado_em vazio mas outro campo preenchido)
  const bootData = criarIndiceValido({ semConsenso: true });
  bootData.consenso_data_inicial_local = "2026-12-25";
  assertThrows(() => validarIndiceDinamicoParaPublicacao(bootData));

  const bootDegradado = criarIndiceValido({ semConsenso: true });
  bootDegradado.consenso_degradado = true;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(bootDegradado));

  const bootShards = criarIndiceValido({ semConsenso: true });
  bootShards.shards_consenso = [
    { shard_id: 0, caminho_relativo_versionado: `v2/consenso/shards/s00.binarypb?v=${SHA_A}` },
  ];
  assertThrows(() => validarIndiceDinamicoParaPublicacao(bootShards));

  const bootPicos = criarIndiceValido({ semConsenso: true });
  bootPicos.consensos_picos = [
    {
      croqui_uid: "CROQUI_1",
      shard_id: 0,
      chuva_passada_24h_mm: 0,
      chuva_passada_72h_mm: 0,
      dias: [],
    },
  ];
  assertThrows(() => validarIndiceDinamicoParaPublicacao(bootPicos));

  // Timestamps e datas de consenso inválidos
  const geradoRuim = criarIndiceValido();
  geradoRuim.consenso_gerado_em = "nao-iso";
  assertThrows(() => validarIndiceDinamicoParaPublicacao(geradoRuim));

  for (const dataRuim of ["", "25/12/2026", "2026-02-30", "2026-13-01"]) {
    const idx = criarIndiceValido();
    idx.consenso_data_inicial_local = dataRuim;
    assertThrows(() => validarIndiceDinamicoParaPublicacao(idx));
  }

  // Shards inválidos: duplicado, caminho fora do padrão, número != shard_id, mistura com_wn3/sem_wn3
  const shardDup = criarIndiceValido();
  shardDup.shards_consenso[1].shard_id = 0;
  shardDup.shards_consenso[1].caminho_relativo_versionado = `v2/consenso/shards/s00.binarypb?v=${SHA_B}`;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(shardDup));

  const shardCaminhoRuim = criarIndiceValido();
  shardCaminhoRuim.shards_consenso[0].caminho_relativo_versionado = "v2/consenso/shards/s00.binarypb";
  assertThrows(() => validarIndiceDinamicoParaPublicacao(shardCaminhoRuim));

  const shardNumeroDivergente = criarIndiceValido();
  shardNumeroDivergente.shards_consenso[0].caminho_relativo_versionado =
    `v2/consenso/shards/s05.binarypb?v=${SHA_A}`;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(shardNumeroDivergente));

  const shardVarianteMista = criarIndiceValido();
  shardVarianteMista.shards_consenso[1].caminho_relativo_versionado =
    `v2/consenso/sem_wn3/shards/s100.binarypb?v=${SHA_B}`;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(shardVarianteMista));

  // consensos_picos: croqui_uid inválido/duplicado, shard_id não declarado
  const uidInvalido = criarIndiceValido();
  uidInvalido.consensos_picos[0].croqui_uid = "uid/ruim";
  assertThrows(() => validarIndiceDinamicoParaPublicacao(uidInvalido));

  const uidDup = criarIndiceValido();
  uidDup.consensos_picos.push({ ...criarIndiceValido().consensos_picos[0] });
  assertThrows(() => validarIndiceDinamicoParaPublicacao(uidDup));

  const shardNaoDeclarado = criarIndiceValido();
  shardNaoDeclarado.consensos_picos[0].shard_id = 99;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(shardNaoDeclarado));

  // Rejeição de ±Infinity, chuvas < 0, probabilidades fora de [0, 1] e temp_min_c > temp_max_c
  const chuva24Neg = criarIndiceValido();
  chuva24Neg.consensos_picos[0].chuva_passada_24h_mm = -0.1;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(chuva24Neg));

  const chuva72Inf = criarIndiceValido();
  chuva72Inf.consensos_picos[0].chuva_passada_72h_mm = Number.POSITIVE_INFINITY;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(chuva72Inf));

  const probChuvaAlta = criarIndiceValido();
  probChuvaAlta.consensos_picos[0].dias[0].prob_chuva_2mm = 1.01;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(probChuvaAlta));

  const probRaioNeg = criarIndiceValido();
  probRaioNeg.consensos_picos[0].dias[1].prob_raio_25km_n2 = -0.05;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(probRaioNeg));

  const probRaioInf = criarIndiceValido();
  probRaioInf.consensos_picos[0].dias[1].prob_raio_25km_n2 = Number.POSITIVE_INFINITY;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(probRaioInf));

  const chuvaDiaNeg = criarIndiceValido();
  chuvaDiaNeg.consensos_picos[0].dias[0].chuva_mm = -0.2;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(chuvaDiaNeg));

  const tempInf = criarIndiceValido();
  tempInf.consensos_picos[0].dias[1].temp_max_c = Number.NEGATIVE_INFINITY;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(tempInf));

  const tempInvertida = criarIndiceValido();
  tempInvertida.consensos_picos[0].dias[1].temp_min_c = 30;
  tempInvertida.consensos_picos[0].dias[1].temp_max_c = 20;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(tempInvertida));
});
