// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Publicador determinístico da camada comunitária aberta (ODbL 1.0) e do documento
 * bipartido `LICENCA.txt` em `dinamico.arestaclimb.com` (PEA-0037).
 *
 * Responsabilidades:
 * - Garantir `LICENCA.txt` na raiz do bucket público delimitando ODbL 1.0 (`comunidade.*`)
 *   versus licenças das fontes meteorológicas (`previsao.*` e `indice.*`).
 * - Ler até `50` picos de `public.picos_comunidade_pendentes` sob `GuardaOrcamentoExecucao`,
 *   validando cada `pico_id` contra o catálogo oficial.
 * - Paginar `public.interacoes_comunidade` (blocos de 1.000) e fatiar consultas em `public.perfis`
 *   (blocos de 200), consolidando votos, comentários e alertas ativos com paridade integral
 *   à lógica do aplicativo móvel e respeito estrito à carência de exclusão (`PEA-0036`).
 * - Publicar `.binarypb` + `.yaml` (`application/yaml; charset=utf-8`) somente quando o conteúdo
 *   mudar, remover objetos de picos zerados/órfãos e expor a lista confirmada para limpeza
 *   condicional (`marcado_em <= marcado_em_lido`) somente após commit do índice e estado.
 */

import {
  ROTA_OBTER_COMUNIDADE_PICO,
  ROTA_OBTER_COMUNIDADE_PICO_YAML,
  ROTA_OBTER_LICENCA_DINAMICO,
} from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import { AUTOR_ID_SISTEMA_DESVINCULADO } from "../../../aresta_api/openapi/generated/ts/identidade_perfil.ts";
import {
  type LinhaInteracaoComunidadePostgrest,
  ROTA_LISTAR_INTERACOES_COMUNIDADE,
} from "../../../aresta_api/openapi/generated/ts/interacoes_comunidade.ts";
import { ROTA_CONSULTAR_PERFIS } from "../../../aresta_api/openapi/generated/ts/perfil.ts";
import {
  type AlertaAtivoComunidade,
  CategoriaAlertaComunidade_Enum,
  codificarComunidadePico,
  type ComentarioComunidade,
  type ComunidadeEscalada,
  type ComunidadePico,
  TipoAscensaoComunidade_Enum,
  type VotoGrauComunidade,
} from "../../../aresta_api/proto/generated/ts/dinamico.ts";
import {
  type InterfaceRelatorSentry,
  relatarErroSentry,
} from "../compartilhado/relator_sentry.ts";
import type {
  EstadoOrquestradorClima,
  EstadoPicoPersistido,
} from "./cliente_estado_orquestrador.ts";
import type { InterfacePublicadorR2 } from "./publicador_r2_sigv4.ts";
import { calcularSha256Hex } from "./publicador_r2_sigv4.ts";
import type { GuardaOrcamentoExecucao } from "./registro_fontes_clima.ts";
import { serializarComunidadePicoParaYaml } from "./serializador_yaml.ts";

export const ROTA_PICOS_COMUNIDADE_PENDENTES =
  "/rest/v1/picos_comunidade_pendentes";
export const LIMITE_PICOS_COMUNIDADE_POR_TICK = 50;
export const TAMANHO_PAGINA_INTERACOES = 1000;
export const TAMANHO_LOTE_PERFIS = 200;
const TIMEOUT_CONSULTA_COMUNIDADE_MS = 15_000;
const NOME_SERVICO_SENTRY_PADRAO = "supabase-atualizar-dados-dinamicos";
const CHAVE_LICENCA_DINAMICO = ROTA_OBTER_LICENCA_DINAMICO.replace(/^\/+/, "");

