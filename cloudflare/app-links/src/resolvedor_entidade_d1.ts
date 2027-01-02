// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  ItemBuscaVitrine,
  ResumoCroquiVitrine,
  ResumoEntidadeLink,
  SubentidadeVitrine,
} from "../../../aresta_api/openapi/generated/ts/app_links.ts";
import { TotaisCroquiIndice } from "./cliente_serving_cdn.ts";
import { construirSlugCanonicoEntidade } from "./slug_vitrine.ts";

/**
 * Interface de statement preparado compatível com o binding D1 do Cloudflare Workers.
 */
export interface DeclaracaoPreparadaD1 {
  bind(...valores: unknown[]): DeclaracaoPreparadaD1;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
}

/**
 * Interface mínima do binding D1 injetado pelo Cloudflare Workers.
 */
export interface BancoD1 {
  prepare(query: string): DeclaracaoPreparadaD1;
}

export interface OpcoesResolucaoEntidade {
  incluirSubentidades?: boolean;
}

interface LinhaEntidadeQuery {
  uid: string;
  tipo: "croqui" | "grupo" | "setor" | "escalada";
  nome: string;
  croqui_uid: string;
  id_slug: string;
  croqui_nome: string;
  cidade: string | null;
  estado: string | null;
  escalada_grau: string | null;
  escalada_tipo: string | null;
  setor_uid: string | null;
  setor_nome: string | null;
  grupo_uid: string | null;
  grupo_nome: string | null;
  latitude_e7: number | null;
  longitude_e7: number | null;
  url_google_maps: string | null;
}

interface LinhaSubentidadeQuery {
  uid: string;
  tipo: "grupo" | "setor" | "escalada";
  nome: string;
  escalada_grau: string | null;
  escalada_tipo: string | null;
  setor_uid: string | null;
  setor_nome: string | null;
  grupo_uid: string | null;
  grupo_nome: string | null;
}

interface LinhaCroquiVitrineQuery {
  croqui_uid: string;
  id_slug: string;
  nome: string;
  cidade: string | null;
  estado: string | null;
  latitude_e7: number | null;
  longitude_e7: number | null;
  url_google_maps: string | null;
}

interface LinhaCroquiIndiceQuery {
  croqui_uid: string;
  nome: string;
  cidade: string | null;
  estado: string | null;
}

interface LinhaEntidadeIndiceQuery {
  uid: string;
  croqui_uid: string;
  tipo: "grupo" | "setor" | "escalada";
  nome: string;
  escalada_grau: string | null;
  escalada_tipo: string | null;
}

export interface ItemSitemapVitrine extends ItemBuscaVitrine {
  croqui_uid: string;
}

const SQL_BUSCAR_ENTIDADE_OU_CROQUI_POR_UID = `
SELECT
  c.croqui_uid AS uid,
  'croqui' AS tipo,
  TRIM(c.nome) AS nome,
  c.croqui_uid AS croqui_uid,
  c.id_slug AS id_slug,
  TRIM(c.nome) AS croqui_nome,
  TRIM(c.cidade) AS cidade,
  TRIM(c.estado) AS estado,
  NULL AS escalada_grau,
  NULL AS escalada_tipo,
  NULL AS setor_uid,
  NULL AS setor_nome,
  NULL AS grupo_uid,
  NULL AS grupo_nome,
  c.latitude_e7 AS latitude_e7,
  c.longitude_e7 AS longitude_e7,
  TRIM(c.url_google_maps) AS url_google_maps
FROM catalogo_croquis c
WHERE c.croqui_uid = ?1
UNION ALL
SELECT
  e.uid AS uid,
  e.tipo AS tipo,
  TRIM(e.nome) AS nome,
  e.croqui_uid AS croqui_uid,
  c.id_slug AS id_slug,
  TRIM(c.nome) AS croqui_nome,
  TRIM(c.cidade) AS cidade,
  TRIM(c.estado) AS estado,
  TRIM(e.escalada_grau) AS escalada_grau,
  TRIM(e.escalada_tipo) AS escalada_tipo,
  e.setor_uid AS setor_uid,
  TRIM(s.nome) AS setor_nome,
  e.grupo_uid AS grupo_uid,
  TRIM(g.nome) AS grupo_nome,
  c.latitude_e7 AS latitude_e7,
  c.longitude_e7 AS longitude_e7,
  TRIM(c.url_google_maps) AS url_google_maps
FROM catalogo_aresta e
JOIN catalogo_croquis c ON c.croqui_uid = e.croqui_uid
LEFT JOIN catalogo_aresta s ON s.uid = e.setor_uid
LEFT JOIN catalogo_aresta g ON g.uid = e.grupo_uid
WHERE e.uid = ?1
  AND e.tipo IN ('grupo', 'setor', 'escalada')
LIMIT 1
`.trim();

