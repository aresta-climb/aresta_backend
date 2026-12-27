// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertExists, assertNotEquals } from "@std/assert";
import { GerenciadorSessao } from "../src/gerenciador_sessao.ts";
import { WebSocketFake } from "./par_websocket_fake.ts";

Deno.test("GerenciadorSessao: registra nova sessão com código normalizado e limpa via limparTodas", () => {
  const gerenciadorLocal = new GerenciadorSessao();
  const socketFake = new WebSocketFake();

  const sessao = gerenciadorLocal.registrarSessao(
    "K9X2-P83A",
    socketFake as unknown as WebSocket,
    { urlLocal: "http://192.168.1.50:8421" },
  );

  assertEquals(sessao.codigo, "k9x2p83a");
  assertEquals(sessao.metadados.urlLocal, "http://192.168.1.50:8421");
  assertExists(gerenciadorLocal.obterSessao("k9x2p83a"));
  assertExists(gerenciadorLocal.obterSessao("K9X2-P83A"));
  assertEquals(gerenciadorLocal.quantidadeSessoesAtivas(), 1);

  gerenciadorLocal.limparTodas();
  assertEquals(gerenciadorLocal.quantidadeSessoesAtivas(), 0);
  assertEquals(gerenciadorLocal.obterSessao("k9x2p83a"), undefined);
});

Deno.test("GerenciadorSessao: gera código único aleatório em Base36 e bloqueia prefixo pr", () => {
  const gerenciadorLocal = new GerenciadorSessao();
  const c1 = gerenciadorLocal.gerarCodigoUnico();
  const c2 = gerenciadorLocal.gerarCodigoUnico();

  assertEquals(c1.length, 8);
  assertEquals(c2.length, 8);
  assertNotEquals(c1, c2);
  assertEquals(/^[0-9a-z]{8}$/.test(c1), true);
  assertEquals(
    gerenciadorLocal.formatarCodigo(c1),
    `${c1.substring(0, 4)}-${c1.substring(4)}`,
  );

  assertEquals(gerenciadorLocal.formatarCodigo("pr000042"), "pr00-0042");
  assertEquals(gerenciadorLocal.formatarCodigo("pr1234567"), "pr12-34567");
  assertEquals(gerenciadorLocal.extrairNumeroPullRequest("pr00-0042"), 42);
  assertEquals(gerenciadorLocal.extrairNumeroPullRequest("PR12-34567"), 1234567);
  assertEquals(gerenciadorLocal.extrairNumeroPullRequest("pr000000"), null);
  assertEquals(gerenciadorLocal.extrairNumeroPullRequest("k9x2-p83a"), null);

  for (let i = 0; i < 50; i++) {
    assertEquals(gerenciadorLocal.gerarCodigoUnico().startsWith("pr"), false);
  }
});

Deno.test("GerenciadorSessao: cria sessão pré-reservada, dispara callback de encerramento e substitui sessão anterior do mesmo usuário", () => {
  const gerenciadorLocal = new GerenciadorSessao();
  const encerramentos: Array<{ codigo: string; motivo: string }> = [];

  gerenciadorLocal.aoEncerrarSessao = (sessao, motivo) => {
    encerramentos.push({ codigo: sessao.codigo, motivo });
  };

  const s1 = gerenciadorLocal.criarSessao(
    "usr_123",
    "escalador@aresta.com",
    { ipLocal: "192.168.1.10" },
    "203.0.113.1",
    "ArestaDesktop/1.0",
    "audit_uuid_999",
    "codantig",
  );
  assertEquals(s1.usuarioId, "usr_123");
  assertEquals(s1.idAuditoria, "audit_uuid_999");
  assertExists(gerenciadorLocal.obterSessao(s1.codigo));

  const s2 = gerenciadorLocal.criarSessao(
    "usr_123",
    "escalador@aresta.com",
    {},
    undefined,
    undefined,
    undefined,
    "codnovo1",
  );
  assertEquals(gerenciadorLocal.quantidadeSessoesAtivas(), 1);
  assertEquals(gerenciadorLocal.obterSessao("codantig"), undefined);
  assertExists(gerenciadorLocal.obterSessao(s2.codigo));

  gerenciadorLocal.removerSessao(s2.codigo, 1000, "desconexao_editor");
  assertEquals(encerramentos.length, 2);
  assertEquals(encerramentos[1].motivo, "desconexao_editor");
  assertEquals(gerenciadorLocal.obterSessao(s2.codigo), undefined);
});