/** Manifesto oficial bipartido publicado em `https://dinamico.arestaclimb.com/LICENCA.txt`. */
export const TEXTO_LICENCA_DINAMICO = [
  "ARESTA CLIMB — LICENCIAMENTO DOS DADOS DINÂMICOS (dinamico.arestaclimb.com)",
  "============================================================================",
  "",
  "1. DADOS COMUNITÁRIOS (v1/picos/*/comunidade.binarypb e v1/picos/*/comunidade.yaml)",
  "-----------------------------------------------------------------------------------",
  "Licença: Open Database License (ODbL) v1.0",
  "Texto oficial: https://opendatacommons.org/licenses/odbl/1-0/",
  "",
  "Atribuição obrigatória:",
  "  Contém dados comunitários do Aresta Climb (arestaclimb.com), disponibilizados sob licença ODbL 1.0.",
  "",
  "Privacidade e remoção:",
  "  Os arquivos refletem o estado público vigente das contribuições comunitárias.",
  "  Quando uma conta agenda ou conclui exclusão no Aresta Climb, suas contribuições",
  "  são removidas automaticamente nas republicações periódicas destes arquivos.",
  "",
  "2. DADOS METEOROLÓGICOS, CONSENSO ONNX E ÍNDICE GLOBAL (v1/indice.*, v1/sem_wn3/indice.* e v2/consenso/*)",
  "----------------------------------------------------------------------------------------------------------",
  "Estes arquivos NÃO são licenciados sob a ODbL 1.0.",
  "Eles permanecem sujeitos integralmente às licenças, termos de uso e atribuições",
  "originais de cada fonte meteorológica e observacional externa integrada ao consenso derivado:",
  "  - ECMWF IFS/AIFS (via Open-Meteo)",
  "  - NOAA/NCEP GFS/AIGFS/GEFS/HGEFS",
  "  - DWD ICON/AICON",
  "  - UKMO Global 10 km",
  "  - MET Norway (CC BY 4.0)",
  "  - Google DeepMind WeatherNext 3",
  "  - Google DeepMind PARDIG-NRT",
  "  - CPTEC/INPE MERGE",
  "  - NASA GPM IMERG",
  "  - NOAA GOES-19 GLM",
  "  - CEMADEN",
  "  - INMET",
  "  - RainViewer",
  "  - NASA FIRMS/INPE",
  "",
  "Mais detalhes em https://arestaclimb.com/contribuir e aresta_db/LICENCAS_RESUMO.md.",
  "",
].join("\n");

/** Linha retornada de `public.interacoes_comunidade` ordenada cronologicamente. */
export interface LinhaInteracaoComunidadeBanco
  extends LinhaInteracaoComunidadePostgrest {
  id: string;
  criado_em: string;
}

/** Projeção pública de `public.perfis` usada na hidratação e filtro de carência. */
export interface PerfilPublicoConsolidacao {
  autor_id_publico: string;
  autor_nome_publico: string;
  avatar_url: string | null;
  exclusao_agendada_em: string | null;
}

/** Entrada lida de `public.picos_comunidade_pendentes`. */
export interface PicoComunidadePendente {
  pico_id: string;
  marcado_em: string;
}

/** Métricas e lista confirmada de picos processados no ciclo comunitário. */
export interface ResultadoPublicacaoComunidade {
  picosProcessados: number;
  picosPublicados: number;
  picosRemovidos: number;
  picosSemMudanca: number;
  falhas: number;
  picosConfirmadosParaLimparFila: PicoComunidadePendente[];
}

export interface OpcoesGarantirLicencaDinamico {
  bucketDinamico: string;
  estadoOrq: EstadoOrquestradorClima;
  publicadorR2: InterfacePublicadorR2;
}

export interface OpcoesPublicarComunidadePicos {
  supabaseUrl: string;
  chaveServiceRole: string;
  bucketDinamico: string;
  geradoEm: string;
  picosOficiais: ReadonlySet<string>;
  estadoOrq: EstadoOrquestradorClima;
  publicadorR2: InterfacePublicadorR2;
  guardaOrcamento: GuardaOrcamentoExecucao;
  relatorSentry?: InterfaceRelatorSentry;
  dsnSentry?: string;
  ambienteSentry?: string;
  servicoSentry?: string;
  fetchFn?: typeof fetch;
  limitePicos?: number;
}

export interface OpcoesLimparPicosConfirmados {
  supabaseUrl: string;
  chaveServiceRole: string;
  picosConfirmados: ReadonlyArray<PicoComunidadePendente>;
  fetchFn?: typeof fetch;
}