const SQL_SUBENTIDADES_CROQUI = `
SELECT
  e.uid AS uid,
  e.tipo AS tipo,
  TRIM(e.nome) AS nome,
  NULL AS escalada_grau,
  NULL AS escalada_tipo,
  NULL AS setor_uid,
  NULL AS setor_nome,
  e.grupo_uid AS grupo_uid,
  TRIM(g.nome) AS grupo_nome
FROM catalogo_aresta e
LEFT JOIN catalogo_aresta g ON g.uid = e.grupo_uid
WHERE e.croqui_uid = ?1
  AND e.tipo IN ('grupo', 'setor')
ORDER BY CASE WHEN e.tipo = 'grupo' THEN 0 ELSE 1 END, TRIM(e.nome) COLLATE NOCASE
`.trim();

const SQL_SUBENTIDADES_GRUPO = `
SELECT
  e.uid AS uid,
  e.tipo AS tipo,
  TRIM(e.nome) AS nome,
  NULL AS escalada_grau,
  NULL AS escalada_tipo,
  NULL AS setor_uid,
  NULL AS setor_nome,
  e.grupo_uid AS grupo_uid,
  NULL AS grupo_nome
FROM catalogo_aresta e
WHERE e.grupo_uid = ?1
  AND e.tipo = 'setor'
ORDER BY TRIM(e.nome) COLLATE NOCASE
`.trim();

const SQL_SUBENTIDADES_SETOR = `
SELECT
  e.uid AS uid,
  e.tipo AS tipo,
  TRIM(e.nome) AS nome,
  TRIM(e.escalada_grau) AS escalada_grau,
  TRIM(e.escalada_tipo) AS escalada_tipo,
  e.setor_uid AS setor_uid,
  NULL AS setor_nome,
  e.grupo_uid AS grupo_uid,
  NULL AS grupo_nome
FROM catalogo_aresta e
WHERE e.setor_uid = ?1
  AND e.tipo = 'escalada'
ORDER BY TRIM(e.nome) COLLATE NOCASE
`.trim();

const SQL_LISTAR_CROQUIS_VITRINE = `
SELECT
  c.croqui_uid AS croqui_uid,
  c.id_slug AS id_slug,
  TRIM(c.nome) AS nome,
  TRIM(c.cidade) AS cidade,
  TRIM(c.estado) AS estado,
  c.latitude_e7 AS latitude_e7,
  c.longitude_e7 AS longitude_e7,
  TRIM(c.url_google_maps) AS url_google_maps
FROM catalogo_croquis c
ORDER BY COALESCE(NULLIF(TRIM(c.estado), ''), 'ZZ'), TRIM(c.nome) COLLATE NOCASE
`.trim();

const SQL_LISTAR_CROQUIS_PARA_INDICE = `
SELECT
  c.croqui_uid AS croqui_uid,
  TRIM(c.nome) AS nome,
  TRIM(c.cidade) AS cidade,
  TRIM(c.estado) AS estado
FROM catalogo_croquis c
`.trim();

