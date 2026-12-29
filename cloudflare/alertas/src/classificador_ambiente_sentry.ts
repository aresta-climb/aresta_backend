// SPDX-License-Identifier: MPL-2.0
// Copyright (C) 2026 Aresta Contributors

import {
  InterfaceVerificadorLojasPublicacao,
  PlataformaLojaMobile,
} from "./tipos.ts";

/**
 * Níveis canônicos de maturidade da origem de um erro do Sentry.
 */
export type OrigemAmbiente = "dev" | "teste" | "producao";

/**
 * Níveis canônicos de severidade técnica de uma ocorrência do Sentry.
 */
export type SeveridadeSentry = "erro" | "fatal";

/**
 * Categorias dos três canais operacionais dedicados (Discord + ntfy + WAHA).
 */
export type CategoriaCanalAlerta = "incidentes_prod" | "bugs_pre_prod" | "comunidade_prs";

/**
 * Definição de uma label gerenciada automaticamente nos repositórios do GitHub.
 */
export interface DefinicaoLabelGithub {
  nome: string;
  corHex: string;
  descricao: string;
}

/**
 * Paleta oficial de labels sincronizadas pelo `Aresta Climb Bot` nos repositórios.
 */
export const PALETA_LABELS_GITHUB: readonly DefinicaoLabelGithub[] = [
  {
    nome: "origem:producao",
    corHex: "B60205",
    descricao: "Problema detectado em build ou serviço ativo em Produção",
  },
  {
    nome: "origem:teste",
    corHex: "FB8C00",
    descricao: "Problema detectado em faixa de Teste (Internal/Beta/TestFlight) ou Simulador",
  },
  {
    nome: "origem:dev",
    corHex: "CFD3D7",
    descricao: "Problema detectado em build de desenvolvimento (-dev), debug ou Robô Caótico",
  },
  {
    nome: "severidade:fatal",
    corHex: "5319E7",
    descricao: "Crash ou exceção não tratada de severidade fatal",
  },
  {
    nome: "bug",
    corHex: "D73A4A",
    descricao: "Erro técnico ou comportamento inesperado",
  },
  {
    nome: "emergencia",
    corHex: "B60205",
    descricao: "Incidente operacional crítico de produção ou pipeline",
  },
  {
    nome: "prioridade:p0-critica",
    corHex: "D93F0B",
    descricao: "Prioridade P0 (Crítica): Crash fatal ou indisponibilidade em Produção",
  },
  {
    nome: "prioridade:p1-alta",
    corHex: "E99695",
    descricao: "Prioridade P1 (Alta): Erro em Produção ou Crash fatal em Teste/Beta",
  },
  {
    nome: "prioridade:p2-media",
    corHex: "FBCA04",
    descricao: "Prioridade P2 (Média): Erro em Teste/Beta ou Crash fatal em Dev/Caos",
  },
  {
    nome: "prioridade:p3-baixa",
    corHex: "EDEDED",
    descricao: "Prioridade P3 (Baixa): Erro não-fatal em ambiente de desenvolvimento",
  },
];

const CONJUNTO_LABELS_TAXONOMICAS = new Set<string>(
  PALETA_LABELS_GITHUB.map((l) => l.nome),
);

/**
 * Dados brutos de entrada para classificação de uma ocorrência do Sentry.
 */
export interface EntradaClassificacaoSentry {
  issue?: Record<string, any>;
  evento?: Record<string, any>;
  projetoPadrao?: string;
}

/**
 * Resultado completo da classificação determinística de uma ocorrência do Sentry.
 */
export interface ClassificacaoSentryCompleta {
  idIssueSentry: string;
  urlIssueSentry: string;
  projetoSlug: string;
  repositorio: string;
  tituloBase: string;
  origem: OrigemAmbiente;
  severidade: SeveridadeSentry;
  ehRoboCaotico: boolean;
  ehSimuladorOuAutomacao: boolean;
  release: string;
  build: string;
  versao: string;
  ambienteBruto: string;
  commitSha?: string;
  commitData?: string;
  ordemCritica: 1 | 2 | 3 | 4 | 5 | 6;
  tituloIssue: string;
  labels: string[];
  canalDestino: "incidentes_prod" | "bugs_pre_prod";
  prioridadeNtfy: 2 | 3 | 4 | 5;
  corpoIssueMarkdown: string;
  resumoAlertaTexto: string;
}

