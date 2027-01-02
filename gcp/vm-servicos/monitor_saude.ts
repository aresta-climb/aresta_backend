// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Monitor leve de saúde da VM dedicada de serviços no Google Cloud (`gcp/vm-servicos`).
 *
 * Mede periodicamente RAM (`/host/proc/meminfo`), disco (`df -Pk /host/root`),
 * média de carga sustentada de 5 min (`/host/proc/loadavg`), status dos contêineres Docker
 * via `docker-socket-proxy` HTTP somente leitura e frescor externo do índice dinâmico público
 * (`HEAD dinamico.arestaclimb.com/v1/indice.binarypb`), reportando check-ins periódicos no
 * Sentry Crons (`vm-servicos-saude`) e alertas deduplicados por transição de estado
 * (+ batimento a cada 6 horas) ao Sentry.
 */

import {
  clienteSentryVmPadrao,
  extrairConfiguracaoDsnVm,
  gerarIdCheckInSentryVm,
  type InterfaceClienteSentryVm,
} from "./cliente_sentry_vm.ts";
import type { NivelAlertaSentryVm } from "./cliente_sentry_vm.ts";
import {
  clienteIngestaoPainelPadrao,
  type InterfaceClienteIngestaoPainel,
  montarSnapshotIngestaoPainel,
  URL_INGESTAO_VM_PAINEL_PADRAO,
} from "./cliente_ingestao_painel.ts";

export const INTERVALO_BATIMENTO_PERSISTENCIA_MS = 6 * 60 * 60 * 1000;
export const LIMITE_RAM_PADRAO_PCT = 85;
export const LIMITE_DISCO_PADRAO_PCT = 85;
export const LIMITE_LOAD_5M_PADRAO = 2.0;
export const CONTAINERS_ESPERADOS_PADRAO = [
  "ntfy",
  "waha",
  "cloudflared",
  "open-meteo-proxy",
  "docker-socket-proxy",
] as const;
export const URL_DOCKER_API_PADRAO = "http://docker-socket-proxy:2375";
export const TIMEOUT_DOCKER_API_PADRAO_MS = 15_000;
export const MAX_TENTATIVAS_DOCKER_API_PADRAO = 2;
export const ATRASO_RETRY_DOCKER_API_PADRAO_MS = 1_000;
export const MONITOR_SLUG_PADRAO = "vm-servicos-saude";
export const SERVICO_SENTRY_PADRAO = "gcp-vm-servicos-monitor";
export const URL_INDICE_DINAMICO_PADRAO =
  "https://dinamico.arestaclimb.com/v1/indice.binarypb";
export const LIMITE_IDADE_INDICE_DINAMICO_PADRAO_MIN = 30;
export const URL_ESTADO_CONSENSO_PADRAO =
  "https://dinamico.arestaclimb.com/v2/meta/estado_consenso.binarypb";
export const LIMITE_IDADE_ESTADO_CONSENSO_PADRAO_MIN = 75;
export const TIMEOUT_PIPELINE_DINAMICO_PADRAO_MS = 5_000;

export interface MetricasMemoriaVm {
  totalKb: number;
  disponivelKb: number;
  percentualUso: number;
}

export interface MetricasCargaVm {
  media1m: number;
  media5m: number;
  media15m: number;
}

export interface MetricasDiscoVm {
  totalKb: number;
  usadoKb: number;
  disponivelKb: number;
  percentualUso: number;
}

export interface ResumoContainerDocker {
  Names?: string[];
  State?: string;
  Status?: string;
}

export interface ContainerDegradadoVm {
  nome: string;
  estado: string;
  status: string;
}

export interface ResultadoContainersDocker {
  saudaveis: string[];
  degradados: ContainerDegradadoVm[];
}

export type MetricasPipelineDinamico =
  | {
    url: string;
    disponivel: true;
    statusHttp: number;
    ultimoModificadoIso: string;
    idadeMinutos: number;
    erro: null;
  }
  | {
    url: string;
    disponivel: false;
    statusHttp: number | null;
    ultimoModificadoIso: null;
    idadeMinutos: null;
    erro: string;
  };

export interface MetricasVm {
  memoria: MetricasMemoriaVm;
  disco: MetricasDiscoVm;
  carga: MetricasCargaVm;
  containers: ResultadoContainersDocker;
  pipelineDinamico?: MetricasPipelineDinamico;
  pipelineConsenso?: MetricasPipelineDinamico;
}

export type OrigemColetaMetricasVm =
  | "memoria"
  | "carga"
  | "disco"
  | "docker"
  | "desconhecida";

/**
 * Erro tipado que identifica qual coletor local da VM falhou, permitindo
 * agrupamento granular (`fingerprint`) no Sentry sem colidir incidentes distintos.
 */
export class ErroColetaMetricasVm extends Error {
  public readonly origem: OrigemColetaMetricasVm;

  constructor(
    origem: OrigemColetaMetricasVm,
    mensagem: string,
    opcoes?: ErrorOptions,
  ) {
    super(mensagem, opcoes);
    this.name = "ErroColetaMetricasVm";
    this.origem = origem;
  }
}

export interface LimitesSaudeVm {
  ramPct: number;
  discoPct: number;
  load5m: number;
  idadeIndiceDinamicoMin?: number;
  idadeEstadoConsensoMin?: number;
}

export interface AlertaSaudeVm {
  chave: string;
  nivel: NivelAlertaSentryVm;
  mensagem: string;
  tags: Record<string, string>;
  extras: Record<string, unknown>;
}

