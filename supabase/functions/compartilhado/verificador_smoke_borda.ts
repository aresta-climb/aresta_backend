// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Biblioteca e executável CLI para smoke test sintético read-only pós-deploy na borda
 * (`arestaclimb.com` e Cloudflare Workers públicos), verificando disponibilidade HTTP,
 * integridade SSG e cabeçalhos obrigatórios de segurança.
 */

export interface DefinicaoAlvoSmokeBorda {
  id: string;
  url: string;
  metodo: "GET" | "HEAD";
  statusEsperado: number;
  cabecalhosObrigatorios?: Readonly<Record<string, string>>;
  trechoCorpoObrigatorio?: string;
}

export interface ResultadoAlvoSmokeBorda {
  id: string;
  url: string;
  ok: boolean;
  statusHttp: number | null;
  latenciaMs: number;
  falhas: string[];
}

export interface RelatorioSmokeBorda {
  sucessoGeral: boolean;
  totalAlvos: number;
  aprovados: number;
  reprovados: number;
  resultados: ResultadoAlvoSmokeBorda[];
}

export interface OpcoesExecucaoSmokeBorda {
  alvos?: readonly DefinicaoAlvoSmokeBorda[];
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  cabecalhosPorAlvo?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  agoraMs?: () => number;
}

export const TIMEOUT_SMOKE_BORDA_PADRAO_MS = 10_000;

export const ALVO_SMOKE_CEMADEN_COM_ACCESS: DefinicaoAlvoSmokeBorda = {
  id: "worker-cemaden-proxy-health",
  url: "https://cemaden-proxy.arestaclimb.com/health",
  metodo: "GET",
  statusEsperado: 200,
  cabecalhosObrigatorios: {
    "x-robots-tag": "noindex",
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
  },
};

export const ALVO_SMOKE_CEMADEN_BLOQUEADO_ZERO_TRUST: DefinicaoAlvoSmokeBorda = {
  id: "worker-cemaden-proxy-health",
  url: "https://cemaden-proxy.arestaclimb.com/health",
  metodo: "GET",
  statusEsperado: 403,
};

export const ALVOS_SMOKE_BORDA_OFICIAIS: readonly DefinicaoAlvoSmokeBorda[] = [
  {
    id: "portal-arestaclimb-home",
    url: "https://arestaclimb.com/",
    metodo: "GET",
    statusEsperado: 200,
    cabecalhosObrigatorios: {
      "content-security-policy": "default-src 'self'",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
    },
    trechoCorpoObrigatorio: "Aresta Climb",
  },
  {
    id: "portal-arestaclimb-termos-ssg",
    url: "https://arestaclimb.com/termos-de-uso",
    metodo: "GET",
    statusEsperado: 200,
    cabecalhosObrigatorios: {
      "content-security-policy": "default-src 'self'",
      "x-content-type-options": "nosniff",
    },
    trechoCorpoObrigatorio: 'data-prerenderizado="true"',
  },
  {
    id: "worker-catalogo-health",
    url: "https://catalogo.arestaclimb.com/health",
    metodo: "GET",
    statusEsperado: 200,
    cabecalhosObrigatorios: {
      "x-robots-tag": "noindex",
    },
  },
  {
    id: "worker-app-links-health",
    url: "https://aresta.cc/health",
    metodo: "GET",
    statusEsperado: 200,
  },
  {
    id: "worker-app-links-assetlinks",
    url: "https://aresta.cc/.well-known/assetlinks.json",
    metodo: "GET",
    statusEsperado: 200,
    cabecalhosObrigatorios: {
      "content-type": "application/json",
    },
    trechoCorpoObrigatorio: "delegate_permission/common.handle_all_urls",
  },
  {
    id: "worker-feedback-health",
    url: "https://feedback.arestaclimb.com/health",
    metodo: "GET",
    statusEsperado: 200,
    cabecalhosObrigatorios: {
      "x-frame-options": "DENY",
      "x-content-type-options": "nosniff",
    },
  },
  {
    id: "worker-fixalog-health",
    url: "https://fixalog.app/health",
    metodo: "GET",
    statusEsperado: 200,
  },
  {
    id: "worker-alertas-health",
    url: "https://alertas.arestaclimb.com/health",
    metodo: "GET",
    statusEsperado: 200,
  },
  {
    id: "worker-previa-health",
    url: "https://previa.arestaclimb.com/health",
    metodo: "GET",
    statusEsperado: 200,
    cabecalhosObrigatorios: {
      "x-robots-tag": "noindex",
    },
  },
  ALVO_SMOKE_CEMADEN_COM_ACCESS,
];

