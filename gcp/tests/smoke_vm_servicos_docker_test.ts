// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Smoke test de integração real em Docker para `gcp/vm-servicos`.
 *
 * Valida contra o Docker Engine real (executado no CI `ubuntu-latest`):
 * 1. Subida saudável (`--wait`) de `docker-socket-proxy` e `open-meteo-proxy` via `docker-compose.yml` real.
 * 2. Hardening real do `docker-socket-proxy`: `read_only: true`, `tmpfs` em `/run` e `/tmp`,
 *    dual-stack IPv4/IPv6 (`http://[::1]:2375/_ping`), zero restarts e isolamento na rede `internal: true`.
 * 3. Build real de `Dockerfile.monitor` e execução da sonda com as permissões exatas do contêiner
 *    (`--allow-env --allow-net --allow-read=/host/proc,/host/root --allow-run=df`):
 *    - `consultarContainersViaHttp("http://docker-socket-proxy:2375")` -> HTTP 200 listando os contêineres.
 *    - `GET /_ping` -> HTTP 200 `"OK"`.
 *    - Rotas bloqueadas (`GET /images/json`, `GET /volumes`, `GET /secrets`, `POST /containers/create`) -> HTTP 403.
 *    - Leitores reais de `/host/proc/meminfo`, `/host/proc/loadavg` e `df -Pk /host/root` via `criarOpcoesComandoDf`.
 *    - Proxy Caddy `open-meteo-proxy`: `/health` -> 200, `/v1/forecast` sem token -> 401, rota inválida -> 404.
 * 4. Isolamento negativo de rede: `open-meteo-proxy` (rede `default`) não consegue alcançar `docker-socket-proxy`.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";

const RAIZ_REPOSITORIO = new URL("../../", import.meta.url).pathname.replace(
  /^\/([A-Za-z]:)/,
  "$1",
).replace(/\/+$/, "");

const ARQUIVO_COMPOSE = `${RAIZ_REPOSITORIO}/gcp/vm-servicos/docker-compose.yml`;
const ARQUIVO_ENV_EXEMPLO = `${RAIZ_REPOSITORIO}/gcp/vm-servicos/.env.example`;

interface SaidaComando {
  sucesso: boolean;
  codigo: number;
  stdout: string;
  stderr: string;
}

async function executarComando(
  comando: string,
  args: string[],
): Promise<SaidaComando> {
  const proc = new Deno.Command(comando, {
    args,
    stdout: "piped",
    stderr: "piped",
  });
  const saida = await proc.output();
  return {
    sucesso: saida.success,
    codigo: saida.code,
    stdout: new TextDecoder().decode(saida.stdout),
    stderr: new TextDecoder().decode(saida.stderr),
  };
}

async function executarOuFalhar(
  comando: string,
  args: string[],
  contexto: string,
): Promise<string> {
  const res = await executarComando(comando, args);
  if (!res.sucesso) {
    throw new Error(
      `${contexto} falhou (exit ${res.codigo}):\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`,
    );
  }
  return res.stdout;
}