export interface AlertaComTransicaoVm extends AlertaSaudeVm {
  transicao: "queda" | "persistencia_6h";
}

export interface ConfiguracaoMonitorVm {
  dsnSentry: string;
  ambiente: string;
  monitorSlug: string;
  intervaloSegundos: number;
  caminhoProc: string;
  caminhoRaizDisco: string;
  dockerApiUrl?: string;
  socketDocker: string;
  containersEsperados: string[];
  urlIndiceDinamico: string;
  urlEstadoConsenso: string;
  ingestaoPainelUrl: string;
  ingestaoPainelToken?: string;
  limites: LimitesSaudeVm;
}

export interface OpcoesCicloMonitoramento {
  dsnSentry: string;
  ambiente?: string;
  monitorSlug?: string;
  expressaoCron?: string;
  servicoSentry?: string;
  limites?: LimitesSaudeVm;
  clienteSentry?: InterfaceClienteSentryVm;
  clienteIngestaoPainel?: InterfaceClienteIngestaoPainel;
  ingestaoPainel?: {
    urlDestino: string;
    token: string;
  };
  controladorAlertas: ControladorAlertasTransicao;
  coletarMetricas: () => Promise<MetricasVm>;
  agoraMs?: () => number;
  registrarErro?: (mensagem: string) => void;
}

export interface ResultadoCicloMonitoramento {
  metricas: MetricasVm;
  alertasAtivos: AlertaSaudeVm[];
  alertasEnviados: number;
  checkInInProgressEnviado: boolean;
  checkInFinalEnviado: boolean;
}

/**
 * Extrai `MemTotal` e `MemAvailable` de `/proc/meminfo` e calcula o percentual de RAM utilizada.
 */
export function analisarMemoriaProcMeminfo(conteudo: string): MetricasMemoriaVm {
  const matchTotal = /^MemTotal:\s+(\d+)\s+kB$/m.exec(conteudo);
  const matchDisp = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(conteudo);
  if (!matchTotal || !matchDisp) {
    throw new Error(
      "Formato inválido em /proc/meminfo: campos MemTotal ou MemAvailable ausentes.",
    );
  }

  const totalKb = Number(matchTotal[1]);
  const disponivelKb = Number(matchDisp[1]);
  if (!Number.isFinite(totalKb) || totalKb <= 0 || !Number.isFinite(disponivelKb)) {
    throw new Error(
      "Valores inválidos em /proc/meminfo: MemTotal deve ser positivo.",
    );
  }

  const percentualUso = Math.round(((totalKb - disponivelKb) / totalKb) * 1000) / 10;
  return { totalKb, disponivelKb, percentualUso };
}

/**
 * Extrai as médias de carga (1 min, 5 min, 15 min) de `/proc/loadavg`.
 */
export function analisarLoadAvgProc(conteudo: string): MetricasCargaVm {
  const partes = conteudo.trim().split(/\s+/);
  const media1m = Number(partes[0]);
  const media5m = Number(partes[1]);
  const media15m = Number(partes[2]);

  if (
    !Number.isFinite(media1m) ||
    !Number.isFinite(media5m) ||
    !Number.isFinite(media15m)
  ) {
    throw new Error("Formato inválido em /proc/loadavg.");
  }

  return { media1m, media5m, media15m };
}

/**
 * Extrai uso de disco em KB e percentual a partir da saída POSIX de `df -Pk <caminho>`.
 */
export function analisarSaidaDf(saida: string): MetricasDiscoVm {
  const linhas = saida
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (linhas.length < 2) {
    throw new Error("Saída inválida de df -Pk: menos de duas linhas.");
  }

  // Reúne eventuais linhas quebradas quando o nome do dispositivo é longo
  const tokensDados = linhas.slice(1).join(" ").split(/\s+/);
  // Padrão POSIX: <filesystem> <totalKb> <usadoKb> <disponivelKb> <uso%> <mount>
  if (tokensDados.length < 6) {
    throw new Error("Saída inválida de df -Pk: colunas insuficientes.");
  }

  const totalKb = Number(tokensDados[1]);
  const usadoKb = Number(tokensDados[2]);
  const disponivelKb = Number(tokensDados[3]);
  const percentualUso = Number(tokensDados[4].replace("%", ""));

  if (
    !Number.isFinite(totalKb) ||
    totalKb <= 0 ||
    !Number.isFinite(usadoKb) ||
    !Number.isFinite(disponivelKb) ||
    !Number.isFinite(percentualUso)
  ) {
    throw new Error("Saída inválida de df -Pk: métricas numéricas corrompidas.");
  }

  return { totalKb, usadoKb, disponivelKb, percentualUso };
}

function decodificarCorpoChunked(bruto: string): string {
  const partes: string[] = [];
  let cursor = 0;

  while (cursor < bruto.length) {
    const fimLinhaTamanho = bruto.indexOf("\r\n", cursor);
    if (fimLinhaTamanho < 0) break;
    const tamanhoHex = bruto.slice(cursor, fimLinhaTamanho).split(";")[0].trim();
    const tamanho = parseInt(tamanhoHex, 16);
    if (!Number.isFinite(tamanho) || tamanho <= 0) break;
    const inicioDados = fimLinhaTamanho + 2;
    partes.push(bruto.slice(inicioDados, inicioDados + tamanho));
    cursor = inicioDados + tamanho + 2;
  }

  return partes.join("");
}

/**
 * Analisa uma resposta HTTP/1.1 bruta recebida de um socket (incluindo `Transfer-Encoding: chunked`).
 */
