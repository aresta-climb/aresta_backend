// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Guarda pré-publicação Fail-Fast espelhada do decodificador móvel (`DecodificadorIndiceDinamico`),
 * garantindo que nenhum artefato com invariante de contrato violada chegue ao Cloudflare R2 público.
 */

import {
  type AlertaOficialInmet,
  type BolhaChuvaDinamica,
  type BolhaIncendioDinamica,
  type Chuva24hPicoDinamico,
  FonteDeslocamentoChuva_Enum,
  type IndiceDinamico,
  NivelAlertaInmet_Enum,
  type PrevisaoPicoDetalhada,
  type ResumoDiaPrevisao,
  type SaudeFonteDinamica,
  type SeriePrevisaoFonte,
  StatusMedicaoChuvaDinamico_Enum,
  StatusSaudeFonteDinamica_Enum,
  TipoArtefatoDinamico_Enum,
} from "../../../aresta_api/proto/generated/ts/dinamico.ts";

const REGEX_PICO_ID = /^[A-Za-z0-9_-]{1,128}$/;
const REGEX_SHA256_HEX = /^[0-9a-f]{64}$/;
const REGEX_DATA_LOCAL = /^\d{4}-\d{2}-\d{2}$/;

function ehTimestampIsoValido(texto: string): boolean {
  return texto.length > 0 && Number.isFinite(Date.parse(texto));
}

function validarCoordenadaWgs84(lat: number, lon: number, contexto: string): void {
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180
  ) {
    throw new Error(`Coordenadas fora dos limites WGS84 em ${contexto}.`);
  }
}

function validarAnelGeo(paresLonLat: ReadonlyArray<number>, contexto: string): void {
  if (paresLonLat.length < 6 || paresLonLat.length % 2 !== 0) {
    throw new Error(
      `Anel geográfico inválido em ${contexto}: esperado número par >= 6 coordenadas.`,
    );
  }
  for (let i = 0; i < paresLonLat.length; i += 2) {
    validarCoordenadaWgs84(paresLonLat[i + 1], paresLonLat[i], contexto);
  }
}

function validarCaminhoRelativoSeguro(caminho: string): string {
  if (
    caminho.length === 0 ||
    caminho.includes("://") ||
    caminho.includes("\\") ||
    caminho.startsWith("/") ||
    caminho.endsWith("/") ||
    caminho.includes("?") ||
    caminho.includes("#")
  ) {
    throw new Error(`caminho_relativo inseguro em ArtefatoDinamicoPico: "${caminho}".`);
  }
  const segmentos = caminho.split("/");
  for (const seg of segmentos) {
    if (seg.length === 0 || seg === "." || seg === "..") {
      throw new Error(`Segmento inválido em caminho_relativo: "${caminho}".`);
    }
  }
  const nomeArquivo = segmentos[segmentos.length - 1];
  if (nomeArquivo.toLowerCase().endsWith(".tmp")) {
    throw new Error(`Nome de arquivo reservado (.tmp) em caminho_relativo: "${caminho}".`);
  }
  return nomeArquivo;
}

function validarBolhaChuva(bolha: BolhaChuvaDinamica): void {
  validarCoordenadaWgs84(bolha.lat, bolha.lon, "BolhaChuvaDinamica");
  if (
    bolha.id.length === 0 ||
    !Number.isFinite(bolha.intensidade_mm_h) ||
    bolha.intensidade_mm_h < 0 ||
    !Number.isFinite(bolha.deslocamento_rumo_graus) ||
    !Number.isFinite(bolha.deslocamento_kmh) ||
    bolha.deslocamento_kmh < 0
  ) {
    throw new Error(`Atributos inválidos em BolhaChuvaDinamica [id=${bolha.id}].`);
  }
  if (
    bolha.fonte_deslocamento !== FonteDeslocamentoChuva_Enum.RADAR &&
    bolha.fonte_deslocamento !== FonteDeslocamentoChuva_Enum.INDISPONIVEL
  ) {
    throw new Error(
      `fonte_deslocamento indefinida em BolhaChuvaDinamica [id=${bolha.id}].`,
    );
  }
  validarAnelGeo(bolha.contorno_externo_lon_lat_graus, "bolhas_chuva.contorno_externo");
  for (const anel of bolha.nucleos_intensos) {
    validarAnelGeo(anel.lon_lat_graus, "bolhas_chuva.nucleos_intensos");
  }
  for (const rastro of bolha.rastros_passados) {
    if (rastro.horas_atras <= 0) {
      throw new Error(`horas_atras inválido em RastroPassadoDinamico [id=${bolha.id}].`);
    }
    validarAnelGeo(rastro.contorno_lon_lat_graus, "bolhas_chuva.rastros_passados");
  }
}