const CODIGO_SONDA_MONITOR = `
import {
  analisarLoadAvgProc,
  analisarMemoriaProcMeminfo,
  analisarSaidaDf,
  avaliarContainersDocker,
  consultarContainersViaHttp,
  criarOpcoesComandoDf,
} from "./monitor_saude.ts";

// 1. Proxy Docker: /_ping e /containers/json?all=1 (HTTP 200)
const respPing = await fetch("http://docker-socket-proxy:2375/_ping", {
  signal: AbortSignal.timeout(5_000),
});
const corpoPing = (await respPing.text()).trim();
if (respPing.status !== 200 || corpoPing !== "OK") {
  throw new Error("Esperado HTTP 200 OK em /_ping, obtido " + respPing.status + " (" + corpoPing + ")");
}

const containers = await consultarContainersViaHttp("http://docker-socket-proxy:2375");
const avaliacao = avaliarContainersDocker(containers, [
  "docker-socket-proxy",
  "open-meteo-proxy",
]);
if (avaliacao.degradados.length > 0 || avaliacao.saudaveis.length !== 2) {
  throw new Error("Containers esperados degradados: " + JSON.stringify(avaliacao));
}

// 2. Proxy Docker: rotas proibidas e escrita DEVEM retornar HTTP 403
const rotasBloqueadas: Array<[string, string]> = [
  ["GET", "/images/json"],
  ["GET", "/volumes"],
  ["GET", "/secrets"],
  ["POST", "/containers/create"],
];
for (const [metodo, caminho] of rotasBloqueadas) {
  const resp = await fetch("http://docker-socket-proxy:2375" + caminho, {
    method: metodo,
    headers: metodo === "POST" ? { "Content-Type": "application/json" } : undefined,
    body: metodo === "POST" ? "{}" : undefined,
    signal: AbortSignal.timeout(5_000),
  });
  await resp.body?.cancel();
  if (resp.status !== 403) {
    throw new Error("Esperado HTTP 403 para " + metodo + " " + caminho + ", obtido HTTP " + resp.status);
  }
}

// 3. Coletores reais do host Linux dentro da imagem Alpine/Deno 2.1.4 com flags restritas
const mem = analisarMemoriaProcMeminfo(await Deno.readTextFile("/host/proc/meminfo"));
if (mem.totalKb <= 0 || mem.percentualUso < 0 || mem.percentualUso > 100) {
  throw new Error("Métrica de memória inválida: " + JSON.stringify(mem));
}
const carga = analisarLoadAvgProc(await Deno.readTextFile("/host/proc/loadavg"));
if (!Number.isFinite(carga.media5m) || carga.media5m < 0) {
  throw new Error("Métrica de carga inválida: " + JSON.stringify(carga));
}
const saidaDf = await new Deno.Command("df", criarOpcoesComandoDf("/host/root")).output();
if (!saidaDf.success) {
  const errDf = new TextDecoder().decode(saidaDf.stderr);
  throw new Error("df -Pk falhou dentro do contêiner monitor-saude: " + errDf);
}
const disco = analisarSaidaDf(new TextDecoder().decode(saidaDf.stdout));
if (disco.totalKb <= 0) {
  throw new Error("Métrica de disco inválida: " + JSON.stringify(disco));
}

// 4. Proxy Open-Meteo (Caddy): /health -> 200, /v1/forecast sem token -> 401, rota inválida -> 404
const respHealth = await fetch("http://open-meteo-proxy:8080/health", {
  signal: AbortSignal.timeout(5_000),
});
const corpoHealth = (await respHealth.text()).trim();
if (respHealth.status !== 200 || corpoHealth !== "ok") {
  throw new Error("Esperado HTTP 200 ok em /health, obtido " + respHealth.status + " (" + corpoHealth + ")");
}

const respSemToken = await fetch("http://open-meteo-proxy:8080/v1/forecast?latitude=0&longitude=0", {
  signal: AbortSignal.timeout(5_000),
});
await respSemToken.body?.cancel();
if (respSemToken.status !== 401) {
  throw new Error("Esperado HTTP 401 em /v1/forecast sem token, obtido " + respSemToken.status);
}

const respEnsembleSemToken = await fetch("http://open-meteo-proxy:8080/v1/ensemble?latitude=0&longitude=0", {
  signal: AbortSignal.timeout(5_000),
});
await respEnsembleSemToken.body?.cancel();
if (respEnsembleSemToken.status !== 401) {
  throw new Error("Esperado HTTP 401 em /v1/ensemble sem token, obtido " + respEnsembleSemToken.status);
}

const resp404 = await fetch("http://open-meteo-proxy:8080/rota-inexistente", {
  signal: AbortSignal.timeout(5_000),
});
await resp404.body?.cancel();
if (resp404.status !== 404) {
  throw new Error("Esperado HTTP 404 em rota desconhecida, obtido " + resp404.status);
}

console.log(JSON.stringify({
  ok: true,
  containersSaudaveis: avaliacao.saudaveis,
  memTotalKb: mem.totalKb,
  load5m: carga.media5m,
  discoUsoPct: disco.percentualUso,
}));
`;

