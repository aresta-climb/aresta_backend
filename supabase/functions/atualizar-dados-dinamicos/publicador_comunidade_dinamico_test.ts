// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  assert,
  assertEquals,
  assertFalse,
  assertStringIncludes,
} from "@std/assert";
import { AUTOR_ID_SISTEMA_DESVINCULADO } from "../../../aresta_api/openapi/generated/ts/identidade_perfil.ts";
import {
  CategoriaAlertaComunidade_Enum,
  decodificarComunidadePico,
  TipoAscensaoComunidade_Enum,
} from "../../../aresta_api/proto/generated/ts/dinamico.ts";
import { RelatorSentryFake } from "../compartilhado/relator_sentry_fake.ts";
import { criarEstadoOrquestradorVazio } from "./cliente_estado_orquestrador.ts";
import {
  consolidarComunidadePico,
  garantirLicencaDinamicoPublicada,
  limparPicosComunidadeConfirmados,
  type LinhaInteracaoComunidadeBanco,
  type PerfilPublicoConsolidacao,
  publicarComunidadePicosPendentes,
  TEXTO_LICENCA_DINAMICO,
} from "./publicador_comunidade_dinamico.ts";
import { PublicadorR2Fake } from "./publicador_r2_fake.ts";
import { GuardaOrcamentoExecucao } from "./registro_fontes_clima.ts";

Deno.test("publicador_comunidade_dinamico: TEXTO_LICENCA_DINAMICO e garantirLicencaDinamicoPublicada publicam LICENCA.txt bipartido apenas quando checksum muda", async () => {
  assertStringIncludes(
    TEXTO_LICENCA_DINAMICO,
    "https://opendatacommons.org/licenses/odbl/1-0/",
  );
  assertStringIncludes(
    TEXTO_LICENCA_DINAMICO,
    "Contém dados comunitários do Aresta Climb (arestaclimb.com), disponibilizados sob licença ODbL 1.0.",
  );
  assertStringIncludes(TEXTO_LICENCA_DINAMICO, "comunidade.binarypb");
  assertStringIncludes(TEXTO_LICENCA_DINAMICO, "comunidade.yaml");
  assertFalse(TEXTO_LICENCA_DINAMICO.includes("previsao."));
  assertStringIncludes(TEXTO_LICENCA_DINAMICO, "v1/indice.");
  assertStringIncludes(TEXTO_LICENCA_DINAMICO, "v1/sem_wn3/indice.");
  assertStringIncludes(TEXTO_LICENCA_DINAMICO, "v2/consenso/*");
  for (const fonte of [
    "ECMWF IFS/AIFS",
    "Open-Meteo",
    "NOAA/NCEP GFS/AIGFS/GEFS/HGEFS",
    "DWD ICON/AICON",
    "UKMO Global 10 km",
    "MET Norway (CC BY 4.0)",
    "Google DeepMind WeatherNext 3",
    "Google DeepMind PARDIG-NRT",
    "CPTEC/INPE MERGE",
    "NASA GPM IMERG",
    "NOAA GOES-19 GLM",
    "CEMADEN",
    "INMET",
    "RainViewer",
    "NASA FIRMS/INPE",
  ]) {
    assertStringIncludes(TEXTO_LICENCA_DINAMICO, fonte);
  }

  const r2 = new PublicadorR2Fake();
  const estado = criarEstadoOrquestradorVazio();

  const pub1 = await garantirLicencaDinamicoPublicada({
    bucketDinamico: "aresta-dinamico",
    estadoOrq: estado,
    publicadorR2: r2,
  });
  assertEquals(pub1, true);
  assertEquals(r2.publicacoes.length, 1);
  const obj = r2.obterObjeto("aresta-dinamico", "LICENCA.txt");
  assert(obj !== undefined);
  assertEquals(obj.contentType, "text/plain; charset=utf-8");
  assertEquals(new TextDecoder().decode(obj.corpo), TEXTO_LICENCA_DINAMICO);
  assert(
    typeof estado.cache_estado_tempo_real.checksum_sha256_licenca_dinamico ===
      "string",
  );

  // Segunda chamada sem alteração não reescreve no R2
  const pub2 = await garantirLicencaDinamicoPublicada({
    bucketDinamico: "aresta-dinamico",
    estadoOrq: estado,
    publicadorR2: r2,
  });
  assertEquals(pub2, false);
  assertEquals(r2.publicacoes.length, 1);
});

