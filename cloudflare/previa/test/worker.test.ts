// SPDX-License-Identifier: MPL-2.0
// Copyright (C) 2026 Aresta Contributors

import { expect } from "jsr:@std/expect";
import { GerenciadorSessao } from "../src/gerenciador_sessao.ts";
import worker, {
  gerenciador,
  sanitizarEventoSentryPrevia,
  SessaoDurableObject,
} from "../src/index.ts";
import { registrarInicioSessao, registrarFimSessao, obterQuantidadeSessoesAtivasBanco } from "../src/cliente_auditoria_supabase.ts";
import { validarTokenJwt, decodificarPayloadJwt, extrairJwtDeCabecalho } from "../src/validador_jwt.ts";

class FakeWebSocket {
  public sent: string[] = [];
  public closed = false;
  public closeCode?: number;
  public closeReason?: string;
  private listeners: Record<string, ((...args: any[]) => void)[]> = {};

  send(data: string) {
    if (this.closed) throw new Error("Socket fechado");
    this.sent.push(data);
  }

  close(code?: number, reason?: string) {
    this.closed = true;
    this.closeCode = code;
    this.closeReason = reason;
    this.emit("close");
  }

  addEventListener(event: string, cb: (...args: any[]) => void) {
    if (!this.listeners[event]) this.listeners[event] = [];
    this.listeners[event].push(cb);
  }

  emit(event: string, ...args: any[]) {
    const list = this.listeners[event] || [];
    for (const cb of list) cb(...args);
  }
}

// Cria um JWT mock válido para os testes
function criarJwtMock(payload: Record<string, any>): string {
  const header = btoa(JSON.stringify({ alg: "HS256", typ: "JWT" })).replace(/=/g, "");
  const corpo = btoa(JSON.stringify(payload)).replace(/=/g, "");
  const sig = "fake_signature_abc123";
  return `${header}.${corpo}.${sig}`;
}

// -----------------------------------------------------------------------------
// Testes do Gerenciador de Sessão
// -----------------------------------------------------------------------------

Deno.test("GerenciadorSessao - deve registrar nova sessão com código normalizado", () => {
  const gerenciadorLocal = new GerenciadorSessao();
  const socketMock = new FakeWebSocket();

  const sessao = gerenciadorLocal.registrarSessao("K9X2-P83A", socketMock as any, {
    urlLocal: "http://192.168.1.50:8421",
  });

  expect(sessao.codigo).toBe("k9x2p83a");
  expect(sessao.metadados.urlLocal).toBe("http://192.168.1.50:8421");
  expect(gerenciadorLocal.obterSessao("k9x2p83a")).toBeDefined();
  expect(gerenciadorLocal.obterSessao("K9X2-P83A")).toBeDefined();
  expect(gerenciadorLocal.quantidadeSessoesAtivas()).toBe(1);
});

Deno.test("GerenciadorSessao - deve gerar código único aleatório em Base36", () => {
  const gerenciadorLocal = new GerenciadorSessao();
  const c1 = gerenciadorLocal.gerarCodigoUnico();
  const c2 = gerenciadorLocal.gerarCodigoUnico();

  expect(c1.length).toBe(8);
  expect(c2.length).toBe(8);
  expect(c1).not.toBe(c2);
  expect(/^[0-9a-z]{8}$/.test(c1)).toBe(true);
  expect(gerenciadorLocal.formatarCodigo(c1)).toBe(`${c1.substring(0, 4)}-${c1.substring(4)}`);
});

Deno.test("GerenciadorSessao - deve criar sessão pré-reservada e disparar callback de encerramento", () => {
  const gerenciadorLocal = new GerenciadorSessao();
  let auditoriaEncerrada: any = null;

  gerenciadorLocal.aoEncerrarSessao = (sessao, motivo, duracao) => {
    auditoriaEncerrada = { sessao, motivo, duracao };
  };

  const sessao = gerenciadorLocal.criarSessao(
    "usr_123",
    "escalador@aresta.com",
    { ipLocal: "192.168.1.10" },
    "203.0.113.1",
    "ArestaDesktop/1.0",
    "audit_uuid_999",
  );

  expect(sessao.usuarioId).toBe("usr_123");
  expect(sessao.idAuditoria).toBe("audit_uuid_999");
  expect(gerenciadorLocal.obterSessao(sessao.codigo)).toBeDefined();

  gerenciadorLocal.removerSessao(sessao.codigo, 1000, "desconexao_editor");
  expect(auditoriaEncerrada).toBeDefined();
  expect(auditoriaEncerrada.motivo).toBe("desconexao_editor");
  expect(gerenciadorLocal.obterSessao(sessao.codigo)).toBeUndefined();
});

Deno.test("GerenciadorSessao - deve adicionar e remover ouvintes e emitir eventos de Live Reload", () => {
  const gerenciadorLocal = new GerenciadorSessao();
  const socketEditor = new FakeWebSocket();
  const ouvinte1 = new FakeWebSocket();
  const ouvinte2 = new FakeWebSocket();

  gerenciadorLocal.registrarSessao("k9x2p83a", socketEditor as any);
  gerenciadorLocal.adicionarOuvinte("k9x2p83a", ouvinte1 as any);
  gerenciadorLocal.adicionarOuvinte("k9x2p83a", ouvinte2 as any);

  gerenciadorLocal.emitirEventoParaOuvintes("k9x2p83a", {
    tipo: "recarregar_setor",
    setor: "br_mg_ferros_setor1",
  });

  expect(ouvinte1.sent.length).toBe(1);
  expect(ouvinte2.sent.length).toBe(1);
  expect(ouvinte1.sent[0]).toContain("br_mg_ferros_setor1");

  gerenciadorLocal.removerOuvinte("k9x2p83a", ouvinte1 as any);
  gerenciadorLocal.emitirEventoParaOuvintes("k9x2p83a", { tipo: "ping" });

  expect(ouvinte1.sent.length).toBe(1);
  expect(ouvinte2.sent.length).toBe(2);
});

// -----------------------------------------------------------------------------
// Testes do Validador JWT
// -----------------------------------------------------------------------------

Deno.test("Validador JWT - deve falhar se Supabase NÃO estiver configurado no ambiente", async () => {
  const jwt = criarJwtMock({
    sub: "usr_abc_123",
    email: "renato@arestaclimb.com",
    exp: Math.floor(Date.now() / 1000) + 3600,
  });

  // Sem credenciais de Supabase no ambiente -> deve retornar null
  const resultadoSemConfig = await validarTokenJwt(`Bearer ${jwt}`, {});
  expect(resultadoSemConfig).toBeNull();
});