/**
 * Resultado da avaliação monotônica (*High-Water Mark*) sobre uma Issue existente no GitHub.
 */
export interface ResultadoAvaliacaoHighWaterMark {
  houvePromocao: boolean;
  ordemAnterior: number;
  ordemEfetiva: number;
  tituloFinal: string;
  labelsFinais: string[];
  canalAlertaEfetivo: "incidentes_prod" | "bugs_pre_prod";
  prioridadeNtfyEfetiva: 2 | 3 | 4 | 5;
  comentarioMarkdown: string;
}

/**
 * Mapeamento canônico de IDs numéricos de projeto do Sentry (`aresta-climb`) para seus slugs oficiais.
 */
const SLUGS_PROJETO_SENTRY_POR_ID: Record<string, string> = {
  "4512313345966080": "aresta-app",
  "4511980560515072": "aresta-editor",
  "4512313384239104": "aresta-backend",
  "4512313437913088": "arestaclimb-com",
  "4512399433269248": "fixalog",
  "4512685630291968": "aresta_pipelines",
};

function normalizarIdentificadorProjetoSentry(valor: unknown): string {
  const texto = String(valor ?? "").trim();
  if (!texto) {
    return "";
  }
  return SLUGS_PROJETO_SENTRY_POR_ID[texto] ?? texto;
}