Deno.test("publicador_comunidade_dinamico: consolidarComunidadePico preserva delta_grau = 0, ignora TENTATIVA, hidrata perfis vigentes e omite contas em carência", () => {
  const perfis = new Map<string, PerfilPublicoConsolidacao>([
    [
      "AUT00000000001",
      {
        autor_id_publico: "AUT00000000001",
        autor_nome_publico: "Ana Atualizada",
        avatar_url: "https://media.arestaclimb.com/perfil/AUT00000000001/v2.webp",
        exclusao_agendada_em: null,
      },
    ],
    [
      "AUT00000000002",
      {
        autor_id_publico: "AUT00000000002",
        autor_nome_publico: "Bruno Em Carencia",
        avatar_url: null,
        exclusao_agendada_em: "2026-12-31T00:00:00Z",
      },
    ],
    [
      "AUT00000000003",
      {
        autor_id_publico: "AUT00000000003",
        autor_nome_publico: "Carla Ativa",
        avatar_url: null,
        exclusao_agendada_em: null,
      },
    ],
  ]);

  const linhas: LinhaInteracaoComunidadeBanco[] = [
    // Voto antigo de Ana (+1) sobrescrito por voto mais recente (delta_grau = 0 explícito)
    {
      id: "id-1",
      pico_id: "br_mg_cipo",
      escalada_uid: "ESC00000000001",
      autor_id_publico: "AUT00000000001",
      autor_nome_publico: "Ana Antiga",
      tipo: "VOTO_GRAU",
      delta_grau: 1,
      tipo_ascensao: 2,
      criado_em: "2026-12-24T10:00:00Z",
    },
    {
      id: "id-2",
      pico_id: "br_mg_cipo",
      escalada_uid: "ESC00000000001",
      autor_id_publico: "AUT00000000001",
      autor_nome_publico: "Ana Antiga",
      tipo: "VOTO_GRAU",
      delta_grau: 0,
      grau_sugerido: null,
      tipo_ascensao: 1,
      criado_em: "2026-12-24T10:05:00Z",
    },
    // Voto com tipo_ascensao = 4 (TENTATIVA) deve ser ignorado
    {
      id: "id-3",
      pico_id: "br_mg_cipo",
      escalada_uid: "ESC00000000001",
      autor_id_publico: "AUT00000000003",
      autor_nome_publico: "Carla Ativa",
      tipo: "VOTO_GRAU",
      delta_grau: -1,
      tipo_ascensao: 4,
      criado_em: "2026-12-24T10:06:00Z",
    },
    // Voto de autor em carência deve ser omitido
    {
      id: "id-4",
      pico_id: "br_mg_cipo",
      escalada_uid: "ESC00000000001",
      autor_id_publico: "AUT00000000002",
      autor_nome_publico: "Bruno Em Carencia",
      tipo: "VOTO_GRAU",
      delta_grau: 2,
      criado_em: "2026-12-24T10:07:00Z",
    },
    // Comentário de Ana hidratado com nome/avatar atual de perfis
    {
      id: "com-1",
      pico_id: "br_mg_cipo",
      escalada_uid: "ESC00000000001",
      autor_id_publico: "AUT00000000001",
      autor_nome_publico: "Ana Antiga",
      autor_avatar_url: "https://media.arestaclimb.com/velho.webp",
      tipo: "COMENTARIO",
      texto_comentario: "  Beta atualizado  ",
      tipo_ascensao: 3,
      criado_em: "2026-12-24T10:10:00Z",
    },
    // Linha órfã de autor sem perfil em public.perfis é descartada
    {
      id: "com-orfao",
      pico_id: "br_mg_cipo",
      escalada_uid: "ESC00000000001",
      autor_id_publico: "AUT99999999999",
      autor_nome_publico: "Fantasma",
      tipo: "COMENTARIO",
      texto_comentario: "Nao deve aparecer",
      criado_em: "2026-12-24T10:11:00Z",
    },
    // Escalada 2: alerta criado por Ana, encerrado por Bruno em carência -> encerramento preservado e escalada vazia omitida!
    {
      id: "alt-enc-1",
      pico_id: "br_mg_cipo",
      escalada_uid: "ESC00000000002",
      autor_id_publico: "AUT00000000001",
      autor_nome_publico: "Ana",
      tipo: "ALERTA_SEGURANCA",
      categoria_alerta: "FAUNA",
      alerta_alvo_uid: "ALTENCERRADO01",
      criado_em: "2026-12-24T09:00:00Z",
    },
    {
      id: "alt-enc-2",
      pico_id: "br_mg_cipo",
      escalada_uid: "ESC00000000002",
      autor_id_publico: "AUT00000000002",
      autor_nome_publico: "Bruno",
      tipo: "CONFIRMACAO_ALERTA",
      alerta_alvo_uid: "ALTENCERRADO01",
      alerta_ativo: false,
      criado_em: "2026-12-24T09:30:00Z",
    },
    // Escalada 3: alerta criado por Carla, encerrado por sentinela Sistema -> encerramento preservado e escalada omitida!
    {
      id: "alt-sys-1",
      pico_id: "br_mg_cipo",
      escalada_uid: "ESC00000000003",
      autor_id_publico: "AUT00000000003",
      autor_nome_publico: "Carla",
      tipo: "ALERTA_SEGURANCA",
      categoria_alerta: "PROTECAO_PRECARIA",
      alerta_alvo_uid: "ALTSISTEMA0001",
      criado_em: "2026-12-24T09:00:00Z",
    },
    {
      id: "alt-sys-2",
      pico_id: "br_mg_cipo",
      escalada_uid: "ESC00000000003",
      autor_id_publico: AUTOR_ID_SISTEMA_DESVINCULADO,
      autor_nome_publico: "Sistema",
      tipo: "CONFIRMACAO_ALERTA",
      alerta_alvo_uid: "ALTSISTEMA0001",
      alerta_ativo: false,
      criado_em: "2026-12-24T09:40:00Z",
    },
  ];

  const comunidade = consolidarComunidadePico(
    "br_mg_cipo",
    "2026-12-24T12:00:00Z",
    linhas,
    perfis,
  );
  assertEquals(comunidade.pico_id, "br_mg_cipo");
  assertEquals(comunidade.escaladas.length, 1);
  const esc = comunidade.escaladas[0];
  assertEquals(esc.escalada_uid, "ESC00000000001");
  assertEquals(esc.votos_grau, [
    {
      autor_id_publico: "AUT00000000001",
      delta_grau: 0,
      grau_sugerido: undefined,
      tipo_ascensao: TipoAscensaoComunidade_Enum.A_VISTA,
      criado_em: "2026-12-24T10:05:00Z",
    },
  ]);
  assertEquals(esc.comentarios, [
    {
      uid: "com-1",
      autor_id_publico: "AUT00000000001",
      autor_nome_publico: "Ana Atualizada",
      autor_avatar_url:
        "https://media.arestaclimb.com/perfil/AUT00000000001/v2.webp",
      tipo_ascensao: TipoAscensaoComunidade_Enum.TRABALHADO,
      texto: "Beta atualizado",
      criado_em: "2026-12-24T10:10:00Z",
    },
  ]);
  assertEquals(esc.alertas_ativos, []);
});

