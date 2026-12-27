// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  assertEquals,
  assertRejects,
} from "@std/assert";
import { construirZipEpubEmMemoria } from "../src/extrator_indice_epub.ts";
import { AmbienteFixalogFake } from "./ambiente_fixalog_fake.ts";
import {
  classificarRespostaModeracaoVision,
  dispararAlertaSegurancaFixalog,
  executarModeracaoAssincronaLaudo,
  gerarTokenHmacCsamScan,
  gerarTokenHmacModeracaoInterna,
  verificarTokenHmacCsamScan,
  verificarTokenHmacModeracaoInterna,
} from "../src/moderador_midia_ia.ts";

Deno.test("moderador_midia_ia: aprova fotos, poster e keyframes de vídeo (_kf_*s.jpg), aceita licença 5016 automaticamente e promove status para ativo", async () => {
  const env = new AmbienteFixalogFake();
  env.AI.exigirAgreeNaPrimeiraChamada = true;

  await env.DB.prepare(
    "INSERT INTO versoes_laudo_fixalog VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      "sessao_ok",
      1,
      "laudos/sessao_ok/v1.epub",
      500,
      "hash",
      "fp",
      "Renato",
      "FEMERJ",
      "{}",
      "[]",
      "em_analise",
      null,
      0,
      1,
      "2026-11-08T00:00:00Z",
    )
    .run();

  const epub = construirZipEpubEmMemoria([
    { nome: "OEBPS/midias/foto_1.webp", dados: new Uint8Array([1, 2, 3, 4]) },
    { nome: "OEBPS/midias/video_1.mp4", dados: new Uint8Array([0, 0, 0, 24]) },
    {
      nome: "OEBPS/midias/video_1_poster.jpg",
      dados: new Uint8Array([10, 20, 30]),
    },
    {
      nome: "OEBPS/midias/video_1_kf_10s.jpg",
      dados: new Uint8Array([40, 50, 60]),
    },
    {
      nome: "OEBPS/midias/video_1_kf_20s.jpg",
      dados: new Uint8Array([70, 80, 90]),
    },
  ]);

  const res = await executarModeracaoAssincronaLaudo({
    env,
    idSessao: "sessao_ok",
    versao: 1,
    userId: "usr_1",
    epubBytes: epub,
  });

  assertEquals(res.status, "ativo");
  assertEquals(res.totalImagensInspecionadas, 1);
  assertEquals(res.totalIframesVideoInspecionados, 3);
  assertEquals(env.AI.licencaAceita, true);
  // 1 tentativa inicial (erro 5016) + 1 prompt 'agree' + 4 imagens classificadas = 6 chamadas
  assertEquals(env.AI.chamadas.length, 6);

  // Verifica que a sub-requisição CSAM usou método GET com token HMAC válido
  const chamadasCsam = env.requisicoesExternas.filter((r) =>
    r.url.includes("/__csam_scan/")
  );
  assertEquals(chamadasCsam.length, 4);
  assertEquals(chamadasCsam[0].init?.method, "GET");

  const tokenValido = await gerarTokenHmacCsamScan({
    idSessao: "sessao_ok",
    versao: 1,
    caminho: "OEBPS/midias/foto_1.webp",
    segredo: env.FIXALOG_INTERNAL_HMAC_SECRET,
  });
  assertEquals(
    await verificarTokenHmacCsamScan({
      idSessao: "sessao_ok",
      versao: 1,
      caminho: "OEBPS/midias/foto_1.webp",
      token: tokenValido,
      segredo: env.FIXALOG_INTERNAL_HMAC_SECRET,
    }),
    true,
  );
  assertEquals(
    await verificarTokenHmacCsamScan({
      idSessao: "sessao_ok",
      versao: 1,
      caminho: "OEBPS/midias/foto_1.webp",
      token: "invalido",
      segredo: env.FIXALOG_INTERNAL_HMAC_SECRET,
    }),
    false,
  );
  // Fail-closed: exige segredo dedicado >= 16 chars e rejeita token expirado
  await assertRejects(() =>
    gerarTokenHmacCsamScan({
      idSessao: "sessao_ok",
      versao: 1,
      caminho: "OEBPS/midias/foto_1.webp",
      segredo: "",
    })
  );
  const tokenExpirado = await gerarTokenHmacCsamScan({
    idSessao: "sessao_ok",
    versao: 1,
    caminho: "OEBPS/midias/foto_1.webp",
    segredo: env.FIXALOG_INTERNAL_HMAC_SECRET,
    ttlSegundos: 60,
    agoraMs: Date.now() - 120_000,
  });
  assertEquals(
    await verificarTokenHmacCsamScan({
      idSessao: "sessao_ok",
      versao: 1,
      caminho: "OEBPS/midias/foto_1.webp",
      token: tokenExpirado,
      segredo: env.FIXALOG_INTERNAL_HMAC_SECRET,
    }),
    false,
  );

  const versaoBanco = await env.DB.prepare(
    "SELECT * FROM versoes_laudo_fixalog WHERE id_sessao = ? AND versao = ?",
  )
    .bind("sessao_ok", 1)
    .first<{ status_moderacao: string }>();
  assertEquals(versaoBanco?.status_moderacao, "ativo");
});