function extrairSlugProjetoDeUrlEvento(url: unknown): string {
  const texto = String(url ?? "").trim();
  const match = texto.match(/\/projects\/[^/]+\/([^/]+)\//);
  return match ? match[1].trim() : "";
}

/**
 * Resolve o repositório da organização `aresta-climb` correspondente a um serviço/projeto do Sentry.
 * Opera em modo Fail-Fast: lança erro explícito quando o identificador não corresponde a nenhum repositório conhecido.
 */
export function resolverRepositorioPorServicoSentry(servicoTag: string): string {
  const tagNormalizada = normalizarIdentificadorProjetoSentry(servicoTag).toLowerCase();
  if (
    tagNormalizada.includes("painel-api") ||
    tagNormalizada.includes("painel_api") ||
    tagNormalizada.includes("backend") ||
    tagNormalizada.includes("worker") ||
    tagNormalizada.includes("alertas") ||
    tagNormalizada.includes("supabase") ||
    tagNormalizada.includes("cloudflare")
  ) {
    return "aresta-climb/aresta_backend";
  }
  if (
    tagNormalizada.includes("aresta-painel") ||
    tagNormalizada.includes("aresta_painel")
  ) {
    return "aresta-climb/aresta_painel";
  }
  if (
    tagNormalizada.includes("arestaclimb-com") ||
    tagNormalizada.includes("arestaclimb.com") ||
    tagNormalizada.includes("aresta-web") ||
    tagNormalizada.includes("editor-web") ||
    tagNormalizada.includes("site")
  ) {
    return "aresta-climb/arestaclimb.com";
  }
  if (tagNormalizada.includes("db") || tagNormalizada.includes("editor")) {
    return "aresta-climb/aresta_db";
  }
  if (
    tagNormalizada.includes("aresta-pipelines") ||
    tagNormalizada.includes("aresta_pipelines") ||
    tagNormalizada.includes("pipelines")
  ) {
    return "aresta-climb/aresta_pipelines";
  }
  if (tagNormalizada.includes("fixalog") || tagNormalizada.includes("fixlog")) {
    return "aresta-climb/fixalog";
  }
  if (
    tagNormalizada.includes("aresta-app") ||
    tagNormalizada.includes("aresta_app") ||
    tagNormalizada.includes("croquis")
  ) {
    return "aresta-climb/aresta_app";
  }
  throw new Error(
    `Projeto ou serviço Sentry desconhecido para roteamento de repositório: "${servicoTag}".`,
  );
}

function extrairMapaTags(evento?: Record<string, any>): Map<string, string> {
  const mapa = new Map<string, string>();
  const tagsBrutas = evento?.tags;
  if (!Array.isArray(tagsBrutas)) {
    return mapa;
  }
  for (const item of tagsBrutas) {
    if (Array.isArray(item) && item.length >= 2) {
      mapa.set(String(item[0]).toLowerCase(), String(item[1]));
    } else if (item && typeof item === "object" && "key" in item && "value" in item) {
      mapa.set(String(item.key).toLowerCase(), String(item.value));
    }
  }
  return mapa;
}

function extrairIdIssueDeUrl(url: string): string {
  const match = url.match(/\/issues\/([0-9]+)\/?/);
  return match ? match[1] : "";
}

function calcularOrdemCritica(
  origem: OrigemAmbiente,
  severidade: SeveridadeSentry,
): 1 | 2 | 3 | 4 | 5 | 6 {
  if (origem === "dev") {
    return severidade === "fatal" ? 2 : 1;
  }
  if (origem === "teste") {
    return severidade === "fatal" ? 4 : 3;
  }
  return severidade === "fatal" ? 6 : 5;
}

function montarApresentacaoVisual(
  origem: OrigemAmbiente,
  severidade: SeveridadeSentry,
  ehRoboCaotico: boolean,
  tituloBase: string,
): {
  prefixo: string;
  tituloIssue: string;
  labels: string[];
  canalDestino: "incidentes_prod" | "bugs_pre_prod";
  prioridadeNtfy: 2 | 3 | 4 | 5;
} {
  if (origem === "producao") {
    if (severidade === "fatal") {
      return {
        prefixo: "🚨 [PROD • FATAL]",
        tituloIssue: `🚨 [PROD • FATAL] ${tituloBase}`,
        labels: ["origem:producao", "severidade:fatal", "prioridade:p0-critica"],
        canalDestino: "incidentes_prod",
        prioridadeNtfy: 5,
      };
    }
    return {
      prefixo: "🔴 [PROD • ERRO]",
      tituloIssue: `🔴 [PROD • ERRO] ${tituloBase}`,
      labels: ["origem:producao", "bug", "prioridade:p1-alta"],
      canalDestino: "incidentes_prod",
      prioridadeNtfy: 4,
    };
  }

  if (origem === "teste") {
    if (severidade === "fatal") {
      return {
        prefixo: "🟠 [TESTE • FATAL]",
        tituloIssue: `🟠 [TESTE • FATAL] ${tituloBase}`,
        labels: ["origem:teste", "severidade:fatal", "prioridade:p1-alta"],
        canalDestino: "bugs_pre_prod",
        prioridadeNtfy: 3,
      };
    }
    return {
      prefixo: "🟡 [TESTE • ERRO]",
      tituloIssue: `🟡 [TESTE • ERRO] ${tituloBase}`,
      labels: ["origem:teste", "bug", "prioridade:p2-media"],
      canalDestino: "bugs_pre_prod",
      prioridadeNtfy: 3,
    };
  }

  const rotuloDev = ehRoboCaotico ? "🤖 [CAOS" : "⚪ [DEV";
  if (severidade === "fatal") {
    const prefixo = `${rotuloDev} • FATAL]`;
    return {
      prefixo,
      tituloIssue: `${prefixo} ${tituloBase}`,
      labels: ["origem:dev", "severidade:fatal", "prioridade:p2-media"],
      canalDestino: "bugs_pre_prod",
      prioridadeNtfy: 2,
    };
  }
  const prefixo = `${rotuloDev} • ERRO]`;
  return {
    prefixo,
    tituloIssue: `${prefixo} ${tituloBase}`,
    labels: ["origem:dev", "bug", "prioridade:p3-baixa"],
    canalDestino: "bugs_pre_prod",
    prioridadeNtfy: 2,
  };
}

function resolverPlataformaMobile(
  evento: Record<string, any> | undefined,
  tags: Map<string, string>,
): PlataformaLojaMobile | null {
  const candidato = (
    String(evento?.contexts?.os?.name ?? "") ||
    tags.get("os.name") ||
    tags.get("os") ||
    ""
  ).toLowerCase();
  if (candidato.startsWith("android")) {
    return "android";
  }
  if (candidato.startsWith("ios") || candidato.startsWith("iphone")) {
    return "ios";
  }
  return null;
}

function extrairReleaseComoTexto(valorBruto: unknown): string {
  if (typeof valorBruto === "string") {
    return valorBruto.trim();
  }
  if (valorBruto && typeof valorBruto === "object") {
    const obj = valorBruto as { version?: unknown; shortVersion?: unknown };
    const versao = typeof obj.version === "string"
      ? obj.version.trim()
      : typeof obj.shortVersion === "string"
        ? obj.shortVersion.trim()
        : "";
    return versao;
  }
  return "";
}

function extrairMetadadosCommit(
  evento: Record<string, any> | undefined,
  tags: Map<string, string>,
  repositorio: string,
): {
  commitSha: string;
  commitData: string;
  linhaIssueCommit: string;
  rotuloAlertaCommit: string;
} {
  const commitSha = (
    tags.get("git_sha") ||
    tags.get("commit") ||
    tags.get("git_commit") ||
    String(evento?.contexts?.app?.git_sha ?? "")
  ).trim();
  const commitData = (
    tags.get("git_commit_data") ||
    String(evento?.contexts?.app?.git_commit_data ?? "")
  ).trim();

  if (!commitSha) {
    return {
      commitSha: "",
      commitData,
      linhaIssueCommit: "",
      rotuloAlertaCommit: "",
    };
  }

  const commitSujo = /-dirty$/i.test(commitSha);
  const shaLimpo = commitSha.replace(/-dirty$/i, "").trim();
  const ehHexValido = /^[0-9a-f]{7,40}$/i.test(shaLimpo);
  const sufixoData = commitData ? ` *(${commitData})*` : "";

  if (ehHexValido) {
    const shaCurto = shaLimpo.slice(0, 8);
    const sufixoSujo = commitSujo ? " *(working tree sujo / `-dirty`)*" : "";
    return {
      commitSha,
      commitData,
      linhaIssueCommit:
        `- **Commit:** [\`${shaCurto}\`](https://github.com/${repositorio}/commit/${shaLimpo})${sufixoSujo}${sufixoData}`,
      rotuloAlertaCommit: commitSujo ? `${shaCurto}-dirty` : shaCurto,
    };
  }

  return {
    commitSha,
    commitData,
    linhaIssueCommit: `- **Commit:** \`${commitSha}\`${sufixoData}`,
    rotuloAlertaCommit: commitSha,
  };
}

function extrairPacoteVersaoBuild(
  release: string,
  distDireto: string,
  appCtx: Record<string, any> | undefined,
  repositorio: string,
): { pacoteApp: string; versao: string; build: string } {
  let pacoteDoRelease = "";
  let semverDoRelease = release;
  const idxArroba = release.indexOf("@");
  if (idxArroba > 0) {
    pacoteDoRelease = release.slice(0, idxArroba);
    semverDoRelease = release.slice(idxArroba + 1);
  }

  let versao = String(appCtx?.app_version ?? "").trim();
  let build = distDireto || String(appCtx?.app_build ?? "").trim();

  if (semverDoRelease) {
    const [parteVersao, parteBuild] = semverDoRelease.split("+");
    if (!versao && parteVersao) {
      versao = parteVersao.trim();
    }
    if (!build && parteBuild) {
      build = parteBuild.trim();
    }
  }

  const pacotePadraoRepo = repositorio === "aresta-climb/fixalog"
    ? "com.arestaclimb.fixalog"
    : "app.escalada.croquis";
  const pacoteApp =
    String(appCtx?.app_identifier ?? "").trim() ||
    (pacoteDoRelease.includes(".") ? pacoteDoRelease : "") ||
    pacotePadraoRepo;

  return { pacoteApp, versao, build };
}

/**
 * Classifica deterministicamente uma ocorrência do Sentry quanto a origem (`dev`, `teste`, `producao`),
 * severidade (`erro`, `fatal`), identidade visual da GitHub Issue e roteamento de alerta.
 */
export async function classificarOcorrenciaSentry(
  entrada: EntradaClassificacaoSentry,
  verificadorLojas?: InterfaceVerificadorLojasPublicacao,
): Promise<ClassificacaoSentryCompleta> {
  const issue = entrada.issue;
  const evento = entrada.evento;
  const tags = extrairMapaTags(evento);

  const urlBruta = String(
    issue?.web_url || evento?.web_url || "",
  ).trim();
  const idIssueSentry = String(
    issue?.id || evento?.issue_id || extrairIdIssueDeUrl(urlBruta) || "",
  ).trim();
  const urlIssueSentry = idIssueSentry
    ? `https://aresta-climb.sentry.io/issues/${idIssueSentry}/`
    : (urlBruta || "https://aresta-climb.sentry.io/issues/");

  const projetoSlug =
    normalizarIdentificadorProjetoSentry(issue?.project?.slug) ||
    normalizarIdentificadorProjetoSentry(issue?.project?.name) ||
    normalizarIdentificadorProjetoSentry(extrairSlugProjetoDeUrlEvento(evento?.url)) ||
    normalizarIdentificadorProjetoSentry(tags.get("service")) ||
    normalizarIdentificadorProjetoSentry(tags.get("servico")) ||
    normalizarIdentificadorProjetoSentry(issue?.project?.id) ||
    normalizarIdentificadorProjetoSentry(evento?.project) ||
    normalizarIdentificadorProjetoSentry(entrada.projetoPadrao);
  if (!projetoSlug) {
    throw new Error(
      "Projeto Sentry ausente no payload: impossível determinar o repositório de destino.",
    );
  }
  const repositorio = resolverRepositorioPorServicoSentry(projetoSlug);

  const tituloBase = String(
    issue?.title || evento?.title || "Erro capturado no Sentry",
  ).trim();

  const nivelEvento = String(evento?.level || issue?.level || "error").toLowerCase();
  const fatalContexto = evento?.contexts?.contexto_erro?.fatal === true;
  const severidade: SeveridadeSentry = (nivelEvento === "fatal" || fatalContexto)
    ? "fatal"
    : "erro";

  const release = extrairReleaseComoTexto(evento?.release) ||
    extrairReleaseComoTexto(tags.get("release"));
  const distDireto = String(evento?.dist || tags.get("dist") || "").trim();
  const ambienteBruto = String(
    evento?.environment || tags.get("environment") || "",
  ).trim();
  const ambienteLower = ambienteBruto.toLowerCase();

  const ehRoboCaotico =
    ambienteLower === "robo_caotico" ||
    (tags.get("origem_crash") ?? "").toLowerCase() === "robo_caotico";

  const compileMode = String(
    evento?.contexts?.dart_context?.compile_mode ?? "",
  ).toLowerCase();

  const ehDev =
    ehRoboCaotico ||
    /-dev(?:[+.]|$)/i.test(release) ||
    ambienteLower === "debug" ||
    ambienteLower === "development" ||
    ambienteLower === "dev" ||
    ambienteLower === "smoke_ci" ||
    ambienteLower === "local" ||
    compileMode === "debug";

  const deviceCtx = evento?.contexts?.device;
  const osCtx = evento?.contexts?.os;
  const assinaturaHardware = [
    deviceCtx?.model,
    deviceCtx?.family,
    deviceCtx?.chipset,
    osCtx?.build,
    tags.get("device"),
    tags.get("os.build"),
  ]
    .filter(Boolean)
    .join(" ");

  const ehSimuladorOuAutomacao =
    deviceCtx?.simulator === true ||
    (tags.get("robo_loja") ?? "").toLowerCase() === "true" ||
    ambienteLower === "pre_launch_report" ||
    ambienteLower === "firebase_test_lab" ||
    /sdk_gphone|emulator|simulator|ranchu|goldfish/i.test(assinaturaHardware);

  const canalTag = (tags.get("canal") ?? "").toLowerCase();
  const { pacoteApp, versao, build } = extrairPacoteVersaoBuild(
    release,
    distDireto,
    evento?.contexts?.app,
    repositorio,
  );

  let origem: OrigemAmbiente = "producao";
  if (ehDev) {
    origem = "dev";
  } else if (
    ehSimuladorOuAutomacao ||
    canalTag === "beta" ||
    ambienteLower === "beta" ||
    ambienteLower === "teste" ||
    ambienteLower === "test" ||
    ambienteLower === "staging" ||
    ambienteLower === "preview"
  ) {
    origem = "teste";
  } else if (
    verificadorLojas &&
    (repositorio === "aresta-climb/aresta_app" || repositorio === "aresta-climb/fixalog")
  ) {
    const plataforma = resolverPlataformaMobile(evento, tags);
    if (plataforma && (build || versao)) {
      const resLoja = await verificadorLojas.verificarBuildEmProducao({
        plataforma,
        identificadorApp: pacoteApp,
        build,
        versao,
      });
      if (resLoja.sucesso && resLoja.verificadoNaLoja) {
        origem = resLoja.emProducao ? "producao" : "teste";
      }
    }
  }

  const ordemCritica = calcularOrdemCritica(origem, severidade);
  const visual = montarApresentacaoVisual(origem, severidade, ehRoboCaotico, tituloBase);
  const { commitSha, commitData, linhaIssueCommit, rotuloAlertaCommit } = extrairMetadadosCommit(
    evento,
    tags,
    repositorio,
  );

  const linhasMetadados = [
    `- **Projeto Sentry:** \`${projetoSlug}\``,
    `- **Origem Classificada:** \`${origem.toUpperCase()}\`${ehRoboCaotico ? " *(Robô Caótico)*" : ""}${ehSimuladorOuAutomacao ? " *(📱 Simulador / Automação de Loja)*" : ""}`,
    `- **Severidade:** \`${severidade.toUpperCase()}\``,
  ];
  if (release) {
    linhasMetadados.push(`- **Release:** \`${release}\``);
  }
  if (linhaIssueCommit) {
    linhasMetadados.push(linhaIssueCommit);
  }
  if (ambienteBruto) {
    linhasMetadados.push(`- **Ambiente Sentry:** \`${ambienteBruto}\``);
  }
  linhasMetadados.push(`- **Erro:** ${tituloBase}`);
  linhasMetadados.push(`- **Investigação Sentry:** ${urlIssueSentry}`);

  const corpoIssueMarkdown = [
    `### ${visual.prefixo} Detectado pelo Sentry`,
    "",
    ...linhasMetadados,
  ].join("\n");

  const linhasReleaseCommitAlerta = release
    ? [
      `• *Release:* \`${release}\`${rotuloAlertaCommit ? ` (\`${rotuloAlertaCommit}\`)` : ""}${ehSimuladorOuAutomacao ? " *(Simulador/Robô)*" : ""}`,
    ]
    : (rotuloAlertaCommit ? [`• *Commit:* \`${rotuloAlertaCommit}\``] : []);

  const resumoAlertaTexto = [
    `*${visual.tituloIssue}*`,
    `• *Projeto:* \`${projetoSlug}\` (\`${repositorio}\`)`,
    ...linhasReleaseCommitAlerta,
    `• *Investigação Sentry:* ${urlIssueSentry}`,
  ].join("\n");

  return {
    idIssueSentry,
    urlIssueSentry,
    projetoSlug,
    repositorio,
    tituloBase,
    origem,
    severidade,
    ehRoboCaotico,
    ehSimuladorOuAutomacao,
    release,
    build,
    versao,
    ambienteBruto,
    commitSha,
    commitData,
    ordemCritica,
    tituloIssue: visual.tituloIssue,
    labels: visual.labels,
    canalDestino: visual.canalDestino,
    prioridadeNtfy: visual.prioridadeNtfy,
    corpoIssueMarkdown,
    resumoAlertaTexto,
  };
}