/**
 * Avalia uma resposta HTTP já recebida contra o contrato esperado de status,
 * cabeçalhos de segurança e trecho obrigatório do corpo.
 */
export function avaliarRespostaAlvoSmoke(
  alvo: DefinicaoAlvoSmokeBorda,
  resposta: Response,
  corpoTexto: string,
  latenciaMs: number,
): ResultadoAlvoSmokeBorda {
  const falhas: string[] = [];

  if (resposta.status !== alvo.statusEsperado) {
    falhas.push(
      `Status divergente: esperado HTTP ${alvo.statusEsperado}, recebido HTTP ${resposta.status}`,
    );
  }

  for (
    const [nomeCabecalho, trechoEsperado] of Object.entries(
      alvo.cabecalhosObrigatorios ?? {},
    )
  ) {
    const valorAtual = resposta.headers.get(nomeCabecalho);
    if (!valorAtual) {
      falhas.push(`Cabeçalho obrigatório ausente: ${nomeCabecalho}`);
    } else if (!valorAtual.toLowerCase().includes(trechoEsperado.toLowerCase())) {
      falhas.push(
        `Cabeçalho ${nomeCabecalho} não contém "${trechoEsperado}" (atual: "${valorAtual}")`,
      );
    }
  }

  if (
    alvo.trechoCorpoObrigatorio &&
    !corpoTexto.includes(alvo.trechoCorpoObrigatorio)
  ) {
    falhas.push(
      `Corpo da resposta não contém trecho obrigatório: "${alvo.trechoCorpoObrigatorio}"`,
    );
  }

  return {
    id: alvo.id,
    url: alvo.url,
    ok: falhas.length === 0,
    statusHttp: resposta.status,
    latenciaMs,
    falhas,
  };
}

/**
 * Executa de forma concorrente a bateria somente-leitura de smoke na borda.
 */
export async function executarSmokeBorda(
  opcoes: OpcoesExecucaoSmokeBorda = {},
): Promise<RelatorioSmokeBorda> {
  const alvos = opcoes.alvos ?? ALVOS_SMOKE_BORDA_OFICIAIS;
  const fetchFn = opcoes.fetchFn ?? fetch;
  const timeoutMs = opcoes.timeoutMs ?? TIMEOUT_SMOKE_BORDA_PADRAO_MS;
  const agoraMs = opcoes.agoraMs ?? (() => performance.now());

  const resultados = await Promise.all(
    alvos.map(async (alvo): Promise<ResultadoAlvoSmokeBorda> => {
      const inicio = agoraMs();
      const cabecalhosExtras = opcoes.cabecalhosPorAlvo?.[alvo.id];
      try {
        const resposta = await fetchFn(alvo.url, {
          method: alvo.metodo,
          headers: {
            "User-Agent": "ArestaSmokeBorda/1.0 (+https://arestaclimb.com)",
            ...(cabecalhosExtras ?? {}),
          },
          signal: AbortSignal.timeout(timeoutMs),
        });
        const corpoTexto = alvo.trechoCorpoObrigatorio
          ? await resposta.text()
          : (await resposta.body?.cancel(), "");
        const latenciaMs = Math.max(0, Math.round(agoraMs() - inicio));
        return avaliarRespostaAlvoSmoke(alvo, resposta, corpoTexto, latenciaMs);
      } catch (erro: unknown) {
        const latenciaMs = Math.max(0, Math.round(agoraMs() - inicio));
        const mensagem = erro instanceof Error ? erro.message : String(erro);
        return {
          id: alvo.id,
          url: alvo.url,
          ok: false,
          statusHttp: null,
          latenciaMs,
          falhas: [`Falha de rede/timeout: ${mensagem}`],
        };
      }
    }),
  );

  const aprovados = resultados.filter((r) => r.ok).length;
  const reprovados = resultados.length - aprovados;
  return {
    sucessoGeral: reprovados === 0,
    totalAlvos: resultados.length,
    aprovados,
    reprovados,
    resultados,
  };
}