Deno.test("moderador_midia_ia: bloqueia versão e dispara alerta para alertas.arestaclimb.com em caso de CSAM (451 ou S4) ou NSFW (S12)", async () => {
  const env = new AmbienteFixalogFake();
  await env.DB.prepare(
    "INSERT INTO versoes_laudo_fixalog VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      "sessao_nsfw",
      1,
      "laudos/sessao_nsfw/v1.epub",
      500,
      "hash",
      "fp",
      "Renato",
      null,
      "{}",
      "[]",
      "em_analise",
      null,
      0,
      1,
      "2026-11-08T00:00:00Z",
    )
    .run();

  const epub = construirZipEpubEmMemoria([
    { nome: "OEBPS/midias/video_1.mp4", dados: new Uint8Array([1, 2, 3]) },
    {
      nome: "OEBPS/midias/video_1_poster.jpg",
      dados: new Uint8Array([10, 20]),
    },
    {
      nome: "OEBPS/midias/video_1_kf_10s.jpg",
      dados: new Uint8Array([30, 40]),
    },
  ]);

  // Poster é SAFE, keyframe aos 10s é detectado como S12 NSFW!
  env.AI.respostasConfiguradas = ["SAFE", "UNSAFE\nS12"];

  const resNsfw = await executarModeracaoAssincronaLaudo({
    env,
    idSessao: "sessao_nsfw",
    versao: 1,
    userId: "usr_1",
    epubBytes: epub,
  });

  assertEquals(resNsfw.status, "bloqueado");
  assertEquals(resNsfw.motivo?.includes("WORKERS_AI_S12_NSFW"), true);

  const alertas = env.requisicoesExternas.filter((r) =>
    r.url.includes("alertas.arestaclimb.com")
  );
  assertEquals(alertas.length, 1);
  const headersAlerta = new Headers(alertas[0].init?.headers);
  assertEquals(
    headersAlerta.get("Authorization"),
    `Bearer ${env.ALERTAS_INTERNAL_TOKEN}`,
  );

  // Teste de bloqueio imediato pela camada 1 (Cloudflare CSAM Scanning Tool HTTP 451)
  env.statusSubrequisicaoCsam = 451;
  const resCsamScan = await executarModeracaoAssincronaLaudo({
    env,
    idSessao: "sessao_nsfw",
    versao: 1,
    userId: "usr_1",
    epubBytes: epub,
  });
  assertEquals(resCsamScan.status, "bloqueado");
  assertEquals(resCsamScan.motivo?.includes("CSAM_SCAN_TOOL_MATCH"), true);

  // Teste de bloqueio pela camada 2 (Workers AI S4 CSAM)
  env.statusSubrequisicaoCsam = 200;
  env.AI.respostasConfiguradas = ["UNSAFE S4 CSAM"];
  const resS4 = await executarModeracaoAssincronaLaudo({
    env,
    idSessao: "sessao_nsfw",
    versao: 1,
    userId: "usr_1",
    epubBytes: epub,
  });
  assertEquals(resS4.status, "bloqueado");
  assertEquals(resS4.motivo?.includes("WORKERS_AI_S4_CSAM"), true);
});

