// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertExists, assertStringIncludes } from "@std/assert";
import { RelatorSentryFake } from "../../../supabase/functions/compartilhado/relator_sentry_fake.ts";
import { GerenciadorSessao } from "../src/gerenciador_sessao.ts";
import worker, {
  obterGerenciadorPadrao,
  sanitizarEventoSentryPrevia,
  SessaoDurableObject,
} from "../src/index.ts";

const gerenciador = obterGerenciadorPadrao();
import {
  criarAmbientePreviaFake,
  criarJwtSintaticoTeste,
  criarParWebSocketFake,
  WebSocketFake,
} from "./par_websocket_fake.ts";

Deno.test("previa-worker: responde OPTIONS, /health e redireciona navegadores na raiz para arestaclimb.com/editor", async () => {
  const resOpt = await worker.fetch(
    new Request("https://previa.arestaclimb.com/health", { method: "OPTIONS" }),
  );
  assertEquals(resOpt.status, 204);
  assertEquals(resOpt.headers.get("access-control-allow-origin"), "*");

  const resHealth = await worker.fetch(new Request("https://previa.arestaclimb.com/health"));
  assertEquals(resHealth.status, 200);
  assertEquals(resHealth.headers.get("X-Robots-Tag"), "noindex, nofollow");
  const json = await resHealth.json();
  assertEquals(json.status, "operacional");

  const resRaiz = await worker.fetch(
    new Request("https://previa.arestaclimb.com/", {
      headers: { Accept: "text/html,application/xhtml+xml" },
    }),
  );
  assertEquals(resRaiz.status, 302);
  assertEquals(resRaiz.headers.get("location"), "https://arestaclimb.com/editor");
});