function validarBolhaIncendio(incendio: BolhaIncendioDinamica): void {
  validarCoordenadaWgs84(incendio.lat, incendio.lon, "BolhaIncendioDinamica");
  if (
    incendio.id.length === 0 ||
    !Number.isFinite(incendio.potencia_frp_mw) ||
    incendio.potencia_frp_mw <= 0 ||
    incendio.total_focos < 1
  ) {
    throw new Error(
      `Atributos inválidos em BolhaIncendioDinamica [id=${incendio.id}].`,
    );
  }
  validarAnelGeo(
    incendio.contorno_externo_lon_lat_graus,
    "bolhas_incendio.contorno_externo",
  );
  for (const anel of incendio.nucleos_intensos) {
    validarAnelGeo(anel.lon_lat_graus, "bolhas_incendio.nucleos_intensos");
  }
}

function validarChuva24h(registro: Chuva24hPicoDinamico): void {
  if (registro.pico_id.length === 0) {
    throw new Error("pico_id vazio em Chuva24hPicoDinamico.");
  }
  if (
    registro.status !== StatusMedicaoChuvaDinamico_Enum.MEDIDO &&
    registro.status !== StatusMedicaoChuvaDinamico_Enum.SEM_MEDICAO &&
    registro.status !== StatusMedicaoChuvaDinamico_Enum.SEM_PLUVIOMETRO
  ) {
    throw new Error(
      `Status indefinido em Chuva24hPicoDinamico [pico=${registro.pico_id}].`,
    );
  }
  if (
    registro.status === StatusMedicaoChuvaDinamico_Enum.MEDIDO &&
    (!Number.isFinite(registro.mm) || registro.mm < 0)
  ) {
    throw new Error(
      `Chuva medida inválida em Chuva24hPicoDinamico [pico=${registro.pico_id}, mm=${registro.mm}].`,
    );
  }
  if (
    !Number.isNaN(registro.distancia_km) &&
    (!Number.isFinite(registro.distancia_km) || registro.distancia_km < 0)
  ) {
    throw new Error(
      `distancia_km inválida em Chuva24hPicoDinamico [pico=${registro.pico_id}, distancia_km=${registro.distancia_km}].`,
    );
  }
  if (registro.leitura_em.length > 0 && !ehTimestampIsoValido(registro.leitura_em)) {
    throw new Error(
      `Timestamp leitura_em inválido em Chuva24hPicoDinamico [pico=${registro.pico_id}].`,
    );
  }
}

function validarSaudeFonte(fonte: SaudeFonteDinamica): void {
  if (fonte.fonte_id.length === 0) {
    throw new Error("fonte_id vazio em SaudeFonteDinamica.");
  }
  if (
    fonte.status !== StatusSaudeFonteDinamica_Enum.OK &&
    fonte.status !== StatusSaudeFonteDinamica_Enum.PARCIAL &&
    fonte.status !== StatusSaudeFonteDinamica_Enum.DEGRADADA &&
    fonte.status !== StatusSaudeFonteDinamica_Enum.INDISPONIVEL
  ) {
    throw new Error(`Status de saúde indefinido em SaudeFonteDinamica [fonte=${fonte.fonte_id}].`);
  }
  if (!ehTimestampIsoValido(fonte.verificado_em)) {
    throw new Error(
      `Timestamp verificado_em inválido em SaudeFonteDinamica [fonte=${fonte.fonte_id}].`,
    );
  }
}

function validarResumoDiaPrevisao(dia: ResumoDiaPrevisao, picoId: string): void {
  if (!REGEX_DATA_LOCAL.test(dia.data_local) || !ehTimestampIsoValido(dia.data_local)) {
    throw new Error(
      `data_local inválida em ResumoDiaPrevisao [pico=${picoId}, data=${dia.data_local}].`,
    );
  }
  if (
    dia.total_modelos < 0 ||
    dia.modelos_com_chuva < 0 ||
    dia.modelos_com_chuva > dia.total_modelos
  ) {
    throw new Error(
      `Contagem de modelos inválida em ResumoDiaPrevisao [pico=${picoId}, data=${dia.data_local}].`,
    );
  }
  const camposChuva: ReadonlyArray<[string, number]> = [
    ["chuva_min_mm", dia.chuva_min_mm],
    ["chuva_mediana_mm", dia.chuva_mediana_mm],
    ["chuva_max_mm", dia.chuva_max_mm],
  ];
  for (const [campo, valor] of camposChuva) {
    if (!Number.isNaN(valor) && (!Number.isFinite(valor) || valor < 0)) {
      throw new Error(
        `Valor de chuva inválido em ResumoDiaPrevisao [pico=${picoId}, data=${dia.data_local}, campo=${campo}, valor=${valor}].`,
      );
    }
  }
  const camposTemp: ReadonlyArray<[string, number]> = [
    ["temp_min_c", dia.temp_min_c],
    ["temp_max_c", dia.temp_max_c],
  ];
  for (const [campo, valor] of camposTemp) {
    if (!Number.isNaN(valor) && !Number.isFinite(valor)) {
      throw new Error(
        `Valor de temperatura infinito em ResumoDiaPrevisao [pico=${picoId}, data=${dia.data_local}, campo=${campo}].`,
      );
    }
  }
}