function chaveComunidadeBinariaR2(picoId: string): string {
  return ROTA_OBTER_COMUNIDADE_PICO.replace(/^\/+/, "").replace(
    "{pico_id}",
    picoId,
  );
}

function chaveComunidadeYamlR2(picoId: string): string {
  return ROTA_OBTER_COMUNIDADE_PICO_YAML.replace(/^\/+/, "").replace(
    "{pico_id}",
    picoId,
  );
}

function cabecalhosServiceRole(
  chaveServiceRole: string,
  extras?: Record<string, string>,
): Record<string, string> {
  return {
    apikey: chaveServiceRole,
    Authorization: `Bearer ${chaveServiceRole}`,
    Accept: "application/json",
    ...extras,
  };
}

function mapearTipoAscensao(
  codigo?: number | null,
): TipoAscensaoComunidade_Enum {
  if (codigo === 1) return TipoAscensaoComunidade_Enum.A_VISTA;
  if (codigo === 2) return TipoAscensaoComunidade_Enum.FLASH;
  if (codigo === 3) return TipoAscensaoComunidade_Enum.TRABALHADO;
  if (codigo === 4) return TipoAscensaoComunidade_Enum.TENTATIVA;
  return TipoAscensaoComunidade_Enum.INDEFINIDO;
}

function mapearCategoriaAlerta(
  categoria?: string | null,
): CategoriaAlertaComunidade_Enum {
  if (categoria === "FAUNA") return CategoriaAlertaComunidade_Enum.FAUNA;
  if (categoria === "ROCHA_AGARRA_INSTAVEL") {
    return CategoriaAlertaComunidade_Enum.ROCHA_AGARRA_INSTAVEL;
  }
  if (categoria === "PROTECAO_PRECARIA") {
    return CategoriaAlertaComunidade_Enum.PROTECAO_PRECARIA;
  }
  if (categoria === "EXPOSICAO_E4_MAIS") {
    return CategoriaAlertaComunidade_Enum.EXPOSICAO_E4_MAIS;
  }
  return CategoriaAlertaComunidade_Enum.INDEFINIDO;
}

function limparEstadoComunidadePico(ep: EstadoPicoPersistido): void {
  delete ep.checksum_sha256_comunidade_publicado;
  delete ep.checksum_sha256_comunidade_conteudo;
  delete ep.comunidade_atualizado_em;
}

function garantirEstadoPicoBase(
  estadoOrq: EstadoOrquestradorClima,
  picoId: string,
): EstadoPicoPersistido {
  if (!estadoOrq.estado_picos[picoId]) {
    estadoOrq.estado_picos[picoId] = {
      atualizado_em: "",
      alertas_atualizados_em: "",
      alertas_inmet: [],
    };
  }
  return estadoOrq.estado_picos[picoId];
}

/**
 * Garante que `LICENCA.txt` esteja publicado na raiz do bucket público `aresta-dinamico`,
 * atualizando o objeto somente quando o SHA-256 do conteúdo mudar.
 */
export async function garantirLicencaDinamicoPublicada(
  opcoes: OpcoesGarantirLicencaDinamico,
): Promise<boolean> {
  const bytes = new TextEncoder().encode(TEXTO_LICENCA_DINAMICO);
  const sha = await calcularSha256Hex(bytes);
  if (
    opcoes.estadoOrq.cache_estado_tempo_real.checksum_sha256_licenca_dinamico ===
      sha
  ) {
    return false;
  }

  await opcoes.publicadorR2.publicarObjeto({
    bucket: opcoes.bucketDinamico,
    chave: CHAVE_LICENCA_DINAMICO,
    corpo: bytes,
    contentType: "text/plain; charset=utf-8",
    cacheControl: "public, max-age=3600",
  });
  opcoes.estadoOrq.cache_estado_tempo_real.checksum_sha256_licenca_dinamico =
    sha;
  return true;
}

interface EpisodioAlertaInterno {
  uid: string;
  categoria: CategoriaAlertaComunidade_Enum;
  detalhe: string;
  autor_id_publico: string;
  autor_nome_publico: string;
  criado_em: string;
  confirmadores: Set<string>;
  ativo: boolean;
}