Deno.test("publicador_comunidade_dinamico: funde alertas concorrentes na mesma categoria via alias, aplica detalhe mais recente e ordena confirmadores", () => {
  const perfis = new Map<string, PerfilPublicoConsolidacao>([
    [
      "AUT00000000001",
      {
        autor_id_publico: "AUT00000000001",
        autor_nome_publico: "Ana",
        avatar_url: null,
        exclusao_agendada_em: null,
      },
    ],
    [
      "AUT00000000002",
      {
        autor_id_publico: "AUT00000000002",
        autor_nome_publico: "Bruno",
        avatar_url: null,
        exclusao_agendada_em: null,
      },
    ],
    [
      "AUT00000000003",
      {
        autor_id_publico: "AUT00000000003",
        autor_nome_publico: "Carla",
        avatar_url: null,
        exclusao_agendada_em: null,
      },
    ],
  ]);

  const linhas: LinhaInteracaoComunidadeBanco[] = [
    {
      id: "a1",
      pico_id: "br_mg_cipo",
      escalada_uid: "ESC00000000001",
      autor_id_publico: "AUT00000000002",
      autor_nome_publico: "Bruno",
      tipo: "ALERTA_SEGURANCA",
      categoria_alerta: "FAUNA",
      alerta_alvo_uid: "ALTPRINCIPAL01",
      texto_comentario: "Abelhas na base",
      criado_em: "2026-12-24T08:00:00Z",
    },
    // Alerta concorrente na mesma categoria funde em ALTPRINCIPAL01 e atualiza detalhe
    {
      id: "a2",
      pico_id: "br_mg_cipo",
      escalada_uid: "ESC00000000001",
      autor_id_publico: "AUT00000000001",
      autor_nome_publico: "Ana",
      tipo: "ALERTA_SEGURANCA",
      categoria_alerta: "FAUNA",
      alerta_alvo_uid: "ALTALIAS000001",
      texto_comentario: "Abelhas no crux tambem",
      criado_em: "2026-12-24T08:10:00Z",
    },
    // Confirmação sobre o alias resolve para o episódio principal
    {
      id: "c1",
      pico_id: "br_mg_cipo",
      escalada_uid: "ESC00000000001",
      autor_id_publico: "AUT00000000003",
      autor_nome_publico: "Carla",
      tipo: "CONFIRMACAO_ALERTA",
      alerta_alvo_uid: "ALTALIAS000001",
      alerta_ativo: true,
      criado_em: "2026-12-24T08:20:00Z",
    },
    // Segundo alerta mais recente em outra categoria deve aparecer primeiro
    {
      id: "a3",
      pico_id: "br_mg_cipo",
      escalada_uid: "ESC00000000001",
      autor_id_publico: "AUT00000000003",
      autor_nome_publico: "Carla",
      tipo: "ALERTA_SEGURANCA",
      categoria_alerta: "EXPOSICAO_E4_MAIS",
      alerta_alvo_uid: "ALTEXPO0000001",
      criado_em: "2026-12-24T09:00:00Z",
    },
  ];

  const comunidade = consolidarComunidadePico(
    "br_mg_cipo",
    "2026-12-24T12:00:00Z",
    linhas,
    perfis,
  );
  const alertas = comunidade.escaladas[0].alertas_ativos;
  assertEquals(alertas.length, 2);
  assertEquals(alertas[0].uid, "ALTEXPO0000001");
  assertEquals(alertas[0].categoria, CategoriaAlertaComunidade_Enum.EXPOSICAO_E4_MAIS);
  assertEquals(alertas[1].uid, "ALTPRINCIPAL01");
  assertEquals(alertas[1].detalhe, "Abelhas no crux tambem");
  assertEquals(alertas[1].confirmadores_uids, [
    "AUT00000000001",
    "AUT00000000002",
    "AUT00000000003",
  ]);
});

