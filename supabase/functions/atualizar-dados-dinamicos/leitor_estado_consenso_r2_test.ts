// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import {
  codificarEstadoConsensoClima,
  type EstadoConsensoClima,
  StatusSaudeFonteDinamica_Enum,
} from "../../../aresta_api/proto/generated/ts/dinamico.ts";
import {
  CHAVE_ESTADO_CONSENSO_META,
  CHAVE_ESTADO_CONSENSO_SEM_WN3_META,
  lerEstadoConsensoR2,
  validarEstadoConsensoClima,
} from "./leitor_estado_consenso_r2.ts";
import { PublicadorR2Fake } from "./publicador_r2_fake.ts";

const SHA_VALIDO_A = "a".repeat(64);
const SHA_VALIDO_B = "b".repeat(64);

function criarEstadoConsensoValido(
  variante: "com_wn3" | "sem_wn3",
): EstadoConsensoClima {
  const prefixo = variante === "com_wn3"
    ? "v2/consenso/shards"
    : "v2/consenso/sem_wn3/shards";
  return {
    gerado_em: "2026-12-31T14:08:12Z",
    data_inicial_local: "2026-12-31",
    inclui_weathernext_3: variante === "com_wn3",
    degradado: false,
    total_pilares_ativos: variante === "com_wn3" ? 12 : 11,
    fontes_ausentes: [],
    saude_fontes: [
      {
        fonte_id: "ecmwf_ifs",
        status: StatusSaudeFonteDinamica_Enum.OK,
        verificado_em: "2026-12-31T14:08:12Z",
        ultima_coleta_valida_em: "2026-12-31T12:00:00Z",
        detalhe: "idade_coleta_h=2.1",
      },
    ],
    shards: [
      {
        shard_id: 0,
        caminho_relativo_versionado: `${prefixo}/s00.binarypb?v=${SHA_VALIDO_A}`,
      },
      {
        shard_id: 100,
        caminho_relativo_versionado: `${prefixo}/s100.binarypb?v=${SHA_VALIDO_B}`,
      },
    ],
    resumos_picos: [
      {
        croqui_uid: "V1StGXR8_Z5jdH",
        shard_id: 0,
        chuva_passada_24h_mm: 1.4,
        chuva_passada_72h_mm: Number.NaN,
        dias: [
          {
            prob_chuva_2mm: 0.15,
            chuva_mm: 0.4,
            prob_raio_25km_n2: Number.NaN,
            temp_min_c: 16.5,
            temp_max_c: 27.5,
          },
        ],
      },
      {
        croqui_uid: "A2BcDeFgHiJkLm",
        shard_id: 100,
        chuva_passada_24h_mm: 0.0,
        chuva_passada_72h_mm: 0.0,
        dias: [],
      },
    ],
  };
}

Deno.test("leitor_estado_consenso_r2: decodifica e valida com_wn3 e sem_wn3 (incluindo shard_id >= 100 e NaN noturno)", async () => {
  const r2 = new PublicadorR2Fake();
  const comWn3 = criarEstadoConsensoValido("com_wn3");
  const semWn3 = criarEstadoConsensoValido("sem_wn3");

  await r2.publicarObjeto({
    bucket: "aresta-dinamico",
    chave: CHAVE_ESTADO_CONSENSO_META,
    corpo: codificarEstadoConsensoClima(comWn3),
    contentType: "application/x-protobuf",
  });
  await r2.publicarObjeto({
    bucket: "aresta-dinamico",
    chave: CHAVE_ESTADO_CONSENSO_SEM_WN3_META,
    corpo: codificarEstadoConsensoClima(semWn3),
    contentType: "application/x-protobuf",
  });

  const lidoCom = await lerEstadoConsensoR2({
    publicadorR2: r2,
    bucketDinamico: "aresta-dinamico",
    variante: "com_wn3",
  });
  assertEquals(lidoCom?.inclui_weathernext_3, true);
  assertEquals(lidoCom?.shards.length, 2);
  assertEquals(lidoCom?.shards[1].shard_id, 100);
  assertEquals(Number.isNaN(lidoCom?.resumos_picos[0].chuva_passada_72h_mm), true);
  assertEquals(Number.isNaN(lidoCom?.resumos_picos[0].dias[0].prob_raio_25km_n2), true);

  const lidoSem = await lerEstadoConsensoR2({
    publicadorR2: r2,
    bucketDinamico: "aresta-dinamico",
    variante: "sem_wn3",
  });
  assertEquals(lidoSem?.inclui_weathernext_3, false);
  assertEquals(
    lidoSem?.shards[0].caminho_relativo_versionado,
    `v2/consenso/sem_wn3/shards/s00.binarypb?v=${SHA_VALIDO_A}`,
  );
});