Deno.test({
  name: "smoke_vm_servicos_docker: valida docker-socket-proxy read-only/tmpfs/IPv6/rede interna, open-meteo-proxy e monitor-saude no Docker real",
  async fn() {
    const projeto = `smoke-vm-servicos-${crypto.randomUUID().slice(0, 8)}`;
    const argsComposeBase = [
      "compose",
      "-p",
      projeto,
      "-f",
      ARQUIVO_COMPOSE,
      "--env-file",
      ARQUIVO_ENV_EXEMPLO,
    ];
    const caminhoSonda = await Deno.makeTempFile({
      prefix: "smoke_monitor_sonda_",
      suffix: ".ts",
    });

    try {
      await Deno.writeTextFile(caminhoSonda, CODIGO_SONDA_MONITOR);
      if (Deno.build.os !== "windows") {
        await Deno.chmod(caminhoSonda, 0o644);
      }

      // 1. Subir docker-socket-proxy e open-meteo-proxy aguardando healthcheck real (--wait)
      await executarOuFalhar(
        "docker",
        [
          ...argsComposeBase,
          "up",
          "-d",
          "--wait",
          "--wait-timeout",
          "60",
          "docker-socket-proxy",
          "open-meteo-proxy",
        ],
        "Subida de docker-socket-proxy e open-meteo-proxy com --wait",
      );

      // 2. Construir a imagem real do monitor-saude (Dockerfile.monitor)
      await executarOuFalhar(
        "docker",
        [...argsComposeBase, "build", "monitor-saude"],
        "Build da imagem monitor-saude",
      );

      // 3. Inspecionar configuração e saúde reais do docker-socket-proxy
      const inspecaoProxyJson = await executarOuFalhar(
        "docker",
        ["inspect", "docker-socket-proxy"],
        "Inspect de docker-socket-proxy",
      );
      const [proxyInfo] = JSON.parse(inspecaoProxyJson) as Array<{
        RestartCount: number;
        State: { Status: string; Health?: { Status: string } };
        Config: { Env?: string[] };
        HostConfig: { ReadonlyRootfs: boolean; Tmpfs?: Record<string, string> };
        NetworkSettings: { Networks: Record<string, unknown> };
      }>;

      assertEquals(proxyInfo.State.Status, "running");
      assertEquals(proxyInfo.State.Health?.Status, "healthy");
      assertEquals(proxyInfo.RestartCount, 0);
      assertEquals(proxyInfo.HostConfig.ReadonlyRootfs, true);
      assert(
        proxyInfo.HostConfig.Tmpfs && "/run" in proxyInfo.HostConfig.Tmpfs &&
          "/tmp" in proxyInfo.HostConfig.Tmpfs,
        `docker-socket-proxy deve montar tmpfs em /run e /tmp; atual: ${
          JSON.stringify(proxyInfo.HostConfig.Tmpfs)
        }`,
      );
      assert(
        !(proxyInfo.Config.Env ?? []).includes("DISABLE_IPV6=1"),
        "docker-socket-proxy deve preservar dual-stack IPv4/IPv6 padrão sem DISABLE_IPV6=1.",
      );

      const redesProxy = Object.keys(proxyInfo.NetworkSettings.Networks);
      const redeInternaEsperada = `${projeto}_docker-socket-interno`;
      assertEquals(
        redesProxy,
        [redeInternaEsperada],
        `docker-socket-proxy deve estar isolado apenas em ${redeInternaEsperada}`,
      );

      const inspecaoRedeJson = await executarOuFalhar(
        "docker",
        ["network", "inspect", redeInternaEsperada],
        "Inspect da rede docker-socket-interno",
      );
      const [redeInfo] = JSON.parse(inspecaoRedeJson) as Array<{
        Internal: boolean;
      }>;
      assertEquals(
        redeInfo.Internal,
        true,
        "A rede docker-socket-interno deve ter internal: true.",
      );

      // 4. Validar suporte IPv6 real dentro do docker-socket-proxy ([::1]:2375)
      const pingIpv6 = await executarOuFalhar(
        "docker",
        [
          "exec",
          "docker-socket-proxy",
          "wget",
          "-q",
          "-O",
          "-",
          "http://[::1]:2375/_ping",
        ],
        "Teste IPv6 loopback em docker-socket-proxy",
      );
      assertEquals(pingIpv6.trim(), "OK");

      // 5. Inspecionar saúde real do open-meteo-proxy
      const inspecaoCaddyJson = await executarOuFalhar(
        "docker",
        ["inspect", "open-meteo-proxy"],
        "Inspect de open-meteo-proxy",
      );
      const [caddyInfo] = JSON.parse(inspecaoCaddyJson) as Array<{
        RestartCount: number;
        State: { Status: string; Health?: { Status: string } };
      }>;
      assertEquals(caddyInfo.State.Status, "running");
      assertEquals(caddyInfo.State.Health?.Status, "healthy");
      assertEquals(caddyInfo.RestartCount, 0);

      // 6. Executar sonda dentro da imagem real do monitor-saude com flags exatas do Dockerfile.monitor
      const saidaSonda = await executarOuFalhar(
        "docker",
        [
          ...argsComposeBase,
          "run",
          "--rm",
          "--no-deps",
          "-v",
          `${caminhoSonda}:/app/_smoke_probe.ts:ro`,
          "--entrypoint",
          "deno",
          "monitor-saude",
          "run",
          "--allow-env",
          "--allow-net",
          "--allow-read=/host/proc,/host/root",
          "--allow-run=df",
          "/app/_smoke_probe.ts",
        ],
        "Sonda real dentro do contêiner monitor-saude",
      );
      assertStringIncludes(saidaSonda, '"ok":true');

      // 7. Isolamento negativo: open-meteo-proxy (rede default) NÃO pode alcançar docker-socket-proxy
      const acessoIndevido = await executarComando("docker", [
        "exec",
        "open-meteo-proxy",
        "wget",
        "-T",
        "2",
        "-q",
        "-O",
        "/dev/null",
        "http://docker-socket-proxy:2375/_ping",
      ]);
      assertEquals(
        acessoIndevido.sucesso,
        false,
        "Serviços na rede default (ex.: open-meteo-proxy) não podem alcançar docker-socket-proxy.",
      );
    } catch (erro) {
      const logs = await executarComando("docker", [
        ...argsComposeBase,
        "logs",
        "--tail",
        "50",
      ]);
      throw new Error(
        `${erro instanceof Error ? erro.message : String(erro)}\n\nLOGS COMPOSE:\n${logs.stdout}\n${logs.stderr}`,
      );
    } finally {
      await executarComando("docker", [
        ...argsComposeBase,
        "down",
        "-v",
        "--remove-orphans",
      ]);
      try {
        await Deno.remove(caminhoSonda);
      } catch {
        // Arquivo temporário já removido
      }
    }
  },
});