/**
 * Formata um relatório legível em texto puro para saída no console e logs do GitHub Actions.
 */
export function formatarRelatorioSmokeBorda(
  relatorio: RelatorioSmokeBorda,
): string {
  const linhas = [
    `Smoke Borda Aresta Climb: ${relatorio.aprovados}/${relatorio.totalAlvos} alvos aprovados.`,
  ];
  for (const item of relatorio.resultados) {
    const marcador = item.ok ? "[OK]" : "[FALHA]";
    const statusTexto = item.statusHttp === null
      ? "SEM_RESPOSTA"
      : `HTTP ${item.statusHttp}`;
    linhas.push(`${marcador} ${item.id} (${statusTexto}, ${item.latenciaMs}ms) — ${item.url}`);
    for (const falha of item.falhas) {
      linhas.push(`  - ${falha}`);
    }
  }
  return linhas.join("\n");
}

export interface OpcoesCliSmokeBorda {
  alvos?: readonly DefinicaoAlvoSmokeBorda[];
  lerEnv?: (chave: string) => string | undefined;
  fetchFn?: typeof fetch;
  imprimir?: (mensagem: string) => void;
}

/**
 * Orquestra a execução CLI do smoke sintético read-only retornando o código de saída (`0` ou `1`).
 */
export async function executarCliSmokeBorda(
  opcoes: OpcoesCliSmokeBorda = {},
): Promise<number> {
  const lerEnv = opcoes.lerEnv ?? ((chave: string) => Deno.env.get(chave));
  const imprimir = opcoes.imprimir ?? ((mensagem: string) => console.log(mensagem));
  const cfId = (lerEnv("CEMADEN_PROXY_CF_ACCESS_CLIENT_ID") ?? "").trim();
  const cfSecret = (lerEnv("CEMADEN_PROXY_CF_ACCESS_CLIENT_SECRET") ?? "").trim();
  const cabecalhosPorAlvo: Record<string, Record<string, string>> = {};
  const temCredenciaisAccess = Boolean(cfId && cfSecret);
  if (temCredenciaisAccess) {
    cabecalhosPorAlvo["worker-cemaden-proxy-health"] = {
      "CF-Access-Client-Id": cfId,
      "CF-Access-Client-Secret": cfSecret,
    };
  }
  const alvosEfetivos = opcoes.alvos ??
    ALVOS_SMOKE_BORDA_OFICIAIS.map((alvo) =>
      alvo.id === "worker-cemaden-proxy-health" && !temCredenciaisAccess
        ? ALVO_SMOKE_CEMADEN_BLOQUEADO_ZERO_TRUST
        : alvo
    );
  const relatorio = await executarSmokeBorda({
    alvos: alvosEfetivos,
    fetchFn: opcoes.fetchFn,
    cabecalhosPorAlvo,
  });
  imprimir(formatarRelatorioSmokeBorda(relatorio));
  return relatorio.sucessoGeral ? 0 : 1;
}

if (import.meta.main) {
  Deno.exit(await executarCliSmokeBorda());
}