export function analisarRespostaHttpBruta(
  bruto: string,
): { status: number; corpo: string } {
  const indiceSeparador = bruto.indexOf("\r\n\r\n");
  if (indiceSeparador < 0) {
    throw new Error("Resposta HTTP bruta inválida: separador de cabeçalho ausente.");
  }

  const cabecalhoBruto = bruto.slice(0, indiceSeparador);
  const corpoBruto = bruto.slice(indiceSeparador + 4);
  const linhasCabecalho = cabecalhoBruto.split("\r\n");
  const matchStatus = /^HTTP\/\d+\.\d+\s+(\d{3})/.exec(linhasCabecalho[0] ?? "");
  if (!matchStatus) {
    throw new Error("Resposta HTTP bruta inválida: linha de status malformada.");
  }

  const status = Number(matchStatus[1]);
  const ehChunked = linhasCabecalho.some((linha) =>
    /^transfer-encoding:\s*.*chunked/i.test(linha)
  );
  const corpo = ehChunked ? decodificarCorpoChunked(corpoBruto) : corpoBruto;

  return { status, corpo };
}

/**
 * Consulta `GET /containers/json?all=1` via HTTP somente leitura no `docker-socket-proxy`
 * (ex.: `http://docker-socket-proxy:2375`), eliminando o mount direto de `/var/run/docker.sock`.
 *
 * Aplica 1 retentativa curta em erros transitórios (timeout, falha de rede ou HTTP 5xx) para
 * absorver pausas pontuais de CPU steal em `e2-micro` sem mascarar erros 4xx nem quedas reais.
 */