/**
 * Consolida deterministicamente todas as interações de um pico em `ComunidadePico`,
 * filtrando contas em carência (preservando encerramentos `alerta_ativo = false`),
 * hidratando nome/avatar vigentes de `public.perfis` e mantendo paridade integral com
 * `_consolidarEpisodiosDeAlerta` do `aresta_app`.
 */
export function consolidarComunidadePico(
  picoId: string,
  geradoEm: string,
  linhasBrutas: ReadonlyArray<LinhaInteracaoComunidadeBanco>,
  perfisPorAutor: ReadonlyMap<string, PerfilPublicoConsolidacao>,
): ComunidadePico {
  const ordenadas = [...linhasBrutas].sort((a, b) => {
    const cmpData = a.criado_em.localeCompare(b.criado_em);
    return cmpData !== 0 ? cmpData : a.id.localeCompare(b.id);
  });

  // Detecta alertas criados exclusivamente por autores em carência de exclusão (PEA-0036)
  const autoresPorAlerta = new Map<string, Set<string>>();
  for (const linha of ordenadas) {
    if (linha.tipo === "ALERTA_SEGURANCA" && linha.alerta_alvo_uid) {
      let autores = autoresPorAlerta.get(linha.alerta_alvo_uid);
      if (!autores) {
        autores = new Set<string>();
        autoresPorAlerta.set(linha.alerta_alvo_uid, autores);
      }
      autores.add(linha.autor_id_publico);
    }
  }
  const alertasExclusivosEmCarencia = new Set<string>();
  for (const [alertaUid, autores] of autoresPorAlerta.entries()) {
    let temEmCarencia = false;
    let temAtivo = false;
    for (const autorId of autores) {
      const perfil = perfisPorAutor.get(autorId);
      if (perfil && perfil.exclusao_agendada_em !== null) {
        temEmCarencia = true;
      } else if (perfil && perfil.exclusao_agendada_em === null) {
        temAtivo = true;
      }
    }
    if (temEmCarencia && !temAtivo) {
      alertasExclusivosEmCarencia.add(alertaUid);
    }
  }

  const linhasPorEscalada = new Map<string, LinhaInteracaoComunidadeBanco[]>();
  for (const linha of ordenadas) {
    const ehEncerramentoAlerta =
      linha.tipo === "CONFIRMACAO_ALERTA" && linha.alerta_ativo === false;
    const alertaOcultoPorCarencia =
      linha.tipo === "CONFIRMACAO_ALERTA" &&
      linha.alerta_alvo_uid != null &&
      alertasExclusivosEmCarencia.has(linha.alerta_alvo_uid);

    if (alertaOcultoPorCarencia) continue;

    if (!ehEncerramentoAlerta) {
      const perfil = perfisPorAutor.get(linha.autor_id_publico);
      if (!perfil || perfil.exclusao_agendada_em !== null) {
        continue;
      }
    }

    let lista = linhasPorEscalada.get(linha.escalada_uid);
    if (!lista) {
      lista = [];
      linhasPorEscalada.set(linha.escalada_uid, lista);
    }
    lista.push(linha);
  }

  const escaladas: ComunidadeEscalada[] = [];
  for (const escaladaUid of [...linhasPorEscalada.keys()].sort()) {
    const eventos = linhasPorEscalada.get(escaladaUid)!;
    const votosPorAutor = new Map<string, VotoGrauComunidade>();
    const comentarios: ComentarioComunidade[] = [];
    const episodios: EpisodioAlertaInterno[] = [];
    const aliasParaPrincipal = new Map<string, string>();

    for (const ev of eventos) {
      if (ev.tipo === "VOTO_GRAU") {
        const estilo = mapearTipoAscensao(ev.tipo_ascensao);
        if (estilo === TipoAscensaoComunidade_Enum.TENTATIVA) continue;
        const temDelta = typeof ev.delta_grau === "number";
        const temGrau = typeof ev.grau_sugerido === "number";
        if (!temDelta && !temGrau) continue;
        votosPorAutor.set(ev.autor_id_publico, {
          autor_id_publico: ev.autor_id_publico,
          delta_grau: temDelta ? ev.delta_grau! : undefined,
          grau_sugerido: temGrau ? ev.grau_sugerido! : undefined,
          tipo_ascensao: estilo,
          criado_em: ev.criado_em,
        });
      } else if (ev.tipo === "COMENTARIO") {
        const texto = (ev.texto_comentario ?? "").trim();
        if (texto.length === 0) continue;
        const perfil = perfisPorAutor.get(ev.autor_id_publico)!;
        comentarios.push({
          uid: ev.id,
          autor_id_publico: ev.autor_id_publico,
          autor_nome_publico: perfil.autor_nome_publico,
          autor_avatar_url: (perfil.avatar_url ?? "").trim(),
          tipo_ascensao: mapearTipoAscensao(ev.tipo_ascensao),
          texto,
          criado_em: ev.criado_em,
        });
      } else if (ev.tipo === "ALERTA_SEGURANCA") {
        const categoria = mapearCategoriaAlerta(ev.categoria_alerta);
        const alertaUid = (ev.alerta_alvo_uid ?? "").trim();
        if (
          categoria === CategoriaAlertaComunidade_Enum.INDEFINIDO ||
          alertaUid.length === 0
        ) {
          continue;
        }
        const detalhe = (ev.texto_comentario ?? "").trim();
        const perfil = perfisPorAutor.get(ev.autor_id_publico)!;
        const existente = episodios.find(
          (ep) => ep.ativo && ep.categoria === categoria,
        );
        if (existente) {
          aliasParaPrincipal.set(alertaUid, existente.uid);
          existente.confirmadores.add(ev.autor_id_publico);
          if (detalhe.length > 0) {
            existente.detalhe = detalhe;
          }
        } else {
          aliasParaPrincipal.set(alertaUid, alertaUid);
          episodios.push({
            uid: alertaUid,
            categoria,
            detalhe,
            autor_id_publico: ev.autor_id_publico,
            autor_nome_publico: perfil.autor_nome_publico,
            criado_em: ev.criado_em,
            confirmadores: new Set<string>([ev.autor_id_publico]),
            ativo: true,
          });
        }
      } else if (ev.tipo === "CONFIRMACAO_ALERTA") {
        const alvoBruto = (ev.alerta_alvo_uid ?? "").trim();
        if (alvoBruto.length === 0 || typeof ev.alerta_ativo !== "boolean") {
          continue;
        }
        const alvoUid = aliasParaPrincipal.get(alvoBruto) ?? alvoBruto;
        let alvoEpisodio: EpisodioAlertaInterno | undefined;
        for (let i = episodios.length - 1; i >= 0; i--) {
          if (episodios[i].ativo && episodios[i].uid === alvoUid) {
            alvoEpisodio = episodios[i];
            break;
          }
        }
        if (!alvoEpisodio) continue;
        if (ev.alerta_ativo) {
          alvoEpisodio.confirmadores.add(ev.autor_id_publico);
        } else {
          alvoEpisodio.ativo = false;
        }
      }
    }

    const votosOrdenados = [...votosPorAutor.values()].sort((a, b) =>
      a.autor_id_publico.localeCompare(b.autor_id_publico)
    );
    const comentariosOrdenados = comentarios.sort((a, b) => {
      const cmp = b.criado_em.localeCompare(a.criado_em);
      return cmp !== 0 ? cmp : a.uid.localeCompare(b.uid);
    });
    const alertasAtivos: AlertaAtivoComunidade[] = episodios
      .filter((ep) => ep.ativo)
      .reverse()
      .map((ep) => ({
        uid: ep.uid,
        categoria: ep.categoria,
        detalhe: ep.detalhe,
        autor_id_publico: ep.autor_id_publico,
        autor_nome_publico: ep.autor_nome_publico,
        criado_em: ep.criado_em,
        confirmadores_uids: [...ep.confirmadores].sort(),
      }));

    if (
      votosOrdenados.length > 0 ||
      comentariosOrdenados.length > 0 ||
      alertasAtivos.length > 0
    ) {
      escaladas.push({
        escalada_uid: escaladaUid,
        votos_grau: votosOrdenados,
        comentarios: comentariosOrdenados,
        alertas_ativos: alertasAtivos,
      });
    }
  }

  return {
    pico_id: picoId,
    gerado_em: geradoEm,
    escaladas,
  };
}

