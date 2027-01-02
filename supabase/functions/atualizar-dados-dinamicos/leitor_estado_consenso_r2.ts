// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Leitor e validador Fail-Fast dos manifestos internos de consenso climático ONNX
 * (`v2/meta/estado_consenso.binarypb` e `v2/meta/estado_consenso_sem_wn3.binarypb`)
 * gravados atomicamente pelo repositório `aresta_pipelines` no bucket `aresta-dinamico`.
 */

import {
  ROTA_OBTER_ESTADO_CONSENSO_META,
  ROTA_OBTER_ESTADO_CONSENSO_SEM_WN3_META,
} from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import {
  decodificarEstadoConsensoClima,
  type EstadoConsensoClima,
} from "../../../aresta_api/proto/generated/ts/dinamico.ts";
import type { InterfacePublicadorR2 } from "./publicador_r2_sigv4.ts";

export type VarianteConsensoClima = "com_wn3" | "sem_wn3";

export const CHAVE_ESTADO_CONSENSO_META =
  ROTA_OBTER_ESTADO_CONSENSO_META.replace(/^\/+/, "");
export const CHAVE_ESTADO_CONSENSO_SEM_WN3_META =
  ROTA_OBTER_ESTADO_CONSENSO_SEM_WN3_META.replace(/^\/+/, "");

const REGEX_DATA_CALENDARIO = /^(\d{4})-(\d{2})-(\d{2})$/;
const REGEX_SHARD_COM_WN3 =
  /^v2\/consenso\/shards\/s([0-9]{2,})\.binarypb\?v=([0-9a-f]{64})$/;
const REGEX_SHARD_SEM_WN3 =
  /^v2\/consenso\/sem_wn3\/shards\/s([0-9]{2,})\.binarypb\?v=([0-9a-f]{64})$/;
const REGEX_CROQUI_UID = /^[A-Za-z0-9_-]{1,128}$/;

function ehDataCalendarioValida(dataIso: string): boolean {
  if (!REGEX_DATA_CALENDARIO.test(dataIso)) return false;
  const ms = Date.parse(`${dataIso}T00:00:00Z`);
  if (!Number.isFinite(ms)) return false;
  return new Date(ms).toISOString().slice(0, 10) === dataIso;
}

/**
 * Valida sob Fail-Fast as invariantes estruturais e de variante de um `EstadoConsensoClima`
 * antes de embutir seus metadados e resumos no índice público (`v1/{,sem_wn3/}indice.binarypb`).
 */
export function validarEstadoConsensoClima(
  estado: EstadoConsensoClima,
  variante: VarianteConsensoClima,
): void {
  const esperaWn3 = variante === "com_wn3";
  if (estado.inclui_weathernext_3 !== esperaWn3) {
    throw new Error(
      `Variante divergente em EstadoConsensoClima (${variante}): inclui_weathernext_3=${estado.inclui_weathernext_3}.`,
    );
  }
  if (!estado.gerado_em || !Number.isFinite(Date.parse(estado.gerado_em))) {
    throw new Error(
      `Timestamp gerado_em inválido em EstadoConsensoClima (${variante}): "${estado.gerado_em}".`,
    );
  }
  if (!ehDataCalendarioValida(estado.data_inicial_local)) {
    throw new Error(
      `data_inicial_local inválida em EstadoConsensoClima (${variante}): "${estado.data_inicial_local}".`,
    );
  }

  const regexShard = esperaWn3 ? REGEX_SHARD_COM_WN3 : REGEX_SHARD_SEM_WN3;
  const shardsDeclarados = new Set<number>();
  for (const shard of estado.shards) {
    if (shardsDeclarados.has(shard.shard_id)) {
      throw new Error(
        `shard_id duplicado em EstadoConsensoClima (${variante}): ${shard.shard_id}.`,
      );
    }
    const match = regexShard.exec(shard.caminho_relativo_versionado);
    if (!match) {
      throw new Error(
        `caminho_relativo_versionado inválido em EstadoConsensoClima (${variante}, shard=${shard.shard_id}): "${shard.caminho_relativo_versionado}".`,
      );
    }
    const numeroArquivo = Number(match[1]);
    if (numeroArquivo !== shard.shard_id) {
      throw new Error(
        `Número do arquivo diverge de shard_id em EstadoConsensoClima (${variante}): arquivo=s${match[1]}, shard_id=${shard.shard_id}.`,
      );
    }
    shardsDeclarados.add(shard.shard_id);
  }

  const uidsVistos = new Set<string>();
  for (const pico of estado.resumos_picos) {
    if (!REGEX_CROQUI_UID.test(pico.croqui_uid)) {
      throw new Error(
        `croqui_uid inválido em EstadoConsensoClima (${variante}): "${pico.croqui_uid}".`,
      );
    }
    if (uidsVistos.has(pico.croqui_uid)) {
      throw new Error(
        `croqui_uid duplicado em EstadoConsensoClima (${variante}): "${pico.croqui_uid}".`,
      );
    }
    if (!shardsDeclarados.has(pico.shard_id)) {
      throw new Error(
        `shard_id ${pico.shard_id} não declarado em shards para croqui_uid="${pico.croqui_uid}" (${variante}).`,
      );
    }
    uidsVistos.add(pico.croqui_uid);
  }
}

export interface OpcoesLerEstadoConsensoR2 {
  publicadorR2: InterfacePublicadorR2;
  bucketDinamico: string;
  variante: VarianteConsensoClima;
}

/**
 * Baixa e decodifica `v2/meta/estado_consenso{,_sem_wn3}.binarypb` diretamente do bucket R2.
 * Retorna `null` apenas em `HTTP 404`; qualquer falha de rede/HTTP ou violação de contrato
 * lança erro Fail-Fast para preservar intacto o índice publicado na borda.
 */
export async function lerEstadoConsensoR2(
  opcoes: OpcoesLerEstadoConsensoR2,
): Promise<EstadoConsensoClima | null> {
  const chave = opcoes.variante === "com_wn3"
    ? CHAVE_ESTADO_CONSENSO_META
    : CHAVE_ESTADO_CONSENSO_SEM_WN3_META;
  const resposta = await opcoes.publicadorR2.baixarObjeto({
    bucket: opcoes.bucketDinamico,
    chave,
  });
  if (!resposta) {
    return null;
  }
  const estado = decodificarEstadoConsensoClima(resposta.corpo);
  validarEstadoConsensoClima(estado, opcoes.variante);
  return estado;
}
