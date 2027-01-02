// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import {
  ROTA_OBTER_ESTADO_CONSENSO_META,
  ROTA_OBTER_INDICE_DINAMICO,
  URL_SERVIDOR_PADRAO,
} from "../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import { ClienteSentryVmFake } from "./cliente_sentry_vm_fake.ts";
import { ClienteIngestaoPainelFake } from "./cliente_ingestao_painel_fake.ts";
import {
  analisarLoadAvgProc,
  analisarMemoriaProcMeminfo,
  analisarRespostaHttpBruta,
  analisarSaidaDf,
  ATRASO_RETRY_DOCKER_API_PADRAO_MS,
  avaliarContainersDocker,
  avaliarSaudeVm,
  carregarConfiguracaoMonitorEnv,
  coletarMetricasHostVm,
  coletarSaudePipelineDinamico,
  consultarContainersViaConexao,
  consultarContainersViaHttp,
  ControladorAlertasTransicao,
  criarExecutorSemSobreposicao,
  criarOpcoesComandoDf,
  ErroColetaMetricasVm,
  executarCicloMonitoramento,
  executarTickSeguro,
  INTERVALO_BATIMENTO_PERSISTENCIA_MS,
  LIMITE_IDADE_ESTADO_CONSENSO_PADRAO_MIN,
  LIMITE_IDADE_INDICE_DINAMICO_PADRAO_MIN,
  LIMITE_LOAD_5M_PADRAO,
  MAX_TENTATIVAS_DOCKER_API_PADRAO,
  type MetricasVm,
  TIMEOUT_DOCKER_API_PADRAO_MS,
  URL_DOCKER_API_PADRAO,
  URL_ESTADO_CONSENSO_PADRAO,
  URL_INDICE_DINAMICO_PADRAO,
} from "./monitor_saude.ts";

Deno.test("monitor_saude: analisa /proc/meminfo corretamente e rejeita formatos invalidos", () => {
  const meminfo = [
    "MemTotal:        1000000 kB",
    "MemFree:          100000 kB",
    "MemAvailable:     250000 kB",
    "Buffers:           40000 kB",
  ].join("\n");

  const resultado = analisarMemoriaProcMeminfo(meminfo);
  assertEquals(resultado.totalKb, 1_000_000);
  assertEquals(resultado.disponivelKb, 250_000);
  assertEquals(resultado.percentualUso, 75);

  assertThrows(
    () => analisarMemoriaProcMeminfo("MemFree: 1000 kB"),
    Error,
    "MemTotal",
  );
  assertThrows(
    () => analisarMemoriaProcMeminfo("MemTotal: 0 kB\nMemAvailable: 0 kB"),
    Error,
    "MemTotal",
  );
});

Deno.test("monitor_saude: analisa /proc/loadavg corretamente e rejeita formatos invalidos", () => {
  const carga = analisarLoadAvgProc("0.42 0.31 0.25 1/142 12345\n");
  assertEquals(carga, { media1m: 0.42, media5m: 0.31, media15m: 0.25 });

  assertThrows(() => analisarLoadAvgProc("invalido"), Error, "loadavg");
});

Deno.test("monitor_saude: analisa saida POSIX df -Pk em linha unica ou quebrada e rejeita entrada invalida", () => {
  const linhaUnica = [
    "Filesystem           1024-blocks    Used Available Capacity Mounted on",
    "/dev/sda1              20000000 10000000  10000000      50% /host/root",
  ].join("\n");
  assertEquals(analisarSaidaDf(linhaUnica), {
    totalKb: 20_000_000,
    usadoKb: 10_000_000,
    disponivelKb: 10_000_000,
    percentualUso: 50,
  });

  const linhaQuebrada = [
    "Filesystem 1024-blocks Used Available Capacity Mounted on",
    "/dev/mapper/long-volume-name",
    "  10000000 8800000 1200000 88% /host/root",
  ].join("\n");
  assertEquals(analisarSaidaDf(linhaQuebrada), {
    totalKb: 10_000_000,
    usadoKb: 8_800_000,
    disponivelKb: 1_200_000,
    percentualUso: 88,
  });

  assertThrows(() => analisarSaidaDf("cabecalho apenas"), Error, "df");
  assertThrows(
    () => analisarSaidaDf("Filesystem 1024-blocks\n/dev/sda1 100 50"),
    Error,
    "colunas insuficientes",
  );
  assertThrows(
    () => analisarSaidaDf("Filesystem 1024-blocks\n/dev/sda1 abc def ghi jkl /"),
    Error,
    "df",
  );
});

Deno.test("monitor_saude: analisa resposta HTTP/1.1 bruta (Content-Length e chunked) e consulta containers via socket real", async () => {
  const payload = JSON.stringify([
    { Names: ["/ntfy"], State: "running", Status: "Up 2 hours" },
  ]);
  const chunkHex = payload.length.toString(16);
  const respostaChunked =
    `HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Type: application/json\r\n\r\n${chunkHex}\r\n${payload}\r\n0\r\n\r\n`;
  assertEquals(analisarRespostaHttpBruta(respostaChunked), {
    status: 200,
    corpo: payload,
  });
  // Chunk truncado sem \r\n encerra leitura com segurança
  assertEquals(
    analisarRespostaHttpBruta("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nsem_crlf"),
    { status: 200, corpo: "" },
  );

  assertThrows(
    () => analisarRespostaHttpBruta("resposta sem separador"),
    Error,
    "HTTP",
  );
  assertThrows(
    () => analisarRespostaHttpBruta("LINHA_INVALIDA\r\n\r\n{}"),
    Error,
    "HTTP",
  );

  // Teste real via socket loopback TCP simulando daemon Docker
  const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const porta = (listener.addr as Deno.NetAddr).port;
  try {
    const servidorOk = (async () => {
      const conn = await listener.accept();
      const buf = new Uint8Array(1024);
      await conn.read(buf);
      await conn.write(new TextEncoder().encode(respostaChunked));
      conn.close();
    })();

    const connCliente = await Deno.connect({ hostname: "127.0.0.1", port: porta });
    const containers = await consultarContainersViaConexao(connCliente);
    await servidorOk;

    assertEquals(containers.length, 1);
    assertEquals(containers[0].Names, ["/ntfy"]);

    // Erro HTTP 500 do daemon Docker deve falhar explícito
    const servidor500 = (async () => {
      const conn = await listener.accept();
      const buf = new Uint8Array(1024);
      await conn.read(buf);
      await conn.write(
        new TextEncoder().encode(
          "HTTP/1.1 500 Internal Server Error\r\nContent-Length: 4\r\n\r\nerro",
        ),
      );
      conn.close();
    })();
    const connErro = await Deno.connect({ hostname: "127.0.0.1", port: porta });
    await assertRejects(
      () => consultarContainersViaConexao(connErro),
      Error,
      "HTTP 500",
    );
    await servidor500;
  } finally {
    listener.close();
  }
});