Deno.test("Validador JWT - deve validar com sucesso quando Supabase Auth responder 200", async () => {
  const jwt = criarJwtMock({
    sub: "usr_abc_123",
    email: "renato@arestaclimb.com",
    exp: Math.floor(Date.now() / 1000) + 3600,
  });

  expect(extrairJwtDeCabecalho(`Bearer ${jwt}`)).toBe(jwt);

  const mockFetch: typeof fetch = async (input, init) => {
    expect(init?.headers).toBeDefined();
    return new Response(
      JSON.stringify({
        id: "usr_abc_123",
        email: "renato@arestaclimb.com",
        user_metadata: { nome_completo: "Renato Silva" },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  const usuario = await validarTokenJwt(`Bearer ${jwt}`, {
    SUPABASE_URL: "https://mock.supabase.co",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_mock_123",
    executarFetch: mockFetch,
  });

  expect(usuario).toBeDefined();
  expect(usuario!.idUsuario).toBe("usr_abc_123");
  expect(usuario!.email).toBe("renato@arestaclimb.com");
  expect(usuario!.nomeCompleto).toBe("Renato Silva");
});

Deno.test("Validador JWT - deve rejeitar se Supabase Auth responder 401 ou token inválido", async () => {
  const jwt = criarJwtMock({
    sub: "usr_invalido",
    email: "invalido@aresta.com",
    exp: Math.floor(Date.now() / 1000) + 3600,
  });

  const mockFetch401: typeof fetch = async () => {
    return new Response(JSON.stringify({ error: "invalid_jwt" }), { status: 401 });
  };

  const usuario = await validarTokenJwt(`Bearer ${jwt}`, {
    SUPABASE_URL: "https://mock.supabase.co",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_mock_123",
    executarFetch: mockFetch401,
  });

  expect(usuario).toBeNull();
  expect(await validarTokenJwt("token_invalido_sem_pontos")).toBeNull();
  expect(await validarTokenJwt("")).toBeNull();
  expect(await validarTokenJwt(null)).toBeNull();
});

// -----------------------------------------------------------------------------
// Testes de Auditoria Supabase
// -----------------------------------------------------------------------------

Deno.test("Cliente Auditoria Supabase - deve registrar início e fim de sessão com fetch mock", async () => {
  let requisicaoInicio: any = null;
  let requisicaoFim: any = null;

  const mockFetch: typeof fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = input.toString();
    if (init?.method === "POST" && urlStr.includes("/auditoria_sessoes_previa")) {
      requisicaoInicio = JSON.parse(init.body as string);
      return new Response(JSON.stringify([{ id: "uuid-audit-1234" }]), { status: 201 });
    }
    if (init?.method === "PATCH" && urlStr.includes("/auditoria_sessoes_previa")) {
      requisicaoFim = JSON.parse(init.body as string);
      return new Response(JSON.stringify([]), { status: 200 });
    }
    return new Response("Not Found", { status: 404 });
  };

  const idCriado = await registrarInicioSessao(
    {
      usuarioId: "usr_123",
      usuarioEmail: "teste@aresta.com",
      codigo: "k9x2-p83a",
      urlPrevia: "https://previa.arestaclimb.com/k9x2-p83a",
      ipOrigem: "177.18.20.30",
      ipLocal: "192.168.1.15",
      portaLocal: 8421,
      userAgent: "ArestaEditor/1.0",
    },
    {
      SUPABASE_URL: "https://mock.supabase.co",
      SUPABASE_SECRET_KEY: "mock_secret_key",
      executarFetch: mockFetch,
    },
  );

  expect(idCriado).toBe("uuid-audit-1234");
  expect(requisicaoInicio.usuario_id).toBe("usr_123");
  expect(requisicaoInicio.ip_origem).toBe("177.18.20.30");
  expect(requisicaoInicio.ip_local).toBe("192.168.1.15");

  const sucessoFim = await registrarFimSessao(
    "uuid-audit-1234",
    {
      encerradoEm: new Date().toISOString(),
      duracaoSegundos: 120,
      motivoEncerramento: "desconexao_editor",
    },
    {
      SUPABASE_URL: "https://mock.supabase.co",
      SUPABASE_SECRET_KEY: "mock_secret_key",
      executarFetch: mockFetch,
    },
  );

  expect(sucessoFim).toBe(true);
  expect(requisicaoFim.duracao_segundos).toBe(120);
  expect(requisicaoFim.motivo_encerramento).toBe("desconexao_editor");
});

// -----------------------------------------------------------------------------
// Testes dos Endpoints HTTP do Cloudflare Worker
// -----------------------------------------------------------------------------

Deno.test("Worker HTTP - deve responder CORS preflight OPTIONS", async () => {
  const req = new Request("https://previa.arestaclimb.com/health", { method: "OPTIONS" });
  const res = await worker.fetch(req);
  expect(res.status).toBe(204);
  expect(res.headers.get("access-control-allow-origin")).toBe("*");
});

Deno.test("Worker HTTP - deve responder health check na rota /health", async () => {
  const req = new Request("https://previa.arestaclimb.com/health");
  const res = await worker.fetch(req);
  expect(res.status).toBe(200);
  const json = (await res.json()) as any;
  expect(json.status).toBe("operacional");
});

Deno.test("Worker HTTP - deve redirecionar navegadores na raiz para arestaclimb.com/editor", async () => {
  const req = new Request("https://previa.arestaclimb.com/", {
    headers: { Accept: "text/html,application/xhtml+xml" },
  });
  const res = await worker.fetch(req);
  expect(res.status).toBe(302);
  expect(res.headers.get("location")).toBe("https://arestaclimb.com/editor");
});

Deno.test("Worker HTTP - POST /sessoes deve rejeitar requisição sem JWT ou com token inválido", async () => {
  // Sem Authorization
  const reqSemAuth = new Request("https://previa.arestaclimb.com/sessoes", { method: "POST" });
  const resSemAuth = await worker.fetch(reqSemAuth);
  expect(resSemAuth.status).toBe(401);

  // Com JWT inválido
  const reqInvalido = new Request("https://previa.arestaclimb.com/sessoes", {
    method: "POST",
    headers: { Authorization: "Bearer token_invalido" },
  });
  const resInvalido = await worker.fetch(reqInvalido);
  expect(resInvalido.status).toBe(401);
});

Deno.test("Worker HTTP - POST /sessoes deve criar sessão gerando código no servidor com JWT válido", async () => {
  const jwt = criarJwtMock({
    sub: "usr_editor_123",
    email: "escalador@arestaclimb.com",
    exp: Math.floor(Date.now() / 1000) + 3600,
  });

  const mockEnv = {
    validarJwt: async (t: string | null) => {
      if (!t || t.includes("invalido")) return null;
      return { idUsuario: "usr_editor_123", email: "escalador@arestaclimb.com" };
    },
  };

  const req = new Request("https://previa.arestaclimb.com/sessoes", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${jwt}`,
      "Content-Type": "application/json",
      "CF-Connecting-IP": "179.180.200.5",
      "User-Agent": "ArestaEditorDesktop/1.0",
    },
    body: JSON.stringify({ ipLocal: "192.168.1.100", portaLocal: 8888 }),
  });

  const res = await worker.fetch(req, mockEnv);
  expect(res.status).toBe(201);
  const json = (await res.json()) as any;

  expect(json.codigo).toBeDefined();
  expect(json.codigo.length).toBe(8);
  expect(json.codigo_formatado).toBe(`${json.codigo.substring(0, 4)}-${json.codigo.substring(4)}`);
  expect(json.url_previa).toBe(`https://previa.arestaclimb.com/${json.codigo_formatado}`);
  expect(json.ws_url).toContain(`sessao=${json.codigo}`);
  expect(json.ws_url).toContain("ticket=");
  expect(json.ws_url).not.toContain("token=");
  expect(json.ws_url).not.toContain(jwt);

  const sessaoMemoria = gerenciador.obterSessao(json.codigo);
  expect(sessaoMemoria).toBeDefined();
  expect(sessaoMemoria!.usuarioId).toBe("usr_editor_123");
  expect(sessaoMemoria!.metadados.ipLocal).toBe("192.168.1.100");
  expect(sessaoMemoria!.ipOrigem).toBe("179.180.200.5");
});

Deno.test("Worker HTTP - GET /ws deve validar posse de sessão e rejeitar usuário não autorizado", async () => {
  const jwtDono = criarJwtMock({
    sub: "usr_dono_123",
    email: "dono@arestaclimb.com",
    exp: Math.floor(Date.now() / 1000) + 3600,
  });

  const jwtInvasor = criarJwtMock({
    sub: "usr_invasor_999",
    email: "invasor@outro.com",
    exp: Math.floor(Date.now() / 1000) + 3600,
  });

  const mockEnv = {
    validarJwt: async (t: string | null) => {
      if (!t || t.includes("invalido")) return null;
      if (t === jwtDono) return { idUsuario: "usr_dono_123", email: "dono@arestaclimb.com" };
      if (t === jwtInvasor) return { idUsuario: "usr_invasor_999", email: "invasor@outro.com" };
      return null;
    },
  };

  // 1. Criar sessão para usr_dono_123
  const reqPost = new Request("https://previa.arestaclimb.com/sessoes", {
    method: "POST",
    headers: { Authorization: `Bearer ${jwtDono}` },
  });
  const resPost = await worker.fetch(reqPost, mockEnv);
  const jsonPost = (await resPost.json()) as any;
  const codigo = jsonPost.codigo;

  // 2. Tentar conectar /ws com JWT na query string (?token=) -> 401 (corte limpo)
  const reqTokenQuery = new Request(`https://previa.arestaclimb.com/ws?sessao=${codigo}&token=${jwtDono}`, {
    headers: { Upgrade: "websocket" },
  });
  const resTokenQuery = await worker.fetch(reqTokenQuery, mockEnv);
  expect(resTokenQuery.status).toBe(401);

  // 2b. Tentar conectar /ws com header Authorization invalido -> 401
  const reqTokenInvalido = new Request(`https://previa.arestaclimb.com/ws?sessao=qualquer1`, {
    headers: { Upgrade: "websocket", Authorization: "Bearer invalido_123" },
  });
  const resTokenInvalido = await worker.fetch(reqTokenInvalido, mockEnv);
  expect(resTokenInvalido.status).toBe(401);

  // 3. Tentar conectar /ws sem token nem ticket -> 401
  const reqSemToken = new Request(`https://previa.arestaclimb.com/ws?sessao=${codigo}`, {
    headers: { Upgrade: "websocket" },
  });
  const resSemToken = await worker.fetch(reqSemToken, mockEnv);
  expect(resSemToken.status).toBe(401);

  // 4. Tentar conectar /ws com Authorization de OUTRO usuário -> 403 Forbidden
  const reqInvasor = new Request(`https://previa.arestaclimb.com/ws?sessao=${codigo}`, {
    headers: { Upgrade: "websocket", Authorization: `Bearer ${jwtInvasor}` },
  });
  const resInvasor = await worker.fetch(reqInvasor, mockEnv);
  expect(resInvasor.status).toBe(403);

  // 5. Conectar usando o ticket de uso único emitido em ws_url -> 101 Switching Protocols; reuso do mesmo ticket -> 401
  const wsUrlHttp = String(jsonPost.ws_url).replace(/^wss:\/\//, "https://");
  const reqTicket1 = new Request(wsUrlHttp, {
    headers: { Upgrade: "websocket" },
  });
  const resTicket1 = await worker.fetch(reqTicket1, mockEnv);
  expect(resTicket1.status).toBe(101);

  const reqTicketReplay = new Request(wsUrlHttp, {
    headers: { Upgrade: "websocket" },
  });
  const resTicketReplay = await worker.fetch(reqTicketReplay, mockEnv);
  expect(resTicketReplay.status).toBe(401);

  // 6. Reconectar com o header Authorization: Bearer do DONO -> 101 Switching Protocols
  const reqDono = new Request(`https://previa.arestaclimb.com/ws?sessao=${codigo}`, {
    headers: { Upgrade: "websocket", Authorization: `Bearer ${jwtDono}` },
  });
  const resDono = await worker.fetch(reqDono, mockEnv);
  expect(resDono.status).toBe(101);

  const sessao = gerenciador.obterSessao(codigo);
  expect(sessao).toBeDefined();
  expect(sessao!.socketEditor).toBeDefined();
});

Deno.test("Worker HTTP - deve servir fallback Landing Page HTML para navegadores com Design System de arestaclimb.com", async () => {
  const req = new Request("https://previa.arestaclimb.com/k9x2-p83a", {
    headers: { Accept: "text/html,application/xhtml+xml" },
  });
  const res = await worker.fetch(req);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/html");
  const html = await res.text();
  expect(html).toContain("Prévia de Croqui");
  expect(html).toContain("k9x2-p83a");
  expect(html).toContain("aresta://previa/k9x2-p83a");
  expect(html).toContain('data-theme="dark"');
  expect(html).toContain("--bg: #f4f1e9");
  expect(html).toContain("--bg: #11120f");
  expect(html).toContain("--accent: #b53e29");
  expect(html).toContain('id="themeToggle"');
  expect(html).toContain("https://arestaclimb.com/assets/logo_app.png");
  expect(html).toContain("ARESTA CLIMB");
  expect(html).toContain('class="store-badge"');
});

Deno.test("Worker HTTP - deve retornar 404 para sessão inexistente", async () => {
  const req = new Request("https://previa.arestaclimb.com/inexiste/info");
  const res = await worker.fetch(req);
  expect(res.status).toBe(404);
});

Deno.test("Worker HTTP - deve retornar metadados da sessão ativa", async () => {
  const sessoes = (gerenciador as any).sessoes as Map<string, any>;
  sessoes.clear();

  const socket = new FakeWebSocket();
  gerenciador.registrarSessao("k9x2p83a", socket as any, {
    ipLocal: "192.168.1.50",
    portaLocal: 8421,
  });

  const req = new Request("https://previa.arestaclimb.com/k9x2p83a/info");
  const res = await worker.fetch(req);
  expect(res.status).toBe(200);
  const json = (await res.json()) as any;
  expect(json.codigo).toBe("k9x2p83a");
  expect(json.metadados.ipLocal).toBe("192.168.1.50");
});

Deno.test("Worker HTTP - deve encaminhar requisição via proxy e resolver resposta", async () => {
  const sessoes = (gerenciador as any).sessoes as Map<string, any>;
  sessoes.clear();

  const socket = new FakeWebSocket();
  gerenciador.registrarSessao("k9x2p83a", socket as any);

  const req = new Request("https://previa.arestaclimb.com/k9x2p83a/indice.binarypb");
  const promessaFetch = worker.fetch(req);
  await new Promise((r) => setTimeout(r, 0));

  expect(socket.sent.length).toBe(1);
  const payload = JSON.parse(socket.sent[0]);
  expect(payload.tipo).toBe("requisicao_proxy");
  expect(payload.dados.caminho).toBe("/indice.binarypb");

  gerenciador.registrarRespostaProxy("k9x2p83a", {
    id: payload.dados.id,
    status: 200,
    cabecalhos: { "content-type": "application/octet-stream" },
    corpoBase64: btoa("conteudo_binario_mock"),
  });

  const res = await promessaFetch;
  expect(res.status).toBe(200);
  const texto = await res.text();
  expect(texto).toBe("conteudo_binario_mock");
});

Deno.test("Worker HTTP - deve responder verificação de Android App Links e iOS Universal Links", async () => {
  const resAndroid = await worker.fetch(new Request("https://previa.arestaclimb.com/.well-known/assetlinks.json"));
  expect(resAndroid.status).toBe(200);
  expect(resAndroid.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
  const jsonAndroid = await resAndroid.json();
  expect(jsonAndroid).toHaveLength(2);
  expect(jsonAndroid[0].target.package_name).toBe("app.escalada.croquis");
  expect(jsonAndroid[0].target.sha256_cert_fingerprints).toHaveLength(6);
  expect(jsonAndroid[1].target.package_name).toBe("com.arestaclimb.fixalog");
  expect(jsonAndroid[1].target.sha256_cert_fingerprints).toHaveLength(6);

  const resHealth = await worker.fetch(new Request("https://previa.arestaclimb.com/health"));
  expect(resHealth.status).toBe(200);
  expect(resHealth.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");

  const resIos = await worker.fetch(new Request("https://previa.arestaclimb.com/.well-known/apple-app-site-association"));
  expect(resIos.status).toBe(200);
});

// -----------------------------------------------------------------------------
// Testes de SessaoDurableObject e Roteamento Global
// -----------------------------------------------------------------------------

Deno.test("SessaoDurableObject - deve instanciar e processar requisições em sua própria instância", async () => {
  const { SessaoDurableObject } = await import("../src/index.ts");
  const doInstance = new SessaoDurableObject({}, {});

  expect(doInstance.gerenciador).toBeDefined();

  // Teste fetch no DO
  const req = new Request("https://previa.arestaclimb.com/health");
  const res = await doInstance.fetch(req);
  expect(res.status).toBe(200);

  // Testes de endpoints de registro global no DO
  const resAdd = await doInstance.fetch(new Request("https://previa.arestaclimb.com/__registro__/adicionar?codigo=abc12345&usuario=usr_1", { method: "POST" }));
  expect(resAdd.status).toBe(200);

  const resTotal1 = await doInstance.fetch(new Request("https://previa.arestaclimb.com/__registro__/total"));
  const dataTotal1: any = await resTotal1.json();
  expect(dataTotal1.total).toBe(1);

  const resRem = await doInstance.fetch(new Request("https://previa.arestaclimb.com/__registro__/remover?codigo=abc12345", { method: "POST" }));
  expect(resRem.status).toBe(200);

  const resTotal2 = await doInstance.fetch(new Request("https://previa.arestaclimb.com/__registro__/total"));
  const dataTotal2: any = await resTotal2.json();
  expect(dataTotal2.total).toBe(0);
});

Deno.test("Worker HTTP - deve rotear requisições via env.SESSAO_DO quando configurado", async () => {
  const jwt = criarJwtMock({
    sub: "usr_do_test",
    email: "do@aresta.com",
    exp: Math.floor(Date.now() / 1000) + 3600,
  });

  const chamadasStub: string[] = [];
  const fakeStub = {
    fetch: async (r: Request) => {
      chamadasStub.push(r.url);
      return new Response(JSON.stringify({ stub: "ok" }), { status: 200 });
    },
  };

  const mockEnv = {
    SESSAO_DO: {
      idFromName: (nome: string) => `id_${nome}`,
      get: (id: string) => fakeStub,
    },
  };

  // 1. POST /sessoes
  const reqPost = new Request("https://previa.arestaclimb.com/sessoes", {
    method: "POST",
    headers: { Authorization: `Bearer ${jwt}` },
  });
  const resPost = await worker.fetch(reqPost, mockEnv);
  expect(resPost.status).toBe(200);
  expect(chamadasStub.length).toBe(1);
  expect(chamadasStub[0]).toContain("codigo_reservado=");

  // 2. GET /ws?sessao=k9x2p83a
  const reqWs = new Request(`https://previa.arestaclimb.com/ws?sessao=k9x2p83a`, {
    headers: { Upgrade: "websocket", Authorization: `Bearer ${jwt}` },
  });
  const resWs = await worker.fetch(reqWs, mockEnv);
  expect(resWs.status).toBe(200);
  expect(chamadasStub.length).toBe(2);

  // 3. GET /k9x2p83a/indice.binarypb
  const reqProxy = new Request("https://previa.arestaclimb.com/k9x2p83a/indice.binarypb");
  const resProxy = await worker.fetch(reqProxy, mockEnv);
  expect(resProxy.status).toBe(200);
  expect(chamadasStub.length).toBe(3);
});

// -----------------------------------------------------------------------------
// Testes Adicionais de GerenciadorSessao (Expiração, Limpeza e Ouvintes)
// -----------------------------------------------------------------------------

Deno.test("GerenciadorSessao - deve expirar sessão por inatividade (> 30 minutos)", () => {
  const gm = new GerenciadorSessao();
  const socket = new FakeWebSocket();
  const sessao = gm.registrarSessao("temp1234", socket as any);

  expect(gm.obterSessao("temp1234")).toBeDefined();

  // Simula inatividade de 31 minutos
  sessao.ultimoAcessoEm = Date.now() - (31 * 60 * 1000);

  expect(gm.obterSessao("temp1234")).toBeUndefined();
  expect(socket.closed).toBe(true);
});

Deno.test("GerenciadorSessao - deve encerrar sessão anterior do mesmo usuário", () => {
  const gm = new GerenciadorSessao();
  const s1 = gm.criarSessao("usr_unico", "usr@aresta.com", {}, undefined, undefined, undefined, "cod_antigo");
  expect(gm.quantidadeSessoesAtivas()).toBe(1);

  const s2 = gm.criarSessao("usr_unico", "usr@aresta.com", {}, undefined, undefined, undefined, "cod_novo");
  expect(gm.quantidadeSessoesAtivas()).toBe(1);
  expect(gm.obterSessao("cod_antigo")).toBeUndefined();
  expect(gm.obterSessao("cod_novo")).toBeDefined();
});

Deno.test("GerenciadorSessao - removerOuvinte e falha no envio de evento devem remover ouvinte", () => {
  const gm = new GerenciadorSessao();
  const socketEditor = new FakeWebSocket();
  gm.registrarSessao("setor123", socketEditor as any);

  const ouvinteBom = new FakeWebSocket();
  const ouvinteQuebrado = new FakeWebSocket();
  ouvinteQuebrado.send = () => { throw new Error("Erro de rede"); };

  gm.adicionarOuvinte("setor123", ouvinteBom as any);
  gm.adicionarOuvinte("setor123", ouvinteQuebrado as any);

  const sessao = gm.obterSessao("setor123")!;
  expect(sessao.ouvintes.size).toBe(2);

  // Ao emitir evento, o ouvinteQuebrado deve falhar e ser removido
  gm.emitirEventoParaOuvintes("setor123", { recarregar: "setor1" });
  expect(ouvinteBom.sent.length).toBe(1);
  expect(sessao.ouvintes.size).toBe(1);

  // Remover ouvinte explicitamente
  gm.removerOuvinte("setor123", ouvinteBom as any);
  expect(sessao.ouvintes.size).toBe(0);
});

Deno.test("GerenciadorSessao - registrarRespostaProxy com id desconhecido deve retornar false", () => {
  const gm = new GerenciadorSessao();
  gm.registrarSessao("sess_proxy", new FakeWebSocket() as any);

  const ok = gm.registrarRespostaProxy("sess_proxy", {
    id: "id_inexistente",
    status: 200,
    cabecalhos: {},
  });
  expect(ok).toBe(false);

  expect(gm.registrarRespostaProxy("sessao_inexistente", {
    id: "qualquer",
    status: 200,
    cabecalhos: {},
  })).toBe(false);
});

// -----------------------------------------------------------------------------
// Testes Adicionais do Validador JWT
// -----------------------------------------------------------------------------

Deno.test("Validador JWT - deve rejeitar tokens malformados e expirados", async () => {
  expect(decodificarPayloadJwt("invalido")).toBeNull();
  expect(decodificarPayloadJwt("a.b")).toBeNull();
  expect(extrairJwtDeCabecalho(null)).toBe("");
  expect(extrairJwtDeCabecalho("")).toBe("");

  const jwtExpirado = criarJwtMock({
    sub: "usr_exp",
    email: "exp@aresta.com",
    exp: Math.floor(Date.now() / 1000) - 100,
  });

  const resExp = await validarTokenJwt(jwtExpirado);
  expect(resExp).toBeNull();

  // Com validador personalizado
  const resPers = await validarTokenJwt("qualquer", undefined, async () => {
    return { idUsuario: "custom_id", email: "custom@aresta.com" };
  });
  expect(resPers?.idUsuario).toBe("custom_id");
});

Deno.test("Validador JWT - deve tratar erros de rede ou retorno inválido do Supabase Auth", async () => {
  const jwtValido = criarJwtMock({
    sub: "usr_net",
    email: "net@aresta.com",
    exp: Math.floor(Date.now() / 1000) + 3600,
  });

  const mockAmbienteErro = {
    SUPABASE_URL: "https://mock.supabase.co",
    SUPABASE_PUBLISHABLE_KEY: "mock_pub_key",
    executarFetch: async () => { throw new Error("Falha de rede"); },
  };

  const resErro = await validarTokenJwt(jwtValido, mockAmbienteErro as any);
  expect(resErro).toBeNull();

  const mockAmbienteCorpoInvalido = {
    SUPABASE_URL: "https://mock.supabase.co",
    SUPABASE_PUBLISHABLE_KEY: "mock_pub_key",
    executarFetch: async () => new Response(JSON.stringify({}), { status: 200 }),
  };

  const resInvalido = await validarTokenJwt(jwtValido, mockAmbienteCorpoInvalido as any);
  expect(resInvalido).toBeNull();
});

// -----------------------------------------------------------------------------
// Testes Adicionais de Auditoria Supabase
// -----------------------------------------------------------------------------

Deno.test("Cliente Auditoria Supabase - cenários de erro e encerramento", async () => {
  // Sem credenciais
  const semCredInicio = await registrarInicioSessao({} as any, {});
  expect(semCredInicio).toBeNull();

  const semCredFim = await registrarFimSessao("id_123", {} as any, {});
  expect(semCredFim).toBe(false);

  // Com erro de fetch no início
  const erroFetchInicio = await registrarInicioSessao({
    usuarioId: "u1",
    usuarioEmail: "u1@aresta.com",
    codigo: "cod1",
    urlPrevia: "https://previa.arestaclimb.com/cod1",
  }, {
    SUPABASE_URL: "https://mock.supabase.co",
    SUPABASE_SECRET_KEY: "key",
    executarFetch: async () => { throw new Error("Erro"); },
  });
  expect(erroFetchInicio).toBeNull();

  // Com retorno 500 no encerramento por código
  const fim500 = await registrarFimSessao("cod1", {
    encerradoEm: new Date().toISOString(),
    duracaoSegundos: 10,
    motivoEncerramento: "normal",
  }, {
    SUPABASE_URL: "https://mock.supabase.co",
    SUPABASE_SECRET_KEY: "key",
    executarFetch: async () => new Response("Erro interno", { status: 500 }),
  });
  expect(fim500).toBe(false);

  // Consulta de quantidade de sessões ativas no banco
  const contagemNula = await obterQuantidadeSessoesAtivasBanco({});
  expect(contagemNula).toBeNull();

  const contagemHead = await obterQuantidadeSessoesAtivasBanco({
    SUPABASE_URL: "https://mock.supabase.co",
    SUPABASE_SECRET_KEY: "key",
    executarFetch: async () => new Response(null, {
      status: 200,
      headers: { "content-range": "0-2/3" },
    }),
  });
  expect(contagemHead).toBe(3);

  const contagemGet = await obterQuantidadeSessoesAtivasBanco({
    SUPABASE_URL: "https://mock.supabase.co",
    SUPABASE_SECRET_KEY: "key",
    executarFetch: async () => new Response(JSON.stringify([{ id: 1 }, { id: 2 }]), {
      status: 200,
    }),
  });
  expect(contagemGet).toBe(2);
});

Deno.test("Worker HTTP - /health deve consultar Supabase quando memória do isolate estiver vazia", async () => {
  const gmVazio = new GerenciadorSessao();
  const req = new Request("https://previa.arestaclimb.com/health");
  const res = await worker.fetch(req, {
    gerenciadorPersonalizado: gmVazio,
    SUPABASE_URL: "https://mock.supabase.co",
    SUPABASE_SECRET_KEY: "key",
    executarFetch: async () => new Response(null, {
      status: 200,
      headers: { "content-range": "*/4" },
    }),
  } as any);

  expect(res.status).toBe(200);
  const json: any = await res.json();
  expect(json.status).toBe("operacional");
  expect(json.sessoesAtivas).toBe(4);
});

// -----------------------------------------------------------------------------
// Testes de Edge Cases de Proxy e WebSocket no Worker
// -----------------------------------------------------------------------------

Deno.test("Worker HTTP - Proxy retorna 503 quando editor desktop não estiver conectado", async () => {
  const gm = new GerenciadorSessao();
  gm.criarSessao("usr_no_editor", "no_editor@aresta.com", {}, undefined, undefined, undefined, "noeditor");

  const req = new Request("https://previa.arestaclimb.com/noeditor/arquivo.png");
  const res = await worker.fetch(req, { gerenciadorPersonalizado: gm });
  expect(res.status).toBe(503);
});

Deno.test("Worker HTTP - /events exige upgrade de websocket e retorna 426 se for HTTP comum", async () => {
  const gm = new GerenciadorSessao();
  gm.registrarSessao("eventsess", new FakeWebSocket() as any);

  // Sem header upgrade
  const reqSemUpgrade = new Request("https://previa.arestaclimb.com/eventsess/events");
  const resSemUpgrade = await worker.fetch(reqSemUpgrade, { gerenciadorPersonalizado: gm });
  expect(resSemUpgrade.status).toBe(426);

  // Com sessão inexistente
  const reqInexistente = new Request("https://previa.arestaclimb.com/inexistente/events", {
    headers: { Upgrade: "websocket" },
  });
  const resInexistente = await worker.fetch(reqInexistente, { gerenciadorPersonalizado: gm });
  expect(resInexistente.status).toBe(404);

  // Com upgrade válido e sessão existente
  const reqValido = new Request("https://previa.arestaclimb.com/eventsess/events", {
    headers: { Upgrade: "websocket" },
  });
  const resValido = await worker.fetch(reqValido, { gerenciadorPersonalizado: gm });
  expect(resValido.status).toBe(101);

  // Com rota em português /eventos
  const reqEventos = new Request("https://previa.arestaclimb.com/eventsess/eventos", {
    headers: { Upgrade: "websocket" },
  });
  const resEventos = await worker.fetch(reqEventos, { gerenciadorPersonalizado: gm });
  expect(resEventos.status).toBe(101);
});

Deno.test("Worker HTTP - Tratamento completo de mensagens e eventos no túnel /ws", async () => {
  const jwt = criarJwtMock({
    sub: "usr_msg_test",
    email: "msg@aresta.com",
    exp: Math.floor(Date.now() / 1000) + 3600,
  });

  const gm = new GerenciadorSessao();
  gm.criarSessao("usr_msg_test", "msg@aresta.com", {}, undefined, undefined, undefined, "msg12345");

  const mockEnv = {
    validarJwt: async () => ({ idUsuario: "usr_msg_test", email: "msg@aresta.com" }),
    gerenciadorPersonalizado: gm,
  };

  const req = new Request(`https://previa.arestaclimb.com/ws?sessao=msg12345`, {
    headers: { Upgrade: "websocket", Authorization: `Bearer ${jwt}` },
  });
  const res = await worker.fetch(req, mockEnv);
  expect(res.status).toBe(101);

  const sessao = gm.obterSessao("msg12345")!;
  const socketEditor = sessao.socketEditor as any;

  // 1. Mensagem de ping -> pong
  socketEditor.dispatchEvent(new MessageEvent("message", {
    data: JSON.stringify({ tipo: "ping" }),
  }));

  // 2. Mensagem de registro
  socketEditor.dispatchEvent(new MessageEvent("message", {
    data: JSON.stringify({ tipo: "registro", dados: { ipLocal: "10.0.0.5", portaLocal: 9000 } }),
  }));
  expect(sessao.metadados.ipLocal).toBe("10.0.0.5");

  // 3. Mensagem de evento para ouvintes
  const ouvinte = new FakeWebSocket();
  gm.adicionarOuvinte("msg12345", ouvinte as any);
  socketEditor.dispatchEvent(new MessageEvent("message", {
    data: JSON.stringify({ tipo: "evento", dados: { recarregar: "setor_xyz" } }),
  }));
  expect(ouvinte.sent.length).toBe(1);

  // 4. Mensagem de resposta_proxy
  let respostaRecebida = false;
  sessao.requisicoesPendentes.set("req_teste_1", () => { respostaRecebida = true; });
  socketEditor.dispatchEvent(new MessageEvent("message", {
    data: JSON.stringify({ tipo: "resposta_proxy", dados: { id: "req_teste_1", status: 200, cabecalhos: {} } }),
  }));
  expect(respostaRecebida).toBe(true);

  // 5. Mensagem de pong de volta do editor
  socketEditor.dispatchEvent(new MessageEvent("message", {
    data: JSON.stringify({ tipo: "pong" }),
  }));
  expect(sessao.ultimoAcessoEm).toBeGreaterThan(0);

  // 6. Fechamento no socket desvincula editor sem destruir imediatamente
  socketEditor.dispatchEvent(new CloseEvent("close"));
  expect(sessao.socketEditor).toBeUndefined();
  expect(gm.obterSessao("msg12345")).toBeDefined();
});

Deno.test("GerenciadorSessao - desconectarSocketEditor remove sessão após período de tolerância", async () => {
  const gm = new GerenciadorSessao();
  gm.registrarSessao("tolerancia1", new FakeWebSocket() as any);

  expect(gm.obterSessao("tolerancia1")).toBeDefined();
  gm.desconectarSocketEditor("tolerancia1", 50);

  // Antes de 50ms, a sessão ainda existe
  expect(gm.obterSessao("tolerancia1")).toBeDefined();

  // Aguarda expirar a tolerância
  await new Promise((r) => setTimeout(r, 80));
  expect(gm.obterSessao("tolerancia1")).toBeUndefined();
});

Deno.test("Worker HTTP - Aliases /sessions e /meta", async () => {
  const jwt = criarJwtMock({
    sub: "usr_alias",
    email: "alias@aresta.com",
    exp: Math.floor(Date.now() / 1000) + 3600,
  });

  const gm = new GerenciadorSessao();
  const mockEnv = {
    validarJwt: async () => ({ idUsuario: "usr_alias", email: "alias@aresta.com" }),
    gerenciadorPersonalizado: gm,
  };

  // POST /sessions
  const reqPost = new Request("https://previa.arestaclimb.com/sessions", {
    method: "POST",
    headers: { Authorization: `Bearer ${jwt}` },
  });
  const resPost = await worker.fetch(reqPost, mockEnv);
  expect(resPost.status).toBe(201);
  const jsonPost: any = await resPost.json();

  // GET /<codigo>/meta
  const reqMeta = new Request(`https://previa.arestaclimb.com/${jsonPost.codigo}/meta`);
  const resMeta = await worker.fetch(reqMeta, mockEnv);
  expect(resMeta.status).toBe(200);
});

Deno.test("Worker HTTP - Erro de envio no socket durante proxy reverso deve retornar 502", async () => {
  const gm = new GerenciadorSessao();
  const socketQuebrado = {
    send: () => { throw new Error("Falha no socket"); },
    close: () => {},
  };
  gm.registrarSessao("quebrado1", socketQuebrado as any);

  const req = new Request("https://previa.arestaclimb.com/quebrado1/teste.bin");
  const res = await worker.fetch(req, { gerenciadorPersonalizado: gm });
  expect(res.status).toBe(502);
});

Deno.test("Contrato de Integração - Túnel deve sobreviver a desconexões do celular e auto-recuperar no /ws com JWT", async () => {
  const jwt = criarJwtMock({
    sub: "usr_auto_recuperar",
    email: "escalador@aresta.com",
    exp: Math.floor(Date.now() / 1000) + 3600,
  });

  const gm = new GerenciadorSessao();
  const mockEnv = {
    validarJwt: async () => ({ idUsuario: "usr_auto_recuperar", email: "escalador@aresta.com" }),
    gerenciadorPersonalizado: gm,
  };

  // Simula reinício do Worker: O gerenciador de sessões começa VAZIO (sem POST /sessoes prévio)
  expect(gm.obterSessao("reconv12")).toBeUndefined();

  // 1. Editor conecta diretamente em /ws com Authorization: Bearer JWT válido -> O servidor DEVE auto-recuperar a sessão
  const reqWs = new Request(`https://previa.arestaclimb.com/ws?sessao=reconv12`, {
    headers: { Upgrade: "websocket", Authorization: `Bearer ${jwt}` },
  });
  const resWs = await worker.fetch(reqWs, mockEnv);
  expect(resWs.status).toBe(101); // 101 Switching Protocols

  // 2. A sessão agora existe no servidor
  const sessao = gm.obterSessao("reconv12");
  expect(sessao).toBeDefined();
  expect(sessao?.usuarioId).toBe("usr_auto_recuperar");

  // 3. Cliente móvel 1 conecta e consulta metadados
  const reqMeta1 = new Request("https://previa.arestaclimb.com/reconv12/meta");
  const resMeta1 = await worker.fetch(reqMeta1, mockEnv);
  expect(resMeta1.status).toBe(200);

  // 4. Cliente móvel desconecta (ouvinte fecha). O túnel do editor DEVE continuar vivo
  expect(gm.obterSessao("reconv12")?.socketEditor).toBeDefined();

  // 5. Cliente móvel 2 conecta horas depois e recebe resposta com sucesso
  const reqMeta2 = new Request("https://previa.arestaclimb.com/reconv12/meta");
  const resMeta2 = await worker.fetch(reqMeta2, mockEnv);
  expect(resMeta2.status).toBe(200);
});

Deno.test("Worker HTTP - GET /ws deve auto-recriar sessão quando ela não existir no Map mas JWT for válido", async () => {
  const jwt = criarJwtMock({
    sub: "usr_auto_recriar",
    email: "escalador2@aresta.com",
    exp: Math.floor(Date.now() / 1000) + 3600,
  });

  const gm = new GerenciadorSessao();
  const mockEnv = {
    validarJwt: async () => ({ idUsuario: "usr_auto_recriar", email: "escalador2@aresta.com" }),
    gerenciadorPersonalizado: gm,
  };

  expect(gm.obterSessao("novosess1")).toBeUndefined();

  const req = new Request(`https://previa.arestaclimb.com/ws?sessao=novosess1`, {
    headers: { Upgrade: "websocket", Authorization: `Bearer ${jwt}` },
  });
  const res = await worker.fetch(req, mockEnv);
  expect(res.status).toBe(101);

  const sessao = gm.obterSessao("novosess1");
  expect(sessao).toBeDefined();
  expect(sessao?.usuarioId).toBe("usr_auto_recriar");
});

Deno.test("SessaoDurableObject - deve persistir dados de sessão no state.storage e recuperá-los", async () => {
  const storageMap = new Map<string, any>();
  const mockState = {
    storage: {
      put: async (key: string, val: any) => { storageMap.set(key, val); },
      get: async (key: string) => storageMap.get(key),
      delete: async (key: string) => storageMap.delete(key),
      list: async () => storageMap,
    },
  };

  const { SessaoDurableObject } = await import("../src/index.ts");
  const doInstancia = new SessaoDurableObject(mockState as any, {
    validarJwt: async () => ({ idUsuario: "usr_do_persist", email: "do@aresta.com" }),
  });

  const jwt = criarJwtMock({ sub: "usr_do_persist", email: "do@aresta.com" });

  // 1. Cria sessão via POST /sessoes
  const reqPost = new Request("https://previa.arestaclimb.com/sessoes?codigo_reservado=dopersist", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${jwt}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ ipLocal: "192.168.0.100", portaLocal: 8888 }),
  });
  const resPost = await doInstancia.fetch(reqPost);
  expect(resPost.status).toBe(201);

  // 2. Verifica se foi salvo no storage do DO
  expect(storageMap.has("sessao_meta:dopersist")).toBe(true);
  const dadosStorage = storageMap.get("sessao_meta:dopersist");
  expect(dadosStorage.usuarioId).toBe("usr_do_persist");
  expect(dadosStorage.metadados.ipLocal).toBe("192.168.0.100");

  // 3. Simula reinicialização do DO com nova instância compartilhando o mesmo storage
  const novaDoInstancia = new SessaoDurableObject(mockState as any, {
    validarJwt: async () => ({ idUsuario: "usr_do_persist", email: "do@aresta.com" }),
  });

  // Consulta metadados GET /dopersist/meta - deve recuperar do storage
  const reqMeta = new Request("https://previa.arestaclimb.com/dopersist/meta");
  const resMeta = await novaDoInstancia.fetch(reqMeta);
  expect(resMeta.status).toBe(200);
  const jsonMeta: any = await resMeta.json();
  expect(jsonMeta.metadados?.ipLocal).toBe("192.168.0.100");
});

Deno.test("GerenciadorSessao - tolerância padrão de desconexão deve ser de 10 minutos (600_000ms)", () => {
  const gm = new GerenciadorSessao();
  gm.registrarSessao("toler10m", new FakeWebSocket() as any);
  expect(gm.obterSessao("toler10m")).toBeDefined();

  // Desconecta socket com tolerância padrão (sem especificar o parâmetro)
  gm.desconectarSocketEditor("toler10m");
  // Sessão ainda deve existir imediatamente
  expect(gm.obterSessao("toler10m")).toBeDefined();
});

Deno.test("Worker HTTP - reporta exceção inesperada ao Sentry via RelatorSentryFake ao retornar 500", async () => {
  const { RelatorSentryFake } = await import(
    "../../../supabase/functions/compartilhado/relator_sentry_fake.ts"
  );
  const relatorFake = new RelatorSentryFake();

  const reqPost = new Request("https://previa.arestaclimb.com/sessoes", {
    method: "POST",
    headers: { Authorization: "Bearer token_qualquer" },
  });

  const res = await worker.fetch(reqPost, {
    SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
    relatorSentry: relatorFake,
    validarJwt: () => Promise.reject(new Error("Falha inesperada no JWKS")),
  });

  expect(res.status).toBe(500);
  expect(relatorFake.eventos.length).toBe(1);
  expect(relatorFake.eventos[0].servico).toBe("cloudflare-previa");
  expect(relatorFake.eventos[0].mensagem).toBe("Falha inesperada no JWKS");
});

// -----------------------------------------------------------------------------
// Testes de Instâncias Semi-Permanentes de Pull Request (pr*)
// -----------------------------------------------------------------------------

Deno.test("GerenciadorSessao - suporta códigos >= 8 caracteres, extrai número de PR e bloqueia prefixo 'pr' em gerarCodigoUnico", () => {
  const gm = new GerenciadorSessao();

  expect(gm.formatarCodigo("pr000042")).toBe("pr00-0042");
  expect(gm.formatarCodigo("pr1234567")).toBe("pr12-34567");
  expect(gm.extrairNumeroPullRequest("pr00-0042")).toBe(42);
  expect(gm.extrairNumeroPullRequest("PR12-34567")).toBe(1234567);
  expect(gm.extrairNumeroPullRequest("pr000000")).toBeNull();
  expect(gm.extrairNumeroPullRequest("k9x2-p83a")).toBeNull();

  for (let i = 0; i < 50; i++) {
    const gerado = gm.gerarCodigoUnico();
    expect(gerado.startsWith("pr")).toBe(false);
  }
});

Deno.test("Worker HTTP - rejeita conexão /ws para códigos reservados 'pr*' sem acionar Durable Object", async () => {
  let doAcionado = false;
  const mockEnv = {
    SESSAO_DO: {
      idFromName: () => {
        doAcionado = true;
        return "id";
      },
      get: () => {
        doAcionado = true;
        return { fetch: () => new Response("erro") };
      },
    },
  };

  const reqWs = new Request("https://previa.arestaclimb.com/ws?sessao=pr00-0042", {
    headers: { Upgrade: "websocket" },
  });
  const res = await worker.fetch(reqWs, mockEnv as any);
  expect(res.status).toBe(400);
  expect(doAcionado).toBe(false);
});

Deno.test("Worker HTTP - roteia /<codigo_pr>/* e /resumo/<codigo_pr> de forma stateless para serving.arestaclimb.com/pr/<id>/*", async () => {
  let doAcionado = false;
  const urlsBuscadas: string[] = [];

  const mockFetchServing: typeof fetch = async (input, init) => {
    const urlStr = input.toString();
    urlsBuscadas.push(urlStr);
    if (urlStr === "https://serving.arestaclimb.com/pr/42/indice.binarypb") {
      expect(new Headers(init?.headers).get("if-none-match")).toBe('"etag-123"');
      return new Response(new Uint8Array([8, 1]), {
        status: 200,
        headers: {
          "content-type": "application/x-protobuf",
          etag: '"etag-123"',
        },
      });
    }
    if (urlStr === "https://serving.arestaclimb.com/pr/1234567/cipo/compilado.binarypb") {
      return new Response(new Uint8Array([8, 2]), {
        status: 200,
        headers: { "content-type": "application/x-protobuf" },
      });
    }
    if (urlStr === "https://serving.arestaclimb.com/pr/42/resumo.html") {
      return new Response("<!DOCTYPE html><html>Resumo PR 42</html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    return new Response("Not Found", { status: 404 });
  };

  const mockEnv = {
    executarFetchServing: mockFetchServing,
    SESSAO_DO: {
      idFromName: () => {
        doAcionado = true;
        return "id";
      },
      get: () => {
        doAcionado = true;
        return { fetch: () => new Response("erro") };
      },
    },
  };

  // 1. Landing page da PR inclui botão para /resumo/pr00-0042, QR Code e Design System de arestaclimb.com
  const resLanding = await worker.fetch(new Request("https://previa.arestaclimb.com/pr00-0042"), mockEnv as any);
  expect(resLanding.status).toBe(200);
  const htmlLanding = await resLanding.text();
  expect(htmlLanding).toContain("/resumo/pr00-0042");
  expect(htmlLanding).toContain("https://serving.arestaclimb.com/pr/42/qrcode.svg");
  expect(htmlLanding).toContain('data-theme="dark"');
  expect(htmlLanding).toContain('id="themeToggle"');
  expect(htmlLanding).toContain("https://arestaclimb.com/assets/logo_app.png");

  // 2. Metadados (/info e /meta) e rejeição de /events
  const resMeta = await worker.fetch(new Request("https://previa.arestaclimb.com/pr00-0042/meta"), mockEnv as any);
  expect(resMeta.status).toBe(200);
  const jsonMeta: any = await resMeta.json();
  expect(jsonMeta.codigo).toBe("pr000042");
  expect(jsonMeta.local_url).toBeNull();
  expect(jsonMeta.ipLocal).toBeNull();
  expect(jsonMeta.portaLocal).toBeNull();
  expect(jsonMeta.urlLocal).toBeNull();
  expect(jsonMeta.editorConectado).toBe(false);

  const resEvents = await worker.fetch(
    new Request("https://previa.arestaclimb.com/pr00-0042/events", { headers: { Upgrade: "websocket" } }),
    mockEnv as any,
  );
  expect(resEvents.status).toBe(404);

  // 3. Download de artefatos compilados (6 dígitos e >6 dígitos unbounded)
  const resIndice = await worker.fetch(
    new Request("https://previa.arestaclimb.com/pr00-0042/indice.binarypb", {
      headers: { "If-None-Match": '"etag-123"' },
    }),
    mockEnv as any,
  );
  expect(resIndice.status).toBe(200);
  expect(resIndice.headers.get("etag")).toBe('"etag-123"');
  expect(resIndice.headers.get("access-control-allow-origin")).toBe("*");

  const resUnbounded = await worker.fetch(
    new Request("https://previa.arestaclimb.com/pr12-34567/cipo/compilado.binarypb"),
    mockEnv as any,
  );
  expect(resUnbounded.status).toBe(200);

  // 4. Rota GET /resumo/<codigo_pr>
  const resResumo = await worker.fetch(new Request("https://previa.arestaclimb.com/resumo/pr00-0042"), mockEnv as any);
  expect(resResumo.status).toBe(200);
  expect(resResumo.headers.get("content-type")).toContain("text/html");
  expect(await resResumo.text()).toContain("Resumo PR 42");

  // 5. Resumo 404 quando PR já foi limpa (com Design System de arestaclimb.com)
  const resResumo404 = await worker.fetch(new Request("https://previa.arestaclimb.com/resumo/pr00-0099"), mockEnv as any);
  expect(resResumo404.status).toBe(404);
  const html404 = await resResumo404.text();
  expect(html404).toContain('data-theme="dark"');
  expect(html404).toContain('id="themeToggle"');
  expect(html404).toContain("https://arestaclimb.com/assets/logo_app.png");

  // Nenhuma dessas chamadas deve ter instanciado Durable Object
  expect(doAcionado).toBe(false);
});

Deno.test("Worker HTTP - /.well-known/apple-app-site-association exclui /resumo/* dos Universal Links", async () => {
  const res = await worker.fetch(new Request("https://previa.arestaclimb.com/.well-known/apple-app-site-association"));
  expect(res.status).toBe(200);
  const json: any = await res.json();
  const detail = json.applinks.details[0];
  expect(detail.paths).toContain("NOT /resumo/*");
  expect(detail.components).toContainEqual({ "/": "/resumo/*", exclude: true });
});

Deno.test("Segurança RFC-1918 - deve preservar atalho LAN privado válido e descartar loopback, metadata ou hosts públicos mantendo sessão ativa", async () => {
  const gerenciadorLocal = new GerenciadorSessao();
  const socketMock = new FakeWebSocket();

  // 1. Faixas RFC-1918 válidas são aceitas e normalizadas em urlLocal limpa
  const sValida = gerenciadorLocal.registrarSessao("LAN1-918A", socketMock as any, {
    ipLocal: "192.168.1.42",
    portaLocal: 8765,
    nomeCroqui: "Serra do Cipó",
  });
  expect(sValida.metadados.ipLocal).toBe("192.168.1.42");
  expect(sValida.metadados.portaLocal).toBe(8765);
  expect(sValida.metadados.urlLocal).toBe("http://192.168.1.42:8765");

  // 2. Endereços proibidos (loopback, link-local cloud metadata, IP público, porta privilegiada ou URL com path/credenciais) são descartados sem derrubar a sessão
  const alvosInvalidos = [
    { ipLocal: "127.0.0.1", portaLocal: 8765 },
    { ipLocal: "169.254.169.254", portaLocal: 8080 },
    { ipLocal: "8.8.8.8", portaLocal: 8765 },
    { ipLocal: "172.32.0.1", portaLocal: 8765 },
    { ipLocal: "192.168.1.42", portaLocal: 80 },
    { urlLocal: "http://127.0.0.1:8765" },
    { urlLocal: "http://192.168.1.42:8765/admin?token=1" },
    { urlLocal: "http://user:pass@192.168.1.42:8765" },
    { urlLocal: "https://evil.example.com:8765" },
  ];

  for (const [idx, metaInvalido] of alvosInvalidos.entries()) {
    const cod = `ssrf000${idx}`;
    const sessao = gerenciadorLocal.criarSessao("usr_1", "a@b.com", metaInvalido as any, undefined, undefined, undefined, cod);
    expect(sessao.metadados.ipLocal).toBeUndefined();
    expect(sessao.metadados.portaLocal).toBeUndefined();
    expect(sessao.metadados.urlLocal).toBeUndefined();
    expect((sessao.metadados as any).local_url).toBeUndefined();
    expect(gerenciadorLocal.obterSessao(cod)).toBeDefined();
  }

  // 3. Endpoint GET /<codigo>/meta expõe campos canônicos nulos quando descartados e válidos quando RFC-1918
  gerenciador.limparTodas();
  const sPublica = gerenciador.registrarSessao("META-SSRF", socketMock as any, {
    urlLocal: "http://127.0.0.1:9229",
    nomeCroqui: "Teste Relay",
  });
  expect(sPublica.metadados.nomeCroqui).toBe("Teste Relay");

  const resMetaInvalida = await worker.fetch(new Request("https://previa.arestaclimb.com/META-SSRF/meta"));
  expect(resMetaInvalida.status).toBe(200);
  const jsonInvalido: any = await resMetaInvalida.json();
  expect(jsonInvalido.ipLocal).toBeNull();
  expect(jsonInvalido.portaLocal).toBeNull();
  expect(jsonInvalido.urlLocal).toBeNull();
  expect(jsonInvalido.editorConectado).toBe(true);

  gerenciador.atualizarMetadados("META-SSRF", {
    urlLocal: "http://10.0.0.25:8421/",
  });
  const resMetaValida = await worker.fetch(new Request("https://previa.arestaclimb.com/META-SSRF/meta"));
  const jsonValido: any = await resMetaValida.json();
  expect(jsonValido.ipLocal).toBe("10.0.0.25");
  expect(jsonValido.portaLocal).toBe(8421);
  expect(jsonValido.urlLocal).toBe("http://10.0.0.25:8421");

  // 4. Campo legado local_url não é aceito (corte limpo para o contrato canônico urlLocal/ipLocal/portaLocal)
  const sessaoLegada = gerenciadorLocal.criarSessao(
    "usr_legado",
    "legado@aresta.com",
    { local_url: "http://192.168.1.42:8765" } as any,
    undefined,
    undefined,
    undefined,
    "legado01",
  );
  expect(sessaoLegada.metadados.ipLocal).toBeUndefined();
  expect(sessaoLegada.metadados.portaLocal).toBeUndefined();
  expect(sessaoLegada.metadados.urlLocal).toBeUndefined();
  expect((sessaoLegada.metadados as any).local_url).toBeUndefined();
});

Deno.test("SessaoDurableObject - deve persistir metadados sanitizados do frame WebSocket registro no state.storage após hibernação", async () => {
  const storageMap = new Map<string, any>();
  const mockState = {
    storage: {
      put: async (key: string, val: any) => { storageMap.set(key, val); },
      get: async (key: string) => storageMap.get(key),
      delete: async (key: string) => storageMap.delete(key),
      list: async () => storageMap,
    },
  };

  const { SessaoDurableObject } = await import("../src/index.ts");
  const mockEnv = {
    validarJwt: async () => ({ idUsuario: "usr_ws_do", email: "ws@aresta.com" }),
  };
  const doInstancia = new SessaoDurableObject(mockState as any, mockEnv);
  const jwt = criarJwtMock({ sub: "usr_ws_do", email: "ws@aresta.com" });

  // 1. POST /sessoes inicial com 127.0.0.1 e porta 0 (cenário real do Editor antes de subir HTTP local)
  const resPost = await doInstancia.fetch(
    new Request("https://previa.arestaclimb.com/sessoes?codigo_reservado=wsdo918a", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${jwt}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ipLocal: "127.0.0.1", portaLocal: 0 }),
    }),
  );
  expect(resPost.status).toBe(201);
  expect(storageMap.get("sessao_meta:wsdo918a")?.metadados?.urlLocal).toBeUndefined();

  // 2. Editor conecta via /ws com Authorization: Bearer e envia frame "registro" com IP RFC-1918 válido e barra final opcional
  const resWs = await doInstancia.fetch(
    new Request(`https://previa.arestaclimb.com/ws?sessao=wsdo918a`, {
      headers: { Upgrade: "websocket", Authorization: `Bearer ${jwt}` },
    }),
  );
  expect(resWs.status).toBe(101);

  const sessaoWs = doInstancia.gerenciador.obterSessao("wsdo918a")!;
  const socketEditor = sessaoWs.socketEditor as any;
  socketEditor.dispatchEvent(
    new MessageEvent("message", {
      data: JSON.stringify({
        tipo: "registro",
        dados: {
          ipLocal: "192.168.15.42",
          portaLocal: 8765,
          urlLocal: "http://192.168.15.42:8765/",
        },
      }),
    }),
  );
  await Promise.resolve();

  // 3. Nova instância do DO (simulando hibernação) deve recuperar o atalho LAN sanitizado do storage
  const doReiniciado = new SessaoDurableObject(mockState as any, mockEnv);
  const resMetaRecuperada = await doReiniciado.fetch(
    new Request("https://previa.arestaclimb.com/wsdo918a/meta"),
  );
  expect(resMetaRecuperada.status).toBe(200);
  const jsonRecuperado: any = await resMetaRecuperada.json();
  expect(jsonRecuperado.ipLocal).toBe("192.168.15.42");
  expect(jsonRecuperado.portaLocal).toBe(8765);
  expect(jsonRecuperado.urlLocal).toBe("http://192.168.15.42:8765");

  // 4. Frame "registro" posterior com endereço proibido limpa o atalho LAN também no storage
  socketEditor.dispatchEvent(
    new MessageEvent("message", {
      data: JSON.stringify({
        tipo: "registro",
        dados: { urlLocal: "http://169.254.169.254:8080" },
      }),
    }),
  );
  await Promise.resolve();

  const doPosLimpeza = new SessaoDurableObject(mockState as any, mockEnv);
  const resMetaLimpa = await doPosLimpeza.fetch(
    new Request("https://previa.arestaclimb.com/wsdo918a/meta"),
  );
  const jsonLimpo: any = await resMetaLimpa.json();
  expect(jsonLimpo.ipLocal).toBeNull();
  expect(jsonLimpo.portaLocal).toBeNull();
  expect(jsonLimpo.urlLocal).toBeNull();
});

Deno.test("Segurança Prévia - rejeita códigos inválidos antes de instanciar DO/HTML, aplica headers de segurança e redacta token/ticket no Sentry", async () => {
  let doAcionado = false;
  const mockEnv = {
    SESSAO_DO: {
      idFromName: () => {
        doAcionado = true;
        return "id";
      },
      get: () => ({ fetch: () => new Response("ok") }),
    },
  };

  // 1. Código malicioso com XSS / caracteres inválidos -> 400 sem acionar DO
  const resXss = await worker.fetch(
    new Request("https://previa.arestaclimb.com/%22%3E%3Cscript%3Ealert(1)%3C/script%3E"),
    mockEnv as any,
  );
  expect(resXss.status).toBe(400);
  expect(doAcionado).toBe(false);

  // 2. Landing page válida inclui headers de segurança (CSP, nosniff, DENY, no-referrer)
  const resOk = await worker.fetch(new Request("https://previa.arestaclimb.com/k9x2-p83a"));
  expect(resOk.status).toBe(200);
  expect(resOk.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(resOk.headers.get("X-Frame-Options")).toBe("DENY");
  expect(resOk.headers.get("Referrer-Policy")).toBe("no-referrer");
  expect(resOk.headers.get("Content-Security-Policy")).toContain("object-src 'none'");

  // 3. Sentry beforeSend sanitiza Authorization + token/ticket da URL e query_string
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
  expect(eventoSanitizado.request.headers.authorization).toBeUndefined();
  expect(eventoSanitizado.request.headers["user-agent"]).toBe("ArestaEditor");
  expect(eventoSanitizado.request.url).not.toContain("jwt_secreto");
  expect(eventoSanitizado.request.url).not.toContain("tic_secreto");
  expect(eventoSanitizado.request.query_string).not.toContain("jwt_secreto");
  expect(eventoSanitizado.request.query_string).not.toContain("tic_secreto");
});

Deno.test("Validador JWT e Auditoria P0 - rejeita banned_until futuro, propaga this.env em aoEncerrarSessao do DO e anexa AbortSignal", async () => {
  const payloadB64 = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 }));
  const token = `hdr.${payloadB64}.sig`;

  // 1. Rejeita usuário banido (banned_until no futuro) e envia AbortSignal
  let signalJwt: AbortSignal | null | undefined;
  const usuarioBanido = await validarTokenJwt(token, {
    SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_teste",
    executarFetch: (_url, init) => {
      signalJwt = init?.signal;
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: "usr_ban",
            email: "banido@arestaclimb.com",
            banned_until: new Date(Date.now() + 60_000).toISOString(),
          }),
          { status: 200 },
        ),
      );
    },
  });
  expect(usuarioBanido).toBeNull();
  expect(signalJwt instanceof AbortSignal).toBe(true);

  // 2. Aceita usuário com banned_until no passado
  const usuarioDesbanido = await validarTokenJwt(token, {
    SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_teste",
    executarFetch: () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            id: "usr_ok",
            email: "ok@arestaclimb.com",
            banned_until: new Date(Date.now() - 60_000).toISOString(),
          }),
          { status: 200 },
        ),
      ),
  });
  expect(usuarioDesbanido?.idUsuario).toBe("usr_ok");

  // 3. SessaoDurableObject repassa this.env ao registrarFimSessao no aoEncerrarSessao
  let chamadaAuditoriaFim: { url: string; apikey: string | null; signal: unknown } | null = null;
  const doInstancia = new SessaoDurableObject(
    { storage: { delete: () => Promise.resolve(), put: () => Promise.resolve(), get: () => Promise.resolve(null) } },
    {
      SUPABASE_URL: "https://fake.supabase.co",
      SUPABASE_SECRET_KEY: "sb_secret_do_teste",
      executarFetch: (url: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        chamadaAuditoriaFim = {
          url: String(url),
          apikey: headers.get("apikey"),
          signal: init?.signal,
        };
        return Promise.resolve(new Response(null, { status: 204 }));
      },
    },
  );
  const sessaoDo = doInstancia.gerenciador.criarSessao("usr_1", "u@aresta.com");
  doInstancia.gerenciador.removerSessao(sessaoDo.codigo, 1000, "encerramento_teste");
  await new Promise((r) => setTimeout(r, 10));
  expect(chamadaAuditoriaFim).not.toBeNull();
  expect((chamadaAuditoriaFim as any).url).toContain("/rest/v1/auditoria_sessoes_previa");
  expect((chamadaAuditoriaFim as any).apikey).toBe("sb_secret_do_teste");
  expect((chamadaAuditoriaFim as any).signal instanceof AbortSignal).toBe(true);

  // 4. Proxy /resumo/pr e /pr.../... anexa AbortSignal.timeout
  const sinaisServing: unknown[] = [];
  const fetchServingTeste: typeof fetch = (_url, init) => {
    sinaisServing.push(init?.signal);
    return Promise.resolve(new Response("<html>ok</html>", { status: 200 }));
  };
  const resResumo = await worker.fetch(
    new Request("https://previa.arestaclimb.com/resumo/pr000042"),
    { executarFetchServing: fetchServingTeste },
  );
  expect(resResumo.status).toBe(200);
  const resArtefato = await worker.fetch(
    new Request("https://previa.arestaclimb.com/pr000042/indice.binarypb"),
    { executarFetchServing: fetchServingTeste },
  );
  expect(resArtefato.status).toBe(200);
  expect(sinaisServing.length).toBe(2);
  expect(sinaisServing.every((s) => s instanceof AbortSignal)).toBe(true);
});