function inferirOrdemDeIssueExistente(
  tituloAtual: string,
  labelsAtuais: string[],
): {
  ordem: number;
  canal: "incidentes_prod" | "bugs_pre_prod";
  prioridadeNtfy: 2 | 3 | 4 | 5;
} {
  const conjunto = new Set(labelsAtuais.map((l) => l.toLowerCase().trim()));
  const ehFatal =
    conjunto.has("severidade:fatal") ||
    conjunto.has("emergencia") ||
    conjunto.has("emergência") ||
    tituloAtual.includes("• FATAL]") ||
    tituloAtual.includes("[EMERGÊNCIA]");

  if (
    conjunto.has("origem:producao") ||
    conjunto.has("emergencia") ||
    conjunto.has("emergência") ||
    tituloAtual.includes("[PROD")
  ) {
    return {
      ordem: ehFatal ? 6 : 5,
      canal: "incidentes_prod",
      prioridadeNtfy: ehFatal ? 5 : 4,
    };
  }

  if (conjunto.has("origem:teste") || tituloAtual.includes("[TESTE")) {
    return {
      ordem: ehFatal ? 4 : 3,
      canal: "bugs_pre_prod",
      prioridadeNtfy: 3,
    };
  }

  if (
    conjunto.has("origem:dev") ||
    tituloAtual.includes("[DEV") ||
    tituloAtual.includes("[CAOS")
  ) {
    return {
      ordem: ehFatal ? 2 : 1,
      canal: "bugs_pre_prod",
      prioridadeNtfy: 2,
    };
  }

  // Issue legada genérica sem classificação de origem (ex.: "🐛 [Sentry] ...")
  return {
    ordem: 0,
    canal: "bugs_pre_prod",
    prioridadeNtfy: 3,
  };
}