const SQL_LISTAR_ENTIDADES_PARA_INDICE = `
SELECT
  e.uid AS uid,
  e.croqui_uid AS croqui_uid,
  e.tipo AS tipo,
  TRIM(e.nome) AS nome,
  TRIM(e.escalada_grau) AS escalada_grau,
  TRIM(e.escalada_tipo) AS escalada_tipo
FROM catalogo_aresta e
WHERE e.tipo IN ('grupo', 'setor', 'escalada')
`.trim();

function formatarCidadeEstado(
  cidade: string | null,
  estado: string | null
): string | null {
  const c = cidade || null;
  const uf = estado || null;
  if (c && uf) return `${c} - ${uf}`;
  return c || uf;
}

async function consultarSubentidades(
  db: BancoD1,
  tipoPai: "croqui" | "grupo" | "setor",
  uidPai: string
): Promise<SubentidadeVitrine[]> {
  const sql =
    tipoPai === "croqui"
      ? SQL_SUBENTIDADES_CROQUI
      : tipoPai === "grupo"
        ? SQL_SUBENTIDADES_GRUPO
        : SQL_SUBENTIDADES_SETOR;

  const resultado = await db
    .prepare(sql)
    .bind(uidPai)
    .all<LinhaSubentidadeQuery>();

  return resultado.results.map((linha) => ({
    uid: linha.uid,
    tipo: linha.tipo,
    nome: linha.nome,
    escalada_grau: linha.escalada_grau || null,
    escalada_tipo: linha.escalada_tipo || null,
    setor_uid: linha.setor_uid || null,
    setor_nome: linha.setor_nome || null,
    grupo_uid: linha.grupo_uid || null,
    grupo_nome: linha.grupo_nome || null,
  }));
}

/**
 * Resolve um UID canônico de 14 caracteres no banco Cloudflare D1 (`aresta-catalogo`).
 * Quando `opcoes.incluirSubentidades` for `true`, carrega também os filhos imediatos
 * para croquis, grupos e setores.
 */
export async function resolverEntidadePorUid(
  db: BancoD1,
  uid: string,
  opcoes: OpcoesResolucaoEntidade = {}
): Promise<ResumoEntidadeLink | null> {
  const resultadoEntidade = await db
    .prepare(SQL_BUSCAR_ENTIDADE_OU_CROQUI_POR_UID)
    .bind(uid)
    .all<LinhaEntidadeQuery>();

  if (resultadoEntidade.results.length === 0) {
    return null;
  }

  const entidade = resultadoEntidade.results[0];
  const base: ResumoEntidadeLink = {
    uid: entidade.uid,
    tipo: entidade.tipo,
    nome: entidade.nome,
    croqui_uid: entidade.croqui_uid,
    id_slug: entidade.id_slug,
    croqui_nome: entidade.croqui_nome,
    cidade: entidade.cidade || null,
    estado: entidade.estado || null,
    escalada_grau: entidade.escalada_grau || null,
    escalada_tipo: entidade.escalada_tipo || null,
    setor_uid: entidade.setor_uid || null,
    setor_nome: entidade.setor_nome || null,
    grupo_uid: entidade.grupo_uid || null,
    grupo_nome: entidade.grupo_nome || null,
    latitude_e7: entidade.latitude_e7 ?? null,
    longitude_e7: entidade.longitude_e7 ?? null,
    url_google_maps: entidade.url_google_maps || null,
  };

  if (opcoes.incluirSubentidades) {
    base.subentidades =
      entidade.tipo === "escalada"
        ? []
        : await consultarSubentidades(db, entidade.tipo, entidade.uid);
  }

  return base;
}

/**
 * Lista todos os croquis lendo apenas `catalogo_croquis` (sem agregação em `catalogo_aresta`),
 * com totais zerados para posterior enriquecimento com os pré-computados de `v4/indice.binarypb`.
 */
