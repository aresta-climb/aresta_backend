// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Serializador YAML 1.2 determinístico e sem dependências externas para espelhos
 * legíveis de depuração no bucket público Cloudflare R2 (`v1/indice.yaml` e
 * `v1/picos/{pico_id}/previsao.yaml`), seguindo o mesmo padrão de `aresta_db`.
 *
 * Regras de legibilidade e honestidade:
 * - Enumerações Protobuf são traduzidas para nomes simbólicos (`RADAR`, `MEDIDO`, `OK`, `PERIGO`).
 * - Ausências (`NaN`, `Infinity`, `-1` em `codigo_wmo` e strings opcionais vazias) viram `null`.
 * - Vetores de escalares (como séries horárias de 120 h e anéis geográficos) usam estilo compacto
 *   em uma linha (`[v0, v1, ...]`) para manter os arquivos enxutos e fáceis de abrir no navegador.
 */

import {
  CategoriaAlertaComunidade_Enum,
  type ComunidadePico,
  FonteDeslocamentoChuva_Enum,
  type IndiceDinamico,
  NivelAlertaInmet_Enum,
  type PrevisaoPicoDetalhada,
  type SeriePrevisaoFonte,
  StatusMedicaoChuvaDinamico_Enum,
  StatusSaudeFonteDinamica_Enum,
  TipoArtefatoDinamico_Enum,
  TipoAscensaoComunidade_Enum,
} from "../../../aresta_api/proto/generated/ts/dinamico.ts";

const PALAVRAS_RESERVADAS_YAML = new Set([
  "null",
  "~",
  "true",
  "false",
  "yes",
  "no",
  "on",
  "off",
  ".nan",
  ".inf",
  "-.inf",
  "+.inf",
]);