Deno.test("monitor_saude: avalia containers Docker e metricas de saude contra limites configurados", () => {
  const resultadoContainers = avaliarContainersDocker(
    [
      { Names: ["/ntfy"], State: "running", Status: "Up 4 days" },
      { Names: ["/waha"], State: "exited", Status: "Exited (137) 2 minutes ago" },
      { Names: ["/cloudflared"], State: "running", Status: "Up 4 days" },
    ],
    ["ntfy", "waha", "cloudflared", "open-meteo-proxy"],
  );

  assertEquals(resultadoContainers.saudaveis, ["ntfy", "cloudflared"]);
  assertEquals(resultadoContainers.degradados, [
    { nome: "waha", estado: "exited", status: "Exited (137) 2 minutes ago" },
    { nome: "open-meteo-proxy", estado: "ausente", status: "container nao encontrado" },
  ]);

  // Pico transitório de load 1m (ex.: deploy) com load 5m <= 2.0 não deve gerar alerta
  const metricasPicoDeploy: MetricasVm = {
    memoria: { totalKb: 1_000_000, disponivelKb: 600_000, percentualUso: 40 },
    disco: { totalKb: 20_000_000, usadoKb: 5_000_000, disponivelKb: 15_000_000, percentualUso: 25 },
    carga: { media1m: 3.4, media5m: 2.0, media15m: 0.4 },
    containers: { saudaveis: ["ntfy", "waha", "cloudflared", "open-meteo-proxy"], degradados: [] },
  };
  assertEquals(avaliarSaudeVm(metricasPicoDeploy), []);

  const metricasDegradadas: MetricasVm = {
    memoria: { totalKb: 1_000_000, disponivelKb: 80_000, percentualUso: 92 },
    disco: { totalKb: 20_000_000, usadoKb: 18_000_000, disponivelKb: 2_000_000, percentualUso: 90 },
    carga: { media1m: 2.5, media5m: 2.1, media15m: 1.2 },
    containers: resultadoContainers,
  };

  const alertas = avaliarSaudeVm(metricasDegradadas);
  assertEquals(
    alertas.map((a) => a.chave),
    ["ram_alta", "disco_cheio", "load_alto", "container:waha", "container:open-meteo-proxy"],
  );
  assertEquals(alertas[0].nivel, "warning");
  assertEquals(alertas[2].mensagem.includes("load 5m=2.1 (limite 2)"), true);
  assertEquals(alertas[2].extras.limite_load_5m, 2);
  assertEquals(alertas[3].nivel, "error");
});

Deno.test("monitor_saude: ControladorAlertasTransicao deduplica quedas, emite batimento de 6h e reseta na recuperacao", () => {
  const controlador = new ControladorAlertasTransicao();
  const t0 = Date.parse("2026-12-21T12:00:00.000Z");
  const alertaRam = {
    chave: "ram_alta",
    nivel: "warning" as const,
    mensagem: "RAM acima do limite",
    tags: { recurso: "ram" },
    extras: { percentual_uso: 91 },
  };

  // Primeira queda: dispara imediatamente
  const envio1 = controlador.avaliarAlertasParaEnvio([alertaRam], t0);
  assertEquals(envio1.length, 1);
  assertEquals(envio1[0].transicao, "queda");
  controlador.confirmarEnvio("ram_alta", t0);

  // 5 minutos depois: suprimido
  const envio2 = controlador.avaliarAlertasParaEnvio([alertaRam], t0 + 5 * 60_000);
  assertEquals(envio2.length, 0);

  // 6 horas depois: batimento de persistência
  const t6h = t0 + INTERVALO_BATIMENTO_PERSISTENCIA_MS;
  const envio3 = controlador.avaliarAlertasParaEnvio([alertaRam], t6h);
  assertEquals(envio3.length, 1);
  assertEquals(envio3[0].transicao, "persistencia_6h");
  controlador.confirmarEnvio("ram_alta", t6h);

  // Normaliza: remove do estado ativo
  const envioOk = controlador.avaliarAlertasParaEnvio([], t6h + 5 * 60_000);
  assertEquals(envioOk.length, 0);
  assertEquals(controlador.ativos(), []);

  // Nova queda após recuperação: dispara imediatamente de novo
  const envioNovaQueda = controlador.avaliarAlertasParaEnvio(
    [alertaRam],
    t6h + 10 * 60_000,
  );
  assertEquals(envioNovaQueda.length, 1);
  assertEquals(envioNovaQueda[0].transicao, "queda");
});

