// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertThrows } from "@std/assert";
import {
  FonteDeslocamentoChuva_Enum,
  type IndiceDinamico,
  NivelAlertaInmet_Enum,
  type PrevisaoPicoDetalhada,
  StatusMedicaoChuvaDinamico_Enum,
  StatusSaudeFonteDinamica_Enum,
  TipoArtefatoDinamico_Enum,
} from "../../../aresta_api/proto/generated/ts/dinamico.ts";
import {
  validarIndiceDinamicoParaPublicacao,
  validarPrevisaoPicoParaPublicacao,
} from "./validador_contrato_dinamico.ts";

function criarIndiceValido(): IndiceDinamico {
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
        alerta_inmet_maximo: NivelAlertaInmet_Enum.NENHUM,
        dias_previsao: [
          {
            data_local: "2026-12-25",
            modelos_com_chuva: 1,
            total_modelos: 3,
            chuva_min_mm: 0,
            chuva_mediana_mm: 0.4,
            chuva_max_mm: 2.1,
            temp_min_c: 15,
            temp_max_c: 28,
          },
          {
            data_local: "2026-12-26",
            modelos_com_chuva: 0,
            total_modelos: 0,
            chuva_min_mm: Number.NaN,
            chuva_mediana_mm: Number.NaN,
            chuva_max_mm: Number.NaN,
            temp_min_c: Number.NaN,
            temp_max_c: Number.NaN,
          },
        ],
        arquivos: [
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
        ],
      },
    ],
  };
}

function criarPrevisaoValida(): PrevisaoPicoDetalhada {
  return {
    pico_id: "br_mg_cipo",
    gerado_em: "2026-12-25T14:00:00Z",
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
    series: [
      {
        fonte_id: "open_meteo_ecmwf_aifs",
        nome_fonte: "ECMWF AIFS 0.25°",
        coletado_em: "2026-12-25T10:13:01Z",
        rodada_modelo_utc: "",
        inicio_utc: "2026-12-25T10:00:00Z",
        passo_horas: 1,
        horizonte_horas: 2,
        resolucao_nativa_horas: 6,
        temp_c: [-5, Number.NaN],
        ponto_orvalho_c: [-8, 12],
        umidade_pct: [0, 100],
        chuva_mm: [0, Number.NaN],
        prob_chuva_pct: [0, 100],
        vento_kmh: [0, 15],
        rajada_kmh: [0, 30],
        vento_dir_graus: [0, 360],
        radiacao_solar_wm2: [0, 950],
        codigo_wmo: [-1, 0, 99],
        indice_uv: [0, 11],
        indice_uv_ceu_limpo: [0, 12],
        neblina_pct: [0, 100],
      },
    ],
  };
}

Deno.test("validador_contrato_dinamico: aceita IndiceDinamico e PrevisaoPicoDetalhada íntegros (incluindo NaN e -1)", () => {
  validarIndiceDinamicoParaPublicacao(criarIndiceValido());
  validarPrevisaoPicoParaPublicacao(criarPrevisaoValida());
});