async function listarPicosPendentesSupabase(
  supabaseUrl: string,
  chaveServiceRole: string,
  limite: number,
  fetchFn: typeof fetch,
): Promise<PicoComunidadePendente[]> {
  const url =
    `${supabaseUrl}${ROTA_PICOS_COMUNIDADE_PENDENTES}?select=pico_id,marcado_em&order=marcado_em.asc,pico_id.asc&limit=${limite}`;
  const resp = await fetchFn(url, {
    method: "GET",
    headers: cabecalhosServiceRole(chaveServiceRole),
    signal: AbortSignal.timeout(TIMEOUT_CONSULTA_COMUNIDADE_MS),
  });
  if (!resp.ok) {
    throw new Error(
      `Falha ao consultar ${ROTA_PICOS_COMUNIDADE_PENDENTES}: HTTP ${resp.status} ${await resp.text()}`,
    );
  }
  return (await resp.json()) as PicoComunidadePendente[];
}

async function listarTodasInteracoesDoPicoPaginado(
  supabaseUrl: string,
  chaveServiceRole: string,
  picoId: string,
  fetchFn: typeof fetch,
): Promise<LinhaInteracaoComunidadeBanco[]> {
  const todas: LinhaInteracaoComunidadeBanco[] = [];
  let inicio = 0;
  while (true) {
    const fim = inicio + TAMANHO_PAGINA_INTERACOES - 1;
    const url =
      `${supabaseUrl}${ROTA_LISTAR_INTERACOES_COMUNIDADE}?select=*&pico_id=eq.${
        encodeURIComponent(picoId)
      }&order=criado_em.asc,id.asc`;
    const resp = await fetchFn(url, {
      method: "GET",
      headers: cabecalhosServiceRole(chaveServiceRole, {
        Range: `${inicio}-${fim}`,
        "Range-Unit": "items",
      }),
      signal: AbortSignal.timeout(TIMEOUT_CONSULTA_COMUNIDADE_MS),
    });
    if (!resp.ok) {
      throw new Error(
        `Falha ao ler ${ROTA_LISTAR_INTERACOES_COMUNIDADE} (pico=${picoId}, faixa=${inicio}-${fim}): HTTP ${resp.status} ${await resp.text()}`,
      );
    }
    const pagina = (await resp.json()) as LinhaInteracaoComunidadeBanco[];
    todas.push(...pagina);
    if (pagina.length < TAMANHO_PAGINA_INTERACOES) {
      break;
    }
    inicio += TAMANHO_PAGINA_INTERACOES;
  }
  return todas;
}