Deno.test("monitor_saude: executarCicloMonitoramento emite Crons ok em ciclo saudavel, alertas deduplicados em degradacao e Crons error em excecao", async () => {
  const sentryFake = new ClienteSentryVmFake();
  const controlador = new ControladorAlertasTransicao();
  const dsn = "https://chave@o123.ingest.sentry.io/456";

  const metricasSaudaveis: MetricasVm = {
    memoria: { totalKb: 1_000_000, disponivelKb: 600_000, percentualUso: 40 },
    disco: { totalKb: 20_000_000, usadoKb: 5_000_000, disponivelKb: 15_000_000, percentualUso: 25 },
    carga: { media1m: 0.2, media5m: 0.2, media15m: 0.1 },
    containers: {
      saudaveis: ["ntfy", "waha", "cloudflared", "open-meteo-proxy"],
      degradados: [],
    },
  };

  // 1. Ciclo saudável: check-in in_progress -> ok, zero eventos de erro
  const resOk = await executarCicloMonitoramento({
    dsnSentry: dsn,
    clienteSentry: sentryFake,
    controladorAlertas: controlador,
    coletarMetricas: () => Promise.resolve(metricasSaudaveis),
    agoraMs: () => Date.parse("2026-12-21T12:00:00.000Z"),
  });
  assertEquals(resOk.alertasAtivos.length, 0);
  assertEquals(resOk.alertasEnviados, 0);
  assertEquals(sentryFake.eventos.length, 0);
  assertEquals(sentryFake.checkIns.length, 2);
  assertEquals(sentryFake.checkIns[0].status, "in_progress");
  assertEquals(sentryFake.checkIns[1].status, "ok");

  // 2. Ciclo degradado: envia alerta na queda e deduplica no ciclo seguinte
  const metricasComContainerCaido: MetricasVm = {
    ...metricasSaudaveis,
    containers: {
      saudaveis: ["ntfy", "waha", "cloudflared"],
      degradados: [
        { nome: "open-meteo-proxy", estado: "exited", status: "Exited (1)" },
      ],
    },
  };
  const resQueda = await executarCicloMonitoramento({
    dsnSentry: dsn,
    clienteSentry: sentryFake,
    controladorAlertas: controlador,
    coletarMetricas: () => Promise.resolve(metricasComContainerCaido),
    agoraMs: () => Date.parse("2026-12-21T12:05:00.000Z"),
  });
  assertEquals(resQueda.alertasEnviados, 1);
  assertEquals(sentryFake.eventos.length, 1);
  assertEquals(sentryFake.eventos[0].fingerprint, [
    "vm-servicos-saude",
    "container:open-meteo-proxy",
  ]);
  assertEquals(sentryFake.eventos[0].tags.transicao, "queda");

  const resDedup = await executarCicloMonitoramento({
    dsnSentry: dsn,
    clienteSentry: sentryFake,
    controladorAlertas: controlador,
    coletarMetricas: () => Promise.resolve(metricasComContainerCaido),
    agoraMs: () => Date.parse("2026-12-21T12:10:00.000Z"),
  });
  assertEquals(resDedup.alertasEnviados, 0);
  assertEquals(sentryFake.eventos.length, 1);

  // 3. Falha na coleta: reporta erro ao Sentry com fingerprint granular por coletor e emite check-in error
  sentryFake.limpar();
  await assertRejects(
    () =>
      executarCicloMonitoramento({
        dsnSentry: dsn,
        clienteSentry: sentryFake,
        controladorAlertas: controlador,
        coletarMetricas: () => Promise.reject(new Error("erro generico inesperado")),
      }),
    Error,
    "erro generico inesperado",
  );
  assertEquals(sentryFake.eventos.length, 1);
  assertEquals(sentryFake.eventos[0].fingerprint, [
    "vm-servicos-saude",
    "falha-coleta",
    "desconhecida",
  ]);
  assertEquals(sentryFake.eventos[0].tags.coletor, "desconhecida");
  assertEquals(sentryFake.checkIns.length, 2);
  assertEquals(sentryFake.checkIns[0].status, "in_progress");
  assertEquals(sentryFake.checkIns[1].status, "error");

  // 4. Falha tipada por coletor (ex.: docker vs disco) gera fingerprints distintos no Sentry
  sentryFake.limpar();
  await assertRejects(
    () =>
      executarCicloMonitoramento({
        dsnSentry: dsn,
        clienteSentry: sentryFake,
        controladorAlertas: controlador,
        coletarMetricas: () =>
          Promise.reject(
            new ErroColetaMetricasVm("docker", "DNS falhou para docker-socket-proxy"),
          ),
      }),
    ErroColetaMetricasVm,
    "docker-socket-proxy",
  );
  assertEquals(sentryFake.eventos[0].fingerprint, [
    "vm-servicos-saude",
    "falha-coleta",
    "docker",
  ]);
  assertEquals(sentryFake.eventos[0].tags.coletor, "docker");

  sentryFake.limpar();
  await assertRejects(
    () =>
      executarCicloMonitoramento({
        dsnSentry: dsn,
        clienteSentry: sentryFake,
        controladorAlertas: controlador,
        coletarMetricas: () =>
          Promise.reject(new ErroColetaMetricasVm("disco", "df -Pk falhou")),
      }),
    ErroColetaMetricasVm,
    "df -Pk",
  );
  assertEquals(sentryFake.eventos[0].fingerprint, [
    "vm-servicos-saude",
    "falha-coleta",
    "disco",
  ]);
  assertEquals(sentryFake.eventos[0].tags.coletor, "disco");
});

Deno.test("monitor_saude: carregarConfiguracaoMonitorEnv aplica padroes e falha rapido sem SENTRY_DSN", () => {
  assertThrows(
    () => carregarConfiguracaoMonitorEnv(() => undefined),
    Error,
    "SENTRY_DSN",
  );

  const cfgPadrao = carregarConfiguracaoMonitorEnv((chave) =>
    chave === "SENTRY_DSN" ? "https://chave@o123.ingest.sentry.io/456" : undefined
  );
  assertEquals(cfgPadrao.intervaloSegundos, 300);
  assertEquals(cfgPadrao.ambiente, "producao");
  assertEquals(cfgPadrao.monitorSlug, "vm-servicos-saude");
  assertEquals(cfgPadrao.limites.ramPct, 85);
  assertEquals(cfgPadrao.limites.discoPct, 85);
  assertEquals(cfgPadrao.limites.load5m, LIMITE_LOAD_5M_PADRAO);
  assertEquals(cfgPadrao.limites.load5m, 2.0);
  assertEquals(
    cfgPadrao.limites.idadeIndiceDinamicoMin,
    LIMITE_IDADE_INDICE_DINAMICO_PADRAO_MIN,
  );
  assertEquals(cfgPadrao.urlIndiceDinamico, URL_INDICE_DINAMICO_PADRAO);
  assertEquals(cfgPadrao.dockerApiUrl, URL_DOCKER_API_PADRAO);
  assertEquals(cfgPadrao.containersEsperados, [
    "ntfy",
    "waha",
    "cloudflared",
    "open-meteo-proxy",
    "docker-socket-proxy",
  ]);

  const envCustom: Record<string, string> = {
    SENTRY_DSN: "https://chave@o123.ingest.sentry.io/456",
    SENTRY_ENVIRONMENT: "homologacao",
    MONITOR_INTERVALO_SEGUNDOS: "120",
    MONITOR_LIMITE_RAM_PCT: "90",
    MONITOR_LIMITE_DISCO_PCT: "80",
    MONITOR_LIMITE_LOAD: "1.5",
    MONITOR_CONTAINERS_ESPERADOS: "ntfy, open-meteo-proxy",
    MONITOR_SLUG_CRONS: "vm-custom",
    MONITOR_URL_INDICE_DINAMICO: "https://dinamico.teste.local/v1/indice.binarypb",
    MONITOR_LIMITE_IDADE_INDICE_MIN: "25",
  };
  const cfgCustom = carregarConfiguracaoMonitorEnv((k) => envCustom[k]);
  assertEquals(cfgCustom.intervaloSegundos, 120);
  assertEquals(cfgCustom.ambiente, "homologacao");
  assertEquals(cfgCustom.limites, {
    ramPct: 90,
    discoPct: 80,
    load5m: 1.5,
    idadeIndiceDinamicoMin: 25,
    idadeEstadoConsensoMin: 75,
  });
  assertEquals(cfgCustom.urlIndiceDinamico, "https://dinamico.teste.local/v1/indice.binarypb");
  assertEquals(cfgCustom.containersEsperados, ["ntfy", "open-meteo-proxy"]);
  assertEquals(cfgCustom.monitorSlug, "vm-custom");

  // Comando df usa ambiente limpo para evitar herança de LD_LIBRARY_PATH no Alpine/Deno 2
  const opcoesDf = criarOpcoesComandoDf("/host/root");
  assertEquals(opcoesDf.args, ["-Pk", "/host/root"]);
  assertEquals(opcoesDf.clearEnv, true);
  assertEquals(opcoesDf.env, { PATH: "/bin:/usr/bin" });
});