Deno.test("previa-worker: POST /sessoes rejeita sem JWT ou token inválido e cria sessão com ticket único via validarTokenJwt real", async () => {
  gerenciador.limparTodas();
  const resSemAuth = await worker.fetch(
    new Request("https://previa.arestaclimb.com/sessoes", { method: "POST" }),
  );
  assertEquals(resSemAuth.status, 401);

  const resInvalido = await worker.fetch(
    new Request("https://previa.arestaclimb.com/sessoes", {
      method: "POST",
      headers: { Authorization: "Bearer token_invalido" },
    }),
  );
  assertEquals(resInvalido.status, 401);

  const jwt = criarJwtSintaticoTeste("usr_editor_123");
  const env = criarAmbientePreviaFake({
    [jwt]: { id: "usr_editor_123", email: "escalador@arestaclimb.com" },
  });

  const res = await worker.fetch(
    new Request("https://previa.arestaclimb.com/sessoes", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${jwt}`,
        "Content-Type": "application/json",
        "CF-Connecting-IP": "179.180.200.5",
        "User-Agent": "ArestaEditorDesktop/1.0",
      },
      body: JSON.stringify({ ipLocal: "192.168.1.100", portaLocal: 8888 }),
    }),
    env,
  );
  assertEquals(res.status, 201);
  const json = await res.json();

  assertEquals(json.codigo.length, 8);
  assertEquals(
    json.codigo_formatado,
    `${json.codigo.substring(0, 4)}-${json.codigo.substring(4)}`,
  );
  assertEquals(json.url_previa, `https://previa.arestaclimb.com/${json.codigo_formatado}`);
  assertStringIncludes(json.ws_url, `sessao=${json.codigo}`);
  assertStringIncludes(json.ws_url, "ticket=");
  assertEquals(String(json.ws_url).includes("token="), false);
  assertEquals(String(json.ws_url).includes(jwt), false);

  const sessaoMemoria = gerenciador.obterSessao(json.codigo);
  assertExists(sessaoMemoria);
  assertEquals(sessaoMemoria.usuarioId, "usr_editor_123");
  assertEquals(sessaoMemoria.metadados.ipLocal, "192.168.1.100");
  assertEquals(sessaoMemoria.ipOrigem, "179.180.200.5");
  assertEquals(env.requisicoesAuth.length, 1);
  assertEquals(env.requisicoesAuditoria.length, 1);
});

Deno.test("previa-worker: POST /sessoes e GET /ws recusam com HTTP 403 conta com app_metadata.editor_bloqueado === true sem gravar auditoria nem reportar ao Sentry", async () => {
  gerenciador.limparTodas();
  const relatorFake = new RelatorSentryFake();
  const jwtBloqueado = criarJwtSintaticoTeste("usr_moderado_403");
  const env = criarAmbientePreviaFake(
    {
      [jwtBloqueado]: {
        id: "usr_moderado_403",
        email: "moderado@arestaclimb.com",
        appMetadata: { editor_bloqueado: true },
      },
    },
    {
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      relatorSentry: relatorFake,
    },
  );

  const resSessao = await worker.fetch(
    new Request("https://previa.arestaclimb.com/sessoes", {
      method: "POST",
      headers: { Authorization: `Bearer ${jwtBloqueado}` },
    }),
    env,
  );
  assertEquals(resSessao.status, 403);
  const corpoSessao = await resSessao.json();
  assertStringIncludes(corpoSessao.erro, "não está habilitada para utilizar o Aresta Editor");

  const resWs = await worker.fetch(
    new Request("https://previa.arestaclimb.com/ws?sessao=abcd1234", {
      headers: {
        Upgrade: "websocket",
        Authorization: `Bearer ${jwtBloqueado}`,
      },
    }),
    env,
  );
  assertEquals(resWs.status, 403);
  const corpoWs = await resWs.json();
  assertStringIncludes(corpoWs.erro, "não está habilitada para utilizar o Aresta Editor");
  assertEquals(env.requisicoesAuditoria.length, 0);
  assertEquals(relatorFake.eventos.length, 0);
});

Deno.test("previa-worker: GET /ws valida posse, rejeita ?token= na query, aceita ticket de uso único e reconecta com Authorization Bearer", async () => {
  gerenciador.limparTodas();
  const jwtDono = criarJwtSintaticoTeste("usr_dono_123");
  const jwtInvasor = criarJwtSintaticoTeste("usr_invasor_999");
  const env = criarAmbientePreviaFake({
    [jwtDono]: { id: "usr_dono_123", email: "dono@arestaclimb.com" },
    [jwtInvasor]: { id: "usr_invasor_999", email: "invasor@outro.com" },
  });

  const resPost = await worker.fetch(
    new Request("https://previa.arestaclimb.com/sessoes", {
      method: "POST",
      headers: { Authorization: `Bearer ${jwtDono}` },
    }),
    env,
  );
  const jsonPost = await resPost.json();
  const codigo = jsonPost.codigo;

  // ?token= na query string -> 401
  assertEquals(
    (
      await worker.fetch(
        new Request(`https://previa.arestaclimb.com/ws?sessao=${codigo}&token=${jwtDono}`, {
          headers: { Upgrade: "websocket" },
        }),
        env,
      )
    ).status,
    401,
  );

  // Header Authorization inválido -> 401
  assertEquals(
    (
      await worker.fetch(
        new Request("https://previa.arestaclimb.com/ws?sessao=qualquer1", {
          headers: { Upgrade: "websocket", Authorization: "Bearer invalido_123" },
        }),
        env,
      )
    ).status,
    401,
  );

  // Sem token nem ticket -> 401
  assertEquals(
    (
      await worker.fetch(
        new Request(`https://previa.arestaclimb.com/ws?sessao=${codigo}`, {
          headers: { Upgrade: "websocket" },
        }),
        env,
      )
    ).status,
    401,
  );

  // Outro usuário -> 403 Forbidden
  assertEquals(
    (
      await worker.fetch(
        new Request(`https://previa.arestaclimb.com/ws?sessao=${codigo}`, {
          headers: { Upgrade: "websocket", Authorization: `Bearer ${jwtInvasor}` },
        }),
        env,
      )
    ).status,
    403,
  );

  // Ticket de uso único -> 101 na 1ª tentativa, 401 no reuso
  const wsUrlHttp = String(jsonPost.ws_url).replace(/^wss:\/\//, "https://");
  assertEquals(
    (await worker.fetch(new Request(wsUrlHttp, { headers: { Upgrade: "websocket" } }), env)).status,
    101,
  );
  assertEquals(
    (await worker.fetch(new Request(wsUrlHttp, { headers: { Upgrade: "websocket" } }), env)).status,
    401,
  );

  // Reconexão com Bearer do dono -> 101
  assertEquals(
    (
      await worker.fetch(
        new Request(`https://previa.arestaclimb.com/ws?sessao=${codigo}`, {
          headers: { Upgrade: "websocket", Authorization: `Bearer ${jwtDono}` },
        }),
        env,
      )
    ).status,
    101,
  );
  assertExists(gerenciador.obterSessao(codigo)?.socketEditor);
});

Deno.test("previa-worker: serve Landing Page HTML com Design System, assetlinks, AASA, metadados e proxy reverso usando limparTodas()", async () => {
  gerenciador.limparTodas();

  const resLanding = await worker.fetch(
    new Request("https://previa.arestaclimb.com/k9x2-p83a", {
      headers: { Accept: "text/html,application/xhtml+xml" },
    }),
  );
  assertEquals(resLanding.status, 200);
  const html = await resLanding.text();
  assertStringIncludes(html, "Prévia de Croqui");
  assertStringIncludes(html, "k9x2-p83a");
  assertStringIncludes(html, "aresta://previa/k9x2-p83a");
  assertStringIncludes(html, 'data-theme="dark"');
  assertStringIncludes(html, "--accent: #b53e29");
  assertStringIncludes(html, "https://arestaclimb.com/assets/logo_app.png");

  // Sessão inexistente -> 404
  assertEquals(
    (await worker.fetch(new Request("https://previa.arestaclimb.com/inexiste/info"))).status,
    404,
  );

  // Metadados e sanitização RFC-1918
  const socket = new WebSocketFake();
  gerenciador.registrarSessao("k9x2p83a", socket as unknown as WebSocket, {
    urlLocal: "http://127.0.0.1:9229",
    nomeCroqui: "Teste Relay",
  });
  const jsonMetaInvalida = await (
    await worker.fetch(new Request("https://previa.arestaclimb.com/k9x2p83a/meta"))
  ).json();
  assertEquals(jsonMetaInvalida.ipLocal, null);
  assertEquals(jsonMetaInvalida.urlLocal, null);
  assertEquals(jsonMetaInvalida.editorConectado, true);

  gerenciador.atualizarMetadados("k9x2p83a", { urlLocal: "http://10.0.0.25:8421/" });
  const jsonMetaValida = await (
    await worker.fetch(new Request("https://previa.arestaclimb.com/k9x2p83a/info"))
  ).json();
  assertEquals(jsonMetaValida.codigo, "k9x2p83a");
  assertEquals(jsonMetaValida.ipLocal, "10.0.0.25");
  assertEquals(jsonMetaValida.portaLocal, 8421);

  // Proxy reverso
  const promessaFetch = worker.fetch(
    new Request("https://previa.arestaclimb.com/k9x2p83a/indice.binarypb"),
  );
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(socket.sent.length, 1);
  const payload = JSON.parse(socket.sent[0]);
  assertEquals(payload.tipo, "requisicao_proxy");
  assertEquals(payload.dados.caminho, "/indice.binarypb");

  gerenciador.registrarRespostaProxy("k9x2p83a", {
    id: payload.dados.id,
    status: 200,
    cabecalhos: { "content-type": "application/octet-stream" },
    corpoBase64: btoa("conteudo_binario_teste"),
  });
  const resProxy = await promessaFetch;
  assertEquals(resProxy.status, 200);
  assertEquals(await resProxy.text(), "conteudo_binario_teste");

  // Android App Links e iOS Universal Links
  const resAndroid = await worker.fetch(
    new Request("https://previa.arestaclimb.com/.well-known/assetlinks.json"),
  );
  assertEquals(resAndroid.status, 200);
  const jsonAndroid = await resAndroid.json();
  assertEquals(jsonAndroid.length, 2);
  assertEquals(jsonAndroid[0].target.package_name, "app.escalada.croquis");
  assertEquals(jsonAndroid[1].target.package_name, "com.arestaclimb.fixalog");

  const resIos = await worker.fetch(
    new Request("https://previa.arestaclimb.com/.well-known/apple-app-site-association"),
  );
  assertEquals(resIos.status, 200);
  const jsonIos = await resIos.json();
  assertEquals(jsonIos.applinks.details[0].paths.includes("NOT /resumo/*"), true);
});

Deno.test("previa-worker: trata túnel /ws completo, /events e /eventos, aliases /sessions e /meta, proxy 503/502 e auto-recuperação", async () => {
  const jwt = criarJwtSintaticoTeste("usr_msg_test");
  const gm = new GerenciadorSessao();
  const env = criarAmbientePreviaFake(
    { [jwt]: { id: "usr_msg_test", email: "msg@aresta.com" } },
    { gerenciadorPersonalizado: gm },
  );

  // 1. Auto-recuperação no /ws quando sessão não existe no Map
  assertEquals(gm.obterSessao("reconv12"), undefined);
  const resAuto = await worker.fetch(
    new Request("https://previa.arestaclimb.com/ws?sessao=reconv12", {
      headers: { Upgrade: "websocket", Authorization: `Bearer ${jwt}` },
    }),
    env,
  );
  assertEquals(resAuto.status, 101);
  assertEquals(gm.obterSessao("reconv12")?.usuarioId, "usr_msg_test");

  // 2. Mensagens no túnel /ws
  const sessao = gm.obterSessao("reconv12")!;
  const socketEditor = sessao.socketEditor as unknown as EventTarget;
  socketEditor.dispatchEvent(
    new MessageEvent("message", { data: JSON.stringify({ tipo: "ping" }) }),
  );
  socketEditor.dispatchEvent(
    new MessageEvent("message", {
      data: JSON.stringify({ tipo: "registro", dados: { ipLocal: "10.0.0.5", portaLocal: 9000 } }),
    }),
  );
  assertEquals(sessao.metadados.ipLocal, "10.0.0.5");

  const ouvinte = new WebSocketFake();
  gm.adicionarOuvinte("reconv12", ouvinte as unknown as WebSocket);
  socketEditor.dispatchEvent(
    new MessageEvent("message", {
      data: JSON.stringify({ tipo: "evento", dados: { recarregar: "setor_xyz" } }),
    }),
  );
  assertEquals(ouvinte.sent.length, 1);

  let respostaRecebida = false;
  sessao.requisicoesPendentes.set("req_1", () => {
    respostaRecebida = true;
  });
  socketEditor.dispatchEvent(
    new MessageEvent("message", {
      data: JSON.stringify({
        tipo: "resposta_proxy",
        dados: { id: "req_1", status: 200, cabecalhos: {} },
      }),
    }),
  );
  assertEquals(respostaRecebida, true);

  socketEditor.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ tipo: "pong" }) }));
  socketEditor.dispatchEvent(new CloseEvent("close"));
  assertEquals(sessao.socketEditor, undefined);

  // 3. /events e /eventos (426 sem upgrade, 404 inexistente, 101 com upgrade)
  assertEquals(
    (await worker.fetch(new Request("https://previa.arestaclimb.com/reconv12/events"), env)).status,
    426,
  );
  assertEquals(
    (
      await worker.fetch(
        new Request("https://previa.arestaclimb.com/inexiste/events", {
          headers: { Upgrade: "websocket" },
        }),
        env,
      )
    ).status,
    404,
  );
  assertEquals(
    (
      await worker.fetch(
        new Request("https://previa.arestaclimb.com/reconv12/events", {
          headers: { Upgrade: "websocket" },
        }),
        env,
      )
    ).status,
    101,
  );
  assertEquals(
    (
      await worker.fetch(
        new Request("https://previa.arestaclimb.com/reconv12/eventos", {
          headers: { Upgrade: "websocket" },
        }),
        env,
      )
    ).status,
    101,
  );

  // 4. Proxy 503 sem editor conectado e 502 quando socket lança erro
  assertEquals(
    (await worker.fetch(new Request("https://previa.arestaclimb.com/reconv12/arquivo.png"), env))
      .status,
    503,
  );
  const socketQuebrado = new WebSocketFake();
  socketQuebrado.send = () => {
    throw new Error("Falha no socket");
  };
  gm.registrarSessao("quebrado1", socketQuebrado as unknown as WebSocket);
  assertEquals(
    (await worker.fetch(new Request("https://previa.arestaclimb.com/quebrado1/teste.bin"), env))
      .status,
    502,
  );

  // 5. Alias POST /sessions e GET /<codigo>/meta
  const resSessions = await worker.fetch(
    new Request("https://previa.arestaclimb.com/sessions", {
      method: "POST",
      headers: { Authorization: `Bearer ${jwt}` },
    }),
    env,
  );
  assertEquals(resSessions.status, 201);
  const jsonSess = await resSessions.json();
  assertEquals(
    (await worker.fetch(new Request(`https://previa.arestaclimb.com/${jsonSess.codigo}/meta`), env))
      .status,
    200,
  );

  // 6. /health consulta Supabase quando memória do isolate está vazia
  const gmVazio = new GerenciadorSessao();
  const resHealthBanco = await worker.fetch(new Request("https://previa.arestaclimb.com/health"), {
    gerenciadorPersonalizado: gmVazio,
    SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SECRET_KEY: "sb_secret_teste",
    executarFetch: () =>
      Promise.resolve(new Response(null, { status: 200, headers: { "content-range": "*/4" } })),
  });
  assertEquals((await resHealthBanco.json()).sessoesAtivas, 4);
});