async function buscarPerfisPorAutoresEmLotes(
  supabaseUrl: string,
  chaveServiceRole: string,
  autoresUids: ReadonlyArray<string>,
  fetchFn: typeof fetch,
): Promise<Map<string, PerfilPublicoConsolidacao>> {
  const resultado = new Map<string, PerfilPublicoConsolidacao>();
  const unicos = [
    ...new Set(
      autoresUids.filter((a) => a && a !== AUTOR_ID_SISTEMA_DESVINCULADO),
    ),
  ].sort();

  for (let i = 0; i < unicos.length; i += TAMANHO_LOTE_PERFIS) {
    const lote = unicos.slice(i, i + TAMANHO_LOTE_PERFIS);
    const filtroIn = lote.map(encodeURIComponent).join(",");
    const url =
      `${supabaseUrl}${ROTA_CONSULTAR_PERFIS}?select=autor_id_publico,autor_nome_publico,avatar_url,exclusao_agendada_em&autor_id_publico=in.(${filtroIn})`;
    const resp = await fetchFn(url, {
      method: "GET",
      headers: cabecalhosServiceRole(chaveServiceRole),
      signal: AbortSignal.timeout(TIMEOUT_CONSULTA_COMUNIDADE_MS),
    });
    if (!resp.ok) {
      throw new Error(
        `Falha ao hidratar ${ROTA_CONSULTAR_PERFIS} (lote=${lote.length}): HTTP ${resp.status} ${await resp.text()}`,
      );
    }
    const linhas = (await resp.json()) as PerfilPublicoConsolidacao[];
    for (const perfil of linhas) {
      resultado.set(perfil.autor_id_publico, perfil);
    }
  }
  return resultado;
}