Deno.test("GerenciadorSessao: gerencia ouvintes, remove ouvinte com erro ao emitir evento e trata resposta proxy desconhecida", () => {
  const gerenciadorLocal = new GerenciadorSessao();
  const socketEditor = new WebSocketFake();
  const ouvinteBom = new WebSocketFake();
  const ouvinteQuebrado = new WebSocketFake();
  ouvinteQuebrado.send = () => {
    throw new Error("Erro de rede");
  };

  gerenciadorLocal.registrarSessao("k9x2p83a", socketEditor as unknown as WebSocket);
  gerenciadorLocal.adicionarOuvinte("k9x2p83a", ouvinteBom as unknown as WebSocket);
  gerenciadorLocal.adicionarOuvinte("k9x2p83a", ouvinteQuebrado as unknown as WebSocket);

  const sessao = gerenciadorLocal.obterSessao("k9x2p83a")!;
  assertEquals(sessao.ouvintes.size, 2);

  gerenciadorLocal.emitirEventoParaOuvintes("k9x2p83a", {
    tipo: "recarregar_setor",
    setor: "br_mg_ferros_setor1",
  });
  assertEquals(ouvinteBom.sent.length, 1);
  assertEquals(ouvinteBom.sent[0].includes("br_mg_ferros_setor1"), true);
  assertEquals(sessao.ouvintes.size, 1);

  gerenciadorLocal.removerOuvinte("k9x2p83a", ouvinteBom as unknown as WebSocket);
  assertEquals(sessao.ouvintes.size, 0);

  assertEquals(
    gerenciadorLocal.registrarRespostaProxy("k9x2p83a", {
      id: "id_inexistente",
      status: 200,
      cabecalhos: {},
    }),
    false,
  );
  assertEquals(
    gerenciadorLocal.registrarRespostaProxy("sessao_inexistente", {
      id: "qualquer",
      status: 200,
      cabecalhos: {},
    }),
    false,
  );
});

Deno.test("GerenciadorSessao: expira sessão por inatividade (> 30 min) e remove após tolerância de desconexão", async () => {
  const gm = new GerenciadorSessao();
  const socket = new WebSocketFake();
  const sessao = gm.registrarSessao("temp1234", socket as unknown as WebSocket);
  assertExists(gm.obterSessao("temp1234"));

  sessao.ultimoAcessoEm = Date.now() - 31 * 60 * 1000;
  assertEquals(gm.obterSessao("temp1234"), undefined);
  assertEquals(socket.closed, true);

  gm.registrarSessao("tolerancia1", new WebSocketFake() as unknown as WebSocket);
  gm.desconectarSocketEditor("tolerancia1", 50);
  assertExists(gm.obterSessao("tolerancia1"));
  await new Promise((r) => setTimeout(r, 80));
  assertEquals(gm.obterSessao("tolerancia1"), undefined);

  gm.registrarSessao("toler10m", new WebSocketFake() as unknown as WebSocket);
  gm.desconectarSocketEditor("toler10m");
  assertExists(gm.obterSessao("toler10m"));
  gm.limparTodas();
});

Deno.test("GerenciadorSessao: preserva atalho LAN RFC-1918 válido e descarta loopback, metadata, hosts públicos e campo legado local_url", () => {
  const gerenciadorLocal = new GerenciadorSessao();
  const socketFake = new WebSocketFake();

  const sValida = gerenciadorLocal.registrarSessao(
    "LAN1-918A",
    socketFake as unknown as WebSocket,
    {
      ipLocal: "192.168.1.42",
      portaLocal: 8765,
      nomeCroqui: "Serra do Cipó",
    },
  );
  assertEquals(sValida.metadados.ipLocal, "192.168.1.42");
  assertEquals(sValida.metadados.portaLocal, 8765);
  assertEquals(sValida.metadados.urlLocal, "http://192.168.1.42:8765");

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
    { local_url: "http://192.168.1.42:8765" },
  ];

  for (const [idx, metaInvalido] of alvosInvalidos.entries()) {
    const cod = `ssrf000${idx}`;
    const sessao = gerenciadorLocal.criarSessao(
      "usr_1",
      "a@b.com",
      metaInvalido as Record<string, unknown>,
      undefined,
      undefined,
      undefined,
      cod,
    );
    assertEquals(sessao.metadados.ipLocal, undefined);
    assertEquals(sessao.metadados.portaLocal, undefined);
    assertEquals(sessao.metadados.urlLocal, undefined);
    assertEquals((sessao.metadados as Record<string, unknown>).local_url, undefined);
    assertExists(gerenciadorLocal.obterSessao(cod));
  }
});