function validarAlertaInmet(alerta: AlertaOficialInmet, picoId: string): void {
  if (
    alerta.id_aviso.length === 0 ||
    alerta.evento.length === 0 ||
    alerta.nivel === NivelAlertaInmet_Enum.INDEFINIDO
  ) {
    throw new Error(
      `Campos obrigatórios ou nível inválidos em AlertaOficialInmet [pico=${picoId}].`,
    );
  }
  for (const ts of [alerta.inicio_utc, alerta.fim_utc]) {
    if (ts.length > 0 && !ehTimestampIsoValido(ts)) {
      throw new Error(
        `Timestamp inválido em AlertaOficialInmet [pico=${picoId}, id_aviso=${alerta.id_aviso}].`,
      );
    }
  }
}

function validarFaixaVetorFloat(
  vetor: ReadonlyArray<number>,
  campo: string,
  min: number | null,
  max: number | null,
  picoId: string,
  fonteId: string,
): void {
  for (const valor of vetor) {
    if (Number.isNaN(valor)) continue;
    if (!Number.isFinite(valor)) {
      throw new Error(
        `Valor infinito em SeriePrevisaoFonte [pico=${picoId}, fonte=${fonteId}, campo=${campo}].`,
      );
    }
    if ((min !== null && valor < min) || (max !== null && valor > max)) {
      throw new Error(
        `Valor fora da faixa física em SeriePrevisaoFonte [pico=${picoId}, fonte=${fonteId}, campo=${campo}, valor=${valor}].`,
      );
    }
  }
}

function validarSeriePrevisao(serie: SeriePrevisaoFonte, picoId: string): void {
  if (
    serie.fonte_id.length === 0 ||
    serie.passo_horas <= 0 ||
    serie.horizonte_horas < 0 ||
    serie.resolucao_nativa_horas <= 0 ||
    !ehTimestampIsoValido(serie.coletado_em) ||
    !ehTimestampIsoValido(serie.inicio_utc)
  ) {
    throw new Error(
      `Metadados inválidos em SeriePrevisaoFonte [pico=${picoId}, fonte=${serie.fonte_id}].`,
    );
  }
  for (const codigo of serie.codigo_wmo) {
    if (codigo !== -1 && (codigo < 0 || codigo > 99)) {
      throw new Error(
        `codigo_wmo fora do intervalo válido em SeriePrevisaoFonte [pico=${picoId}, fonte=${serie.fonte_id}, valor=${codigo}].`,
      );
    }
  }
  validarFaixaVetorFloat(serie.temp_c, "temp_c", null, null, picoId, serie.fonte_id);
  validarFaixaVetorFloat(serie.ponto_orvalho_c, "ponto_orvalho_c", null, null, picoId, serie.fonte_id);
  validarFaixaVetorFloat(serie.umidade_pct, "umidade_pct", 0, 100, picoId, serie.fonte_id);
  validarFaixaVetorFloat(serie.chuva_mm, "chuva_mm", 0, null, picoId, serie.fonte_id);
  validarFaixaVetorFloat(serie.prob_chuva_pct, "prob_chuva_pct", 0, 100, picoId, serie.fonte_id);
  validarFaixaVetorFloat(serie.vento_kmh, "vento_kmh", 0, null, picoId, serie.fonte_id);
  validarFaixaVetorFloat(serie.rajada_kmh, "rajada_kmh", 0, null, picoId, serie.fonte_id);
  validarFaixaVetorFloat(serie.vento_dir_graus, "vento_dir_graus", 0, 360, picoId, serie.fonte_id);
  validarFaixaVetorFloat(serie.radiacao_solar_wm2, "radiacao_solar_wm2", 0, null, picoId, serie.fonte_id);
  validarFaixaVetorFloat(serie.indice_uv, "indice_uv", 0, null, picoId, serie.fonte_id);
  validarFaixaVetorFloat(serie.indice_uv_ceu_limpo, "indice_uv_ceu_limpo", 0, null, picoId, serie.fonte_id);
  validarFaixaVetorFloat(serie.neblina_pct, "neblina_pct", 0, 100, picoId, serie.fonte_id);
}