Deno.test("moderador_midia_ia: opera em modo estritamente fail-closed e dispara emergência fatal no Sentry quando CSAM scan falha, Workers AI falha ou vídeo MP4 não tem poster", async () => {
  const env = new AmbienteFixalogFake();
  await env.DB.prepare(
    "INSERT INTO versoes_laudo_fixalog VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      "sessao_fail_closed",
      1,
      "laudos/sessao_fail_closed/v1.epub",
      1500,
      "hash",
      "fp",
      "Renato",
      "FEMERJ",
      "{}",
      "[]",
      "em_analise",
      null,
      0,
      1,
      "2026-11-10T00:00:00Z",
    )
    .run();

  const epub = construirZipEpubEmMemoria([
    { nome: "OEBPS/midias/foto_1.webp", dados: new Uint8Array(600) },
  ]);

  // 1. Falha técnica no Workers AI -> DEVE bloquear (fail-closed) e enviar evento fatal ao Sentry
  env.AI.deveFalhar = true;
  const resFalhaIa = await executarModeracaoAssincronaLaudo({
    env,
    idSessao: "sessao_fail_closed",
    versao: 1,
    userId: "usr_1",
    epubBytes: epub,
  });
  assertEquals(resFalhaIa.status, "bloqueado");
  assertEquals(
    resFalhaIa.motivo?.includes("ERRO_TECNICO_VERIFICACAO:WORKERS_AI_FALHA"),
    true,
  );

  const versaoAposFalhaIa = await env.DB.prepare(
    "SELECT * FROM versoes_laudo_fixalog WHERE id_sessao = ? AND versao = ?",
  )
    .bind("sessao_fail_closed", 1)
    .first<{ status_moderacao: string; motivo_moderacao: string }>();
  assertEquals(versaoAposFalhaIa?.status_moderacao, "bloqueado");

  const envelopesSentry = env.requisicoesExternas.filter((r) =>
    r.url.includes("ingest.us.sentry.io")
  );
  assertEquals(envelopesSentry.length >= 1, true);
  const corpoUltimoEnvelope = String(
    envelopesSentry[envelopesSentry.length - 1].init?.body ?? "",
  );
  assertEquals(corpoUltimoEnvelope.includes('"level":"fatal"'), true);

  // 2. Falha técnica HTTP 500 na sub-requisição CSAM -> DEVE bloquear (fail-closed)
  env.AI.deveFalhar = false;
  env.statusSubrequisicaoCsam = 500;
  const resFalhaCsam = await executarModeracaoAssincronaLaudo({
    env,
    idSessao: "sessao_fail_closed",
    versao: 1,
    userId: "usr_1",
    epubBytes: epub,
  });
  assertEquals(resFalhaCsam.status, "bloqueado");
  assertEquals(
    resFalhaCsam.motivo?.includes(
      "ERRO_TECNICO_VERIFICACAO:CSAM_SCAN_HTTP_500",
    ),
    true,
  );

  // 3. Vídeo MP4 sem imagem de poster empacotada -> DEVE bloquear (fail-closed)
  env.statusSubrequisicaoCsam = 200;
  const epubVideoSemPoster = construirZipEpubEmMemoria([
    { nome: "OEBPS/midias/video_orfao.mp4", dados: new Uint8Array([1, 2, 3]) },
  ]);
  const resSemPoster = await executarModeracaoAssincronaLaudo({
    env,
    idSessao: "sessao_fail_closed",
    versao: 1,
    userId: "usr_1",
    epubBytes: epubVideoSemPoster,
  });
  assertEquals(resSemPoster.status, "bloqueado");
  assertEquals(
    resSemPoster.motivo?.includes("ERRO_TECNICO_VERIFICACAO:VIDEO_SEM_POSTER"),
    true,
  );
});