/**
 * Avalia uma nova ocorrência do Sentry perante uma Issue já existente no GitHub,
 * promovendo título e labels apenas quando a nova ocorrência supera o patamar atual (*High-Water Mark*).
 */
export function avaliarPromocaoMonotonicaIssue(
  issueExistente: { tituloAtual: string; labelsAtuais: string[] },
  novaClassificacao: ClassificacaoSentryCompleta,
): ResultadoAvaliacaoHighWaterMark {
  const atual = inferirOrdemDeIssueExistente(
    issueExistente.tituloAtual,
    issueExistente.labelsAtuais,
  );

  if (novaClassificacao.ordemCritica > atual.ordem) {
    const labelsHumanasPreservadas = issueExistente.labelsAtuais.filter(
      (nome) => !CONJUNTO_LABELS_TAXONOMICAS.has(nome.toLowerCase().trim()),
    );
    const labelsFinais = [...labelsHumanasPreservadas, ...novaClassificacao.labels];

    const comentarioMarkdown = [
      `### ⬆️ Escalonamento Automático de Criticidade (\`${novaClassificacao.origem.toUpperCase()} • ${novaClassificacao.severidade.toUpperCase()}\`)`,
      "",
      `Esta Issue atingiu um patamar operacional mais crítico e teve seu título e prioridade promovidos automaticamente.`,
      "",
      novaClassificacao.corpoIssueMarkdown,
    ].join("\n");

    return {
      houvePromocao: true,
      ordemAnterior: atual.ordem,
      ordemEfetiva: novaClassificacao.ordemCritica,
      tituloFinal: novaClassificacao.tituloIssue,
      labelsFinais,
      canalAlertaEfetivo: novaClassificacao.canalDestino,
      prioridadeNtfyEfetiva: novaClassificacao.prioridadeNtfy,
      comentarioMarkdown,
    };
  }

  const comentarioMarkdown = [
    "### 🔄 Nova Ocorrência Detectada",
    "",
    novaClassificacao.corpoIssueMarkdown,
  ].join("\n");

  return {
    houvePromocao: false,
    ordemAnterior: atual.ordem,
    ordemEfetiva: atual.ordem,
    tituloFinal: issueExistente.tituloAtual,
    labelsFinais: [...issueExistente.labelsAtuais],
    canalAlertaEfetivo: atual.canal,
    prioridadeNtfyEfetiva: atual.prioridadeNtfy,
    comentarioMarkdown,
  };
}