Deno.test("publicador_comunidade_dinamico: pagina >1000 linhas, publica binarypb + yaml sem tocar atualizado_em, pula sem mudanca, remove zerado/orfao e isola falha no Sentry", async () => {
  const r2 = new PublicadorR2Fake();
  const sentry = new RelatorSentryFake();
  const estado = criarEstadoOrquestradorVazio();
  estado.estado_picos["br_mg_cipo"] = {
    atualizado_em: "2026-12-24T06:00:00Z",
    alertas_atualizados_em: "",
    alertas_inmet: [],
  };
  estado.estado_picos["br_rj_zerado"] = {
    checksum_sha256_comunidade_publicado: "2".repeat(64),
    checksum_sha256_comunidade_conteudo: "3".repeat(64),
    comunidade_atualizado_em: "2026-12-24T05:00:00Z",
    atualizado_em: "2026-12-24T05:00:00Z",
    alertas_atualizados_em: "",
    alertas_inmet: [],
  };
  estado.estado_picos["pico_removido_catalogo"] = {
    checksum_sha256_comunidade_publicado: "4".repeat(64),
    checksum_sha256_comunidade_conteudo: "5".repeat(64),
    atualizado_em: "",
    alertas_atualizados_em: "",
    alertas_inmet: [],
  };

  // Pre-popula objetos que devem ser removidos
  await r2.publicarObjeto({
    bucket: "aresta-dinamico",
    chave: "v1/picos/br_rj_zerado/comunidade.binarypb",
    corpo: new Uint8Array([1]),
    contentType: "application/x-protobuf",
  });
  await r2.publicarObjeto({
    bucket: "aresta-dinamico",
    chave: "v1/picos/br_rj_zerado/comunidade.yaml",
    corpo: new Uint8Array([1]),
    contentType: "application/yaml; charset=utf-8",
  });
  r2.falharNaChave(
    "v1/picos/br_sp_falha/comunidade.binarypb",
    "Erro simulado R2 no pico falha",
  );

  // 1002 linhas em br_mg_cipo para forçar 2 páginas (1000 + 2)
  const linhasCipo: LinhaInteracaoComunidadeBanco[] = Array.from(
    { length: 1002 },
    (_, i) => ({
      id: `id-${String(i).padStart(4, "0")}`,
      pico_id: "br_mg_cipo",
      escalada_uid: "ESC00000000001",
      autor_id_publico: "AUT00000000001",
      autor_nome_publico: "Ana",
      tipo: "VOTO_GRAU",
      delta_grau: i === 1001 ? 0 : 1,
      criado_em: `2026-12-24T10:${String(Math.floor(i / 60)).padStart(2, "0")}:${
        String(i % 60).padStart(2, "0")
      }Z`,
    }),
  );

  const deletadosFila: string[] = [];
  const fetchSimulado: typeof fetch = (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    const metodo = init?.method ?? "GET";
    if (url.pathname === "/rest/v1/picos_comunidade_pendentes" && metodo === "GET") {
      return Promise.resolve(
        new Response(
          JSON.stringify([
            { pico_id: "br_mg_cipo", marcado_em: "2026-12-24T11:50:00Z" },
            { pico_id: "br_rj_zerado", marcado_em: "2026-12-24T11:51:00Z" },
            { pico_id: "pico_removido_catalogo", marcado_em: "2026-12-24T11:52:00Z" },
            { pico_id: "br_sp_falha", marcado_em: "2026-12-24T11:53:00Z" },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }
    if (url.pathname === "/rest/v1/picos_comunidade_pendentes" && metodo === "DELETE") {
      deletadosFila.push(url.search);
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    if (url.pathname === "/rest/v1/interacoes_comunidade") {
      const picoFiltro = url.searchParams.get("pico_id");
      const range = new Headers(init?.headers).get("Range") ?? "0-999";
      const [ini, fim] = range.split("-").map((n) => Number.parseInt(n, 10));
      if (picoFiltro === "eq.br_mg_cipo") {
        return Promise.resolve(
          new Response(JSON.stringify(linhasCipo.slice(ini, fim + 1)), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      if (picoFiltro === "eq.br_sp_falha") {
        return Promise.resolve(
          new Response(
            JSON.stringify([
              {
                id: "f1",
                pico_id: "br_sp_falha",
                escalada_uid: "ESC00000000009",
                autor_id_publico: "AUT00000000001",
                autor_nome_publico: "Ana",
                tipo: "COMENTARIO",
                texto_comentario: "Vai falhar no R2",
                criado_em: "2026-12-24T11:00:00Z",
              },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response("[]", {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }
    if (url.pathname === "/rest/v1/perfis") {
      return Promise.resolve(
        new Response(
          JSON.stringify([
            {
              autor_id_publico: "AUT00000000001",
              autor_nome_publico: "Ana",
              avatar_url: null,
              exclusao_agendada_em: null,
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }
    return Promise.resolve(new Response("Not found", { status: 404 }));
  };

  const res = await publicarComunidadePicosPendentes({
    supabaseUrl: "https://teste.supabase.co",
    chaveServiceRole: "srv-key",
    bucketDinamico: "aresta-dinamico",
    geradoEm: "2026-12-24T12:00:00Z",
    picosOficiais: new Set(["br_mg_cipo", "br_rj_zerado", "br_sp_falha"]),
    estadoOrq: estado,
    publicadorR2: r2,
    guardaOrcamento: new GuardaOrcamentoExecucao(),
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
    ambienteSentry: "teste",
    fetchFn: fetchSimulado,
  });

  assertEquals(res.picosProcessados, 4);
  assertEquals(res.picosPublicados, 1);
  assertEquals(res.picosRemovidos, 2);
  assertEquals(res.picosSemMudanca, 0);
  assertEquals(res.falhas, 1);
  assertEquals(
    res.picosConfirmadosParaLimparFila.map((p) => p.pico_id),
    ["br_mg_cipo", "br_rj_zerado", "pico_removido_catalogo"],
  );

  // atualizado_em do clima em br_mg_cipo permanece intocado!
  assertEquals(estado.estado_picos["br_mg_cipo"].atualizado_em, "2026-12-24T06:00:00Z");
  assertEquals(
    estado.estado_picos["br_mg_cipo"].comunidade_atualizado_em,
    "2026-12-24T12:00:00Z",
  );
  // 1002 linhas paginadas consolidaram voto final delta_grau = 0
  const binCipo = r2.obterObjeto("aresta-dinamico", "v1/picos/br_mg_cipo/comunidade.binarypb");
  assert(binCipo !== undefined);
  assertEquals(binCipo.contentType, "application/x-protobuf");
  const decCipo = decodificarComunidadePico(binCipo.corpo);
  assertEquals(decCipo.escaladas[0].votos_grau[0].delta_grau, 0);

  const yamlCipo = r2.obterObjeto("aresta-dinamico", "v1/picos/br_mg_cipo/comunidade.yaml");
  assert(yamlCipo !== undefined);
  assertEquals(yamlCipo.contentType, "application/yaml; charset=utf-8");

  // Zerado e órfão foram removidos do R2 e tiveram checksums limpos
  assertEquals(r2.obterObjeto("aresta-dinamico", "v1/picos/br_rj_zerado/comunidade.binarypb"), undefined);
  assertEquals(estado.estado_picos["br_rj_zerado"].checksum_sha256_comunidade_publicado, undefined);
  assertEquals(estado.estado_picos["pico_removido_catalogo"].checksum_sha256_comunidade_publicado, undefined);

  // Sentry recebeu 1 warning (pico fora do catálogo) e 1 error (falha R2 em br_sp_falha)
  assertEquals(sentry.eventos.length, 2);

  // Limpeza condicional pós-commit envia marcado_em <= marcado_em_lido apenas para os 3 confirmados
  await limparPicosComunidadeConfirmados({
    supabaseUrl: "https://teste.supabase.co",
    chaveServiceRole: "srv-key",
    picosConfirmados: res.picosConfirmadosParaLimparFila,
    fetchFn: fetchSimulado,
  });
  assertEquals(deletadosFila.length, 3);
  assertStringIncludes(deletadosFila[0], "pico_id=eq.br_mg_cipo");
  assertStringIncludes(deletadosFila[0], "marcado_em=lte.2026-12-24T11%3A50%3A00Z");

  // Segunda rodada sobre br_mg_cipo sem alteração de conteúdo pula reescrita no R2
  const pubAntes = r2.publicacoes.length;
  const resSemMudanca = await publicarComunidadePicosPendentes({
    supabaseUrl: "https://teste.supabase.co",
    chaveServiceRole: "srv-key",
    bucketDinamico: "aresta-dinamico",
    geradoEm: "2026-12-24T12:10:00Z",
    picosOficiais: new Set(["br_mg_cipo"]),
    estadoOrq: estado,
    publicadorR2: r2,
    guardaOrcamento: new GuardaOrcamentoExecucao(),
    fetchFn: (input, init) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      if (url.pathname === "/rest/v1/picos_comunidade_pendentes") {
        return Promise.resolve(
          new Response(
            JSON.stringify([
              { pico_id: "br_mg_cipo", marcado_em: "2026-12-24T12:05:00Z" },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      return fetchSimulado(input, init);
    },
  });
  assertEquals(resSemMudanca.picosSemMudanca, 1);
  assertEquals(resSemMudanca.picosPublicados, 0);
  assertEquals(r2.publicacoes.length, pubAntes);
  assertFalse(resSemMudanca.falhas > 0);
});

Deno.test("publicador_comunidade_dinamico: oculta +1 em alerta exclusivo de autor em carência, ordena múltiplos comentários e ignora payloads incompletos", () => {
  const perfis = new Map<string, PerfilPublicoConsolidacao>([
    [
      "AUT00000000001",
      {
        autor_id_publico: "AUT00000000001",
        autor_nome_publico: "Ana Ativa",
        avatar_url: null,
        exclusao_agendada_em: null,
      },
    ],
    [
      "AUT00000000002",
      {
        autor_id_publico: "AUT00000000002",
        autor_nome_publico: "Bruno Carencia",
        avatar_url: null,
        exclusao_agendada_em: "2026-12-31T00:00:00Z",
      },
    ],
  ]);

  const linhas: LinhaInteracaoComunidadeBanco[] = [
    // Alerta exclusivo de autor em carência + confirmação +1 de Ana (ambos ocultos)
    {
      id: "e1",
      pico_id: "br_mg_cipo",
      escalada_uid: "ESC00000000001",
      autor_id_publico: "AUT00000000002",
      tipo: "ALERTA_SEGURANCA",
      categoria_alerta: "FAUNA",
      alerta_alvo_uid: "ALTEXCLCARENC1",
      criado_em: "2026-12-24T08:00:00Z",
    },
    {
      id: "e2",
      pico_id: "br_mg_cipo",
      escalada_uid: "ESC00000000001",
      autor_id_publico: "AUT00000000001",
      tipo: "CONFIRMACAO_ALERTA",
      alerta_alvo_uid: "ALTEXCLCARENC1",
      alerta_ativo: true,
      criado_em: "2026-12-24T08:05:00Z",
    },
    // Alerta válido ROCHA_AGARRA_INSTAVEL + payloads incompletos descartados com segurança
    {
      id: "e3",
      pico_id: "br_mg_cipo",
      escalada_uid: "ESC00000000001",
      autor_id_publico: "AUT00000000001",
      tipo: "ALERTA_SEGURANCA",
      categoria_alerta: "ROCHA_AGARRA_INSTAVEL",
      alerta_alvo_uid: "ALTROCHA000001",
      criado_em: "2026-12-24T08:10:00Z",
    },
    {
      id: "e4",
      pico_id: "br_mg_cipo",
      escalada_uid: "ESC00000000001",
      autor_id_publico: "AUT00000000001",
      tipo: "ALERTA_SEGURANCA",
      categoria_alerta: null,
      alerta_alvo_uid: "ALTINVAL000001",
      criado_em: "2026-12-24T08:11:00Z",
    },
    {
      id: "e5",
      pico_id: "br_mg_cipo",
      escalada_uid: "ESC00000000001",
      autor_id_publico: "AUT00000000001",
      tipo: "CONFIRMACAO_ALERTA",
      alerta_alvo_uid: null,
      alerta_ativo: true,
      criado_em: "2026-12-24T08:12:00Z",
    },
    {
      id: "e6",
      pico_id: "br_mg_cipo",
      escalada_uid: "ESC00000000001",
      autor_id_publico: "AUT00000000001",
      tipo: "CONFIRMACAO_ALERTA",
      alerta_alvo_uid: "ALTINEXISTENT1",
      alerta_ativo: true,
      criado_em: "2026-12-24T08:13:00Z",
    },
    {
      id: "e7",
      pico_id: "br_mg_cipo",
      escalada_uid: "ESC00000000001",
      autor_id_publico: "AUT00000000001",
      tipo: "VOTO_GRAU",
      delta_grau: null,
      grau_sugerido: null,
      criado_em: "2026-12-24T08:14:00Z",
    },
    {
      id: "e8",
      pico_id: "br_mg_cipo",
      escalada_uid: "ESC00000000001",
      autor_id_publico: "AUT00000000001",
      tipo: "COMENTARIO",
      texto_comentario: "   ",
      criado_em: "2026-12-24T08:15:00Z",
    },
    // Três comentários (dois no mesmo timestamp para validar desempate por uid)
    {
      id: "com-b",
      pico_id: "br_mg_cipo",
      escalada_uid: "ESC00000000001",
      autor_id_publico: "AUT00000000001",
      tipo: "COMENTARIO",
      texto_comentario: "Mesmo instante B",
      criado_em: "2026-12-24T09:00:00Z",
    },
    {
      id: "com-a",
      pico_id: "br_mg_cipo",
      escalada_uid: "ESC00000000001",
      autor_id_publico: "AUT00000000001",
      tipo: "COMENTARIO",
      texto_comentario: "Mesmo instante A",
      criado_em: "2026-12-24T09:00:00Z",
    },
    {
      id: "com-c",
      pico_id: "br_mg_cipo",
      escalada_uid: "ESC00000000001",
      autor_id_publico: "AUT00000000001",
      tipo: "COMENTARIO",
      texto_comentario: "Mais recente",
      criado_em: "2026-12-24T10:00:00Z",
    },
  ];

  const comunidade = consolidarComunidadePico(
    "br_mg_cipo",
    "2026-12-24T12:00:00Z",
    linhas,
    perfis,
  );
  const esc = comunidade.escaladas[0];
  assertEquals(esc.alertas_ativos.length, 1);
  assertEquals(esc.alertas_ativos[0].uid, "ALTROCHA000001");
  assertEquals(
    esc.alertas_ativos[0].categoria,
    CategoriaAlertaComunidade_Enum.ROCHA_AGARRA_INSTAVEL,
  );
  assertEquals(esc.comentarios.map((c) => c.uid), ["com-c", "com-a", "com-b"]);
});

Deno.test("publicador_comunidade_dinamico: interrompe lote no GuardaOrcamento, trata picos vazios sem artefato prévio e propaga falhas HTTP Fail-Fast", async () => {
  const r2 = new PublicadorR2Fake();
  const sentry = new RelatorSentryFake();
  const estado = criarEstadoOrquestradorVazio();

  // Guarda já esgotado interrompe o loop imediatamente sem processar picos
  let tempoMs = 0;
  const guardaEsgotado = new GuardaOrcamentoExecucao({
    limiteWallClockMs: 100,
    agoraMs: () => tempoMs,
  });
  tempoMs = 200;

  const resInterrompido = await publicarComunidadePicosPendentes({
    supabaseUrl: "https://teste.supabase.co",
    chaveServiceRole: "srv-key",
    bucketDinamico: "aresta-dinamico",
    geradoEm: "2026-12-24T12:00:00Z",
    picosOficiais: new Set(["br_mg_cipo"]),
    estadoOrq: estado,
    publicadorR2: r2,
    guardaOrcamento: guardaEsgotado,
    fetchFn: () =>
      Promise.resolve(
        new Response(
          JSON.stringify([{ pico_id: "br_mg_cipo", marcado_em: "2026-12-24T11:00:00Z" }]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
  });
  assertEquals(resInterrompido.picosProcessados, 0);

  // Pico fora do catálogo sem estado prévio + pico oficial vazio sem publicação prévia -> semMudanca
  const resVazios = await publicarComunidadePicosPendentes({
    supabaseUrl: "https://teste.supabase.co",
    chaveServiceRole: "srv-key",
    bucketDinamico: "aresta-dinamico",
    geradoEm: "2026-12-24T12:00:00Z",
    picosOficiais: new Set(["br_mg_vazio"]),
    estadoOrq: estado,
    publicadorR2: r2,
    guardaOrcamento: new GuardaOrcamentoExecucao(),
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
    fetchFn: (input) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      if (url.pathname === "/rest/v1/picos_comunidade_pendentes") {
        return Promise.resolve(
          new Response(
            JSON.stringify([
              { pico_id: "orfao_novo", marcado_em: "2026-12-24T11:00:00Z" },
              { pico_id: "br_mg_vazio", marcado_em: "2026-12-24T11:01:00Z" },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response("[]", {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    },
  });
  assertEquals(resVazios.picosSemMudanca, 2);
  assertEquals(resVazios.picosRemovidos, 0);

  // Erro HTTP ao listar pendências propaga Fail-Fast
  let falhouLista = false;
  try {
    await publicarComunidadePicosPendentes({
      supabaseUrl: "https://teste.supabase.co",
      chaveServiceRole: "srv-key",
      bucketDinamico: "aresta-dinamico",
      geradoEm: "2026-12-24T12:00:00Z",
      picosOficiais: new Set(["br_mg_cipo"]),
      estadoOrq: estado,
      publicadorR2: r2,
      guardaOrcamento: new GuardaOrcamentoExecucao(),
      fetchFn: () => Promise.resolve(new Response("db down", { status: 500 })),
    });
  } catch (e) {
    falhouLista = String(e).includes("HTTP 500");
  }
  assert(falhouLista);

  // Erro HTTP em interacoes_comunidade e em perfis são isolados por pico e reportados ao Sentry
  sentry.limpar();
  const resFalhasConsulta = await publicarComunidadePicosPendentes({
    supabaseUrl: "https://teste.supabase.co",
    chaveServiceRole: "srv-key",
    bucketDinamico: "aresta-dinamico",
    geradoEm: "2026-12-24T12:00:00Z",
    picosOficiais: new Set(["pico_erro_int", "pico_erro_perf"]),
    estadoOrq: estado,
    publicadorR2: r2,
    guardaOrcamento: new GuardaOrcamentoExecucao(),
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
    fetchFn: (input) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      if (url.pathname === "/rest/v1/picos_comunidade_pendentes") {
        return Promise.resolve(
          new Response(
            JSON.stringify([
              { pico_id: "pico_erro_int", marcado_em: "2026-12-24T11:00:00Z" },
              { pico_id: "pico_erro_perf", marcado_em: "2026-12-24T11:01:00Z" },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      if (url.pathname === "/rest/v1/interacoes_comunidade") {
        if (url.searchParams.get("pico_id") === "eq.pico_erro_int") {
          return Promise.resolve(new Response("erro int", { status: 502 }));
        }
        return Promise.resolve(
          new Response(
            JSON.stringify([
              {
                id: "p1",
                pico_id: "pico_erro_perf",
                escalada_uid: "ESC00000000001",
                autor_id_publico: "AUT00000000001",
                tipo: "VOTO_GRAU",
                delta_grau: 0,
                criado_em: "2026-12-24T11:00:00Z",
              },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(new Response("erro perfis", { status: 503 }));
    },
  });
  assertEquals(resFalhasConsulta.falhas, 2);
  assertEquals(sentry.eventos.length, 2);

  // limparPicosComunidadeConfirmados: no-op em lista vazia e Fail-Fast em erro HTTP
  await limparPicosComunidadeConfirmados({
    supabaseUrl: "https://teste.supabase.co",
    chaveServiceRole: "srv-key",
    picosConfirmados: [],
  });
  let falhouDelete = false;
  try {
    await limparPicosComunidadeConfirmados({
      supabaseUrl: "https://teste.supabase.co",
      chaveServiceRole: "srv-key",
      picosConfirmados: [
        { pico_id: "br_mg_cipo", marcado_em: "2026-12-24T11:00:00Z" },
      ],
      fetchFn: () => Promise.resolve(new Response("erro del", { status: 500 })),
    });
  } catch (e) {
    falhouDelete = String(e).includes("HTTP 500");
  }
  assert(falhouDelete);
});