Deno.test("validador_contrato_dinamico: rejeita Fail-Fast violações em IndiceDinamico", () => {
  // gerado_em inválido
  const semGerado = criarIndiceValido();
  semGerado.gerado_em = "invalido";
  assertThrows(() => validarIndiceDinamicoParaPublicacao(semGerado));

  // bolha de chuva inválida (coordenada, intensidade negativa, fonte indefinida, anel curto, rastro <= 0)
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

  // bolha de incêndio inválida
  const fogoFrp = criarIndiceValido();
  fogoFrp.bolhas_incendio[0].potencia_frp_mw = 0;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(fogoFrp));

  const fogoFocos = criarIndiceValido();
  fogoFocos.bolhas_incendio[0].total_focos = 0;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(fogoFocos));

  // chuva 24h inválida (pico_id vazio, status indefinido, mm negativo, distancia negativa, leitura inválida)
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

  // picos_sob_radar e saude_fontes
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

  // resumos_picos: pico_id inválido/duplicado, atualizado_em, alerta INDEFINIDO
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

  // ResumoDiaPrevisao: data_local, contagem, chuva negativa/infinita, temp infinita
  const diaData = criarIndiceValido();
  diaData.resumos_picos[0].dias_previsao[0].data_local = "25/12/2026";
  assertThrows(() => validarIndiceDinamicoParaPublicacao(diaData));

  const diaContagem = criarIndiceValido();
  diaContagem.resumos_picos[0].dias_previsao[0].modelos_com_chuva = 5;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(diaContagem));

  const diaChuvaNeg = criarIndiceValido();
  diaChuvaNeg.resumos_picos[0].dias_previsao[0].chuva_min_mm = -0.12;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(diaChuvaNeg));

  const diaChuvaInf = criarIndiceValido();
  diaChuvaInf.resumos_picos[0].dias_previsao[0].chuva_max_mm = Number.POSITIVE_INFINITY;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(diaChuvaInf));

  const diaTempInf = criarIndiceValido();
  diaTempInf.resumos_picos[0].dias_previsao[0].temp_max_c = Number.NEGATIVE_INFINITY;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(diaTempInf));

  // ArtefatoDinamicoPico: tipo INDEFINIDO, caminho inseguro, checksum inválido, tipo/nome duplicado
  const artTipo = criarIndiceValido();
  artTipo.resumos_picos[0].arquivos[0].tipo = TipoArtefatoDinamico_Enum.INDEFINIDO;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(artTipo));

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
  artDupTipo.resumos_picos[0].arquivos[1].tipo = TipoArtefatoDinamico_Enum.PREVISAO;
  assertThrows(() => validarIndiceDinamicoParaPublicacao(artDupTipo));

  const artDupNome = criarIndiceValido();
  artDupNome.resumos_picos[0].arquivos[1].caminho_relativo =
    "v2/picos/br_mg_cipo/previsao.binarypb";
  assertThrows(() => validarIndiceDinamicoParaPublicacao(artDupNome));
});

Deno.test("validador_contrato_dinamico: rejeita Fail-Fast violações em PrevisaoPicoDetalhada", () => {
  const picoRuim = criarPrevisaoValida();
  picoRuim.pico_id = "cipo/invalido";
  assertThrows(() => validarPrevisaoPicoParaPublicacao(picoRuim));

  const geradoRuim = criarPrevisaoValida();
  geradoRuim.gerado_em = "";
  assertThrows(() => validarPrevisaoPicoParaPublicacao(geradoRuim));

  const alertaEvento = criarPrevisaoValida();
  alertaEvento.alertas_inmet[0].evento = "";
  assertThrows(() => validarPrevisaoPicoParaPublicacao(alertaEvento));

  const alertaTs = criarPrevisaoValida();
  alertaTs.alertas_inmet[0].inicio_utc = "invalido";
  assertThrows(() => validarPrevisaoPicoParaPublicacao(alertaTs));

  const serieMeta = criarPrevisaoValida();
  serieMeta.series[0].passo_horas = 0;
  assertThrows(() => validarPrevisaoPicoParaPublicacao(serieMeta));

  const serieWmo = criarPrevisaoValida();
  serieWmo.series[0].codigo_wmo = [100];
  assertThrows(() => validarPrevisaoPicoParaPublicacao(serieWmo));

  const serieInf = criarPrevisaoValida();
  serieInf.series[0].temp_c = [Number.POSITIVE_INFINITY];
  assertThrows(() => validarPrevisaoPicoParaPublicacao(serieInf));

  const serieChuvaNeg = criarPrevisaoValida();
  serieChuvaNeg.series[0].chuva_mm = [-0.02];
  assertThrows(() => validarPrevisaoPicoParaPublicacao(serieChuvaNeg));

  const serieUmidAlta = criarPrevisaoValida();
  serieUmidAlta.series[0].umidade_pct = [101];
  assertThrows(() => validarPrevisaoPicoParaPublicacao(serieUmidAlta));

  const serieDirAlta = criarPrevisaoValida();
  serieDirAlta.series[0].vento_dir_graus = [361];
  assertThrows(() => validarPrevisaoPicoParaPublicacao(serieDirAlta));

  const serieDirNeg = criarPrevisaoValida();
  serieDirNeg.series[0].vento_dir_graus = [-1];
  assertThrows(() => validarPrevisaoPicoParaPublicacao(serieDirNeg));
});