const REGEX_NUMERO_YAML = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
const REGEX_CARACTER_ESPECIAL_YAML = /[:#\[\]{},&*!|>'"%@`\n\r\t?]/;

function ehEscalarYaml(valor: unknown): boolean {
  return (
    valor === null ||
    valor === undefined ||
    typeof valor === "string" ||
    typeof valor === "number" ||
    typeof valor === "boolean"
  );
}

function formatarStringYaml(texto: string): string {
  if (
    texto.length === 0 ||
    texto.trim() !== texto ||
    PALAVRAS_RESERVADAS_YAML.has(texto.toLowerCase()) ||
    REGEX_NUMERO_YAML.test(texto) ||
    texto.startsWith("-") ||
    REGEX_CARACTER_ESPECIAL_YAML.test(texto)
  ) {
    return JSON.stringify(texto);
  }
  return texto;
}

function formatarEscalarYaml(valor: unknown): string {
  if (valor === null || valor === undefined) return "null";
  if (typeof valor === "boolean") return valor ? "true" : "false";
  if (typeof valor === "number") {
    return Number.isFinite(valor) ? String(valor) : "null";
  }
  return formatarStringYaml(String(valor));
}

function renderizarValorYaml(valor: unknown, nivel: number): string {
  if (ehEscalarYaml(valor)) {
    return formatarEscalarYaml(valor);
  }

  const indent = "  ".repeat(nivel);
  if (Array.isArray(valor)) {
    if (valor.length === 0) return "[]";
    if (valor.every(ehEscalarYaml)) {
      return `[${valor.map(formatarEscalarYaml).join(", ")}]`;
    }
    return valor
      .map((item) => {
        if (Array.isArray(item) && item.every(ehEscalarYaml)) {
          return `${indent}- [${item.map(formatarEscalarYaml).join(", ")}]`;
        }
        const bloco = renderizarValorYaml(item, nivel + 1);
        const linhas = bloco.split("\n");
        const primeira = linhas[0].replace(/^  +/, "");
        const resto = linhas.slice(1).join("\n");
        return resto.length > 0
          ? `${indent}- ${primeira}\n${resto}`
          : `${indent}- ${primeira}`;
      })
      .join("\n");
  }

  const entradas = Object.entries(valor as Record<string, unknown>);
  if (entradas.length === 0) return "{}";
  return entradas
    .map(([chave, item]) => {
      if (
        ehEscalarYaml(item) ||
        (Array.isArray(item) && (item.length === 0 || item.every(ehEscalarYaml))) ||
        (!Array.isArray(item) &&
          typeof item === "object" &&
          item !== null &&
          Object.keys(item).length === 0)
      ) {
        return `${indent}${chave}: ${renderizarValorYaml(item, nivel + 1)}`;
      }
      return `${indent}${chave}:\n${renderizarValorYaml(item, nivel + 1)}`;
    })
    .join("\n");
}

/** Serializa um valor estruturado em YAML 1.2 legível terminado por quebra de linha. */
export function serializarYaml(valor: unknown): string {
  return `${renderizarValorYaml(valor, 0)}\n`;
}

function numeroOuNulo(valor: number): number | null {
  return Number.isFinite(valor) ? valor : null;
}

function textoOuNulo(valor: string): string | null {
  return valor.length > 0 ? valor : null;
}

function nomeFonteDeslocamento(codigo: number): string {
  return codigo === FonteDeslocamentoChuva_Enum.RADAR ? "RADAR" : "INDISPONIVEL";
}

function nomeStatusChuva(codigo: number): string {
  if (codigo === StatusMedicaoChuvaDinamico_Enum.MEDIDO) return "MEDIDO";
  if (codigo === StatusMedicaoChuvaDinamico_Enum.SEM_MEDICAO) return "SEM_MEDICAO";
  return "SEM_PLUVIOMETRO";
}

function nomeStatusSaude(codigo: number): string {
  if (codigo === StatusSaudeFonteDinamica_Enum.OK) return "OK";
  if (codigo === StatusSaudeFonteDinamica_Enum.PARCIAL) return "PARCIAL";
  if (codigo === StatusSaudeFonteDinamica_Enum.DEGRADADA) return "DEGRADADA";
  return "INDISPONIVEL";
}

function nomeNivelAlertaInmet(codigo: number): string {
  if (codigo === NivelAlertaInmet_Enum.GRANDE_PERIGO) return "GRANDE_PERIGO";
  if (codigo === NivelAlertaInmet_Enum.PERIGO) return "PERIGO";
  if (codigo === NivelAlertaInmet_Enum.PERIGO_POTENCIAL) {
    return "PERIGO_POTENCIAL";
  }
  return "NENHUM";
}

function nomeTipoArtefatoDinamico(codigo: number): string {
  if (codigo === TipoArtefatoDinamico_Enum.PREVISAO) return "PREVISAO";
  if (codigo === TipoArtefatoDinamico_Enum.COMUNIDADE) return "COMUNIDADE";
  return "INDEFINIDO";
}

function nomeTipoAscensaoComunidade(codigo: number): string | null {
  if (codigo === TipoAscensaoComunidade_Enum.A_VISTA) return "A_VISTA";
  if (codigo === TipoAscensaoComunidade_Enum.FLASH) return "FLASH";
  if (codigo === TipoAscensaoComunidade_Enum.TRABALHADO) return "TRABALHADO";
  if (codigo === TipoAscensaoComunidade_Enum.TENTATIVA) return "TENTATIVA";
  return null;
}

function nomeCategoriaAlertaComunidade(codigo: number): string {
  if (codigo === CategoriaAlertaComunidade_Enum.FAUNA) return "FAUNA";
  if (codigo === CategoriaAlertaComunidade_Enum.ROCHA_AGARRA_INSTAVEL) {
    return "ROCHA_AGARRA_INSTAVEL";
  }
  if (codigo === CategoriaAlertaComunidade_Enum.PROTECAO_PRECARIA) {
    return "PROTECAO_PRECARIA";
  }
  if (codigo === CategoriaAlertaComunidade_Enum.EXPOSICAO_E4_MAIS) {
    return "EXPOSICAO_E4_MAIS";
  }
  return "INDEFINIDO";
}

/** Converte `IndiceDinamico` em bytes UTF-8 YAML legíveis para depuração em `v1/indice.yaml`. */
export function serializarIndiceDinamicoParaYaml(
  indice: IndiceDinamico,
): Uint8Array {
  const objeto = {
    gerado_em: indice.gerado_em,
    bolhas_chuva: indice.bolhas_chuva.map((b) => ({
      id: b.id,
      lat: b.lat,
      lon: b.lon,
      intensidade_mm_h: b.intensidade_mm_h,
      deslocamento_rumo_graus: b.deslocamento_rumo_graus,
      deslocamento_kmh: b.deslocamento_kmh,
      fonte_deslocamento: nomeFonteDeslocamento(b.fonte_deslocamento),
      contorno_externo_lon_lat_graus: b.contorno_externo_lon_lat_graus,
      nucleos_intensos: b.nucleos_intensos.map((n) => n.lon_lat_graus),
      rastros_passados: b.rastros_passados.map((r) => ({
        horas_atras: r.horas_atras,
        contorno_lon_lat_graus: r.contorno_lon_lat_graus,
      })),
    })),
    bolhas_incendio: indice.bolhas_incendio.map((f) => ({
      id: f.id,
      lat: f.lat,
      lon: f.lon,
      potencia_frp_mw: f.potencia_frp_mw,
      total_focos: f.total_focos,
      fonte_satelite: f.fonte_satelite,
      contorno_externo_lon_lat_graus: f.contorno_externo_lon_lat_graus,
      nucleos_intensos: f.nucleos_intensos.map((n) => n.lon_lat_graus),
    })),
    chuva_24h_por_pico: indice.chuva_24h_por_pico.map((c) => ({
      pico_id: c.pico_id,
      status: nomeStatusChuva(c.status),
      mm: numeroOuNulo(c.mm),
      estacao_nome: textoOuNulo(c.estacao_nome),
      distancia_km: numeroOuNulo(c.distancia_km),
      leitura_em: textoOuNulo(c.leitura_em),
    })),
    picos_sob_radar: indice.picos_sob_radar,
    saude_fontes: indice.saude_fontes.map((s) => ({
      fonte_id: s.fonte_id,
      status: nomeStatusSaude(s.status),
      verificado_em: s.verificado_em,
      ultima_coleta_valida_em: textoOuNulo(s.ultima_coleta_valida_em),
      detalhe: textoOuNulo(s.detalhe),
    })),
    resumos_picos: indice.resumos_picos.map((r) => ({
      pico_id: r.pico_id,
      atualizado_em: textoOuNulo(r.atualizado_em),
      alerta_inmet_maximo: nomeNivelAlertaInmet(r.alerta_inmet_maximo),
      arquivos: r.arquivos.map((a) => ({
        tipo: nomeTipoArtefatoDinamico(a.tipo),
        caminho_relativo: a.caminho_relativo,
        checksum_sha256: a.checksum_sha256,
      })),
      dias_previsao: r.dias_previsao.map((d) => ({
        data_local: d.data_local,
        modelos_com_chuva: d.modelos_com_chuva,
        total_modelos: d.total_modelos,
        chuva_min_mm: numeroOuNulo(d.chuva_min_mm),
        chuva_mediana_mm: numeroOuNulo(d.chuva_mediana_mm),
        chuva_max_mm: numeroOuNulo(d.chuva_max_mm),
        temp_min_c: numeroOuNulo(d.temp_min_c),
        temp_max_c: numeroOuNulo(d.temp_max_c),
      })),
    })),
  };

  return new TextEncoder().encode(serializarYaml(objeto));
}

function converterSerieParaDebug(serie: SeriePrevisaoFonte): Record<string, unknown> {
  const saida: Record<string, unknown> = {
    fonte_id: serie.fonte_id,
    nome_fonte: serie.nome_fonte,
    coletado_em: serie.coletado_em,
    rodada_modelo_utc: textoOuNulo(serie.rodada_modelo_utc),
    inicio_utc: serie.inicio_utc,
    passo_horas: serie.passo_horas,
    horizonte_horas: serie.horizonte_horas,
    resolucao_nativa_horas: serie.resolucao_nativa_horas,
  };

  const vetoresFloat: ReadonlyArray<[string, ReadonlyArray<number>]> = [
    ["temp_c", serie.temp_c],
    ["ponto_orvalho_c", serie.ponto_orvalho_c],
    ["umidade_pct", serie.umidade_pct],
    ["chuva_mm", serie.chuva_mm],
    ["prob_chuva_pct", serie.prob_chuva_pct],
    ["vento_kmh", serie.vento_kmh],
    ["rajada_kmh", serie.rajada_kmh],
    ["vento_dir_graus", serie.vento_dir_graus],
    ["radiacao_solar_wm2", serie.radiacao_solar_wm2],
    ["indice_uv", serie.indice_uv],
    ["indice_uv_ceu_limpo", serie.indice_uv_ceu_limpo],
    ["neblina_pct", serie.neblina_pct],
  ];
  for (const [nome, vetor] of vetoresFloat) {
    if (vetor.length > 0) {
      saida[nome] = vetor.map(numeroOuNulo);
    }
  }
  if (serie.codigo_wmo.length > 0) {
    saida.codigo_wmo = serie.codigo_wmo.map((c) => (c >= 0 ? c : null));
  }
  return saida;
}

/** Converte `PrevisaoPicoDetalhada` em bytes UTF-8 YAML legíveis para depuração em `v1/picos/{pico_id}/previsao.yaml`. */
export function serializarPrevisaoPicoParaYaml(
  previsao: PrevisaoPicoDetalhada,
): Uint8Array {
  const objeto = {
    pico_id: previsao.pico_id,
    gerado_em: previsao.gerado_em,
    alertas_inmet: previsao.alertas_inmet.map((a) => ({
      id_aviso: a.id_aviso,
      nivel: nomeNivelAlertaInmet(a.nivel),
      evento: a.evento,
      inicio_utc: a.inicio_utc,
      fim_utc: a.fim_utc,
      descricao: textoOuNulo(a.descricao),
      riscos: a.riscos,
    })),
    series: previsao.series.map(converterSerieParaDebug),
  };

  return new TextEncoder().encode(serializarYaml(objeto));
}

/** Converte `ComunidadePico` em bytes UTF-8 YAML legíveis sob ODbL 1.0 (`v1/picos/{pico_id}/comunidade.yaml`). */
export function serializarComunidadePicoParaYaml(
  comunidade: ComunidadePico,
): Uint8Array {
  const objeto = {
    pico_id: comunidade.pico_id,
    gerado_em: comunidade.gerado_em,
    escaladas: comunidade.escaladas.map((esc) => ({
      escalada_uid: esc.escalada_uid,
      votos_grau: esc.votos_grau.map((v) => ({
        autor_id_publico: v.autor_id_publico,
        delta_grau: v.delta_grau !== undefined ? v.delta_grau : null,
        grau_sugerido: v.grau_sugerido !== undefined ? v.grau_sugerido : null,
        tipo_ascensao: nomeTipoAscensaoComunidade(v.tipo_ascensao),
        criado_em: v.criado_em,
      })),
      comentarios: esc.comentarios.map((c) => ({
        uid: c.uid,
        autor_id_publico: c.autor_id_publico,
        autor_nome_publico: c.autor_nome_publico,
        autor_avatar_url: textoOuNulo(c.autor_avatar_url),
        tipo_ascensao: nomeTipoAscensaoComunidade(c.tipo_ascensao),
        texto: c.texto,
        criado_em: c.criado_em,
      })),
      alertas_ativos: esc.alertas_ativos.map((a) => ({
        uid: a.uid,
        categoria: nomeCategoriaAlertaComunidade(a.categoria),
        detalhe: textoOuNulo(a.detalhe),
        autor_id_publico: a.autor_id_publico,
        autor_nome_publico: a.autor_nome_publico,
        criado_em: a.criado_em,
        confirmadores_uids: a.confirmadores_uids,
      })),
    })),
  };

  return new TextEncoder().encode(serializarYaml(objeto));
}
