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
  type ResumoConsensoPicoMapa,
  type ResumoDiaConsensoMapa,
  type SaudeFonteDinamica,
  StatusMedicaoChuvaDinamico_Enum,
  StatusSaudeFonteDinamica_Enum,
  TipoArtefatoDinamico_Enum,
} from "../../../aresta_api/proto/generated/ts/dinamico.ts";

const REGEX_PICO_ID = /^[A-Za-z0-9_-]{1,128}$/;
const REGEX_SHA256_HEX = /^[0-9a-f]{64}$/;
const REGEX_DATA_LOCAL = /^\d{4}-\d{2}-\d{2}$/;
const REGEX_SHARD_CONSENSO =
  /^v2\/consenso\/(sem_wn3\/)?shards\/s([0-9]{2,})\.binarypb\?v=([0-9a-f]{64})$/;

function ehTimestampIsoValido(texto: string): boolean {
  return texto.length > 0 && Number.isFinite(Date.parse(texto));
}

function ehDataCalendarioValida(dataIso: string): boolean {
  if (!REGEX_DATA_LOCAL.test(dataIso)) return false;
  const ms = Date.parse(`${dataIso}T00:00:00Z`);
  if (!Number.isFinite(ms)) return false;
  return new Date(ms).toISOString().slice(0, 10) === dataIso;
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

function validarCaminhoRelativoSeguro(caminho: string): void {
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

function validarChuvaOpcional(valor: number, contexto: string): void {
  if (Number.isNaN(valor)) return;
  if (!Number.isFinite(valor) || valor < 0) {
    throw new Error(`Valor de chuva inválido em ${contexto}: ${valor}.`);
  }
}

function validarProbabilidadeOpcional(valor: number, contexto: string): void {
  if (Number.isNaN(valor)) return;
  if (!Number.isFinite(valor) || valor < 0 || valor > 1) {
    throw new Error(`Probabilidade fora de [0, 1] em ${contexto}: ${valor}.`);
  }
}

function validarTemperaturaOpcional(valor: number, contexto: string): void {
  if (Number.isNaN(valor)) return;
  if (!Number.isFinite(valor)) {
    throw new Error(`Temperatura infinita em ${contexto}.`);
  }
}

function validarResumoDiaConsensoMapa(
  dia: ResumoDiaConsensoMapa,
  croquiUid: string,
  indiceDia: number,
): void {
  const ctx = `ResumoDiaConsensoMapa [croqui=${croquiUid}, dia=${indiceDia}]`;
  validarProbabilidadeOpcional(dia.prob_chuva_2mm, `${ctx}.prob_chuva_2mm`);
  validarChuvaOpcional(dia.chuva_mm, `${ctx}.chuva_mm`);
  validarProbabilidadeOpcional(dia.prob_raio_25km_n2, `${ctx}.prob_raio_25km_n2`);
  validarTemperaturaOpcional(dia.temp_min_c, `${ctx}.temp_min_c`);
  validarTemperaturaOpcional(dia.temp_max_c, `${ctx}.temp_max_c`);
  if (
    Number.isFinite(dia.temp_min_c) &&
    Number.isFinite(dia.temp_max_c) &&
    dia.temp_min_c > dia.temp_max_c
  ) {
    throw new Error(
      `temp_min_c (${dia.temp_min_c}) > temp_max_c (${dia.temp_max_c}) em ${ctx}.`,
    );
  }
}

function validarConsensoIndice(indice: IndiceDinamico): void {
  // Invariante biunívoca de bootstrap vazio: consenso_gerado_em === "" <=> todos os campos vazios
  if (indice.consenso_gerado_em.length === 0) {
    if (
      indice.consenso_data_inicial_local.length > 0 ||
      indice.consenso_degradado ||
      indice.shards_consenso.length > 0 ||
      indice.consensos_picos.length > 0
    ) {
      throw new Error(
        "Estado parcial de consenso inválido em IndiceDinamico: consenso_gerado_em vazio exige todos os campos de consenso vazios.",
      );
    }
    return;
  }

  if (!ehTimestampIsoValido(indice.consenso_gerado_em)) {
    throw new Error(
      `Timestamp consenso_gerado_em inválido em IndiceDinamico: "${indice.consenso_gerado_em}".`,
    );
  }
  if (!ehDataCalendarioValida(indice.consenso_data_inicial_local)) {
    throw new Error(
      `consenso_data_inicial_local inválida em IndiceDinamico: "${indice.consenso_data_inicial_local}".`,
    );
  }

  const shardsDeclarados = new Set<number>();
  let varianteEsperadaSemWn3: boolean | null = null;
  for (const shard of indice.shards_consenso) {
    if (shardsDeclarados.has(shard.shard_id)) {
      throw new Error(`shard_id duplicado em shards_consenso: ${shard.shard_id}.`);
    }
    const match = REGEX_SHARD_CONSENSO.exec(shard.caminho_relativo_versionado);
    if (!match) {
      throw new Error(
        `caminho_relativo_versionado inválido em shards_consenso [shard=${shard.shard_id}]: "${shard.caminho_relativo_versionado}".`,
      );
    }
    const ehSemWn3 = Boolean(match[1]);
    if (varianteEsperadaSemWn3 === null) {
      varianteEsperadaSemWn3 = ehSemWn3;
    } else if (varianteEsperadaSemWn3 !== ehSemWn3) {
      throw new Error(
        `Mistura de prefixos com_wn3 e sem_wn3 detectada em shards_consenso [shard=${shard.shard_id}].`,
      );
    }
    const numeroArquivo = Number(match[2]);
    if (numeroArquivo !== shard.shard_id) {
      throw new Error(
        `Número do arquivo diverge de shard_id em shards_consenso: arquivo=s${match[2]}, shard_id=${shard.shard_id}.`,
      );
    }
    shardsDeclarados.add(shard.shard_id);
  }

  const uidsVistos = new Set<string>();
  for (const pico of indice.consensos_picos) {
    validarResumoConsensoPico(pico, shardsDeclarados, uidsVistos);
  }
}

function validarResumoConsensoPico(
  pico: ResumoConsensoPicoMapa,
  shardsDeclarados: ReadonlySet<number>,
  uidsVistos: Set<string>,
): void {
  if (!REGEX_PICO_ID.test(pico.croqui_uid)) {
    throw new Error(`croqui_uid inválido em consensos_picos: "${pico.croqui_uid}".`);
  }
  if (uidsVistos.has(pico.croqui_uid)) {
    throw new Error(`croqui_uid duplicado em consensos_picos: "${pico.croqui_uid}".`);
  }
  if (!shardsDeclarados.has(pico.shard_id)) {
    throw new Error(
      `shard_id ${pico.shard_id} não declarado em shards_consenso para croqui_uid="${pico.croqui_uid}".`,
    );
  }
  uidsVistos.add(pico.croqui_uid);

  validarChuvaOpcional(
    pico.chuva_passada_24h_mm,
    `ResumoConsensoPicoMapa [croqui=${pico.croqui_uid}].chuva_passada_24h_mm`,
  );
  validarChuvaOpcional(
    pico.chuva_passada_72h_mm,
    `ResumoConsensoPicoMapa [croqui=${pico.croqui_uid}].chuva_passada_72h_mm`,
  );
  for (let i = 0; i < pico.dias.length; i++) {
    validarResumoDiaConsensoMapa(pico.dias[i], pico.croqui_uid, i);
  }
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
    for (const alerta of resumo.alertas_inmet) {
      validarAlertaInmet(alerta, resumo.pico_id);
    }

    const tiposVistos = new Set<number>();
    for (const artefato of resumo.arquivos) {
      if (artefato.tipo !== TipoArtefatoDinamico_Enum.COMUNIDADE) {
        throw new Error(
          `TipoArtefatoDinamico inválido em ArtefatoDinamicoPico [pico=${resumo.pico_id}]: esperado COMUNIDADE.`,
        );
      }
      validarCaminhoRelativoSeguro(artefato.caminho_relativo);
      if (!REGEX_SHA256_HEX.test(artefato.checksum_sha256)) {
        throw new Error(
          `checksum_sha256 inválido em ArtefatoDinamicoPico [pico=${resumo.pico_id}, checksum=${artefato.checksum_sha256}].`,
        );
      }
      if (tiposVistos.has(artefato.tipo)) {
        throw new Error(
          `Artefato duplicado em ResumoDinamicoPico [pico=${resumo.pico_id}, tipo=${artefato.tipo}].`,
        );
      }
      tiposVistos.add(artefato.tipo);
    }
  }

  validarConsensoIndice(indice);
}