Deno.test("leitor_estado_consenso_r2: retorna null em HTTP 404 (bootstrap) e propaga erro R2 em 500", async () => {
  const r2 = new PublicadorR2Fake();
  assertEquals(
    await lerEstadoConsensoR2({
      publicadorR2: r2,
      bucketDinamico: "aresta-dinamico",
      variante: "com_wn3",
    }),
    null,
  );

  r2.falharNaChave(CHAVE_ESTADO_CONSENSO_SEM_WN3_META, "GetObject HTTP 500");
  await assertRejects(
    () =>
      lerEstadoConsensoR2({
        publicadorR2: r2,
        bucketDinamico: "aresta-dinamico",
        variante: "sem_wn3",
      }),
    Error,
    "GetObject HTTP 500",
  );
});

Deno.test("leitor_estado_consenso_r2: rejeita Fail-Fast payloads corrompidos, variante trocada e caminhos/shards inválidos", async () => {
  const r2 = new PublicadorR2Fake();
  // Bytes truncados / inválidos no wire format Protobuf
  await r2.publicarObjeto({
    bucket: "aresta-dinamico",
    chave: CHAVE_ESTADO_CONSENSO_META,
    corpo: new Uint8Array([0x0a, 0xff, 0xff]),
    contentType: "application/x-protobuf",
  });
  await assertRejects(
    () =>
      lerEstadoConsensoR2({
        publicadorR2: r2,
        bucketDinamico: "aresta-dinamico",
        variante: "com_wn3",
      }),
    Error,
  );

  // Variante trocada
  const trocado = criarEstadoConsensoValido("com_wn3");
  let erroVariante = "";
  try {
    validarEstadoConsensoClima(trocado, "sem_wn3");
  } catch (e) {
    erroVariante = (e as Error).message;
  }
  assertEquals(erroVariante.includes("inclui_weathernext_3"), true);

  // gerado_em e data_inicial_local inválidos
  const casosInvalidos: Array<{
    nome: string;
    mutar: (e: EstadoConsensoClima) => void;
    variante?: "com_wn3" | "sem_wn3";
  }> = [
    { nome: "gerado_em inválido", mutar: (e) => { e.gerado_em = "invalido"; } },
    { nome: "data_inicial_local inválida", mutar: (e) => { e.data_inicial_local = "31/12/2026"; } },
    { nome: "data_inicial_local mês inválido", mutar: (e) => { e.data_inicial_local = "2026-13-01"; } },
    { nome: "data_inicial_local inexistente", mutar: (e) => { e.data_inicial_local = "2026-02-30"; } },
    {
      nome: "shard_id duplicado",
      mutar: (e) => {
        e.shards.push({
          shard_id: 0,
          caminho_relativo_versionado: `v2/consenso/shards/s00.binarypb?v=${SHA_VALIDO_A}`,
        });
      },
    },
    {
      nome: "prefixo sem_wn3 em com_wn3",
      mutar: (e) => {
        e.shards[0].caminho_relativo_versionado = `v2/consenso/sem_wn3/shards/s00.binarypb?v=${SHA_VALIDO_A}`;
      },
    },
    {
      nome: "prefixo com_wn3 em sem_wn3",
      variante: "sem_wn3",
      mutar: (e) => {
        e.shards[0].caminho_relativo_versionado = `v2/consenso/shards/s00.binarypb?v=${SHA_VALIDO_A}`;
      },
    },
    {
      nome: "query v inválida (curta/maiúscula)",
      mutar: (e) => {
        e.shards[0].caminho_relativo_versionado = "v2/consenso/shards/s00.binarypb?v=ABC123";
      },
    },
    {
      nome: "número do shard no arquivo diverge de shard_id",
      mutar: (e) => {
        e.shards[0].caminho_relativo_versionado = `v2/consenso/shards/s05.binarypb?v=${SHA_VALIDO_A}`;
      },
    },
    {
      nome: "croqui_uid duplicado",
      mutar: (e) => {
        e.resumos_picos[1].croqui_uid = e.resumos_picos[0].croqui_uid;
      },
    },
    {
      nome: "croqui_uid vazio",
      mutar: (e) => {
        e.resumos_picos[0].croqui_uid = "";
      },
    },
    {
      nome: "shard_id não declarado em resumos_picos",
      mutar: (e) => {
        e.resumos_picos[0].shard_id = 999;
      },
    },
  ];

  for (const caso of casosInvalidos) {
    const variante = caso.variante ?? "com_wn3";
    const base = criarEstadoConsensoValido(variante);
    caso.mutar(base);
    let lancou = false;
    try {
      validarEstadoConsensoClima(base, variante);
    } catch {
      lancou = true;
    }
    assertEquals(lancou, true, `Esperava erro Fail-Fast no caso: ${caso.nome}`);
  }
});