Deno.test("previa-worker: SessaoDurableObject persiste e recupera metadados sanitizados, roteia env.SESSAO_DO e propaga this.env em aoEncerrarSessao", async () => {
  const storageMap = new Map<string, unknown>();
  const mockState = {
    storage: {
      put: (key: string, val: unknown) => {
        storageMap.set(key, val);
        return Promise.resolve();
      },
      get: (key: string) => Promise.resolve(storageMap.get(key)),
      delete: (key: string) => {
        storageMap.delete(key);
        return Promise.resolve();
      },
      list: () => Promise.resolve(storageMap),
    },
  };

  const jwt = criarJwtSintaticoTeste("usr_ws_do");
  const envDo = criarAmbientePreviaFake({
    [jwt]: { id: "usr_ws_do", email: "ws@aresta.com" },
  });

  const doInstancia = new SessaoDurableObject(mockState, envDo);

  // Registro global no DO
  assertEquals(
    (
      await doInstancia.fetch(
        new Request(
          "https://previa.arestaclimb.com/__registro__/adicionar?codigo=abc12345&usuario=usr_1",
          { method: "POST" },
        ),
      )
    ).status,
    200,
  );
  assertEquals(
    (
      await (
        await doInstancia.fetch(new Request("https://previa.arestaclimb.com/__registro__/total"))
      ).json()
    ).total,
    1,
  );
  await doInstancia.fetch(
    new Request("https://previa.arestaclimb.com/__registro__/remover?codigo=abc12345", {
      method: "POST",
    }),
  );
  assertEquals(
    (
      await (
        await doInstancia.fetch(new Request("https://previa.arestaclimb.com/__registro__/total"))
      ).json()
    ).total,
    0,
  );

  // POST /sessoes + frame WS "registro" + recuperação após hibernação
  const resPost = await doInstancia.fetch(
    new Request("https://previa.arestaclimb.com/sessoes?codigo_reservado=wsdo918a", {
      method: "POST",
      headers: { Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ipLocal: "127.0.0.1", portaLocal: 0 }),
    }),
  );
  assertEquals(resPost.status, 201);

  const resWs = await doInstancia.fetch(
    new Request("https://previa.arestaclimb.com/ws?sessao=wsdo918a", {
      headers: { Upgrade: "websocket", Authorization: `Bearer ${jwt}` },
    }),
  );
  assertEquals(resWs.status, 101);

  const socketEditor = doInstancia.gerenciador.obterSessao("wsdo918a")!
    .socketEditor as unknown as EventTarget;
  socketEditor.dispatchEvent(
    new MessageEvent("message", {
      data: JSON.stringify({
        tipo: "registro",
        dados: { ipLocal: "192.168.15.42", portaLocal: 8765, urlLocal: "http://192.168.15.42:8765/" },
      }),
    }),
  );
  await Promise.resolve();

  const doReiniciado = new SessaoDurableObject(mockState, envDo);
  const jsonRecuperado = await (
    await doReiniciado.fetch(new Request("https://previa.arestaclimb.com/wsdo918a/meta"))
  ).json();
  assertEquals(jsonRecuperado.ipLocal, "192.168.15.42");
  assertEquals(jsonRecuperado.portaLocal, 8765);
  assertEquals(jsonRecuperado.urlLocal, "http://192.168.15.42:8765");

  // Encerramento propaga this.env para registrarFimSessao (PATCH auditoria)
  doInstancia.gerenciador.removerSessao("wsdo918a", 1000, "encerramento_teste");
  await new Promise((r) => setTimeout(r, 10));
  assertEquals(
    envDo.requisicoesAuditoria.some((r) => r.metodo === "PATCH"),
    true,
  );

  // Roteamento global via env.SESSAO_DO
  const chamadasStub: string[] = [];
  const envComDo = {
    SESSAO_DO: {
      idFromName: (nome: string) => `id_${nome}`,
      get: () => ({
        fetch: (r: Request) => {
          chamadasStub.push(r.url);
          return Promise.resolve(new Response(JSON.stringify({ stub: "ok" }), { status: 200 }));
        },
      }),
    },
  };
  await worker.fetch(
    new Request("https://previa.arestaclimb.com/sessoes", {
      method: "POST",
      headers: { Authorization: `Bearer ${jwt}` },
    }),
    envComDo,
  );
  await worker.fetch(
    new Request("https://previa.arestaclimb.com/ws?sessao=k9x2p83a", {
      headers: { Upgrade: "websocket", Authorization: `Bearer ${jwt}` },
    }),
    envComDo,
  );
  await worker.fetch(new Request("https://previa.arestaclimb.com/k9x2p83a/indice.binarypb"), envComDo);
  assertEquals(chamadasStub.length, 3);
  assertStringIncludes(chamadasStub[0], "codigo_reservado=");
});