/**
 * Processa até `50` picos pendentes em `public.picos_comunidade_pendentes`, publicando ou
 * removendo `v1/picos/{pico_id}/comunidade.{binarypb,yaml}` no R2 sob isolamento de falhas
 * e reportando erros individuais imediatamente ao Sentry.
 */
export async function publicarComunidadePicosPendentes(
  opcoes: OpcoesPublicarComunidadePicos,
): Promise<ResultadoPublicacaoComunidade> {
  const fetchFn = opcoes.fetchFn ?? fetch;
  const limite = opcoes.limitePicos ?? LIMITE_PICOS_COMUNIDADE_POR_TICK;
  const servicoSentry = opcoes.servicoSentry ?? NOME_SERVICO_SENTRY_PADRAO;
  const pendentes = await listarPicosPendentesSupabase(
    opcoes.supabaseUrl,
    opcoes.chaveServiceRole,
    limite,
    fetchFn,
  );

  let picosProcessados = 0;
  let picosPublicados = 0;
  let picosRemovidos = 0;
  let picosSemMudanca = 0;
  let falhas = 0;
  const picosConfirmadosParaLimparFila: PicoComunidadePendente[] = [];

  for (const pendencia of pendentes) {
    if (!opcoes.guardaOrcamento.possuiOrcamento()) {
      break;
    }
    const { pico_id: picoId } = pendencia;
    picosProcessados++;

    try {
      if (!opcoes.picosOficiais.has(picoId)) {
        const estadoExistente = opcoes.estadoOrq.estado_picos[picoId];
        if (estadoExistente?.checksum_sha256_comunidade_publicado) {
          await Promise.all([
            opcoes.publicadorR2.removerObjeto({
              bucket: opcoes.bucketDinamico,
              chave: chaveComunidadeBinariaR2(picoId),
            }),
            opcoes.publicadorR2.removerObjeto({
              bucket: opcoes.bucketDinamico,
              chave: chaveComunidadeYamlR2(picoId),
            }),
          ]);
          limparEstadoComunidadePico(estadoExistente);
          picosRemovidos++;
        } else {
          picosSemMudanca++;
        }
        await relatarErroSentry(
          new Error(
            `pico_id '${picoId}' em picos_comunidade_pendentes não consta no catálogo oficial; artefato comunitário ignorado/limpo.`,
          ),
          {
            dsn: opcoes.dsnSentry,
            servico: servicoSentry,
            ambiente: opcoes.ambienteSentry ?? "producao",
            nivel: "warning",
            fingerprint: ["publicador-comunidade-pico-fora-catalogo", picoId],
            tags: { origem: "publicador_comunidade_dinamico", pico_id: picoId },
          },
          opcoes.relatorSentry,
        );
        picosConfirmadosParaLimparFila.push(pendencia);
        continue;
      }

      const linhas = await listarTodasInteracoesDoPicoPaginado(
        opcoes.supabaseUrl,
        opcoes.chaveServiceRole,
        picoId,
        fetchFn,
      );
      const perfisPorAutor = await buscarPerfisPorAutoresEmLotes(
        opcoes.supabaseUrl,
        opcoes.chaveServiceRole,
        linhas.map((l) => l.autor_id_publico),
        fetchFn,
      );

      const comunidadeConteudo = consolidarComunidadePico(
        picoId,
        "",
        linhas,
        perfisPorAutor,
      );
      const ep = garantirEstadoPicoBase(opcoes.estadoOrq, picoId);

      if (comunidadeConteudo.escaladas.length === 0) {
        if (ep.checksum_sha256_comunidade_publicado) {
          await Promise.all([
            opcoes.publicadorR2.removerObjeto({
              bucket: opcoes.bucketDinamico,
              chave: chaveComunidadeBinariaR2(picoId),
            }),
            opcoes.publicadorR2.removerObjeto({
              bucket: opcoes.bucketDinamico,
              chave: chaveComunidadeYamlR2(picoId),
            }),
          ]);
          limparEstadoComunidadePico(ep);
          picosRemovidos++;
        } else {
          picosSemMudanca++;
        }
        picosConfirmadosParaLimparFila.push(pendencia);
        continue;
      }

      const checksumConteudo = await calcularSha256Hex(
        codificarComunidadePico(comunidadeConteudo),
      );
      if (
        ep.checksum_sha256_comunidade_conteudo === checksumConteudo &&
        ep.checksum_sha256_comunidade_publicado
      ) {
        picosSemMudanca++;
        picosConfirmadosParaLimparFila.push(pendencia);
        continue;
      }

      const comunidadePublicada: ComunidadePico = {
        ...comunidadeConteudo,
        gerado_em: opcoes.geradoEm,
      };
      const bytesBinario = codificarComunidadePico(comunidadePublicada);
      const checksumPublicado = await calcularSha256Hex(bytesBinario);
      const bytesYaml = serializarComunidadePicoParaYaml(comunidadePublicada);

      await Promise.all([
        opcoes.publicadorR2.publicarObjeto({
          bucket: opcoes.bucketDinamico,
          chave: chaveComunidadeBinariaR2(picoId),
          corpo: bytesBinario,
          contentType: "application/x-protobuf",
          cacheControl: "public, max-age=300",
        }),
        opcoes.publicadorR2.publicarObjeto({
          bucket: opcoes.bucketDinamico,
          chave: chaveComunidadeYamlR2(picoId),
          corpo: bytesYaml,
          contentType: "application/yaml; charset=utf-8",
          cacheControl: "public, max-age=300",
        }),
      ]);

      // Atualiza checksums comunitários somente após HTTP 200 confirmado no R2,
      // sem nunca sobrescrever `ep.atualizado_em` do clima.
      ep.checksum_sha256_comunidade_publicado = checksumPublicado;
      ep.checksum_sha256_comunidade_conteudo = checksumConteudo;
      ep.comunidade_atualizado_em = opcoes.geradoEm;
      picosPublicados++;
      picosConfirmadosParaLimparFila.push(pendencia);
    } catch (erroPico) {
      falhas++;
      await relatarErroSentry(
        erroPico,
        {
          dsn: opcoes.dsnSentry,
          servico: servicoSentry,
          ambiente: opcoes.ambienteSentry ?? "producao",
          nivel: "error",
          fingerprint: ["publicador-comunidade-falha-pico", picoId],
          tags: { origem: "publicador_comunidade_dinamico", pico_id: picoId },
        },
        opcoes.relatorSentry,
      );
    }
  }

  return {
    picosProcessados,
    picosPublicados,
    picosRemovidos,
    picosSemMudanca,
    falhas,
    picosConfirmadosParaLimparFila,
  };
}

