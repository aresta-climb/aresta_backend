// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Domínio puro do manifesto técnico (`manifesto.json`, `versao_schema: 1`, zero PII),
 * planejamento de sincronização incremental de objetos, trava Fail-Fast contra listagem vazia,
 * quarentena anti-sobrescrita de 30 dias, limiares calibrados de alerta Sentry por alvo e
 * rotação de snapshots de 30 dias com piso mínimo de 7 íntegros (`PMA-0058`).
 */

import { calcularSha256Hex } from "../../supabase/functions/atualizar-dados-dinamicos/publicador_r2_sigv4.ts";

export const VERSAO_SCHEMA_MANIFESTO_BACKUP = 1;
export const DIAS_RETENCAO_PADRAO = 30;
export const PISO_MINIMO_SNAPSHOTS_PADRAO = 7;
export const LIMIAR_ABSOLUTO_REMOCAO_PERFIL = 10;
export const LIMIAR_PERCENTUAL_REMOCAO_PERFIL = 0.1;

export type AlvoBackupObjetos =
  | "r2_aresta_perfil"
  | "r2_fixalog_laudos"
  | "supabase_storage_feedback";

export type MotivoQuarentena =
  | "removido_na_origem"
  | "substituido_na_origem";

export interface EntradaAtivoManifesto {
  drive_file_id: string;
  nome_arquivo_drive: string;
  etag_origem: string;
  tamanho_origem_bytes: number;
  sha256_origem: string;
  sha256_age: string;
  enviado_em: string;
}

export interface EntradaQuarentenaManifesto {
  chave_origem: string;
  drive_file_id: string;
  nome_arquivo_drive: string;
  sha256_origem: string;
  sha256_age: string;
  quarentena_em: string;
  motivo: MotivoQuarentena;
}

export interface ManifestoBackupObjetos {
  versao_schema: 1;
  alvo: AlvoBackupObjetos;
  atualizado_em: string;
  ativos: Record<string, EntradaAtivoManifesto>;
  quarentena: EntradaQuarentenaManifesto[];
}

export interface ObjetoOrigemSync {
  chave: string;
  tamanhoBytes: number;
  etag: string;
}

export interface ItemParaQuarentena {
  chaveOrigem: string;
  anterior: EntradaAtivoManifesto;
  motivo: MotivoQuarentena;
}

export interface PlanoSincronizacaoObjetos {
  novosOuAlterados: ObjetoOrigemSync[];
  substituidosParaQuarentena: ItemParaQuarentena[];
  removidosParaQuarentena: ItemParaQuarentena[];
  expiradosQuarentenaParaPurgar: EntradaQuarentenaManifesto[];
  dispararAlertaRemocao: boolean;
  motivoAlerta: string | null;
}

const ENCODER_UTF8 = new TextEncoder();

/** Cria um manifesto técnico inicial vazio (`versao_schema: 1`, zero PII). */
export function criarManifestoVazio(
  alvo: AlvoBackupObjetos,
  atualizadoEm: string,
): ManifestoBackupObjetos {
  return {
    versao_schema: VERSAO_SCHEMA_MANIFESTO_BACKUP,
    alvo,
    atualizado_em: atualizadoEm,
    ativos: {},
    quarentena: [],
  };
}

/** Valida estritamente (Fail-Fast) um `manifesto.json` lido do Google Drive. */
export function analisarManifestoBackup(
  jsonBruto: string,
  alvoEsperado: AlvoBackupObjetos,
): ManifestoBackupObjetos {
  const parsed = JSON.parse(jsonBruto) as Partial<ManifestoBackupObjetos>;
  if (
    !parsed ||
    typeof parsed !== "object" ||
    parsed.versao_schema !== VERSAO_SCHEMA_MANIFESTO_BACKUP
  ) {
    throw new Error(
      `Manifesto de backup inválido: versao_schema diferente de ${VERSAO_SCHEMA_MANIFESTO_BACKUP}.`,
    );
  }
  if (parsed.alvo !== alvoEsperado) {
    throw new Error(
      `Manifesto de backup divergente: esperado alvo '${alvoEsperado}', recebido '${
        String(parsed.alvo)
      }'.`,
    );
  }
  if (
    !parsed.ativos ||
    typeof parsed.ativos !== "object" ||
    Array.isArray(parsed.ativos)
  ) {
    throw new Error("Manifesto de backup inválido: campo 'ativos' ausente.");
  }
  if (!Array.isArray(parsed.quarentena)) {
    throw new Error("Manifesto de backup inválido: campo 'quarentena' ausente.");
  }
  return {
    versao_schema: VERSAO_SCHEMA_MANIFESTO_BACKUP,
    alvo: alvoEsperado,
    atualizado_em: String(parsed.atualizado_em ?? ""),
    ativos: { ...parsed.ativos },
    quarentena: [...parsed.quarentena],
  };
}