Deno.test("previa-worker: roteia PRs pr* stateless com AbortSignal, aplica headers de segurança, falha rápido sem WebSocketPair e reporta 500 ao Sentry", async () => {
  let doAcionado = false;
  const sinaisServing: unknown[] = [];
  const envPr = {
    executarFetchServing: (input: RequestInfo | URL, init?: RequestInit) => {
      sinaisServing.push(init?.signal);
      const urlStr = String(input);
      if (urlStr === "https://serving.arestaclimb.com/pr/42/indice.binarypb") {
        assertEquals(new Headers(init?.headers).get("if-none-match"), '"etag-123"');
        return Promise.resolve(
          new Response(new Uint8Array([8, 1]), {
            status: 200,
            headers: { "content-type": "application/x-protobuf", etag: '"etag-123"' },
          }),
        );
      }
      if (urlStr === "https://serving.arestaclimb.com/pr/42/resumo.html") {
        return Promise.resolve(
          new Response("<!DOCTYPE html><html>Resumo PR 42</html>", {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
          }),
        );
      }
      return Promise.resolve(new Response("Not Found", { status: 404 }));
    },
    SESSAO_DO: {
      idFromName: () => {
        doAcionado = true;
        return "id";
      },
      get: () => ({ fetch: () => Promise.resolve(new Response("erro")) }),
    },
  };

  // Rejeita /ws para pr* e XSS antes de acionar DO
  assertEquals(
    (
      await worker.fetch(
        new Request("https://previa.arestaclimb.com/ws?sessao=pr00-0042", {
          headers: { Upgrade: "websocket" },
        }),
        envPr,
      )
    ).status,
    400,
  );
  assertEquals(
    (
      await worker.fetch(
        new Request("https://previa.arestaclimb.com/%22%3E%3Cscript%3Ealert(1)%3C/script%3E"),
        envPr,
      )
    ).status,
    400,
  );

  const resLanding = await worker.fetch(
    new Request("https://previa.arestaclimb.com/pr00-0042"),
    envPr,
  );
  assertEquals(resLanding.status, 200);
  assertEquals(resLanding.headers.get("X-Content-Type-Options"), "nosniff");
  assertEquals(resLanding.headers.get("X-Frame-Options"), "DENY");
  assertStringIncludes(await resLanding.text(), "/resumo/pr00-0042");

  const resMeta = await worker.fetch(
    new Request("https://previa.arestaclimb.com/pr00-0042/meta"),
    envPr,
  );
  assertEquals((await resMeta.json()).editorConectado, false);

  assertEquals(
    (
      await worker.fetch(
        new Request("https://previa.arestaclimb.com/pr00-0042/events", {
          headers: { Upgrade: "websocket" },
        }),
        envPr,
      )
    ).status,
    404,
  );

  const resIndice = await worker.fetch(
    new Request("https://previa.arestaclimb.com/pr00-0042/indice.binarypb", {
      headers: { "If-None-Match": '"etag-123"' },
    }),
    envPr,
  );
  assertEquals(resIndice.status, 200);

  const resResumo = await worker.fetch(
    new Request("https://previa.arestaclimb.com/resumo/pr00-0042"),
    envPr,
  );
  assertEquals(resResumo.status, 200);
  assertStringIncludes(await resResumo.text(), "Resumo PR 42");

  const resResumo404 = await worker.fetch(
    new Request("https://previa.arestaclimb.com/resumo/pr00-0099"),
    envPr,
  );
  assertEquals(resResumo404.status, 404);
  assertEquals(doAcionado, false);
  assertEquals(sinaisServing.length, 3);
  assertEquals(sinaisServing.every((s) => s instanceof AbortSignal), true);

  // Sanitização de evento Sentry
  const eventoSanitizado = sanitizarEventoSentryPrevia({
    request: {
      url: "https://previa.arestaclimb.com/ws?sessao=k9x2p83a&token=jwt_secreto&ticket=tic_secreto",
      query_string: "sessao=k9x2p83a&token=jwt_secreto&ticket=tic_secreto",
      headers: {
        authorization: "Bearer segredo",
        cookie: "sid=123",
        "x-api-key": "chave",
        "user-agent": "ArestaEditor",
      },
    },
  });
  assertEquals(eventoSanitizado.request.headers.authorization, undefined);
  assertEquals(eventoSanitizado.request.headers["user-agent"], "ArestaEditor");
  assertEquals(eventoSanitizado.request.url.includes("jwt_secreto"), false);
  assertEquals(eventoSanitizado.request.query_string.includes("tic_secreto"), false);

  // Erro inesperado na fronteira externa -> 500 + relato ao Sentry
  const relatorFake = new RelatorSentryFake();
  const res500 = await worker.fetch(
    new Request("https://previa.arestaclimb.com/resumo/pr00-0042"),
    {
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      relatorSentry: relatorFake,
      executarFetchServing: () => Promise.reject(new Error("Falha inesperada no R2 Serving")),
    },
  );
  assertEquals(res500.status, 500);
  assertEquals(relatorFake.eventos.length, 1);
  assertEquals(relatorFake.eventos[0].servico, "cloudflare-previa");
  assertEquals(relatorFake.eventos[0].mensagem, "Falha inesperada no R2 Serving");

  // Sem WebSocketPair nem criarParWebSocket -> Fail-Fast (500 + Sentry)
  relatorFake.limpar();
  const gmSemWs = new GerenciadorSessao();
  gmSemWs.registrarSessao("semws123", new WebSocketFake() as unknown as WebSocket);
  const resSemWs = await worker.fetch(
    new Request("https://previa.arestaclimb.com/semws123/events", {
      headers: { Upgrade: "websocket" },
    }),
    {
      gerenciadorPersonalizado: gmSemWs,
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      relatorSentry: relatorFake,
    },
  );
  assertEquals(resSemWs.status, 500);
  assertEquals(relatorFake.eventos.length, 1);
  assertStringIncludes(relatorFake.eventos[0].mensagem, "WebSocketPair indisponível");
});

Deno.test("previa-worker: criarParWebSocketFake funciona com upgrade /events", async () => {
  const gm = new GerenciadorSessao();
  gm.registrarSessao("parws123", new WebSocketFake() as unknown as WebSocket);
  const res = await worker.fetch(
    new Request("https://previa.arestaclimb.com/parws123/events", {
      headers: { Upgrade: "websocket" },
    }),
    { gerenciadorPersonalizado: gm, criarParWebSocket: criarParWebSocketFake },
  );
  assertEquals(res.status, 101);
});
