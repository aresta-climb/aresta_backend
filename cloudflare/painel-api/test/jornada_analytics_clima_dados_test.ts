// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Teste de Jornada Ponta a Ponta (Fatia 2 — PEA-0044) exercitando o caminho real de produção
 * de `processarRequisicaoPainel`, `cliente_clima_epochs.ts`, `explorador_dados_abertos.ts`,
 * `repositorio_logs_r2.ts` e `ClienteSupabasePainelFake` com Fakes apenas nas fronteiras externas
 * (GA4/Umami, GitHub REST API, Google Drive `GET Range`).
 */

import { generateKeyPairSync } from "node:crypto";
import { assertEquals } from "@std/assert";
import type {
  CatalogoPontosDiaR2,
  IndiceTarArquivoFrio,
  MicroArquivoPrevisaoR2,
} from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import {
  ROTA_INGERIR_SAUDE_CLIMA,
  ROTA_LISTAR_DADOS_ABERTOS,
  ROTA_LISTAR_EPOCHS_CLIMA,
  ROTA_OBTER_ANALYTICS_PANORAMA,
  ROTA_OBTER_CONTEUDO_EPOCH_CLIMA,
  ROTA_OBTER_OBJETO_DADOS_ABERTOS,
  ROTA_OBTER_SAUDE_CLIMA_PAINEL,
} from "../../../aresta_api/openapi/generated/ts/painel.ts";
import {
  codificarEstadoConsensoClima,
  codificarIndiceDinamico,
  codificarShardConsensoClima,
  StatusSaudeFonteDinamica_Enum,
} from "../../../aresta_api/proto/generated/ts/dinamico.ts";
import { codificarIndice } from "../../../aresta_api/proto/generated/ts/indice.ts";
import { RelatorSentryFake } from "../../../supabase/functions/compartilhado/relator_sentry_fake.ts";
import { ProvedorTokenGoogle } from "../src/autenticacao_google.ts";
import { ClienteAnalyticsPainelFake } from "./cliente_ga4_umami_fake.ts";
import { ClienteGithubFeedbacksFake } from "./cliente_github_feedbacks_fake.ts";
import { ClienteGoogleDriveHttp } from "../src/cliente_google_drive.ts";
import { ClienteGoogleDriveFake } from "./cliente_google_drive_fake.ts";
import { ClienteSupabasePainelFake } from "./cliente_supabase_painel_fake.ts";
import { BucketR2PainelFake } from "./repositorio_logs_r2_fake.ts";
import {
  type AmbientePainelApi,
  processarRequisicaoPainel,
} from "../src/roteador_painel.ts";