Deno.test("monitor_saude: coletarMetricasHostVm le /proc real e socket Docker e executarTickSeguro registra sucesso e erro", async () => {
  const dirProc = await Deno.makeTempDir({ prefix: "proc_vm_" });
  const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const porta = (listener.addr as Deno.NetAddr).port;
  try {
    await Deno.writeTextFile(
      `${dirProc}/meminfo`,
      "MemTotal: 1000000 kB\nMemAvailable: 500000 kB\n",
    );
    await Deno.writeTextFile(`${dirProc}/loadavg`, "0.15 0.10 0.05 1/90 123\n");

    const corpoDocker = JSON.stringify([
      { Names: ["/ntfy"], State: "running", Status: "Up 1 day" },
      { Names: ["/waha"], State: "restarting" },
    ]);
    const servidor = (async () => {
      const conn = await listener.accept();
      await conn.read(new Uint8Array(512));
      await conn.write(
        new TextEncoder().encode(
          `HTTP/1.1 200 OK\r\nContent-Length: ${corpoDocker.length}\r\n\r\n${corpoDocker}`,
        ),
      );
      conn.close();
    })();

    const metricas = await coletarMetricasHostVm(
      {
        caminhoProc: dirProc,
        caminhoRaizDisco: "/",
        socketDocker: "/var/run/docker.sock",
        containersEsperados: ["ntfy", "waha"],
        urlIndiceDinamico: "https://dinamico.arestaclimb.com/v1/indice.binarypb",
      },
      {
        executarDf: () =>
          Promise.resolve(
            "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 10000 3000 7000 30% /\n",
          ),
        conectarDocker: () => Deno.connect({ hostname: "127.0.0.1", port: porta }),
        fetchPipeline: () =>
          Promise.resolve(
            new Response(null, {
              status: 200,
              headers: { "Last-Modified": "Fri, 25 Dec 2026 04:13:17 GMT" },
            }),
          ),
        agoraMs: () => Date.parse("2026-12-25T04:18:17.000Z"),
      },
    );
    await servidor;

    assertEquals(metricas.memoria.percentualUso, 50);
    assertEquals(metricas.disco.percentualUso, 30);
    assertEquals(metricas.carga.media1m, 0.15);
    assertEquals(metricas.containers.saudaveis, ["ntfy"]);
    assertEquals(metricas.containers.degradados, [
      { nome: "waha", estado: "restarting", status: "restarting" },
    ]);
    assertEquals(metricas.pipelineDinamico?.disponivel, true);
    assertEquals(metricas.pipelineDinamico?.idadeMinutos, 5);

    const logsInfo: string[] = [];
    const logsErro: string[] = [];
    const sentryFake = new ClienteSentryVmFake();
    const controlador = new ControladorAlertasTransicao();

    const ok = await executarTickSeguro(
      {
        dsnSentry: "https://chave@o123.ingest.sentry.io/456",
        clienteSentry: sentryFake,
        controladorAlertas: controlador,
        coletarMetricas: () => Promise.resolve(metricas),
      },
      {
        info: (m) => logsInfo.push(m),
        erro: (m) => logsErro.push(m),
      },
    );
    assertEquals(ok, true);
    assertEquals(logsInfo.length, 1);

    const falhou = await executarTickSeguro(
      {
        dsnSentry: "https://chave@o123.ingest.sentry.io/456",
        clienteSentry: sentryFake,
        controladorAlertas: controlador,
        coletarMetricas: () => Promise.reject(new Error("erro simulado")),
      },
      {
        info: (m) => logsInfo.push(m),
        erro: (m) => logsErro.push(m),
      },
    );
    assertEquals(falhou, false);
    assertEquals(logsErro.length, 1);
  } finally {
    listener.close();
    await Deno.remove(dirProc, { recursive: true });
  }
});

Deno.test("monitor_saude: registra falhas de check-in sem silenciar e conclui ciclo quando apenas in_progress falha", async () => {
  const sentryFake = new ClienteSentryVmFake();
  const controlador = new ControladorAlertasTransicao();
  const dsn = "https://chave@o123.ingest.sentry.io/456";
  const metricasSaudaveis: MetricasVm = {
    memoria: { totalKb: 1_000_000, disponivelKb: 600_000, percentualUso: 40 },
    disco: { totalKb: 20_000_000, usadoKb: 5_000_000, disponivelKb: 15_000_000, percentualUso: 25 },
    carga: { media1m: 0.2, media5m: 0.2, media15m: 0.1 },
    containers: {
      saudaveis: ["ntfy", "waha", "cloudflared", "open-meteo-proxy"],
      degradados: [],
    },
  };

  // 1. Apenas in_progress falha: ciclo prossegue e entrega o check-in ok
  sentryFake.statusCheckInComFalha.add("in_progress");
  const logsInfo1: string[] = [];
  const logsErro1: string[] = [];
  const okParcial = await executarTickSeguro(
    {
      dsnSentry: dsn,
      clienteSentry: sentryFake,
      controladorAlertas: controlador,
      coletarMetricas: () => Promise.resolve(metricasSaudaveis),
    },
    {
      info: (m) => logsInfo1.push(m),
      erro: (m) => logsErro1.push(m),
    },
  );
  assertEquals(okParcial, true);
  assertEquals(sentryFake.checkIns.length, 1);
  assertEquals(sentryFake.checkIns[0].status, "ok");
  assertEquals(logsErro1.length, 1);
  assertEquals(logsErro1[0].includes("in_progress"), true);
  assertEquals(logsInfo1.length, 1);
  assertEquals(logsInfo1[0].includes("CheckInInProgress=falha"), true);

  // 2. Check-in ok falha: executarTickSeguro nao mascara e retorna false
  sentryFake.limpar();
  sentryFake.statusCheckInComFalha.add("ok");
  const logsInfo2: string[] = [];
  const logsErro2: string[] = [];
  const okFalhaFinal = await executarTickSeguro(
    {
      dsnSentry: dsn,
      clienteSentry: sentryFake,
      controladorAlertas: controlador,
      coletarMetricas: () => Promise.resolve(metricasSaudaveis),
    },
    {
      info: (m) => logsInfo2.push(m),
      erro: (m) => logsErro2.push(m),
    },
  );
  assertEquals(okFalhaFinal, false);
  assertEquals(logsInfo2.length, 0);
  assertEquals(logsErro2.length, 2);
  assertEquals(logsErro2[0].includes("check-in ok"), true);
  assertEquals(logsErro2[1].includes("CheckInFinal=falha"), true);

  // 3. Falha na coleta com Sentry indisponivel: registra ambas as falhas e propaga erro original
  sentryFake.limpar();
  sentryFake.simularFalhaRede = true;
  const errosCiclo: string[] = [];
  await assertRejects(
    () =>
      executarCicloMonitoramento({
        dsnSentry: dsn,
        clienteSentry: sentryFake,
        controladorAlertas: controlador,
        coletarMetricas: () => Promise.reject(new Error("coleta indisponivel")),
        registrarErro: (m) => errosCiclo.push(m),
      }),
    Error,
    "coleta indisponivel",
  );
  assertEquals(errosCiclo.length, 3);
  assertEquals(errosCiclo[0].includes("in_progress"), true);
  assertEquals(errosCiclo[1].includes("evento de erro"), true);
  assertEquals(errosCiclo[2].includes("check-in error"), true);
});