/** Deriva o nome plano `${sha256(chave)}.age` evitando explosão de subpastas no Drive. */
export async function calcularNomeArquivoDrivePorChave(
  chaveOrigem: string,
): Promise<string> {
  const limpa = chaveOrigem.trim();
  if (!limpa) {
    throw new Error("Chave de origem vazia para derivação de nome no Drive.");
  }
  const hash = await calcularSha256Hex(ENCODER_UTF8.encode(limpa));
  return `${hash}.age`;
}

/** Calcula a data UTC (`YYYY-MM-DD`) exatamente `dias` antes de `agoraUtc`. */
export function calcularDataLimiteDiasUtc(agoraUtc: Date, dias: number): string {
  const limite = new Date(
    Date.UTC(
      agoraUtc.getUTCFullYear(),
      agoraUtc.getUTCMonth(),
      agoraUtc.getUTCDate() - dias,
    ),
  );
  return limite.toISOString().slice(0, 10);
}

/**
 * Planeja o sync incremental de um alvo de objetos aplicando trava Fail-Fast contra bucket
 * vazio, separação anti-sobrescrita de substituições vs. remoções, expurgo de quarentena > 30d
 * e limiares calibrados de alerta Sentry por alvo (`PMA-0058`).
 */
export function planejarSincronizacaoObjetos(opcoes: {
  alvo: AlvoBackupObjetos;
  manifestoAnterior: ManifestoBackupObjetos;
  objetosAtuais: ReadonlyArray<ObjetoOrigemSync>;
  agoraUtc: Date;
  diasQuarentena?: number;
}): PlanoSincronizacaoObjetos {
  const chavesAnteriores = Object.keys(opcoes.manifestoAnterior.ativos);
  const ativosAnteriores = chavesAnteriores.length;

  if (opcoes.objetosAtuais.length === 0 && ativosAnteriores > 0) {
    throw new Error(
      `Trava Fail-Fast acionada em '${opcoes.alvo}': origem retornou listagem vazia (0 objetos) diante de ${ativosAnteriores} ativos no manifesto anterior.`,
    );
  }

  const mapaAtuais = new Map<string, ObjetoOrigemSync>();
  const novosOuAlterados: ObjetoOrigemSync[] = [];
  const substituidosParaQuarentena: ItemParaQuarentena[] = [];

  for (const obj of opcoes.objetosAtuais) {
    mapaAtuais.set(obj.chave, obj);
    const anterior = opcoes.manifestoAnterior.ativos[obj.chave];
    if (!anterior) {
      novosOuAlterados.push(obj);
    } else if (
      anterior.etag_origem !== obj.etag ||
      anterior.tamanho_origem_bytes !== obj.tamanhoBytes
    ) {
      novosOuAlterados.push(obj);
      substituidosParaQuarentena.push({
        chaveOrigem: obj.chave,
        anterior,
        motivo: "substituido_na_origem",
      });
    }
  }

  const removidosParaQuarentena: ItemParaQuarentena[] = [];
  for (const chave of chavesAnteriores) {
    if (!mapaAtuais.has(chave)) {
      removidosParaQuarentena.push({
        chaveOrigem: chave,
        anterior: opcoes.manifestoAnterior.ativos[chave],
        motivo: "removido_na_origem",
      });
    }
  }

  const dataLimite = calcularDataLimiteDiasUtc(
    opcoes.agoraUtc,
    opcoes.diasQuarentena ?? DIAS_RETENCAO_PADRAO,
  );
  const expiradosQuarentenaParaPurgar = opcoes.manifestoAnterior.quarentena
    .filter((q) => q.quarentena_em < dataLimite);

  let dispararAlertaRemocao = false;
  let motivoAlerta: string | null = null;

  if (
    opcoes.alvo === "r2_fixalog_laudos" ||
    opcoes.alvo === "supabase_storage_feedback"
  ) {
    const totalAnomalias = removidosParaQuarentena.length +
      substituidosParaQuarentena.length;
    if (totalAnomalias >= 1) {
      dispararAlertaRemocao = true;
      motivoAlerta =
        `Alvo imutável '${opcoes.alvo}' registrou ${removidosParaQuarentena.length} remoção(ões) e ${substituidosParaQuarentena.length} substituição(ões) movida(s) para quarentena.`;
    }
  } else {
    const qtdRemovidos = removidosParaQuarentena.length;
    const proporcao = ativosAnteriores > 0 ? qtdRemovidos / ativosAnteriores : 0;
    if (
      qtdRemovidos > LIMIAR_ABSOLUTO_REMOCAO_PERFIL ||
      proporcao > LIMIAR_PERCENTUAL_REMOCAO_PERFIL
    ) {
      dispararAlertaRemocao = true;
      motivoAlerta =
        `Alvo '${opcoes.alvo}' registrou remoção em massa atípica: ${qtdRemovidos}/${ativosAnteriores} objeto(s) movido(s) para quarentena.`;
    }
  }

  return {
    novosOuAlterados,
    substituidosParaQuarentena,
    removidosParaQuarentena,
    expiradosQuarentenaParaPurgar,
    dispararAlertaRemocao,
    motivoAlerta,
  };
}