/**
 * Remove condicionalmente de `public.picos_comunidade_pendentes` apenas linhas já confirmadas
 * com `marcado_em <= marcado_em_lido`, preservando mutações concorrentes gravadas durante o tick.
 */
export async function limparPicosComunidadeConfirmados(
  opcoes: OpcoesLimparPicosConfirmados,
): Promise<void> {
  if (opcoes.picosConfirmados.length === 0) return;
  const fetchFn = opcoes.fetchFn ?? fetch;

  for (const pendencia of opcoes.picosConfirmados) {
    const query = new URLSearchParams({
      pico_id: `eq.${pendencia.pico_id}`,
      marcado_em: `lte.${pendencia.marcado_em}`,
    });
    const resp = await fetchFn(
      `${opcoes.supabaseUrl}${ROTA_PICOS_COMUNIDADE_PENDENTES}?${query.toString()}`,
      {
        method: "DELETE",
        headers: cabecalhosServiceRole(opcoes.chaveServiceRole, {
          Prefer: "return=minimal",
        }),
        signal: AbortSignal.timeout(TIMEOUT_CONSULTA_COMUNIDADE_MS),
      },
    );
    if (!resp.ok) {
      throw new Error(
        `Falha ao limpar pendência comunitária (pico=${pendencia.pico_id}): HTTP ${resp.status} ${await resp.text()}`,
      );
    }
    await resp.body?.cancel();
  }
}