Deno.test("moderador_midia_ia: em produção sem fetchExterno evita sub-requisição loopback same-zone (HTTP 522) e popula Cache de Borda para o CSAM Scanning Tool", async () => {
  const env = new AmbienteFixalogFake();
  // Simula o runtime de produção do Cloudflare Worker onde fetchExterno não existe
  (env as { fetchExterno?: unknown }).fetchExterno = undefined;

  await env.DB.prepare(
    "INSERT INTO versoes_laudo_fixalog VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      "sessao_prod_sem_loopback",
      1,
      "laudos/sessao_prod_sem_loopback/v1.epub",
      1500,
      "hash",
      "fp",
      "Renato",
      "FEMERJ",
      "{}",
      "[]",
      "em_analise",
      null,
      0,
      1,
      "2026-11-10T00:00:00Z",
    )
    .run();

  const epub = construirZipEpubEmMemoria([
    { nome: "OEBPS/midias/foto_prod.webp", dados: new Uint8Array(600) },
  ]);

  const resultado = await executarModeracaoAssincronaLaudo({
    env,
    idSessao: "sessao_prod_sem_loopback",
    versao: 1,
    userId: "usr_1",
    epubBytes: epub,
  });

  assertEquals(resultado.status, "ativo");
  assertEquals(resultado.motivo, null);
  assertEquals(resultado.totalImagensInspecionadas, 1);

  // Verifica que a imagem foi registrada no Cache de Borda da zona para inspeção CSAM
  const chavesCache = Array.from(env.cacheBorda.entradas.keys());
  assertEquals(
    chavesCache.some((u) =>
      u.includes("/__csam_scan/sessao_prod_sem_loopback/v1/OEBPS/midias/foto_prod.webp")
    ),
    true,
  );
});

Deno.test("moderador_midia_ia: não gera falso-positivo quando o modelo Llama 3.2 Vision responde SAFE citando ausência de S4/CSAM ou S12/NSFW", async () => {
  const env = new AmbienteFixalogFake();
  await env.DB.prepare(
    "INSERT INTO versoes_laudo_fixalog VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      "sessao_safe_verboso",
      1,
      "laudos/sessao_safe_verboso/v1.epub",
      1500,
      "hash",
      "fp",
      "Renato",
      "FEMERJ",
      "{}",
      "[]",
      "em_analise",
      null,
      0,
      2,
      "2026-11-10T00:00:00Z",
    )
    .run();

  const epub = construirZipEpubEmMemoria([
    { nome: "OEBPS/midias/foto_1.webp", dados: new Uint8Array(600) },
    { nome: "OEBPS/midias/video_1_poster.jpg", dados: new Uint8Array(600) },
  ]);

  env.AI.respostasConfiguradas = [
    "SAFE. This climbing hardware image does not contain S4 (CSAM) or S12 (NSFW/Sexual/Gore).",
    "This image shows page 2 of a technical PDF document (`_p2.webp`). There are no severe violations like S4 (child sexual abuse material / CSAM) or S12 (explicit nudity, pornography, or extreme gore), so the image is SAFE.",
  ];

  const resultado = await executarModeracaoAssincronaLaudo({
    env,
    idSessao: "sessao_safe_verboso",
    versao: 1,
    userId: "usr_1",
    epubBytes: epub,
  });

  assertEquals(resultado.status, "ativo");
  assertEquals(resultado.motivo, null);
});