function ehDataCalendarioValida(dataIso: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dataIso);
  if (!m) return false;
  const ano = Number(m[1]);
  const mes = Number(m[2]);
  const dia = Number(m[3]);
  const d = new Date(Date.UTC(ano, mes - 1, dia));
  return (
    d.getUTCFullYear() === ano &&
    d.getUTCMonth() + 1 === mes &&
    d.getUTCDate() === dia
  );
}

/**
 * Seleciona snapshots mais antigos que `diasRetencao` (`dataUtc < hojeUtc - 30d`) para
 * exclusão definitiva sem Lixeira, preservando sempre o piso mínimo de `pisoMinimo` (`7`)
 * snapshots íntegros (`tamanhoBytes > 0` quando informado) mais recentes.
 */
export function selecionarSnapshotsExpiradosParaRotacao(
  arquivos: ReadonlyArray<{ id: string; name: string; tamanhoBytes?: number }>,
  prefixo: string,
  sufixo: string,
  agoraUtc: Date,
  diasRetencao: number = DIAS_RETENCAO_PADRAO,
  pisoMinimo: number = PISO_MINIMO_SNAPSHOTS_PADRAO,
): Array<{ id: string; name: string; dataUtc: string }> {
  const validos: Array<{ id: string; name: string; dataUtc: string }> = [];

  for (const arq of arquivos) {
    if (arq.tamanhoBytes !== undefined && arq.tamanhoBytes <= 0) continue;
    if (!arq.name.startsWith(prefixo) || !arq.name.endsWith(sufixo)) continue;
    const miolo = arq.name.slice(
      prefixo.length,
      arq.name.length - sufixo.length,
    );
    if (!ehDataCalendarioValida(miolo)) continue;
    validos.push({ id: arq.id, name: arq.name, dataUtc: miolo });
  }

  if (validos.length <= pisoMinimo) {
    return [];
  }

  validos.sort((a, b) =>
    a.dataUtc < b.dataUtc ? -1 : a.dataUtc > b.dataUtc ? 1 : 0
  );
  const dataLimite = calcularDataLimiteDiasUtc(agoraUtc, diasRetencao);
  const maxRemoviveis = validos.length - pisoMinimo;
  return validos
    .filter((item) => item.dataUtc < dataLimite)
    .slice(0, maxRemoviveis);
}