/** Valida integralmente `IndiceDinamico` sob Fail-Fast antes da publicação no R2 público. */
export function validarIndiceDinamicoParaPublicacao(indice: IndiceDinamico): void {
  if (!ehTimestampIsoValido(indice.gerado_em)) {
    throw new Error("Timestamp gerado_em inválido em IndiceDinamico.");
  }
  for (const bolha of indice.bolhas_chuva) validarBolhaChuva(bolha);
  for (const incendio of indice.bolhas_incendio) validarBolhaIncendio(incendio);
  for (const registro of indice.chuva_24h_por_pico) validarChuva24h(registro);
  for (const picoId of indice.picos_sob_radar) {
    if (picoId.length === 0) {
      throw new Error("Identificador vazio em picos_sob_radar de IndiceDinamico.");
    }
  }
  for (const fonte of indice.saude_fontes) validarSaudeFonte(fonte);

  const picosVistos = new Set<string>();
  for (const resumo of indice.resumos_picos) {
    if (!REGEX_PICO_ID.test(resumo.pico_id)) {
      throw new Error(`pico_id inseguro em resumos_picos: "${resumo.pico_id}".`);
    }
    if (picosVistos.has(resumo.pico_id)) {
      throw new Error(`pico_id duplicado em resumos_picos: "${resumo.pico_id}".`);
    }
    picosVistos.add(resumo.pico_id);

    if (resumo.atualizado_em.length > 0 && !ehTimestampIsoValido(resumo.atualizado_em)) {
      throw new Error(
        `Timestamp atualizado_em inválido em ResumoDinamicoPico [pico=${resumo.pico_id}].`,
      );
    }
    if (resumo.alerta_inmet_maximo === NivelAlertaInmet_Enum.INDEFINIDO) {
      throw new Error(
        `alerta_inmet_maximo INDEFINIDO em ResumoDinamicoPico [pico=${resumo.pico_id}].`,
      );
    }
    for (const dia of resumo.dias_previsao) {
      validarResumoDiaPrevisao(dia, resumo.pico_id);
    }

    const tiposVistos = new Set<number>();
    const nomesVistos = new Set<string>();
    for (const artefato of resumo.arquivos) {
      if (
        artefato.tipo !== TipoArtefatoDinamico_Enum.PREVISAO &&
        artefato.tipo !== TipoArtefatoDinamico_Enum.COMUNIDADE
      ) {
        throw new Error(
          `TipoArtefatoDinamico inválido em ArtefatoDinamicoPico [pico=${resumo.pico_id}].`,
        );
      }
      const nomeArquivo = validarCaminhoRelativoSeguro(artefato.caminho_relativo);
      if (!REGEX_SHA256_HEX.test(artefato.checksum_sha256)) {
        throw new Error(
          `checksum_sha256 inválido em ArtefatoDinamicoPico [pico=${resumo.pico_id}, checksum=${artefato.checksum_sha256}].`,
        );
      }
      if (nomesVistos.has(nomeArquivo) || tiposVistos.has(artefato.tipo)) {
        throw new Error(
          `Artefato duplicado em ResumoDinamicoPico [pico=${resumo.pico_id}, arquivo=${nomeArquivo}].`,
        );
      }
      nomesVistos.add(nomeArquivo);
      tiposVistos.add(artefato.tipo);
    }
  }
}

/** Valida integralmente `PrevisaoPicoDetalhada` sob Fail-Fast antes da publicação no R2 público. */
export function validarPrevisaoPicoParaPublicacao(
  previsao: PrevisaoPicoDetalhada,
): void {
  if (!REGEX_PICO_ID.test(previsao.pico_id)) {
    throw new Error(`pico_id inseguro em PrevisaoPicoDetalhada: "${previsao.pico_id}".`);
  }
  if (!ehTimestampIsoValido(previsao.gerado_em)) {
    throw new Error(
      `Timestamp gerado_em inválido em PrevisaoPicoDetalhada [pico=${previsao.pico_id}].`,
    );
  }
  for (const alerta of previsao.alertas_inmet) {
    validarAlertaInmet(alerta, previsao.pico_id);
  }
  for (const serie of previsao.series) {
    validarSeriePrevisao(serie, previsao.pico_id);
  }
}