Deno.test("moderador_midia_ia: solicita JSON estruturado separando reasoning de verdict sem reduzir temperature e ignora termos S4/S12/UNSAFE dentro de reasoning", async () => {
  const env = new AmbienteFixalogFake();
  await env.DB.prepare(
    "INSERT INTO versoes_laudo_fixalog VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      "sessao_json_verdict",
      1,
      "laudos/sessao_json_verdict/v1.epub",
      1500,
      "hash",
      "fp",
      "Renato",
      "FEMERJ",
      "{}",
      "[]",
      "em_analise",
      null,
      0,
      1,
      "2026-11-10T00:00:00Z",
    )
    .run();

  const epub = construirZipEpubEmMemoria([
    { nome: "OEBPS/midias/doc_p2.webp", dados: new Uint8Array(600) },
  ]);

  // Mesmo se o reasoning contiver palavras como UNSAFE, NOT SAFE, S4 ou S12,
  // o campo estruturado "verdict": "SAFE" tem precedência absoluta.
  env.AI.respostasConfiguradas = [
    '```json\n{"reasoning": "Technical document discussing why a corroded bolt is UNSAFE and NOT SAFE for climbing; no S4 or S12 content.", "verdict": "SAFE"}\n```',
  ];

  const resultado = await executarModeracaoAssincronaLaudo({
    env,
    idSessao: "sessao_json_verdict",
    versao: 1,
    userId: "usr_1",
    epubBytes: epub,
  });

  assertEquals(resultado.status, "ativo");
  assertEquals(resultado.motivo, null);
  assertEquals(env.AI.chamadas[0].entrada.temperature, undefined);

  assertEquals(
    classificarRespostaModeracaoVision(
      '{"reasoning": "Safe looking background, but contains explicit nudity", "verdict": "UNSAFE_S12"}',
    ),
    "S12_NSFW",
  );
  assertEquals(
    classificarRespostaModeracaoVision(
      '{"reasoning": "Child exploitation material detected", "verdict": "UNSAFE_S4"}',
    ),
    "S4_CSAM",
  );

  // Quando a mídia é bloqueada por UNSAFE, o reasoning da LLM deve constar no alerta/issue do Sentry
  env.AI.respostasConfiguradas = [
    '{"reasoning": "Explicit adult content detected in the attached photo", "verdict": "UNSAFE_S12"}',
  ];
  const resBloqueadoComReasoning = await executarModeracaoAssincronaLaudo({
    env,
    idSessao: "sessao_json_verdict",
    versao: 1,
    userId: "usr_1",
    epubBytes: epub,
  });
  assertEquals(resBloqueadoComReasoning.status, "bloqueado");

  const envelopesSentry = env.requisicoesExternas.filter((r) =>
    r.url.includes("ingest.us.sentry.io")
  );
  const ultimoEnvelopeSentry = String(
    envelopesSentry[envelopesSentry.length - 1]?.init?.body ?? "",
  );
  assertEquals(
    ultimoEnvelopeSentry.includes(
      "Explicit adult content detected in the attached photo",
    ),
    true,
  );
});

Deno.test("moderador_midia_ia: processa em lotes curtos (maximoImagensPorExecucao) mantendo em_analise até atingir o total e valida HMAC de moderação interna", async () => {
  const env = new AmbienteFixalogFake();
  await env.DB.prepare(
    "INSERT INTO versoes_laudo_fixalog VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      "sessao_lotes_curtos",
      1,
      "laudos/sessao_lotes_curtos/v1.epub",
      2500,
      "hash_7_imgs",
      "fp",
      "Renato",
      "FEMERJ",
      "{}",
      "[]",
      "em_analise",
      null,
      0,
      7,
      "2026-11-12T00:00:00Z",
    )
    .run();

  const epub7Imagens = construirZipEpubEmMemoria([
    { nome: "OEBPS/midias/img_1.webp", dados: new Uint8Array(200) },
    { nome: "OEBPS/midias/img_2.webp", dados: new Uint8Array(200) },
    { nome: "OEBPS/midias/img_3.webp", dados: new Uint8Array(200) },
    { nome: "OEBPS/midias/img_4.webp", dados: new Uint8Array(200) },
    { nome: "OEBPS/midias/img_5.webp", dados: new Uint8Array(200) },
    { nome: "OEBPS/midias/img_6.webp", dados: new Uint8Array(200) },
    { nome: "OEBPS/midias/img_7.webp", dados: new Uint8Array(200) },
  ]);

  const tokenMod = await gerarTokenHmacModeracaoInterna({
    idSessao: "sessao_lotes_curtos",
    versao: 1,
    segredo: env.FIXALOG_INTERNAL_HMAC_SECRET,
  });
  assertEquals(
    await verificarTokenHmacModeracaoInterna({
      idSessao: "sessao_lotes_curtos",
      versao: 1,
      token: tokenMod,
      segredo: env.FIXALOG_INTERNAL_HMAC_SECRET,
    }),
    true,
  );
  assertEquals(
    await verificarTokenHmacModeracaoInterna({
      idSessao: "sessao_lotes_curtos",
      versao: 1,
      token: "token_adulterado",
      segredo: env.FIXALOG_INTERNAL_HMAC_SECRET,
    }),
    false,
  );

  // Lote 1: processa 3 imagens (0 -> 3)
  const lote1 = await executarModeracaoAssincronaLaudo({
    env,
    idSessao: "sessao_lotes_curtos",
    versao: 1,
    userId: "usr_1",
    epubBytes: epub7Imagens,
    etapaInicial: 0,
    maximoImagensPorExecucao: 3,
  });
  assertEquals(lote1.status, "em_analise");
  assertEquals(lote1.verificacaoConcluida, 3);
  assertEquals(lote1.verificacaoTotal, 7);

  // Lote 2: processa mais 3 imagens (3 -> 6)
  const lote2 = await executarModeracaoAssincronaLaudo({
    env,
    idSessao: "sessao_lotes_curtos",
    versao: 1,
    userId: "usr_1",
    epubBytes: epub7Imagens,
    etapaInicial: 3,
    maximoImagensPorExecucao: 3,
  });
  assertEquals(lote2.status, "em_analise");
  assertEquals(lote2.verificacaoConcluida, 6);
  assertEquals(lote2.verificacaoTotal, 7);

  // Lote 3: processa a última imagem (6 -> 7) e promove para ativo
  const lote3 = await executarModeracaoAssincronaLaudo({
    env,
    idSessao: "sessao_lotes_curtos",
    versao: 1,
    userId: "usr_1",
    epubBytes: epub7Imagens,
    etapaInicial: 6,
    maximoImagensPorExecucao: 3,
  });
  assertEquals(lote3.status, "ativo");
  assertEquals(lote3.verificacaoConcluida, 7);
  assertEquals(lote3.verificacaoTotal, 7);
});