Deno.test("monitor_saude: criarExecutorSemSobreposicao bloqueia execucao concorrente e libera apos conclusao", async () => {
  let liberarPrimeira!: () => void;
  let chamadas = 0;

  const executar = criarExecutorSemSobreposicao(async () => {
    chamadas++;
    if (chamadas === 1) {
      await new Promise<void>((resolve) => {
        liberarPrimeira = resolve;
      });
    }
    return true;
  });

  const p1 = executar();
  const p2 = executar();
  assertEquals(await p2, false);
  assertEquals(chamadas, 1);

  liberarPrimeira();
  assertEquals(await p1, true);
  assertEquals(await executar(), true);
  assertEquals(chamadas, 2);
});

Deno.test("monitor_saude: sentinela externo verifica frescor de indice.binarypb via HEAD sob AbortSignal.timeout e alerta congelamento sem abortar ciclo", async () => {
  const agora = Date.parse("2026-12-25T05:00:00.000Z");
  const url = "https://dinamico.arestaclimb.com/v1/indice.binarypb";
  let metodoRecebido: string | undefined;
  let sinalRecebido: AbortSignal | null | undefined;

  // 1. Saudável (Last-Modified há 10 min) -> zero alertas
  const saudeOk = await coletarSaudePipelineDinamico(url, {
    agoraMs: () => agora,
    fetchFn: (_input, init) => {
      metodoRecebido = init?.method;
      sinalRecebido = init?.signal;
      return Promise.resolve(
        new Response(null, {
          status: 200,
          headers: { "Last-Modified": "Fri, 25 Dec 2026 04:50:00 GMT" },
        }),
      );
    },
  });
  assertEquals(metodoRecebido, "HEAD");
  assertEquals(sinalRecebido instanceof AbortSignal, true);
  assertEquals(saudeOk.disponivel, true);
  assertEquals(saudeOk.statusHttp, 200);
  assertEquals(saudeOk.idadeMinutos, 10);

  const metricasBase: MetricasVm = {
    memoria: { totalKb: 1_000_000, disponivelKb: 600_000, percentualUso: 40 },
    disco: { totalKb: 20_000_000, usadoKb: 5_000_000, disponivelKb: 15_000_000, percentualUso: 25 },
    carga: { media1m: 0.2, media5m: 0.2, media15m: 0.1 },
    containers: { saudaveis: ["ntfy"], degradados: [] },
    pipelineDinamico: saudeOk,
  };
  assertEquals(avaliarSaudeVm(metricasBase), []);

  // 2. Congelado (> 30 min: 45 min) -> alerta error pipeline_dinamico_parado sem abortar check-in ok
  const saudeCongelada = await coletarSaudePipelineDinamico(url, {
    agoraMs: () => agora,
    fetchFn: () =>
      Promise.resolve(
        new Response(null, {
          status: 200,
          headers: { "Last-Modified": "Fri, 25 Dec 2026 04:15:00 GMT" },
        }),
      ),
  });
  assertEquals(saudeCongelada.idadeMinutos, 45);
  const alertasCongelado = avaliarSaudeVm({
    ...metricasBase,
    pipelineDinamico: saudeCongelada,
  });
  assertEquals(alertasCongelado.length, 1);
  assertEquals(alertasCongelado[0].chave, "pipeline_dinamico_parado");
  assertEquals(alertasCongelado[0].nivel, "error");
  assertEquals(alertasCongelado[0].tags.recurso, "pipeline_dinamico");

  // 3. HTTP != 200 (com corpo cancelado), Last-Modified ausente/invalido e falha de rede -> disponivel=false e alerta error
  const saudeHttp503 = await coletarSaudePipelineDinamico(url, {
    agoraMs: () => agora,
    fetchFn: () => Promise.resolve(new Response("indisponivel", { status: 503 })),
  });
  assertEquals(saudeHttp503.disponivel, false);
  assertEquals(saudeHttp503.statusHttp, 503);

  const saudeSemHeader = await coletarSaudePipelineDinamico(url, {
    agoraMs: () => agora,
    fetchFn: () => Promise.resolve(new Response(null, { status: 200 })),
  });
  assertEquals(saudeSemHeader.disponivel, false);

  const saudeHeaderInvalido = await coletarSaudePipelineDinamico(url, {
    agoraMs: () => agora,
    fetchFn: () =>
      Promise.resolve(
        new Response(null, {
          status: 200,
          headers: { "Last-Modified": "data-invalida" },
        }),
      ),
  });
  assertEquals(saudeHeaderInvalido.disponivel, false);

  // Limite customizado sem idadeIndiceDinamicoMin aplica o padrao de 30 min
  assertEquals(
    avaliarSaudeVm(
      { ...metricasBase, pipelineDinamico: saudeCongelada },
      { ramPct: 85, discoPct: 85, load5m: 2.0 },
    ).length,
    1,
  );

  const saudeErroRede = await coletarSaudePipelineDinamico(url, {
    agoraMs: () => agora,
    fetchFn: () => Promise.reject(new Error("timeout CDN")),
  });
  assertEquals(saudeErroRede.disponivel, false);
  assertEquals(saudeErroRede.erro, "timeout CDN");

  const saudeErroString = await coletarSaudePipelineDinamico(url, {
    agoraMs: () => agora,
    fetchFn: () => Promise.reject("queda bruta"),
  });
  assertEquals(saudeErroString.disponivel, false);
  assertEquals(saudeErroString.erro, "queda bruta");

  const sentryFake = new ClienteSentryVmFake();
  const controlador = new ControladorAlertasTransicao();
  const resCiclo = await executarCicloMonitoramento({
    dsnSentry: "https://chave@o123.ingest.sentry.io/456",
    clienteSentry: sentryFake,
    controladorAlertas: controlador,
    agoraMs: () => agora,
    coletarMetricas: () =>
      Promise.resolve({
        ...metricasBase,
        pipelineDinamico: saudeErroRede,
      }),
  });
  assertEquals(resCiclo.alertasEnviados, 1);
  assertEquals(sentryFake.checkIns.map((c) => c.status), ["in_progress", "ok"]);
  assertEquals(sentryFake.eventos[0].fingerprint, [
    "vm-servicos-saude",
    "pipeline_dinamico_parado",
  ]);
});