export async function consultarContainersViaHttp(
  urlBaseDockerApi: string,
  opcoes?: {
    fetchFn?: typeof fetch;
    timeoutMs?: number;
    maxTentativas?: number;
    atrasoRetryMs?: number;
  },
): Promise<ResumoContainerDocker[]> {
  const fetchFn = opcoes?.fetchFn ?? fetch;
  const timeoutMs = opcoes?.timeoutMs ?? TIMEOUT_DOCKER_API_PADRAO_MS;
  const maxTentativas = Math.max(
    1,
    opcoes?.maxTentativas ?? MAX_TENTATIVAS_DOCKER_API_PADRAO,
  );
  const atrasoRetryMs = Math.max(
    0,
    opcoes?.atrasoRetryMs ?? ATRASO_RETRY_DOCKER_API_PADRAO_MS,
  );
  const url = `${urlBaseDockerApi.replace(/\/+$/, "")}/containers/json?all=1`;

  for (let tentativa = 1; ; tentativa++) {
    let erroTentativa: Error;
    let podeRetentar = false;
    try {
      const resp = await fetchFn(url, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (resp.ok) {
        return (await resp.json()) as ResumoContainerDocker[];
      }
      await resp.body?.cancel();
      erroTentativa = new Error(
        `Docker Socket Proxy respondeu HTTP ${resp.status} ao listar contêineres (${url}).`,
      );
      podeRetentar = resp.status >= 500;
    } catch (erro) {
      const detalhe = erro instanceof Error ? erro.message : String(erro);
      erroTentativa = new Error(
        `Falha ao consultar Docker Socket Proxy (${url}, timeout=${timeoutMs}ms, tentativa=${tentativa}/${maxTentativas}): ${detalhe}`,
        { cause: erro },
      );
      podeRetentar = true;
    }

    if (!podeRetentar || tentativa >= maxTentativas) {
      throw erroTentativa;
    }
    await new Promise<void>((r) => setTimeout(r, atrasoRetryMs));
  }
}

/**
 * Consulta `GET /containers/json?all=1` em uma conexão de socket (Unix ou TCP) com o Docker daemon.
 */
export async function consultarContainersViaConexao(
  conexao: Deno.Conn,
): Promise<ResumoContainerDocker[]> {
  try {
    const requisicao =
      "GET /containers/json?all=1 HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n";
    await conexao.write(new TextEncoder().encode(requisicao));

    const pedacos: Uint8Array[] = [];
    const buffer = new Uint8Array(8192);
    while (true) {
      const lidos = await conexao.read(buffer);
      if (lidos === null) break;
      pedacos.push(buffer.slice(0, lidos));
    }

    const totalBytes = pedacos.reduce((acc, p) => acc + p.length, 0);
    const completo = new Uint8Array(totalBytes);
    let offset = 0;
    for (const pedaco of pedacos) {
      completo.set(pedaco, offset);
      offset += pedaco.length;
    }

    const texto = new TextDecoder().decode(completo);
    const { status, corpo } = analisarRespostaHttpBruta(texto);
    if (status < 200 || status >= 300) {
      throw new Error(
        `Docker Engine API respondeu HTTP ${status} ao listar contêineres.`,
      );
    }

    return JSON.parse(corpo) as ResumoContainerDocker[];
  } finally {
    try {
      conexao.close();
    } catch {
      // Conexão já encerrada pelo peer
    }
  }
}

/**
 * Avalia se todos os contêineres esperados existem e estão com estado `running`.
 */
export function avaliarContainersDocker(
  listaContainers: ReadonlyArray<ResumoContainerDocker>,
  nomesEsperados: ReadonlyArray<string>,
): ResultadoContainersDocker {
  const mapaPorNome = new Map<string, ResumoContainerDocker>();
  for (const container of listaContainers) {
    for (const nomeBruto of container.Names ?? []) {
      const nomeLimpo = nomeBruto.replace(/^\/+/, "");
      mapaPorNome.set(nomeLimpo, container);
    }
  }

  const saudaveis: string[] = [];
  const degradados: ContainerDegradadoVm[] = [];

  for (const nome of nomesEsperados) {
    const encontrado = mapaPorNome.get(nome);
    if (!encontrado) {
      degradados.push({
        nome,
        estado: "ausente",
        status: "container nao encontrado",
      });
      continue;
    }

    const estado = (encontrado.State ?? "desconhecido").toLowerCase();
    if (estado === "running") {
      saudaveis.push(nome);
    } else {
      degradados.push({
        nome,
        estado,
        status: encontrado.Status ?? estado,
      });
    }
  }

  return { saudaveis, degradados };
}

/**
 * Verifica externamente o frescor do índice dinâmico na CDN via `HEAD` com `AbortSignal.timeout`.
 * Nunca lança exceção: erros de rede, timeout, HTTP != 200 ou `Last-Modified` inválido são retornados
 * em `disponivel = false` para gerar alerta deduplicado sem abortar o ciclo local da VM.
 */
export async function coletarSaudePipelineDinamico(
  urlIndice: string,
  opcoes?: {
    fetchFn?: typeof fetch;
    agoraMs?: () => number;
    timeoutMs?: number;
  },
): Promise<MetricasPipelineDinamico> {
  const fetchFn = opcoes?.fetchFn ?? fetch;
  const agoraMs = opcoes?.agoraMs ?? Date.now;
  const timeoutMs = opcoes?.timeoutMs ?? TIMEOUT_PIPELINE_DINAMICO_PADRAO_MS;

  try {
    const resp = await fetchFn(urlIndice, {
      method: "HEAD",
      signal: AbortSignal.timeout(timeoutMs),
    });
    await resp.body?.cancel();

    if (resp.status !== 200) {
      return {
        url: urlIndice,
        disponivel: false,
        statusHttp: resp.status,
        ultimoModificadoIso: null,
        idadeMinutos: null,
        erro: `HTTP ${resp.status}`,
      };
    }

    const cabecalho = resp.headers.get("Last-Modified");
    const ultimoModMs = cabecalho ? Date.parse(cabecalho) : Number.NaN;
    if (!Number.isFinite(ultimoModMs)) {
      return {
        url: urlIndice,
        disponivel: false,
        statusHttp: resp.status,
        ultimoModificadoIso: null,
        idadeMinutos: null,
        erro: "Cabeçalho Last-Modified ausente ou inválido",
      };
    }

    const idadeMinutos = Math.max(
      0,
      Math.round(((agoraMs() - ultimoModMs) / 60_000) * 10) / 10,
    );
    return {
      url: urlIndice,
      disponivel: true,
      statusHttp: resp.status,
      ultimoModificadoIso: new Date(ultimoModMs).toISOString(),
      idadeMinutos,
      erro: null,
    };
  } catch (erro) {
    const mensagem = erro instanceof Error ? erro.message : String(erro);
    return {
      url: urlIndice,
      disponivel: false,
      statusHttp: null,
      ultimoModificadoIso: null,
      idadeMinutos: null,
      erro: mensagem,
    };
  }
}

/**
 * Avalia as métricas coletadas da VM frente aos limites configurados e retorna os alertas ativos.
 */
export function avaliarSaudeVm(
  metricas: MetricasVm,
  limites: LimitesSaudeVm = {
    ramPct: LIMITE_RAM_PADRAO_PCT,
    discoPct: LIMITE_DISCO_PADRAO_PCT,
    load5m: LIMITE_LOAD_5M_PADRAO,
    idadeIndiceDinamicoMin: LIMITE_IDADE_INDICE_DINAMICO_PADRAO_MIN,
    idadeEstadoConsensoMin: LIMITE_IDADE_ESTADO_CONSENSO_PADRAO_MIN,
  },
): AlertaSaudeVm[] {
  const alertas: AlertaSaudeVm[] = [];

  if (metricas.memoria.percentualUso >= limites.ramPct) {
    alertas.push({
      chave: "ram_alta",
      nivel: "warning",
      mensagem:
        `Uso de RAM elevado na VM vm-servicos: ${metricas.memoria.percentualUso}% (limite ${limites.ramPct}%)`,
      tags: { recurso: "ram" },
      extras: {
        percentual_uso: metricas.memoria.percentualUso,
        limite_pct: limites.ramPct,
        total_kb: metricas.memoria.totalKb,
        disponivel_kb: metricas.memoria.disponivelKb,
      },
    });
  }

  if (metricas.disco.percentualUso >= limites.discoPct) {
    alertas.push({
      chave: "disco_cheio",
      nivel: "warning",
      mensagem:
        `Uso de disco elevado na VM vm-servicos: ${metricas.disco.percentualUso}% (limite ${limites.discoPct}%)`,
      tags: { recurso: "disco" },
      extras: {
        percentual_uso: metricas.disco.percentualUso,
        limite_pct: limites.discoPct,
        total_kb: metricas.disco.totalKb,
        usado_kb: metricas.disco.usadoKb,
        disponivel_kb: metricas.disco.disponivelKb,
      },
    });
  }

  if (metricas.carga.media5m > limites.load5m) {
    alertas.push({
      chave: "load_alto",
      nivel: "warning",
      mensagem:
        `Carga de CPU elevada na VM vm-servicos: load 5m=${metricas.carga.media5m} (limite ${limites.load5m})`,
      tags: { recurso: "cpu_load" },
      extras: {
        media_1m: metricas.carga.media1m,
        media_5m: metricas.carga.media5m,
        media_15m: metricas.carga.media15m,
        limite_load_5m: limites.load5m,
      },
    });
  }

  for (const container of metricas.containers.degradados) {
    alertas.push({
      chave: `container:${container.nome}`,
      nivel: "error",
      mensagem:
        `Contêiner '${container.nome}' degradado na VM vm-servicos (${container.estado}): ${container.status}`,
      tags: { recurso: "container", container: container.nome },
      extras: {
        container: container.nome,
        estado: container.estado,
        status: container.status,
      },
    });
  }

  const pipeline = metricas.pipelineDinamico;
  if (pipeline) {
    const limiteIdadeMin = limites.idadeIndiceDinamicoMin ??
      LIMITE_IDADE_INDICE_DINAMICO_PADRAO_MIN;
    if (!pipeline.disponivel) {
      alertas.push({
        chave: "pipeline_dinamico_parado",
        nivel: "error",
        mensagem:
          `Índice dinâmico indisponível na CDN (${pipeline.url}): ${pipeline.erro}`,
        tags: { recurso: "pipeline_dinamico" },
        extras: {
          url: pipeline.url,
          status_http: pipeline.statusHttp,
          ultimo_modificado_iso: pipeline.ultimoModificadoIso,
          erro: pipeline.erro,
        },
      });
    } else if (pipeline.idadeMinutos > limiteIdadeMin) {
      alertas.push({
        chave: "pipeline_dinamico_parado",
        nivel: "error",
        mensagem:
          `Pipeline dinâmico congelado há ${pipeline.idadeMinutos} min (limite ${limiteIdadeMin} min): ${pipeline.url}`,
        tags: { recurso: "pipeline_dinamico" },
        extras: {
          url: pipeline.url,
          status_http: pipeline.statusHttp,
          ultimo_modificado_iso: pipeline.ultimoModificadoIso,
          idade_minutos: pipeline.idadeMinutos,
          limite_idade_min: limiteIdadeMin,
        },
      });
    }
  }

  const consenso = metricas.pipelineConsenso;
  if (consenso) {
    const limiteConsensoMin = limites.idadeEstadoConsensoMin ??
      LIMITE_IDADE_ESTADO_CONSENSO_PADRAO_MIN;
    if (!consenso.disponivel) {
      alertas.push({
        chave: "pipeline_consenso_parado",
        nivel: "error",
        mensagem:
          `Estado de consenso climático indisponível na CDN (${consenso.url}): ${consenso.erro}`,
        tags: { recurso: "pipeline_consenso" },
        extras: {
          url: consenso.url,
          status_http: consenso.statusHttp,
          ultimo_modificado_iso: consenso.ultimoModificadoIso,
          erro: consenso.erro,
        },
      });
    } else if (consenso.idadeMinutos > limiteConsensoMin) {
      alertas.push({
        chave: "pipeline_consenso_parado",
        nivel: "error",
        mensagem:
          `Consenso climático congelado há ${consenso.idadeMinutos} min (limite ${limiteConsensoMin} min): ${consenso.url}`,
        tags: { recurso: "pipeline_consenso" },
        extras: {
          url: consenso.url,
          status_http: consenso.statusHttp,
          ultimo_modificado_iso: consenso.ultimoModificadoIso,
          idade_minutos: consenso.idadeMinutos,
          limite_idade_min: limiteConsensoMin,
        },
      });
    }
  }

  return alertas;
}

/**
 * Controlador de deduplicação por transição de estado (`ok -> degradado`) com
 * batimento de persistência a cada 6 horas enquanto a condição continuar ativa.
 */
export class ControladorAlertasTransicao {
  private readonly ultimoEnvioPorChave = new Map<string, number>();

  public avaliarAlertasParaEnvio(
    alertasAtivos: ReadonlyArray<AlertaSaudeVm>,
    agoraMs: number,
  ): AlertaComTransicaoVm[] {
    const chavesAtivas = new Set(alertasAtivos.map((a) => a.chave));
    for (const chaveAnterior of [...this.ultimoEnvioPorChave.keys()]) {
      if (!chavesAtivas.has(chaveAnterior)) {
        this.ultimoEnvioPorChave.delete(chaveAnterior);
      }
    }

    const prontos: AlertaComTransicaoVm[] = [];
    for (const alerta of alertasAtivos) {
      const ultimoEnvioMs = this.ultimoEnvioPorChave.get(alerta.chave);
      if (ultimoEnvioMs === undefined) {
        prontos.push({ ...alerta, transicao: "queda" });
      } else if (agoraMs - ultimoEnvioMs >= INTERVALO_BATIMENTO_PERSISTENCIA_MS) {
        prontos.push({ ...alerta, transicao: "persistencia_6h" });
      }
    }
    return prontos;
  }

  public confirmarEnvio(chave: string, agoraMs: number): void {
    this.ultimoEnvioPorChave.set(chave, agoraMs);
  }

  public ativos(): string[] {
    return [...this.ultimoEnvioPorChave.keys()].sort();
  }
}

/**
 * Executa um ciclo completo de monitoramento com check-ins Sentry Crons (`in_progress` -> `ok`/`error`)
 * e envio deduplicado de alertas ao Sentry.
 */
export async function executarCicloMonitoramento(
  opcoes: OpcoesCicloMonitoramento,
): Promise<ResultadoCicloMonitoramento> {
  const agoraFn = opcoes.agoraMs ?? Date.now;
  const inicioMs = agoraFn();
  const cliente = opcoes.clienteSentry ?? clienteSentryVmPadrao;
  const ambiente = opcoes.ambiente ?? "producao";
  const monitorSlug = opcoes.monitorSlug ?? MONITOR_SLUG_PADRAO;
  const expressaoCron = opcoes.expressaoCron ?? "*/5 * * * *";
  const servico = opcoes.servicoSentry ?? SERVICO_SENTRY_PADRAO;
  const registrarErro = opcoes.registrarErro ?? console.error;
  const checkInId = gerarIdCheckInSentryVm();

  // Prossegue mesmo se o check-in inicial falhar: um check-in final ok isolado ainda evita missed.
  const checkInInProgressEnviado = await cliente.enviarCheckIn({
    dsn: opcoes.dsnSentry,
    monitorSlug,
    checkInId,
    status: "in_progress",
    ambiente,
    expressaoCron,
  });
  if (!checkInInProgressEnviado) {
    registrarErro(
      "[monitor-saude] Falha ao enviar check-in in_progress ao Sentry Crons.",
    );
  }

  try {
    const metricas = await opcoes.coletarMetricas();
    const alertasAtivos = avaliarSaudeVm(metricas, opcoes.limites);
    const agoraMs = agoraFn();

    if (opcoes.ingestaoPainel?.token) {
      const clientePainel = opcoes.clienteIngestaoPainel ??
        clienteIngestaoPainelPadrao;
      const resultadoEnvio = await clientePainel.enviarSnapshot({
        urlDestino: opcoes.ingestaoPainel.urlDestino,
        token: opcoes.ingestaoPainel.token,
        snapshot: montarSnapshotIngestaoPainel(
          metricas,
          new Date(agoraMs).toISOString(),
        ),
      });
      if (!resultadoEnvio.enviado) {
        alertasAtivos.push({
          chave: "ingestao_painel_vm",
          nivel: "error",
          mensagem:
            `Falha ao enviar snapshot da VM vm-servicos ao Painel Aresta: ${resultadoEnvio.erro}`,
          tags: { recurso: "ingestao_painel" },
          extras: {
            url_destino: opcoes.ingestaoPainel.urlDestino,
            status_http: resultadoEnvio.statusHttp,
            erro: resultadoEnvio.erro,
          },
        });
      }
    }

    const paraEnviar = opcoes.controladorAlertas.avaliarAlertasParaEnvio(
      alertasAtivos,
      agoraMs,
    );

    let alertasEnviados = 0;
    for (const alerta of paraEnviar) {
      const enviado = await cliente.enviarEvento(new Error(alerta.mensagem), {
        dsn: opcoes.dsnSentry,
        servico,
        ambiente,
        nivel: alerta.nivel,
        fingerprint: [monitorSlug, alerta.chave],
        tags: { ...alerta.tags, transicao: alerta.transicao },
        extras: alerta.extras,
      });
      if (enviado) {
        opcoes.controladorAlertas.confirmarEnvio(alerta.chave, agoraMs);
        alertasEnviados++;
      }
    }

    const duracaoSegundos = Math.max(0, agoraFn() - inicioMs) / 1000;
    const checkInFinalEnviado = await cliente.enviarCheckIn({
      dsn: opcoes.dsnSentry,
      monitorSlug,
      checkInId,
      status: "ok",
      ambiente,
      duracaoSegundos,
    });
    if (!checkInFinalEnviado) {
      registrarErro(
        "[monitor-saude] Falha ao enviar check-in ok ao Sentry Crons.",
      );
    }

    return {
      metricas,
      alertasAtivos,
      alertasEnviados,
      checkInInProgressEnviado,
      checkInFinalEnviado,
    };
  } catch (erro) {
    const origemColeta: OrigemColetaMetricasVm =
      erro instanceof ErroColetaMetricasVm ? erro.origem : "desconhecida";
    const eventoErroEnviado = await cliente.enviarEvento(erro, {
      dsn: opcoes.dsnSentry,
      servico,
      ambiente,
      nivel: "error",
      fingerprint: [monitorSlug, "falha-coleta", origemColeta],
      tags: { origem: "coleta_metricas_vm", coletor: origemColeta },
    });
    if (!eventoErroEnviado) {
      registrarErro(
        "[monitor-saude] Falha ao enviar evento de erro de coleta ao Sentry.",
      );
    }

    const duracaoSegundos = Math.max(0, agoraFn() - inicioMs) / 1000;
    const checkInErroEnviado = await cliente.enviarCheckIn({
      dsn: opcoes.dsnSentry,
      monitorSlug,
      checkInId,
      status: "error",
      ambiente,
      duracaoSegundos,
    });
    if (!checkInErroEnviado) {
      registrarErro(
        "[monitor-saude] Falha ao enviar check-in error ao Sentry Crons.",
      );
    }

    throw erro;
  }
}

function lerNumeroPositivoEnv(
  valorBruto: string | undefined,
  padrao: number,
): number {
  if (!valorBruto || !valorBruto.trim()) return padrao;
  const numero = Number(valorBruto.trim());
  return Number.isFinite(numero) && numero > 0 ? numero : padrao;
}

/**
 * Carrega e valida as variáveis de ambiente do monitor de saúde (Fail-Fast se `SENTRY_DSN` inválido).
 */
export function carregarConfiguracaoMonitorEnv(
  obterEnv: (chave: string) => string | undefined,
): ConfiguracaoMonitorVm {
  const dsnSentry = obterEnv("SENTRY_DSN")?.trim() ?? "";
  if (!extrairConfiguracaoDsnVm(dsnSentry)) {
    throw new Error(
      "Variável SENTRY_DSN ausente ou inválida para o monitor de saúde da VM GCP.",
    );
  }

  const listaBruta = obterEnv("MONITOR_CONTAINERS_ESPERADOS")?.trim();
  const containersEsperados = listaBruta
    ? listaBruta.split(",").map((s) => s.trim()).filter(Boolean)
    : [...CONTAINERS_ESPERADOS_PADRAO];

  const dockerApiUrlBruta = obterEnv("MONITOR_DOCKER_API_URL");
  const dockerApiUrl =
    dockerApiUrlBruta === undefined
      ? URL_DOCKER_API_PADRAO
      : (dockerApiUrlBruta.trim() || undefined);

  return {
    dsnSentry,
    ambiente: obterEnv("SENTRY_ENVIRONMENT")?.trim() || "producao",
    monitorSlug: obterEnv("MONITOR_SLUG_CRONS")?.trim() || MONITOR_SLUG_PADRAO,
    intervaloSegundos: Math.round(
      lerNumeroPositivoEnv(obterEnv("MONITOR_INTERVALO_SEGUNDOS"), 300),
    ),
    caminhoProc: obterEnv("MONITOR_CAMINHO_PROC")?.trim() || "/host/proc",
    caminhoRaizDisco: obterEnv("MONITOR_CAMINHO_RAIZ_DISCO")?.trim() || "/host/root",
    dockerApiUrl,
    socketDocker: obterEnv("MONITOR_SOCKET_DOCKER")?.trim() || "/var/run/docker.sock",
    containersEsperados,
    urlIndiceDinamico: obterEnv("MONITOR_URL_INDICE_DINAMICO")?.trim() ||
      URL_INDICE_DINAMICO_PADRAO,
    urlEstadoConsenso: obterEnv("MONITOR_URL_ESTADO_CONSENSO")?.trim() ||
      URL_ESTADO_CONSENSO_PADRAO,
    ingestaoPainelUrl: obterEnv("PAINEL_INGESTAO_VM_URL")?.trim() ||
      URL_INGESTAO_VM_PAINEL_PADRAO,
    ingestaoPainelToken: obterEnv("PAINEL_INGESTAO_VM_TOKEN")?.trim() || undefined,
    limites: {
      ramPct: lerNumeroPositivoEnv(
        obterEnv("MONITOR_LIMITE_RAM_PCT"),
        LIMITE_RAM_PADRAO_PCT,
      ),
      discoPct: lerNumeroPositivoEnv(
        obterEnv("MONITOR_LIMITE_DISCO_PCT"),
        LIMITE_DISCO_PADRAO_PCT,
      ),
      load5m: lerNumeroPositivoEnv(
        obterEnv("MONITOR_LIMITE_LOAD"),
        LIMITE_LOAD_5M_PADRAO,
      ),
      idadeIndiceDinamicoMin: lerNumeroPositivoEnv(
        obterEnv("MONITOR_LIMITE_IDADE_INDICE_MIN"),
        LIMITE_IDADE_INDICE_DINAMICO_PADRAO_MIN,
      ),
      idadeEstadoConsensoMin: lerNumeroPositivoEnv(
        obterEnv("MONITOR_LIMITE_IDADE_CONSENSO_MIN"),
        LIMITE_IDADE_ESTADO_CONSENSO_PADRAO_MIN,
      ),
    },
  };
}

/** Opções sanitizadas para execução de `df -Pk` sem herdar `LD_LIBRARY_PATH` nem segredos do ambiente. */
export function criarOpcoesComandoDf(caminhoRaiz: string): Deno.CommandOptions {
  return {
    args: ["-Pk", caminhoRaiz],
    clearEnv: true,
    env: { PATH: "/bin:/usr/bin" },
    stdout: "piped",
    stderr: "piped",
  };
}

async function executarColetorComOrigem<T>(
  origem: Exclude<OrigemColetaMetricasVm, "desconhecida">,
  tarefa: () => Promise<T>,
): Promise<T> {
  try {
    return await tarefa();
  } catch (erro) {
    const mensagem = erro instanceof Error ? erro.message : String(erro);
    throw new ErroColetaMetricasVm(origem, mensagem, { cause: erro });
  }
}

/**
 * Coleta as métricas reais do host Linux (`/proc/meminfo`, `/proc/loadavg`, `df -Pk`,
 * `docker-socket-proxy`) e o frescor externo do índice dinâmico público na CDN.
 */
export async function coletarMetricasHostVm(
  cfg: Pick<
    ConfiguracaoMonitorVm,
    | "caminhoProc"
    | "caminhoRaizDisco"
    | "dockerApiUrl"
    | "socketDocker"
    | "containersEsperados"
    | "urlIndiceDinamico"
  > & { urlEstadoConsenso?: string },
  adaptadores?: {
    executarDf?: (caminhoRaiz: string) => Promise<string>;
    conectarDocker?: (caminhoSocket: string) => Promise<Deno.Conn>;
    fetchDockerApi?: typeof fetch;
    atrasoRetryDockerMs?: number;
    fetchPipeline?: typeof fetch;
    agoraMs?: () => number;
  },
): Promise<MetricasVm> {
  const lerDf = adaptadores?.executarDf ?? (async (caminhoRaiz: string) => {
    const comando = new Deno.Command("df", criarOpcoesComandoDf(caminhoRaiz));
    const saida = await comando.output();
    if (!saida.success) {
      const erroTexto = new TextDecoder().decode(saida.stderr).trim();
      throw new Error(`Falha ao executar df -Pk: ${erroTexto}`);
    }
    return new TextDecoder().decode(saida.stdout);
  });

  const listarContainers = (): Promise<ResumoContainerDocker[]> => {
    if (cfg.dockerApiUrl && !adaptadores?.conectarDocker) {
      return consultarContainersViaHttp(cfg.dockerApiUrl, {
        fetchFn: adaptadores?.fetchDockerApi,
        atrasoRetryMs: adaptadores?.atrasoRetryDockerMs,
      });
    }
    const abrirConexaoDocker = adaptadores?.conectarDocker ?? ((caminhoSocket: string) =>
      Deno.connect({ transport: "unix", path: caminhoSocket }));
    return abrirConexaoDocker(cfg.socketDocker).then(consultarContainersViaConexao);
  };

  const [memoria, carga, disco, containers, pipelineDinamico, pipelineConsenso] =
    await Promise.all([
      executarColetorComOrigem("memoria", async () =>
        analisarMemoriaProcMeminfo(
          await Deno.readTextFile(`${cfg.caminhoProc}/meminfo`),
        )
      ),
      executarColetorComOrigem("carga", async () =>
        analisarLoadAvgProc(
          await Deno.readTextFile(`${cfg.caminhoProc}/loadavg`),
        )
      ),
      executarColetorComOrigem("disco", async () =>
        analisarSaidaDf(await lerDf(cfg.caminhoRaizDisco))
      ),
      executarColetorComOrigem("docker", async () =>
        avaliarContainersDocker(
          await listarContainers(),
          cfg.containersEsperados,
        )
      ),
      coletarSaudePipelineDinamico(cfg.urlIndiceDinamico, {
        fetchFn: adaptadores?.fetchPipeline,
        agoraMs: adaptadores?.agoraMs,
      }),
      coletarSaudePipelineDinamico(
        cfg.urlEstadoConsenso ?? URL_ESTADO_CONSENSO_PADRAO,
        {
          fetchFn: adaptadores?.fetchPipeline,
          agoraMs: adaptadores?.agoraMs,
        },
      ),
    ]);

  return {
    memoria,
    carga,
    disco,
    containers,
    pipelineDinamico,
    pipelineConsenso,
  };
}

/**
 * Garante que um novo tick não inicie em paralelo enquanto o ciclo anterior ainda estiver em execução.
 */
export function criarExecutorSemSobreposicao(
  executar: () => Promise<boolean>,
): () => Promise<boolean> {
  let emExecucao = false;
  return async () => {
    if (emExecucao) {
      return false;
    }
    emExecucao = true;
    try {
      return await executar();
    } finally {
      emExecucao = false;
    }
  };
}

/**
 * Executa um tick isolado capturando exceções já reportadas ao Sentry para manter o daemon contínuo vivo.
 */
export async function executarTickSeguro(
  opcoes: OpcoesCicloMonitoramento,
  registrarLog: { info: (msg: string) => void; erro: (msg: string) => void } = {
    info: (m) => console.log(m),
    erro: (m) => console.error(m),
  },
): Promise<boolean> {
  try {
    const res = await executarCicloMonitoramento({
      ...opcoes,
      registrarErro: opcoes.registrarErro ?? registrarLog.erro,
    });
    const resumoMetricas =
      `RAM=${res.metricas.memoria.percentualUso}% Disco=${res.metricas.disco.percentualUso}% Load5m=${res.metricas.carga.media5m} ContainersOK=${res.metricas.containers.saudaveis.length} AlertasAtivos=${res.alertasAtivos.length} Enviados=${res.alertasEnviados}`;
    if (!res.checkInFinalEnviado) {
      registrarLog.erro(
        `[monitor-saude] Degradado | CheckInFinal=falha ${resumoMetricas}`,
      );
      return false;
    }
    const sufixoCheckIn = res.checkInInProgressEnviado
      ? ""
      : " CheckInInProgress=falha";
    registrarLog.info(`[monitor-saude] OK | ${resumoMetricas}${sufixoCheckIn}`);
    return true;
  } catch (erro) {
    const msg = erro instanceof Error ? erro.message : String(erro);
    registrarLog.erro(`[monitor-saude] Erro no ciclo de monitoramento: ${msg}`);
    return false;
  }
}

if (import.meta.main) {
  const cfg = carregarConfiguracaoMonitorEnv((chave) => Deno.env.get(chave));
  const controlador = new ControladorAlertasTransicao();
  const minutosCron = Math.max(1, Math.round(cfg.intervaloSegundos / 60));
  const opcoesTick: OpcoesCicloMonitoramento = {
    dsnSentry: cfg.dsnSentry,
    ambiente: cfg.ambiente,
    monitorSlug: cfg.monitorSlug,
    expressaoCron: `*/${minutosCron} * * * *`,
    limites: cfg.limites,
    ...(cfg.ingestaoPainelToken
      ? {
        ingestaoPainel: {
          urlDestino: cfg.ingestaoPainelUrl,
          token: cfg.ingestaoPainelToken,
        },
      }
      : {}),
    controladorAlertas: controlador,
    coletarMetricas: () => coletarMetricasHostVm(cfg),
  };

  const executarTickIsolado = criarExecutorSemSobreposicao(() =>
    executarTickSeguro(opcoesTick)
  );
  await executarTickIsolado();
  const idIntervalo = setInterval(() => {
    void executarTickIsolado();
  }, cfg.intervaloSegundos * 1000);

  for (const sinal of ["SIGINT", "SIGTERM"] as const) {
    Deno.addSignalListener(sinal, () => {
      clearInterval(idIntervalo);
      Deno.exit(0);
    });
  }
}