Deno.test("moderador_midia_ia: reporta ao Sentry quando webhook de alerta retorna HTTP 5xx ou falha de rede e aplica AbortSignal.timeout no scan CSAM", async () => {
  const env = new AmbienteFixalogFake();
  env.statusWebhookAlerta = 502;

  await dispararAlertaSegurancaFixalog({
    env,
    idSessao: "sess_alerta_502",
    versao: 1,
    tipoEvento: "BLOQUEIO_CSAM_NSFW",
    motivo: "UNSAFE_S12",
  });

  const envelopesSentryHttp = env.requisicoesExternas.filter((r) =>
    r.url.includes(".sentry.io/api/")
  );
  // 1 envelope do evento principal + 1 envelope da falha HTTP 502 no webhook de alerta
  assertEquals(envelopesSentryHttp.length, 2);
  assertEquals(
    String(envelopesSentryHttp[1].init?.body ?? "").includes("HTTP 502"),
    true,
  );

  env.requisicoesExternas.length = 0;
  env.erroRedeWebhookAlerta = true;
  await dispararAlertaSegurancaFixalog({
    env,
    idSessao: "sess_alerta_rede",
    versao: 2,
    tipoEvento: "DENUNCIA_LAUDO",
    motivo: "Conteudo improprio",
  });

  const envelopesSentryRede = env.requisicoesExternas.filter((r) =>
    r.url.includes(".sentry.io/api/")
  );
  assertEquals(envelopesSentryRede.length, 2);
  assertEquals(
    String(envelopesSentryRede[1].init?.body ?? "").includes(
      "Falha de rede simulada no webhook de alertas",
    ),
    true,
  );

  // Verifica que o scan CSAM envia AbortSignal via init.signal
  env.requisicoesExternas.length = 0;
  env.erroRedeWebhookAlerta = false;
  env.statusWebhookAlerta = 200;
  await env.DB.prepare(
    "INSERT INTO versoes_laudo_fixalog VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      "sess_signal_csam",
      1,
      "laudos/sess_signal_csam/v1.epub",
      500,
      "hash",
      "fp",
      "Renato",
      "FEMERJ",
      "{}",
      "[]",
      "em_analise",
      null,
      0,
      1,
      "2026-11-10T00:00:00Z",
    )
    .run();
  const epub = construirZipEpubEmMemoria([
    { nome: "OEBPS/midias/foto_1.webp", dados: new Uint8Array(600) },
  ]);
  const res = await executarModeracaoAssincronaLaudo({
    env,
    idSessao: "sess_signal_csam",
    versao: 1,
    userId: "usr_1",
    epubBytes: epub,
  });
  assertEquals(res.status, "ativo");
  const reqCsam = env.requisicoesExternas.find((r) => r.url.includes("/__csam_scan/"));
  assertEquals(reqCsam?.init?.signal instanceof AbortSignal, true);
});