Deno.test("monitor_saude: consulta containers via HTTP somente leitura no docker-socket-proxy sem acesso direto ao docker.sock", async () => {
  let urlSolicitada = "";
  let sinalRecebido: AbortSignal | null | undefined;
  const containers = await consultarContainersViaHttp(
    "http://docker-socket-proxy:2375/",
    {
      fetchFn: (input, init) => {
        urlSolicitada = String(input);
        sinalRecebido = init?.signal;
        return Promise.resolve(
          new Response(
            JSON.stringify([
              { Names: ["/ntfy"], State: "running", Status: "Up 3 days" },
              { Names: ["/docker-socket-proxy"], State: "running", Status: "Up 3 days" },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      },
    },
  );
  assertEquals(urlSolicitada, "http://docker-socket-proxy:2375/containers/json?all=1");
  assertEquals(sinalRecebido instanceof AbortSignal, true);
  assertEquals(containers.length, 2);

  let chamadas403 = 0;
  await assertRejects(
    () =>
      consultarContainersViaHttp("http://docker-socket-proxy:2375", {
        atrasoRetryMs: 0,
        fetchFn: () => {
          chamadas403++;
          return Promise.resolve(new Response("Forbidden", { status: 403 }));
        },
      }),
    Error,
    "HTTP 403",
  );
  assertEquals(chamadas403, 1);

  // Timeout padrão elevado para 15 s + 1 retry curto em falhas transitórias (timeout/rede/5xx) com erro enriquecido (Issues #50/#142)
  assertEquals(TIMEOUT_DOCKER_API_PADRAO_MS, 15_000);
  assertEquals(MAX_TENTATIVAS_DOCKER_API_PADRAO, 2);
  assertEquals(ATRASO_RETRY_DOCKER_API_PADRAO_MS, 1_000);

  let chamadasTimeout = 0;
  const containersAposRetryTimeout = await consultarContainersViaHttp(
    "http://docker-socket-proxy:2375",
    {
      atrasoRetryMs: 0,
      fetchFn: () => {
        chamadasTimeout++;
        if (chamadasTimeout === 1) {
          return Promise.reject(new DOMException("Signal timed out.", "TimeoutError"));
        }
        return Promise.resolve(
          new Response(
            JSON.stringify([{ Names: ["/ntfy"], State: "running", Status: "Up 4 days" }]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      },
    },
  );
  assertEquals(chamadasTimeout, 2);
  assertEquals(containersAposRetryTimeout.length, 1);

  let chamadas503 = 0;
  const containersAposRetry503 = await consultarContainersViaHttp(
    "http://docker-socket-proxy:2375",
    {
      atrasoRetryMs: 0,
      fetchFn: () => {
        chamadas503++;
        if (chamadas503 === 1) {
          return Promise.resolve(new Response("Service Unavailable", { status: 503 }));
        }
        return Promise.resolve(
          new Response(
            JSON.stringify([{ Names: ["/ntfy"], State: "running", Status: "Up 4 days" }]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      },
    },
  );
  assertEquals(chamadas503, 2);
  assertEquals(containersAposRetry503.length, 1);

  let chamadasEsgotadas = 0;
  await assertRejects(
    () =>
      consultarContainersViaHttp("http://docker-socket-proxy:2375", {
        atrasoRetryMs: 0,
        fetchFn: () => {
          chamadasEsgotadas++;
          return Promise.reject(new DOMException("Signal timed out.", "TimeoutError"));
        },
      }),
    Error,
    "http://docker-socket-proxy:2375/containers/json?all=1, timeout=15000ms, tentativa=2/2): Signal timed out.",
  );
  assertEquals(chamadasEsgotadas, 2);

  await assertRejects(
    () =>
      consultarContainersViaHttp("http://docker-socket-proxy:2375", {
        maxTentativas: 1,
        fetchFn: () => Promise.reject("conexao reiniciada"),
      }),
    Error,
    "conexao reiniciada",
  );
});

Deno.test("monitor_saude: coletarMetricasHostVm classifica falhas por coletor com ErroColetaMetricasVm", async () => {
  const dirProc = await Deno.makeTempDir({ prefix: "proc_vm_falhas_" });
  const dfOk = () =>
    Promise.resolve(
      "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 10000 3000 7000 30% /\n",
    );
  const dockerOk = () =>
    Promise.resolve(
      new Response(JSON.stringify([{ Names: ["/ntfy"], State: "running", Status: "Up 1h" }]), {
        status: 200,
      }),
    );
  const pipelineOk = () =>
    Promise.resolve(
      new Response(null, {
        status: 200,
        headers: { "Last-Modified": "Fri, 25 Dec 2026 04:13:17 GMT" },
      }),
    );
  const cfgBase = {
    caminhoProc: dirProc,
    caminhoRaizDisco: "/",
    dockerApiUrl: "http://docker-socket-proxy:2375",
    socketDocker: "/var/run/docker.sock",
    containersEsperados: ["ntfy"],
    urlIndiceDinamico: "https://dinamico.arestaclimb.com/v1/indice.binarypb",
  };

  try {
    await Deno.writeTextFile(
      `${dirProc}/meminfo`,
      "MemTotal: 1000000 kB\nMemAvailable: 500000 kB\n",
    );
    await Deno.writeTextFile(`${dirProc}/loadavg`, "0.15 0.10 0.05 1/90 123\n");

    // 1. Falha no coletor Docker (erro de rede/DNS no proxy)
    const erroDocker = await assertRejects(
      () =>
        coletarMetricasHostVm(cfgBase, {
          executarDf: dfOk,
          atrasoRetryDockerMs: 0,
          fetchDockerApi: () =>
            Promise.reject(new TypeError("dns error: Temporary failure in name resolution")),
          fetchPipeline: pipelineOk,
        }),
      ErroColetaMetricasVm,
      "Temporary failure in name resolution",
    );
    assertEquals(erroDocker.origem, "docker");

    // 2. Falha no coletor de disco (incluindo rejeição não-Error)
    const erroDisco = await assertRejects(
      () =>
        coletarMetricasHostVm(cfgBase, {
          executarDf: () => Promise.reject("df indisponivel"),
          fetchDockerApi: dockerOk,
          fetchPipeline: pipelineOk,
        }),
      ErroColetaMetricasVm,
      "df indisponivel",
    );
    assertEquals(erroDisco.origem, "disco");

    // 3. Falha no coletor de carga (/proc/loadavg corrompido)
    await Deno.writeTextFile(`${dirProc}/loadavg`, "corrompido\n");
    const erroCarga = await assertRejects(
      () =>
        coletarMetricasHostVm(cfgBase, {
          executarDf: dfOk,
          fetchDockerApi: dockerOk,
          fetchPipeline: pipelineOk,
        }),
      ErroColetaMetricasVm,
      "loadavg",
    );
    assertEquals(erroCarga.origem, "carga");

    // 4. Falha no coletor de memória (/proc/meminfo corrompido)
    await Deno.writeTextFile(`${dirProc}/loadavg`, "0.15 0.10 0.05 1/90 123\n");
    await Deno.writeTextFile(`${dirProc}/meminfo`, "sem_campos\n");
    const erroMemoria = await assertRejects(
      () =>
        coletarMetricasHostVm(cfgBase, {
          executarDf: dfOk,
          fetchDockerApi: dockerOk,
          fetchPipeline: pipelineOk,
        }),
      ErroColetaMetricasVm,
      "MemTotal",
    );
    assertEquals(erroMemoria.origem, "memoria");
  } finally {
    await Deno.remove(dirProc, { recursive: true });
  }
});

Deno.test("monitor_saude: envia snapshot autenticado ao Painel Aresta e deduplica falha na mesma lista de alertas ativos", async () => {
  const sentryFake = new ClienteSentryVmFake();
  const painelFake = new ClienteIngestaoPainelFake();
  const controlador = new ControladorAlertasTransicao();
  const agora = Date.parse("2026-12-26T00:15:00Z");

  const metricasRamAlta = {
    memoria: { totalKb: 1000, disponivelKb: 100, percentualUso: 90 },
    disco: { totalKb: 1000, usadoKb: 300, disponivelKb: 700, percentualUso: 30 },
    carga: { media1m: 0.4, media5m: 0.5, media15m: 0.3 },
    containers: { saudaveis: ["ntfy"], degradados: [] },
  };

  // 1. Ciclo com envio OK ao painel + RAM alta -> envia snapshot e alerta ram_alta
  const res1 = await executarCicloMonitoramento({
    dsnSentry: "https://chave@o123.ingest.sentry.io/456",
    clienteSentry: sentryFake,
    clienteIngestaoPainel: painelFake,
    ingestaoPainel: {
      urlDestino: "https://painel.arestaclimb.com/api/v1/painel/ingestao/vm-gcp",
      token: "token-vm",
    },
    controladorAlertas: controlador,
    agoraMs: () => agora,
    coletarMetricas: () => Promise.resolve(metricasRamAlta),
  });
  assertEquals(painelFake.envios.length, 1);
  assertEquals(res1.alertasEnviados, 1);
  assertEquals(sentryFake.checkIns.map((c) => c.status), ["in_progress", "ok"]);

  // 2. Ciclo seguinte (5 min depois): painel falha, RAM continua alta -> alerta APENAS ingestao_painel_vm sem resetar deduplicacao de ram_alta
  painelFake.falhaForcada = "HTTP 502";
  const res2 = await executarCicloMonitoramento({
    dsnSentry: "https://chave@o123.ingest.sentry.io/456",
    clienteSentry: sentryFake,
    clienteIngestaoPainel: painelFake,
    ingestaoPainel: {
      urlDestino: "https://painel.arestaclimb.com/api/v1/painel/ingestao/vm-gcp",
      token: "token-vm",
    },
    controladorAlertas: controlador,
    agoraMs: () => agora + 5 * 60_000,
    coletarMetricas: () => Promise.resolve(metricasRamAlta),
  });
  assertEquals(res2.alertasEnviados, 1);
  assertEquals(sentryFake.eventos[1].fingerprint, ["vm-servicos-saude", "ingestao_painel_vm"]);
  assertEquals(res2.checkInFinalEnviado, true);

  // 3. Carregamento de variáveis opcionais preserva operação autônoma sem token
  const cfgSemToken = carregarConfiguracaoMonitorEnv((k) =>
    k === "SENTRY_DSN" ? "https://chave@o123.ingest.sentry.io/456" : undefined
  );
  assertEquals(cfgSemToken.ingestaoPainelToken, undefined);

  const cfgComToken = carregarConfiguracaoMonitorEnv((k) => {
    if (k === "SENTRY_DSN") return "https://chave@o123.ingest.sentry.io/456";
    if (k === "PAINEL_INGESTAO_VM_TOKEN") return "tok-prod";
    if (k === "PAINEL_INGESTAO_VM_URL") return "https://painel.arestaclimb.com/api/v1/painel/ingestao/vm-gcp";
    return undefined;
  });
  assertEquals(cfgComToken.ingestaoPainelToken, "tok-prod");
});

Deno.test("monitor_saude: vigia frescor independente de v2/meta/estado_consenso.binarypb (> 75 min) com paridade canônica em aresta_api", async () => {
  assertEquals(
    URL_INDICE_DINAMICO_PADRAO,
    `${URL_SERVIDOR_PADRAO}${ROTA_OBTER_INDICE_DINAMICO}`,
  );
  assertEquals(
    URL_ESTADO_CONSENSO_PADRAO,
    `${URL_SERVIDOR_PADRAO}${ROTA_OBTER_ESTADO_CONSENSO_META}`,
  );
  assertEquals(LIMITE_IDADE_ESTADO_CONSENSO_PADRAO_MIN, 75);

  const cfgPadrao = carregarConfiguracaoMonitorEnv((k) =>
    k === "SENTRY_DSN" ? "https://chave@o123.ingest.sentry.io/456" : undefined
  );
  assertEquals(cfgPadrao.urlEstadoConsenso, URL_ESTADO_CONSENSO_PADRAO);
  assertEquals(cfgPadrao.limites.idadeEstadoConsensoMin, 75);

  const cfgCustom = carregarConfiguracaoMonitorEnv((k) => {
    if (k === "SENTRY_DSN") return "https://chave@o123.ingest.sentry.io/456";
    if (k === "MONITOR_URL_ESTADO_CONSENSO") {
      return "https://dinamico.arestaclimb.com/v2/meta/estado_consenso.binarypb?alt=1";
    }
    if (k === "MONITOR_LIMITE_IDADE_CONSENSO_MIN") return "90";
    return undefined;
  });
  assertEquals(
    cfgCustom.urlEstadoConsenso,
    "https://dinamico.arestaclimb.com/v2/meta/estado_consenso.binarypb?alt=1",
  );
  assertEquals(cfgCustom.limites.idadeEstadoConsensoMin, 90);

  const metricasBase: MetricasVm = {
    memoria: { totalKb: 1000, disponivelKb: 700, percentualUso: 30 },
    disco: { totalKb: 1000, usadoKb: 300, disponivelKb: 700, percentualUso: 30 },
    carga: { media1m: 0.2, media5m: 0.2, media15m: 0.2 },
    containers: { saudaveis: ["ntfy"], degradados: [] },
    pipelineDinamico: {
      url: URL_INDICE_DINAMICO_PADRAO,
      disponivel: true,
      statusHttp: 200,
      ultimoModificadoIso: "2026-12-31T14:00:00.000Z",
      idadeMinutos: 5,
      erro: null,
    },
  };

  assertEquals(
    avaliarSaudeVm({
      ...metricasBase,
      pipelineConsenso: {
        url: URL_ESTADO_CONSENSO_PADRAO,
        disponivel: true,
        statusHttp: 200,
        ultimoModificadoIso: "2026-12-31T13:00:00.000Z",
        idadeMinutos: 75,
        erro: null,
      },
    }),
    [],
  );

  const alertasAtrasado = avaliarSaudeVm({
    ...metricasBase,
    pipelineConsenso: {
      url: URL_ESTADO_CONSENSO_PADRAO,
      disponivel: true,
      statusHttp: 200,
      ultimoModificadoIso: "2026-12-31T12:40:00.000Z",
      idadeMinutos: 76.5,
      erro: null,
    },
  });
  assertEquals(alertasAtrasado.length, 1);
  assertEquals(alertasAtrasado[0].chave, "pipeline_consenso_parado");
  assertEquals(alertasAtrasado[0].nivel, "error");
  assertEquals(alertasAtrasado[0].tags.recurso, "pipeline_consenso");
  assertEquals(alertasAtrasado[0].extras.idade_minutos, 76.5);
  assertEquals(alertasAtrasado[0].extras.limite_idade_min, 75);

  const alertasIndisp = avaliarSaudeVm({
    ...metricasBase,
    pipelineConsenso: {
      url: URL_ESTADO_CONSENSO_PADRAO,
      disponivel: false,
      statusHttp: 404,
      ultimoModificadoIso: null,
      idadeMinutos: null,
      erro: "HTTP 404",
    },
  });
  assertEquals(alertasIndisp.length, 1);
  assertEquals(alertasIndisp[0].chave, "pipeline_consenso_parado");
  assertEquals(alertasIndisp[0].extras.erro, "HTTP 404");

  const dirProc = await Deno.makeTempDir({ prefix: "proc_vm_consenso_" });
  const urlsConsultadas: string[] = [];
  const agora = Date.parse("2026-12-31T14:30:00.000Z");
  try {
    await Deno.writeTextFile(
      `${dirProc}/meminfo`,
      "MemTotal: 1000000 kB\nMemAvailable: 700000 kB\n",
    );
    await Deno.writeTextFile(`${dirProc}/loadavg`, "0.15 0.10 0.05 1/90 123\n");
    const metricas = await coletarMetricasHostVm(
      {
        caminhoProc: dirProc,
        caminhoRaizDisco: "/",
        dockerApiUrl: "http://docker-socket-proxy:2375",
        socketDocker: "/var/run/docker.sock",
        containersEsperados: ["ntfy"],
        urlIndiceDinamico: URL_INDICE_DINAMICO_PADRAO,
        urlEstadoConsenso: URL_ESTADO_CONSENSO_PADRAO,
      },
      {
        executarDf: () =>
          Promise.resolve(
            "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 10000 3000 7000 30% /\n",
          ),
        fetchDockerApi: () =>
          Promise.resolve(
            new Response(
              JSON.stringify([{ Names: ["/ntfy"], State: "running", Status: "Up 1h" }]),
              { status: 200 },
            ),
          ),
        fetchPipeline: (input) => {
          const url = String(input);
          urlsConsultadas.push(url);
          const lastModified = url.includes("estado_consenso")
            ? "Thu, 31 Dec 2026 13:00:00 GMT"
            : "Thu, 31 Dec 2026 14:25:00 GMT";
          return Promise.resolve(
            new Response(null, { status: 200, headers: { "Last-Modified": lastModified } }),
          );
        },
        agoraMs: () => agora,
      },
    );
    assertEquals(
      urlsConsultadas.sort(),
      [URL_INDICE_DINAMICO_PADRAO, URL_ESTADO_CONSENSO_PADRAO].sort(),
    );
    assertEquals(metricas.pipelineDinamico?.disponivel, true);
    assertEquals(metricas.pipelineDinamico?.idadeMinutos, 5);
    assertEquals(metricas.pipelineConsenso?.disponivel, true);
    assertEquals(metricas.pipelineConsenso?.idadeMinutos, 90);

    const sentryFake = new ClienteSentryVmFake();
    const controlador = new ControladorAlertasTransicao();
    const resCiclo = await executarCicloMonitoramento({
      dsnSentry: "https://chave@o123.ingest.sentry.io/456",
      clienteSentry: sentryFake,
      controladorAlertas: controlador,
      agoraMs: () => agora,
      coletarMetricas: () => Promise.resolve(metricas),
    });
    assertEquals(resCiclo.alertasAtivos.map((a) => a.chave), ["pipeline_consenso_parado"]);
    assertEquals(resCiclo.alertasEnviados, 1);
    assertEquals(sentryFake.eventos[0].fingerprint, [
      "vm-servicos-saude",
      "pipeline_consenso_parado",
    ]);
    assertEquals(sentryFake.checkIns.map((c) => c.status), ["in_progress", "ok"]);
  } finally {
    await Deno.remove(dirProc, { recursive: true });
  }
});