async function comprimirJson(valor: unknown): Promise<Uint8Array> {
  const stream = new Blob([JSON.stringify(valor)])
    .stream()
    .pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function descomprimirJson<T>(bytes: ArrayBuffer): Promise<T> {
  const stream = new Blob([bytes])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  return JSON.parse(await new Response(stream).text()) as T;
}

Deno.test("jornada_analytics_clima_dados: fluxo E2E real dos 3 papeis (admin, dev, autor_croqui) sobre Analytics, Feedbacks, Clima 3-Camadas e Dados Abertos", async () => {
  const supabase = new ClienteSupabasePainelFake();
  const r2Historico = new BucketR2PainelFake();
  const r2Serving = new BucketR2PainelFake();
  const r2Dinamico = new BucketR2PainelFake();
  const analytics = new ClienteAnalyticsPainelFake();
  const github = new ClienteGithubFeedbacksFake();
  const drive = new ClienteGoogleDriveFake();
  const relatorSentry = new RelatorSentryFake();

  const env: AmbientePainelApi = {
    SENTRY_DSN: "https://k@o1.ingest.sentry.io/999",
    SENTRY_ENVIRONMENT: "producao",
    PAINEL_INGESTAO_CLIMA_TOKEN: "segredo-coletor-clima",
    CLIMA_HISTORICO_BUCKET: r2Historico,
    SERVING_BUCKET: r2Serving,
    DINAMICO_BUCKET: r2Dinamico,
    clienteSupabase: supabase,
    clienteAnalytics: analytics,
    clienteGithubFeedbacks: github,
    clienteGoogleDrive: drive,
    relatorSentry,
    agora: () => new Date("2026-12-26T04:00:00Z"),
  };

  // Provisiona os 3 papéis reais no RBAC
  for (
    const [jwt, userId, email, papel, croquis] of [
      ["jwt-admin", "u-admin", "admin@arestaclimb.com", "admin", []],
      ["jwt-dev", "u-dev", "dev@arestaclimb.com", "dev", []],
      ["jwt-autor", "u-autor", "autor@arestaclimb.com", "autor_croqui", ["br_mg_cipo"]],
    ] as const
  ) {
    supabase.registrarUsuarioAuth(jwt, { userId, email, emailConfirmado: true });
    await supabase.salvarContaPainel("u-boot", {
      email,
      papel,
      croquis_permitidos: [...croquis],
    });
  }

  // Semeia artefatos reais em serving, dinamico, hot R2 e cold Drive
  const bytesIndiceServing = codificarIndice({
    versao_catalogo: "2026-12-26",
    croquis: [
      {
        id: "br_mg_cipo",
        croqui_uid: "uid-cipo",
        nome: "Serra do Cipó",
        cidade: "Santana do Riacho",
        estado: "MG",
        caminho_relativo: "v4/picos/br_mg_cipo/compilado.binarypb",
        checksum_sha256_croqui: "aaa",
        checksum_sha256_thumbnail: "bbb",
      },
    ],
  });
  await r2Serving.put("v4/indice.binarypb", bytesIndiceServing);

  await r2Dinamico.put(
    "v1/indice.binarypb",
    codificarIndiceDinamico({
      gerado_em: "2026-12-26T03:50:00Z",
      bolhas_chuva: [],
      bolhas_incendio: [],
      chuva_24h_por_pico: [],
      picos_sob_radar: [],
      saude_fontes: [],
      resumos_picos: [],
      consenso_gerado_em: "2026-12-26T03:30:00Z",
      consenso_data_inicial_local: "2026-12-26",
      consenso_degradado: false,
      shards_consenso: [
        {
          shard_id: 0,
          caminho_relativo_versionado: `v2/consenso/shards/s00.binarypb?v=${"a".repeat(64)}`,
        },
      ],
      consensos_picos: [
        {
          croqui_uid: "uid-cipo",
          shard_id: 0,
          chuva_passada_24h_mm: 0.5,
          chuva_passada_72h_mm: 2.0,
          dias: [],
        },
      ],
    }),
  );
  await r2Dinamico.put(
    "v2/consenso/shards/s00.binarypb",
    codificarShardConsensoClima({
      shard_id: 0,
      gerado_em: "2026-12-26T03:30:00Z",
      inclui_weathernext_3: true,
      versao_modelos: "v2",
      picos: [
        {
          croqui_uid: "uid-cipo",
          gerado_em: "2026-12-26T03:30:00Z",
          degradado: false,
          chuva_passada_24h_mm: 0.5,
          chuva_passada_48h_mm: 1.0,
          chuva_passada_72h_mm: 2.0,
          chuva_passada_120h_mm: 3.0,
          chuva_passada_6h: [],
          chuva_futura_6h: [],
          chuva_futura_24h: [],
          raios_futuros_6h: [],
          raios_diurnos: [],
        },
      ],
    }),
  );
  await r2Dinamico.put(
    "v2/meta/estado_consenso.binarypb",
    codificarEstadoConsensoClima({
      gerado_em: "2026-12-26T03:30:00Z",
      data_inicial_local: "2026-12-26",
      inclui_weathernext_3: true,
      degradado: false,
      total_pilares_ativos: 12,
      fontes_ausentes: [],
      saude_fontes: [
        {
          fonte_id: "ecmwf_ifs",
          status: StatusSaudeFonteDinamica_Enum.OK,
          verificado_em: "2026-12-26T03:30:00Z",
          ultima_coleta_valida_em: "2026-12-26T00:00:00Z",
          detalhe: "ok",
        },
      ],
      shards: [],
      resumos_picos: [],
    }),
  );

  const catCalib: CatalogoPontosDiaR2 = {
    versao_schema: 2,
    data_utc: "2026-12-25",
    gerado_em: "2026-12-25T00:05:00Z",
    escopo: "calibracao",
    pontos: [
      {
        id: "est_cipo_1",
        tipo: "estacao_cemaden",
        rotulo: "CEMADEN Cipó",
        uf: "MG",
        latitude: -19.3,
        longitude: -43.6,
        altitude_m: 1080,
        estacao_cemaden_id: 555,
        celulas_por_fonte: { open_meteo_ecmwf_ifs: "cel_compartilhada" },
        escopo_por_fonte: { open_meteo_ecmwf_ifs: "calibracao" },
      },
    ],
  };
  await r2Historico.put(
    "v2/calibracao/catalogo/ano=2026/mes=12/dia=25/catalogo_calibracao_2026-12-25.json.gz",
    await comprimirJson(catCalib),
  );
  await r2Historico.put(
    "v2/previsoes/ano=2026/mes=12/dia=25/open_meteo_ecmwf_ifs_20261225T000000Z.json.gz",
    await comprimirJson({
      versao_schema: 2,
      data_utc: "2026-12-25",
      coletado_em: "2026-12-25T00:00:00Z",
      fonte_id: "open_meteo_ecmwf_ifs",
      grade_graus: 0.25,
      escopo: "publico",
      previsoes_por_celula: {},
    }),
  );

  const microCalib: MicroArquivoPrevisaoR2 = {
    versao_schema: 2,
    data_utc: "2026-12-01",
    coletado_em: "2026-12-01T00:00:00Z",
    fonte_id: "open_meteo_ecmwf_ifs",
    grade_graus: 0.25,
    escopo: "calibracao",
    previsoes_por_celula: {},
  };
  const microPub: MicroArquivoPrevisaoR2 = {
    ...microCalib,
    escopo: "publico",
    previsoes_por_celula: {
      cel_compartilhada: {
        fonte_id: "open_meteo_ecmwf_ifs",
        nome_fonte: "ECMWF IFS 0.25°",
        coletado_em: "2026-12-01T00:00:00Z",
        rodada_modelo_utc: "2026-12-01T00:00:00Z",
        inicio_utc: "2026-12-01T00:00:00Z",
        passo_horas: 3,
        horizonte_horas: 24,
        resolucao_nativa_horas: 3,
        latitude_celula: -19.3,
        longitude_celula: -43.6,
        altitude_modelo_m: 1080,
      },
    },
  };
  const gzCalib = await comprimirJson(microCalib);
  const gzPub = await comprimirJson(microPub);
  const tarCalib = new Uint8Array(512 + gzCalib.byteLength);
  tarCalib.set(gzCalib, 512);
  const tarPub = new Uint8Array(512 + gzPub.byteLength);
  tarPub.set(gzPub, 512);
  drive.registrarArquivo("drv-calib-01", tarCalib);
  drive.registrarArquivo("drv-prev-01", tarPub);

  const indiceFrio: IndiceTarArquivoFrio = {
    versao_schema: 2,
    data_utc: "2026-12-01",
    gerado_em: "2026-12-16T02:00:00Z",
    pacotes: {
      calibracao: {
        drive_file_id: "drv-calib-01",
        nome_arquivo: "calibracao_2026-12-01.tar",
        tamanho_bytes: tarCalib.byteLength,
        sha256: "a".repeat(64),
        entradas: [
          {
            caminho: "calibracao/previsoes/open_meteo_ecmwf_ifs_20261201T000000Z.json.gz",
            offset_dados: 512,
            tamanho_bytes: gzCalib.byteLength,
          },
        ],
      },
      previsoes: {
        drive_file_id: "drv-prev-01",
        nome_arquivo: "previsoes_2026-12-01.tar",
        tamanho_bytes: tarPub.byteLength,
        sha256: "b".repeat(64),
        entradas: [
          {
            caminho: "previsoes/open_meteo_ecmwf_ifs_20261201T000000Z.json.gz",
            offset_dados: 512,
            tamanho_bytes: gzPub.byteLength,
          },
        ],
      },
    },
  };
  await r2Historico.put(
    "v2/meta/indices_frio/ano=2026/mes=12/indice_2026-12-01.json",
    JSON.stringify(indiceFrio),
  );

  // Passo 1: Admin consulta Panorama Geral
  const rPano = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_OBTER_ANALYTICS_PANORAMA}`, {
      headers: { Authorization: "Bearer jwt-admin" },
    }),
    env,
  );
  assertEquals(rPano.status, 200);
  const pano = await rPano.json();
  assertEquals(pano.historico_normalizado, true);
  assertEquals(pano.umami_web.pageviews, 420);
  assertEquals(pano.umami_aresta_cc.pageviews, 140);

  // Passo 2: Autor consulta próprio croqui + feedbacks (200) e é bloqueado em outro croqui, clima e dados abertos (403)
  assertEquals(
    (await processarRequisicaoPainel(
      new Request("https://painel.arestaclimb.com/api/v1/painel/analytics/croquis/br_mg_cipo", {
        headers: { Authorization: "Bearer jwt-autor" },
      }),
      env,
    )).status,
    200,
  );
  const rFb = await processarRequisicaoPainel(
    new Request("https://painel.arestaclimb.com/api/v1/painel/croquis/br_mg_cipo/feedbacks", {
      headers: { Authorization: "Bearer jwt-autor" },
    }),
    env,
  );
  assertEquals(rFb.status, 200);
  assertEquals((await rFb.json()).total_abertos, 1);

  for (const rotaNegada of [
    "/api/v1/painel/analytics/croquis/br_rj_urca",
    "/api/v1/painel/croquis/br_rj_urca/feedbacks",
    ROTA_OBTER_SAUDE_CLIMA_PAINEL,
    ROTA_LISTAR_EPOCHS_CLIMA,
    `${ROTA_LISTAR_DADOS_ABERTOS}?bucket=serving`,
  ]) {
    assertEquals(
      (await processarRequisicaoPainel(
        new Request(`https://painel.arestaclimb.com${rotaNegada}`, {
          headers: { Authorization: "Bearer jwt-autor" },
        }),
        env,
      )).status,
      403,
    );
  }

  // Passo 3: Coletor envia POST /ingestao/saude-clima e Dev consulta GET /clima/saude lendo o mesmo tick
  const rIngest = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_INGERIR_SAUDE_CLIMA}`, {
      method: "POST",
      headers: { Authorization: "Bearer segredo-coletor-clima" },
      body: JSON.stringify({
        ts: "2026-12-26T03:53:00Z",
        duracao_ms: 2800,
        cpu_ms: 310,
        fontes: {
          open_meteo_ecmwf_ifs: {
            status: "ok",
            coletou: true,
            rodada_utc: "2026-12-26T00:00:00Z",
          },
        },
        ufs_falhas_cemaden: ["BA"],
      }),
    }),
    env,
  );
  assertEquals(rIngest.status, 202);

  const rSaudeClima = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_OBTER_SAUDE_CLIMA_PAINEL}`, {
      headers: { Authorization: "Bearer jwt-dev" },
    }),
    env,
  );
  assertEquals(rSaudeClima.status, 200);
  const saudeClima = await rSaudeClima.json();
  assertEquals(saudeClima.logs_saude_clima.length, 1);
  assertEquals(saudeClima.ufs_falhas_cemaden, ["BA"]);

  // Passo 4: Dev lista epochs (30d padrão inclui 2026-12-01 cold!) e baixa atual + cold com fallback calibracao -> previsoes
  const rEpochs = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_LISTAR_EPOCHS_CLIMA}`, {
      headers: { Authorization: "Bearer jwt-dev" },
    }),
    env,
  );
  assertEquals(rEpochs.status, 200);
  const epochs = await rEpochs.json();
  assertEquals(epochs.pontos[0].id, "est_cipo_1");
  assertEquals(
    epochs.dias.some((d: { camada: string; data_utc: string }) =>
      d.camada === "cold" && d.data_utc === "2026-12-01"
    ),
    true,
  );

  const rAtual = await processarRequisicaoPainel(
    new Request(
      `https://painel.arestaclimb.com${ROTA_OBTER_CONTEUDO_EPOCH_CLIMA}?camada=atual&ponto_id=br_mg_cipo`,
      { headers: { Authorization: "Bearer jwt-dev" } },
    ),
    env,
  );
  assertEquals(rAtual.status, 200);
  assertEquals((await rAtual.json()).dados.croqui_uid, "uid-cipo");

  const rHot = await processarRequisicaoPainel(
    new Request(
      `https://painel.arestaclimb.com${ROTA_OBTER_CONTEUDO_EPOCH_CLIMA}?camada=hot&chave=v2/previsoes/ano=2026/mes=12/dia=25/open_meteo_ecmwf_ifs_20261225T000000Z.json.gz`,
      { headers: { Authorization: "Bearer jwt-dev" } },
    ),
    env,
  );
  assertEquals(rHot.status, 200);
  await rHot.arrayBuffer();

  const rCold = await processarRequisicaoPainel(
    new Request(
      `https://painel.arestaclimb.com${ROTA_OBTER_CONTEUDO_EPOCH_CLIMA}?camada=cold&data=2026-12-01&pacote=calibracao&arquivo=calibracao/previsoes/open_meteo_ecmwf_ifs_20261201T000000Z.json.gz&celula_id=cel_compartilhada`,
      { headers: { Authorization: "Bearer jwt-dev" } },
    ),
    env,
  );
  assertEquals(rCold.status, 200);
  const dadosCold = await descomprimirJson<MicroArquivoPrevisaoR2>(
    await rCold.arrayBuffer(),
  );
  assertEquals(dadosCold.escopo, "publico");

  // Google Drive devolvendo HTTP 200 completo em vez de 206 -> 502 Fail-Fast + alerta Sentry
  const fetchDrive200: typeof fetch = (entrada) => {
    const u = String(entrada);
    if (u === "https://oauth2.googleapis.com/token") {
      return Promise.resolve(
        new Response(JSON.stringify({ access_token: "tok-drv", expires_in: 3600 }), {
          status: 200,
        }),
      );
    }
    return Promise.resolve(new Response("corpo completo 200", { status: 200 }));
  };
  const { privateKey: chaveDriveTeste } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const rCold200 = await processarRequisicaoPainel(
    new Request(
      `https://painel.arestaclimb.com${ROTA_OBTER_CONTEUDO_EPOCH_CLIMA}?camada=cold&data=2026-12-01&pacote=previsoes&arquivo=previsoes/open_meteo_ecmwf_ifs_20261201T000000Z.json.gz`,
      { headers: { Authorization: "Bearer jwt-dev" } },
    ),
    {
      ...env,
      clienteGoogleDrive: new ClienteGoogleDriveHttp({
        serviceAccountJson: JSON.stringify({
          client_email: "painel-drive-readonly@app-escalada-croquis.iam.gserviceaccount.com",
          private_key: chaveDriveTeste,
        }),
        provedorToken: new ProvedorTokenGoogle({ fetchFn: fetchDrive200 }),
        fetchFn: fetchDrive200,
      }),
    },
  );
  assertEquals(rCold200.status, 502);
  assertEquals(relatorSentry.eventos.length, 1);

  // Passo 5: Dev explora e baixa .binarypb em /dados-abertos/*
  const rListar = await processarRequisicaoPainel(
    new Request(
      `https://painel.arestaclimb.com${ROTA_LISTAR_DADOS_ABERTOS}?bucket=serving&prefixo=v4/`,
      { headers: { Authorization: "Bearer jwt-dev" } },
    ),
    env,
  );
  assertEquals(rListar.status, 200);
  const listagem = await rListar.json();
  assertEquals(listagem.itens[0].chave, "v4/indice.binarypb");

  const rObjeto = await processarRequisicaoPainel(
    new Request(
      `https://painel.arestaclimb.com${ROTA_OBTER_OBJETO_DADOS_ABERTOS}?bucket=serving&chave=v4/indice.binarypb`,
      { headers: { Authorization: "Bearer jwt-dev" } },
    ),
    env,
  );
  assertEquals(rObjeto.status, 200);
  assertEquals(new Uint8Array(await rObjeto.arrayBuffer()), bytesIndiceServing);
});