export async function listarCroquisVitrine(
  db: BancoD1
): Promise<ResumoCroquiVitrine[]> {
  const resultado = await db
    .prepare(SQL_LISTAR_CROQUIS_VITRINE)
    .all<LinhaCroquiVitrineQuery>();

  return resultado.results.map((c) => ({
    croqui_uid: c.croqui_uid,
    id_slug: c.id_slug,
    nome: c.nome,
    cidade: c.cidade || null,
    estado: c.estado || null,
    latitude_e7: c.latitude_e7 ?? null,
    longitude_e7: c.longitude_e7 ?? null,
    url_google_maps: c.url_google_maps || null,
    total_setores: 0,
    total_escaladas: 0,
  }));
}

/**
 * Injeta os totais pré-computados de setores e escaladas extraídos de `v4/indice.binarypb`
 * sobre a lista de croquis retornada do D1.
 */
export function aplicarTotaisIndiceCroquis(
  croquis: ResumoCroquiVitrine[],
  mapaTotaisPorCroquiUid: ReadonlyMap<string, TotaisCroquiIndice>
): ResumoCroquiVitrine[] {
  return croquis.map((croqui) => {
    const totais = mapaTotaisPorCroquiUid.get(croqui.croqui_uid);
    return {
      ...croqui,
      total_setores: totais?.totalSetores ?? 0,
      total_escaladas: totais?.totalEscaladas ?? 0,
    };
  });
}

/**
 * Lista todos os croquis, grupos, setores e escaladas pré-formatados com `slug` canônico
 * e `croqui_uid` para alimentar sub-sitemaps e `/croquis/busca.json`, usando duas leituras
 * paralelas e join em memória para cortar pela metade as `rows_read` no D1.
 */
export async function listarItensSitemap(
  db: BancoD1
): Promise<ItemSitemapVitrine[]> {
  const [resCroquis, resEntidades] = await Promise.all([
    db.prepare(SQL_LISTAR_CROQUIS_PARA_INDICE).all<LinhaCroquiIndiceQuery>(),
    db.prepare(SQL_LISTAR_ENTIDADES_PARA_INDICE).all<LinhaEntidadeIndiceQuery>(),
  ]);

  const mapaCroquis = new Map<string, LinhaCroquiIndiceQuery>();
  const itens: ItemSitemapVitrine[] = [];

  for (const c of resCroquis.results) {
    mapaCroquis.set(c.croqui_uid, c);
    const cidade = c.cidade || null;
    const estado = c.estado || null;
    itens.push({
      uid: c.croqui_uid,
      croqui_uid: c.croqui_uid,
      tipo: "croqui",
      nome: c.nome,
      grau: null,
      modalidade: null,
      croqui_nome: c.nome,
      localizacao: formatarCidadeEstado(cidade, estado),
      slug: construirSlugCanonicoEntidade({
        tipo: "croqui",
        nome: c.nome,
        croqui_nome: c.nome,
        cidade,
        estado,
      }),
    });
  }

  for (const e of resEntidades.results) {
    const croqui = mapaCroquis.get(e.croqui_uid);
    if (!croqui) continue;
    const cidade = croqui.cidade || null;
    const estado = croqui.estado || null;
    itens.push({
      uid: e.uid,
      croqui_uid: croqui.croqui_uid,
      tipo: e.tipo,
      nome: e.nome,
      grau: e.escalada_grau || null,
      modalidade: e.escalada_tipo || null,
      croqui_nome: croqui.nome,
      localizacao: formatarCidadeEstado(cidade, estado),
      slug: construirSlugCanonicoEntidade({
        tipo: e.tipo,
        nome: e.nome,
        croqui_nome: croqui.nome,
        cidade,
        estado,
      }),
    });
  }

  return itens;
}

/**
 * Lista todos os croquis, grupos, setores e escaladas pré-formatados com `slug` canônico
 * para alimentar `/croquis/busca.json` em uma única consulta SQL.
 */
export async function listarItensBuscaESitemap(
  db: BancoD1
): Promise<ItemBuscaVitrine[]> {
  const itens = await listarItensSitemap(db);
  return itens.map(({ croqui_uid: _croquiUid, ...publico }) => publico);
}
