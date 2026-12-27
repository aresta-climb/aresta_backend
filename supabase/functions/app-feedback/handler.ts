// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Edge Function: App Feedback Segura (v2 - GitHub Issues & Supabase Diagnósticos)
 *
 * Propósito:
 * Recebe metadados e imagens (screenshots) enviados pelo App Flutter e os
 * converte em GitHub Issues públicas no repositório comunitário (`aresta-climb/aresta_db`),
 * salvando dados técnicos sensíveis (modelo de aparelho, identificador de instalação, etc.)
 * de forma segregada na tabela restrita `feedback_diagnosticos` no Supabase Postgres protegida por RLS.
 *
 * Medidas de Segurança:
 * 1. Atestação de Integridade de Hardware (Firebase App Check):
 *    Exige o cabeçalho `X-Firebase-AppCheck` e valida o JWT contra o JWKS público do Google.
 * 2. Rate Limiting por IP:
 *    Limita a 5 requisições por minuto por IP de origem, respondendo com HTTP 429 e Retry-After.
 * 3. Idempotência Server-Side:
 *    Usa o `feedback_id` (UUIDv4) gravado em `processed_feedbacks` para evitar duplicatas por timeouts de rede.
 * 4. Resiliência da API do GitHub:
 *    Trata respostas HTTP 429 do GitHub aguardando o tempo indicado no Retry-After antes de falhar.
 * 5. Segregação de Privacidade:
 *    Dados confidenciais nunca são impressos no corpo da issue pública; apenas um link restrito para
 *    o Supabase Dashboard é gerado para uso exclusivo da equipe técnica autorizada.
 * 6. Manutenção Automática (TTL):
 *    Remove registros de controle com mais de 30 dias.
 */
import { createClient } from "@supabase/supabase-js";
import { createRemoteJWKSet, jwtVerify } from "jose";
import {
  ErroFeedback,
  MetadadosFeedbackApp,
  RespostaFeedback,
} from "../../../aresta_api/openapi/generated/ts/feedback.ts";
import { extrairChaveSecretaSupabase } from "../compartilhado/cliente_supabase_controle.ts";
import { obterTokenArestaClimbBot } from "../compartilhado/cliente_github_bot.ts";
import {
  InterfaceRelatorSentry,
  obterDsnSentryPadrao,
  relatarErroSentry,
} from "../compartilhado/relator_sentry.ts";

export interface OpcoesAppFeedback {
  relatorSentry?: InterfaceRelatorSentry;
  fetchFn?: typeof fetch;
  jwksSet?: Parameters<typeof jwtVerify>[1];
  obterTokenGithub?: () => Promise<string>;
  rateLimiter?: ControladorRateLimit;
  env?: Record<string, string | undefined>;
  supabaseKey?: string;
}

function lerVariavelAmbiente(
  chave: string,
  opcoes?: OpcoesAppFeedback,
): string | undefined {
  if (opcoes?.env && Object.prototype.hasOwnProperty.call(opcoes.env, chave)) {
    return opcoes.env[chave];
  }
  return Deno.env.get(chave);
}

const REGEX_UUID_FEEDBACK =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIMITE_BYTES_SCREENSHOT = 10 * 1024 * 1024;
const LIMITE_BYTES_BINARYPB = 25 * 1024 * 1024;
const TIMEOUT_GITHUB_FEEDBACK_MS = 15_000;

function ehAssinaturaImagemValida(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  // PNG: 89 50 4E 47
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return true;
  }
  // WebP / RIFF: 52 49 46 46
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46
  ) {
    return true;
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return true;
  }
  return false;
}

export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-firebase-appcheck',
};

// Repositórios de destino conforme o aplicativo e a categoria do feedback (croqui -> aresta_db, app -> aresta_app, fixalog -> fixalog)
const REPOSITORIO_GITHUB_CROQUI = 'aresta-climb/aresta_db';
const REPOSITORIO_GITHUB_APP = 'aresta-climb/aresta_app';
const REPOSITORIO_GITHUB_FIXALOG = 'aresta-climb/fixalog';

export interface ProjetoFirebasePermitido {
  projectNumber: string;
  projectId: string;
}

export const PROJETOS_FIREBASE_OFICIAIS: ProjetoFirebasePermitido[] = [
  { projectNumber: '737982062809', projectId: 'app-escalada-croquis' },
  { projectNumber: '1025411452942', projectId: 'fixalog' },
];

// Cache do conjunto de chaves públicas JWKS do Firebase App Check
const FIREBASE_JWKS_URL = new URL('https://firebaseappcheck.googleapis.com/v1/jwks');
const remoteJWKSetPadrao = createRemoteJWKSet(FIREBASE_JWKS_URL);

/**
 * Controlador de limite de taxa por IP com janela deslizante em memória.
 */
export class ControladorRateLimit {
  private readonly timestampsPorIp = new Map<string, number[]>();

  verificar(
    clientIp: string,
    limitPerMinute = 5,
    windowMs = 60000,
    now = Date.now(),
  ): { allowed: boolean; retryAfterSeconds: number } {
    const timestamps = this.timestampsPorIp.get(clientIp) || [];
    const validTimestamps = timestamps.filter((t) => now - t < windowMs);

    if (validTimestamps.length >= limitPerMinute) {
      const oldest = validTimestamps[0];
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldest + windowMs - now) / 1000),
      );
      this.timestampsPorIp.set(clientIp, validTimestamps);
      return { allowed: false, retryAfterSeconds };
    }

    validTimestamps.push(now);
    this.timestampsPorIp.set(clientIp, validTimestamps);
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

const rateLimiterPadrao = new ControladorRateLimit();

/**
 * Valida se o IP atual está dentro do limite de requisições por minuto.
 */
export function checkRateLimit(
  clientIp: string,
  limitPerMinute = 5,
  windowMs = 60000,
  now = Date.now(),
  controlador: ControladorRateLimit = rateLimiterPadrao,
): { allowed: boolean; retryAfterSeconds: number } {
  return controlador.verificar(clientIp, limitPerMinute, windowMs, now);
}

/**
 * Valida o token JWT do Firebase App Check contra os projetos oficiais da Aresta Climb
 * (`app-escalada-croquis` e `fixalog`).
 */
export async function verifyAppCheckToken(
  token: string,
  projectNumber?: string,
  projectId?: string,
  jwksSet: Parameters<typeof jwtVerify>[1] = remoteJWKSetPadrao,
): Promise<{ valid: boolean; error?: string }> {
  const projetosCandidatos: ProjetoFirebasePermitido[] = [];
  if (projectNumber && projectId) {
    projetosCandidatos.push({ projectNumber, projectId });
  }
  for (const oficial of PROJETOS_FIREBASE_OFICIAIS) {
    if (
      !projetosCandidatos.some(
        (p) =>
          p.projectNumber === oficial.projectNumber &&
          p.projectId === oficial.projectId,
      )
    ) {
      projetosCandidatos.push(oficial);
    }
  }

  let ultimoErro = 'Token do App Check inválido';
  for (const projeto of projetosCandidatos) {
    try {
      await jwtVerify(token, jwksSet, {
        issuer: `https://firebaseappcheck.googleapis.com/${projeto.projectNumber}`,
        audience: [
          `projects/${projeto.projectNumber}`,
          `projects/${projeto.projectId}`,
        ],
      });
      return { valid: true };
    } catch (err: any) {
      ultimoErro = err.message || ultimoErro;
    }
  }
  return { valid: false, error: ultimoErro };
}

/**
 * Extrai a referência do projeto Supabase a partir da URL padrão do gateway
 * (ex: https://<project-ref>.supabase.co) ou de variáveis de ambiente.
 */
export function extrairProjectRef(supabaseUrl: string): string {
  try {
    const url = new URL(supabaseUrl);
    const partes = url.hostname.split('.');
    if (partes.length >= 2 && partes[0] && partes[0] !== 'localhost') {
      return partes[0];
    }
  } catch (_erroUrl) {
    // URL ausente ou malformada recai no identificador padrão 'default'
  }

  return 'default';
}

/**
 * Sanitiza e valida o nome de uma label para conformidade estrita com a API do GitHub.
 * Regras do GitHub:
 * 1. Comprimento máximo: 50 caracteres (nomes maiores disparam HTTP 422 Validation Failed).
 * 2. Caracteres proibidos: vírgulas (usadas como delimitador no CLI e endpoints legados).
 * 3. Strings vazias ou quebras de linha são removidas.
 */
export function sanitizarLabel(label: string): string | null {
  if (!label) return null;
  const limpa = label.replace(/[,\r\n]/g, '').trim();
  if (!limpa) return null;
  return limpa.length > 50 ? limpa.substring(0, 50) : limpa;
}

/**
 * Converte a lista de breadcrumbs (eventos de telemetria) em texto legível de múltiplas linhas
 * com um evento por linha, otimizado para exibição no painel e no editor do Supabase.
 */
export function formatarBreadcrumbs(breadcrumbs: any): string | null {
  if (!breadcrumbs) return null;
  if (typeof breadcrumbs === 'string') return breadcrumbs.trim();
  if (!Array.isArray(breadcrumbs) || breadcrumbs.length === 0) return null;

  return breadcrumbs
    .map((b: any, index: number) => {
      if (typeof b === 'string') return b;

      let horario = '';
      if (b.timestamp) {
        try {
          const rawTs = String(b.timestamp);
          if (rawTs.includes('T')) {
            const timePart = rawTs.split('T')[1].split('.')[0].split('-')[0].split('+')[0].split('Z')[0];
            horario = timePart;
          } else {
            horario = rawTs;
          }
        } catch {
          horario = String(b.timestamp);
        }
      }

      const prefixoHora = horario ? `[${horario}] ` : `[#${index + 1}] `;
      const evento = b.evento || b.name || 'evento';
      const params = b.parametros || b.parameters;

      if (params && typeof params === 'object' && Object.keys(params).length > 0) {
        const paramsStr = Object.entries(params)
          .map(([k, v]) => `${k}: ${v}`)
          .join(', ');
        return `${prefixoHora}${evento} (${paramsStr})`;
      }

      return `${prefixoHora}${evento}`;
    })
    .join('\n');
}

/**
 * Função principal para processar a requisição de feedback.
 */
export const handleRequest = async (
  req: Request,
  opcoes?: OpcoesAppFeedback,
): Promise<Response> => {
  // Trata requisições OPTIONS (CORS preflight)
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const executarFetch = opcoes?.fetchFn ?? fetch;
    const rateLimiter = opcoes?.rateLimiter ?? rateLimiterPadrao;
    const sentryDsn = lerVariavelAmbiente('SENTRY_DSN', opcoes);

    // 1. Extração do IP do cliente e verificação de Rate Limit
    const clientIp =
      req.headers.get('cf-connecting-ip') ??
      req.headers.get('x-forwarded-for')?.split(',')[0].trim() ??
      req.headers.get('x-real-ip') ??
      'unknown-ip';

    const maxRate = parseInt(lerVariavelAmbiente('RATE_LIMIT_PER_MINUTE', opcoes) ?? '5', 10);
    const rateCheck = rateLimiter.verificar(clientIp, maxRate);

    if (!rateCheck.allowed) {
      return new Response(
        JSON.stringify({
          error: 'Muitas requisições. Por favor, aguarde alguns instantes antes de reenviar.',
        }),
        {
          headers: {
            ...corsHeaders,
            'Content-Type': 'application/json',
            'Retry-After': String(rateCheck.retryAfterSeconds),
          },
          status: 429,
        }
      );
    }

    // 2. Validação do Firebase App Check
    const skipAppCheck = lerVariavelAmbiente('SKIP_APP_CHECK_VERIFICATION', opcoes) === 'true';
    if (!skipAppCheck) {
      const appCheckToken = req.headers.get('X-Firebase-AppCheck') || req.headers.get('x-firebase-appcheck');
      if (!appCheckToken) {
        return new Response(
          JSON.stringify({ error: 'Acesso negado: Token de atestação do App Check ausente.' }),
          {
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            status: 403,
          }
        );
      }

      const projectNumber = lerVariavelAmbiente('FIREBASE_PROJECT_NUMBER', opcoes) ?? '737982062809';
      const projectId = lerVariavelAmbiente('FIREBASE_PROJECT_ID', opcoes) ?? 'app-escalada-croquis';

      const tokenVerification = await verifyAppCheckToken(
        appCheckToken,
        projectNumber,
        projectId,
        opcoes?.jwksSet ?? remoteJWKSetPadrao,
      );
      if (!tokenVerification.valid) {
        return new Response(
          JSON.stringify({ error: `Acesso negado: ${tokenVerification.error}` }),
          {
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            status: 403,
          }
        );
      }
    }

    // 3. Obtenção do token do GitHub App do Aresta Climb Bot
    const githubToken = opcoes?.obterTokenGithub
      ? await opcoes.obterTokenGithub()
      : await obterTokenArestaClimbBot();

    if (!githubToken) {
      throw new Error(
        'Credenciais do Aresta Climb Bot ausentes ou inválidas. Configure ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID, ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY e ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID nos Secrets do Supabase.'
      );
    }

    // 4. Processamento do formulário multipart
    const formData = await req.formData();
    const description = formData.get('description')?.toString() || "Sem descrição informada";
    const metadataStr = formData.get('metadata')?.toString() || "{}";
    const screenshot = formData.get('screenshot') as File | null;
    const indiceFile = formData.get('indice_file') as File | null;
    const croquiFile = formData.get('croqui_file') as File | null;

    let metadataObj: Partial<MetadadosFeedbackApp> & Record<string, any> = {};
    try {
      metadataObj = JSON.parse(metadataStr);
    } catch (_erroMeta) {
      metadataObj = {};
    }

    const feedbackIdBruto = metadataObj?.feedbackId;
    if (
      feedbackIdBruto !== undefined &&
      feedbackIdBruto !== null &&
      String(feedbackIdBruto).trim() !== "" &&
      !REGEX_UUID_FEEDBACK.test(String(feedbackIdBruto).trim())
    ) {
      return new Response(
        JSON.stringify({
          error: "Parâmetro feedbackId inválido: esperado formato UUID.",
        }),
        {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          status: 400,
        },
      );
    }
    const feedbackId =
      feedbackIdBruto && String(feedbackIdBruto).trim() !== ""
        ? String(feedbackIdBruto).trim().toLowerCase()
        : crypto.randomUUID();

    // Validação antecipada de tamanho e assinatura binária de anexos (antes de gravar idempotência ou chamar GitHub)
    let screenshotBytesValidados: Uint8Array | null = null;
    if (screenshot && screenshot.size > 0) {
      if (screenshot.size > LIMITE_BYTES_SCREENSHOT) {
        return new Response(
          JSON.stringify({
            error: "Captura de tela excede o limite máximo de 10 MB.",
          }),
          {
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            status: 413,
          },
        );
      }
      screenshotBytesValidados = new Uint8Array(await screenshot.arrayBuffer());
      if (!ehAssinaturaImagemValida(screenshotBytesValidados)) {
        return new Response(
          JSON.stringify({
            error: "Formato de captura de tela inválido: apenas PNG, WebP ou JPEG são permitidos.",
          }),
          {
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            status: 400,
          },
        );
      }
    }
    if (
      (indiceFile && indiceFile.size > LIMITE_BYTES_BINARYPB) ||
      (croquiFile && croquiFile.size > LIMITE_BYTES_BINARYPB)
    ) {
      return new Response(
        JSON.stringify({
          error: "Arquivo binário de auditoria excede o limite máximo de 25 MB.",
        }),
        {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          status: 413,
        },
      );
    }

    const origemApp = metadataObj?.app === 'fixalog' ? 'fixalog' : 'arestaclimb';
    const categoriaFixalog = String(metadataObj?.categoria || 'aplicativo').toLowerCase();
    const tipoFeedback = metadataObj?.tipo_feedback === 'croqui' ? 'croqui' : 'app';

    // 5. Verificação de Idempotência no Supabase (se configurado)
    const supabaseUrl = lerVariavelAmbiente('SUPABASE_URL', opcoes) ?? '';
    const supabaseKey = opcoes?.supabaseKey ?? extrairChaveSecretaSupabase();
    const supabase = (supabaseUrl && supabaseKey)
      ? createClient(
        supabaseUrl,
        supabaseKey,
        opcoes?.fetchFn ? { global: { fetch: opcoes.fetchFn } } : undefined,
      )
      : null;
    const projectRef = extrairProjectRef(supabaseUrl);

    if (feedbackId && supabase) {
      const { error: insertError } = await supabase
        .from('processed_feedbacks')
        .insert({ id: feedbackId });

      if (insertError) {
        if (insertError.code === '23505') {
          console.log(`Feedback duplicado ${feedbackId} detectado. Retornando sucesso.`);
          const respostaDuplicada: RespostaFeedback = {
            success: true,
            message: 'Já processado anteriormente.',
          };
          return new Response(
            JSON.stringify(respostaDuplicada),
            {
              headers: { ...corsHeaders, 'Content-Type': 'application/json' },
              status: 200,
            }
          );
        } else {
          console.error('Erro no banco de dados do Supabase:', insertError);
          await relatarErroSentry(
            new Error(`Erro ao registrar idempotência em processed_feedbacks: ${insertError.message || JSON.stringify(insertError)}`),
            {
              dsn: obterDsnSentryPadrao(sentryDsn),
              servico: 'supabase-app-feedback',
              requisicao: req,
              tags: { etapa: 'processed_feedbacks' },
            },
            opcoes?.relatorSentry,
          );
          return new Response(
            JSON.stringify({
              error: 'Falha ao validar idempotência no banco de dados.',
            }),
            {
              headers: { ...corsHeaders, 'Content-Type': 'application/json' },
              status: 503,
            },
          );
        }
      }
    }

    // 6. Upload de arquivos anexos no Supabase Storage (se disponível)
    let screenshotUrl: string | null = null;
    let screenshotExtensao = 'png';
    let indiceUrl: string | null = null;
    let croquiUrl: string | null = null;

    if (supabase) {
      const BUCKET_NAME = 'feedback_anexos';

      const uploadArquivoStorage = async (
        conteudo: Uint8Array,
        caminho: string,
        contentTypeEstrito: string
      ): Promise<string | null> => {
        try {
          const { error } = await supabase.storage
            .from(BUCKET_NAME)
            .upload(caminho, conteudo, {
              contentType: contentTypeEstrito,
              upsert: false,
            });

          if (error) {
            console.error(`Erro ao fazer upload de ${caminho} no storage:`, error);
            if (
              error.message?.includes('Bucket not found') ||
              (error as any).statusCode === '404' ||
              (error as any).status === 404
            ) {
              await supabase.storage.createBucket(BUCKET_NAME, { public: true }).catch(() => {});
              const retryRes = await supabase.storage
                .from(BUCKET_NAME)
                .upload(caminho, conteudo, {
                  contentType: contentTypeEstrito,
                  upsert: false,
                });
              if (retryRes.error) {
                console.error(`Falha na retentativa de upload de ${caminho}:`, retryRes.error);
                return null;
              }
            } else {
              return null;
            }
          }

          const { data } = supabase.storage.from(BUCKET_NAME).getPublicUrl(caminho);
          return data?.publicUrl || null;
        } catch (e) {
          console.error(`Exceção ao fazer upload de ${caminho}:`, e);
          return null;
        }
      };

      if (screenshot && screenshotBytesValidados && screenshotBytesValidados.byteLength > 0) {
        const ehRiffWebp =
          screenshotBytesValidados[0] === 0x52 &&
          screenshotBytesValidados[1] === 0x49 &&
          screenshotBytesValidados[2] === 0x46 &&
          screenshotBytesValidados[3] === 0x46;
        const ehJpeg =
          screenshotBytesValidados[0] === 0xff &&
          screenshotBytesValidados[1] === 0xd8 &&
          screenshotBytesValidados[2] === 0xff;
        screenshotExtensao = ehRiffWebp ? 'webp' : (ehJpeg ? 'jpg' : 'png');
        const screenshotMime = ehRiffWebp
          ? 'image/webp'
          : (ehJpeg ? 'image/jpeg' : 'image/png');

        screenshotUrl = await uploadArquivoStorage(
          screenshotBytesValidados,
          `${feedbackId}/screenshot.${screenshotExtensao}`,
          screenshotMime
        );
      }

      if (indiceFile && indiceFile.size > 0) {
        indiceUrl = await uploadArquivoStorage(
          new Uint8Array(await indiceFile.arrayBuffer()),
          `${feedbackId}/indice.binarypb`,
          'application/octet-stream'
        );
      }

      if (croquiFile && croquiFile.size > 0) {
        croquiUrl = await uploadArquivoStorage(
          new Uint8Array(await croquiFile.arrayBuffer()),
          `${feedbackId}/compilado.binarypb`,
          'application/octet-stream'
        );
      }
    }

    // 7. Construção do Título, Labels e Corpo da Issue do GitHub
    let msgPreview = "<Sem Mensagem>";
    if (description && description.trim() !== "" && description !== "Sem descrição informada") {
      msgPreview = description.substring(0, 50).replace(/\n/g, ' ');
      if (description.length > 50) msgPreview += '...';
    }

    const rotuloCategoriaFixalog = categoriaFixalog === 'protocolo'
      ? 'Protocolo'
      : (categoriaFixalog === 'sugestao' ? 'Sugestão' : 'App');

    const title = origemApp === 'fixalog'
      ? `[Fixalog | ${rotuloCategoriaFixalog}] ${msgPreview}`
      : ((tipoFeedback === 'croqui' && metadataObj?.croqui_id)
        ? `[Croqui | ${metadataObj.croqui_id}] ${msgPreview}`
        : (tipoFeedback === 'croqui' ? `[Croqui] ${msgPreview}` : `[App] ${msgPreview}`));

    const labels: string[] = [];
    if (origemApp === 'fixalog') {
      const labelCat = sanitizarLabel(`feedback:${categoriaFixalog}`);
      if (labelCat) labels.push(labelCat);
      const labelApp = sanitizarLabel('app:fixalog');
      if (labelApp) labels.push(labelApp);
    } else {
      const labelTipo = sanitizarLabel(`feedback:${tipoFeedback}`);
      if (labelTipo) labels.push(labelTipo);
    }

    if (metadataObj?.os) {
      const labelSo = sanitizarLabel(`so:${String(metadataObj.os).toLowerCase()}`);
      if (labelSo) labels.push(labelSo);
    }
    const modoCroqui = metadataObj?.modo_acesso_croqui || metadataObj?.modoAcessoCroqui;
    if (tipoFeedback === 'croqui' && metadataObj?.croqui_id) {
      const labelPico = sanitizarLabel(`pico:${metadataObj.croqui_id}`);
      if (labelPico) labels.push(labelPico);
    }
    if (tipoFeedback === 'croqui' && modoCroqui) {
      const labelModo = sanitizarLabel(`modo:${String(modoCroqui).toLowerCase()}`);
      if (labelModo) labels.push(labelModo);
    }

    // Configuração de URLs canônicas via Gateway próprio ou fallback direto do Supabase
    const feedbackBaseUrl = (lerVariavelAmbiente('FEEDBACK_PUBLIC_BASE_URL', opcoes) ?? 'https://feedback.arestaclimb.com').trim().replace(/\/+$/, '');

    let screenshotUrlPublico: string | null = null;
    let indiceUrlPublico: string | null = null;
    let croquiUrlPublico: string | null = null;
    let linkSupabase: string;

    if (feedbackBaseUrl && feedbackBaseUrl.trim() !== "") {
      if (screenshotUrl) screenshotUrlPublico = `${feedbackBaseUrl}/anexos/${feedbackId}/screenshot.${screenshotExtensao}`;
      if (indiceUrl) indiceUrlPublico = `${feedbackBaseUrl}/anexos/${feedbackId}/indice.binarypb`;
      if (croquiUrl) croquiUrlPublico = `${feedbackBaseUrl}/anexos/${feedbackId}/compilado.binarypb`;
      linkSupabase = `${feedbackBaseUrl}/diagnostico/${feedbackId}`;
    } else {
      screenshotUrlPublico = screenshotUrl;
      indiceUrlPublico = indiceUrl;
      croquiUrlPublico = croquiUrl;
      const tableIdentifier = lerVariavelAmbiente('SUPABASE_FEEDBACK_TABLE_ID', opcoes) ||
        (projectRef === 'yzkhiaoqtxvvcyyuwmqg' ? '42715' : 'feedback_diagnosticos');
      linkSupabase = `https://supabase.com/dashboard/project/${projectRef}/editor/${tableIdentifier}?filter=id%3Aeq%3A${feedbackId}`;
    }

    let body = `## Descrição\n${description}\n\n`;

    if (screenshotUrlPublico) {
      body += `### Captura de Tela\n<a href="${screenshotUrlPublico}"><img src="${screenshotUrlPublico}" width="320" alt="Captura de Tela do Feedback" /></a>\n\n`;
    }

    body += `## Informações Gerais\n`;
    if (origemApp === 'fixalog') {
      body += `- **Aplicativo:** \`fixalog\`\n`;
      body += `- **Categoria:** ${rotuloCategoriaFixalog}\n`;
      if (metadataObj?.tier_dispositivo || metadataObj?.ram_gb !== undefined) {
        body += `- **Hardware:** Tier \`${metadataObj.tier_dispositivo || 'N/A'}\` | RAM: \`${metadataObj.ram_gb ?? 'N/A'} GB\`\n`;
      }
      if (metadataObj?.clube) {
        body += `- **Clube / Associação:** \`${metadataObj.clube}\`\n`;
      }
    } else {
      body += `- **Categoria:** ${tipoFeedback === 'croqui' ? 'Sobre o Croqui' : 'Sobre o Aplicativo'}\n`;
    }

    const dataEnvio = metadataObj?.submittedAt || metadataObj?.submitted_at;
    const timestampEnvio = metadataObj?.submittedAtTimestamp || metadataObj?.submitted_at_timestamp;
    if (dataEnvio || timestampEnvio) {
      const labelData = dataEnvio && timestampEnvio && dataEnvio !== timestampEnvio
        ? `${dataEnvio} (\`${timestampEnvio}\`)`
        : (dataEnvio || `\`${timestampEnvio}\``);
      body += `- **Data de Envio:** ${labelData}\n`;
    }

    if (metadataObj?.croqui_id) {
      body += `- **Pico / Croqui:** \`${metadataObj.croqui_id}\`\n`;
      if (modoCroqui) {
        const modoStr = String(modoCroqui).toLowerCase();
        const modoFormatado = modoStr === 'online'
          ? '🌐 Online (Sob Demanda)'
          : (modoStr === 'offline' ? '💾 Offline (Baixado)' : modoCroqui);
        body += `- **Modo de Acesso:** ${modoFormatado}\n`;
      }
    }

    const navTree = metadataObj?.navigationTree || metadataObj?.navigation_tree;
    if (navTree) {
      const navTreeStr = typeof navTree === 'string' ? navTree : JSON.stringify(navTree);
      body += `- **Árvore de Navegação:** \`${navTreeStr}\`\n`;
    }

    body += `- **Versão do App:** \`${metadataObj?.appVersion || 'Desconhecida'}\`\n`;
    if (metadataObj?.os) {
      const osVersion = metadataObj?.osVersion || metadataObj?.os_version;
      const plataforma = osVersion ? `${metadataObj.os} (Versão ${osVersion})` : metadataObj.os;
      body += `- **Plataforma:** \`${plataforma}\`\n`;
    }

    const screenSize = metadataObj?.screenSize || metadataObj?.screen_size;
    const orientation = metadataObj?.deviceOrientation || metadataObj?.device_orientation;
    const isDark = metadataObj?.isDarkMode !== undefined ? String(metadataObj.isDarkMode) : null;
    if (screenSize || orientation || isDark !== null) {
      const partesUi: string[] = [];
      if (screenSize) partesUi.push(`Resolução: \`${screenSize}\``);
      if (orientation) partesUi.push(`Orientação: \`${orientation}\``);
      if (isDark !== null) partesUi.push(`Modo Escuro: ${isDark === 'true' ? 'Sim' : 'Não'}`);
      body += `- **Interface:** ${partesUi.join(' | ')}\n`;
    }

    const connectivity = metadataObj?.connectivity;
    if (connectivity) {
      body += `- **Conectividade:** \`${connectivity}\`\n`;
    }

    if (metadataObj?.croqui_status || metadataObj?.thumbnail_status || metadataObj?.indice_sha256) {
      body += `\n## Auditoria Criptográfica de Sincronização\n`;
      body += `• **Status do Croqui:** \`${metadataObj.croqui_status || 'N/A'}\`\n`;
      body += `• **Status da Miniatura:** \`${metadataObj.thumbnail_status || 'N/A'}\`\n`;
      body += `• **Hash do Índice (SHA256):** \`${metadataObj.indice_sha256 || 'N/A'}\`\n`;
    }

    if (indiceUrlPublico || croquiUrlPublico) {
      body += `\n### Arquivos de Auditoria (Download Direto)\n`;
      if (indiceUrlPublico) {
        body += `- [📥 Baixar indice.binarypb](${indiceUrlPublico})\n`;
      }
      if (croquiUrlPublico) {
        body += `- [📥 Baixar compilado.binarypb](${croquiUrlPublico})\n`;
      }
    }

    body += `\n---\n`;
    body += `🔒 **Diagnóstico Completo (Acesso Restrito - Equipe Aresta):**\n`;
    body += `[Ver diagnóstico completo do dispositivo no Supabase](${linkSupabase})\n`;

    // 7. Envio para a API do GitHub com retentativa em caso de 429
    const repositorioDestino = origemApp === 'fixalog'
      ? REPOSITORIO_GITHUB_FIXALOG
      : (tipoFeedback === 'croqui'
        ? REPOSITORIO_GITHUB_CROQUI
        : REPOSITORIO_GITHUB_APP);
    const githubApiUrl = `https://api.github.com/repos/${repositorioDestino}/issues`;
    const githubHeaders = {
      'Authorization': `Bearer ${githubToken}`,
      'Accept': 'application/vnd.github+json',
      'User-Agent': 'Aresta-Feedback-Edge-Function',
      'Content-Type': 'application/json',
    };

    const githubPayload = {
      title,
      body,
      labels,
    };

    let ghResponse = await executarFetch(githubApiUrl, {
      method: 'POST',
      headers: githubHeaders,
      body: JSON.stringify(githubPayload),
      signal: AbortSignal.timeout(TIMEOUT_GITHUB_FEEDBACK_MS),
    });

    if (ghResponse.status === 429) {
      console.warn('Rate limit detectado na API do GitHub. Aguardando Retry-After...');
      const retryAfterHeader = ghResponse.headers.get('Retry-After');
      let retryDelayMs = 1500;

      if (retryAfterHeader) {
        const parsed = parseFloat(retryAfterHeader);
        if (!isNaN(parsed) && parsed > 0) {
          retryDelayMs = Math.min(3000, parsed * 1000);
        }
      }

      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));

      ghResponse = await executarFetch(githubApiUrl, {
        method: 'POST',
        headers: githubHeaders,
        body: JSON.stringify(githubPayload),
        signal: AbortSignal.timeout(TIMEOUT_GITHUB_FEEDBACK_MS),
      });
    }

    if (ghResponse.status === 422 && githubPayload.labels && githubPayload.labels.length > 0) {
      const errorText = await ghResponse.text().catch(() => '');
      console.warn('Erro 422 de validação no GitHub ao criar issue com labels:', errorText);
      console.warn('Retentando criação da issue sem labels para garantir a entrega...');

      const payloadSemLabels = {
        ...githubPayload,
        labels: [],
      };

      ghResponse = await executarFetch(githubApiUrl, {
        method: 'POST',
        headers: githubHeaders,
        body: JSON.stringify(payloadSemLabels),
        signal: AbortSignal.timeout(TIMEOUT_GITHUB_FEEDBACK_MS),
      });
    }

    if (!ghResponse.ok) {
      const errorText = await ghResponse.text();
      console.error('Erro na resposta do GitHub:', errorText);
      await relatarErroSentry(
        new Error(`Falha ao entregar feedback para o GitHub (Status: ${ghResponse.status}): ${errorText}`),
        {
          dsn: obterDsnSentryPadrao(sentryDsn),
          servico: 'supabase-app-feedback',
          requisicao: req,
          tags: { github_status: String(ghResponse.status) },
        },
        opcoes?.relatorSentry,
      );

      // Remove a trava de idempotência para permitir reenvio pelo App
      if (feedbackId && supabase) {
        await supabase.from('processed_feedbacks').delete().eq('id', feedbackId);
      }

      return new Response(
        JSON.stringify({
          error: `Falha ao entregar para o GitHub (Status: ${ghResponse.status}).`,
        }),
        {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          status: 503,
        }
      );
    }

    const ghData = await ghResponse.json().catch(() => ({}));
    const issueUrl = ghData.html_url || '';

    // 8. Persistência dos Diagnósticos Técnicos Restritos no Supabase Postgres
    if (supabase) {
      const diagnosticoPayload: Record<string, any> = {
        id: feedbackId,
        tipo_feedback: tipoFeedback,
        croqui_id: metadataObj?.croqui_id || null,
        app_version: metadataObj?.appVersion || metadataObj?.app_version || null,
        os: metadataObj?.os || null,
        os_version: metadataObj?.osVersion || metadataObj?.os_version || null,
        device_model: metadataObj?.deviceModel || metadataObj?.device_model || null,
        screen_size: metadataObj?.screenSize || metadataObj?.screen_size || null,
        device_orientation: metadataObj?.deviceOrientation || metadataObj?.device_orientation || null,
        is_dark_mode: metadataObj?.isDarkMode !== undefined ? String(metadataObj.isDarkMode) : null,
        connectivity: metadataObj?.connectivity || null,
        app_instance_id: metadataObj?.appInstanceId || metadataObj?.app_instance_id || null,
        submitted_at: metadataObj?.submittedAt || metadataObj?.submitted_at || null,
        submitted_at_timestamp: metadataObj?.submittedAtTimestamp || metadataObj?.submitted_at_timestamp || null,
        breadcrumbs: formatarBreadcrumbs(metadataObj?.breadcrumbs),
        navigation_tree: metadataObj?.navigationTree
          ? (typeof metadataObj.navigationTree === 'string' ? metadataObj.navigationTree : JSON.stringify(metadataObj.navigationTree))
          : null,
        ip_origem: clientIp,
        indice_sha256: metadataObj?.indice_sha256 || null,
        croqui_status: metadataObj?.croqui_status || null,
        thumbnail_status: metadataObj?.thumbnail_status || null,
        github_issue_url: issueUrl || null,
        screenshot_url: screenshotUrlPublico || screenshotUrl || null,
        indice_url: indiceUrlPublico || indiceUrl || null,
        croqui_url: croquiUrlPublico || croquiUrl || null,
        modo_acesso_croqui: modoCroqui || null,
        payload_completo: {
          ...metadataObj,
          screenshot_url: screenshotUrlPublico || screenshotUrl || null,
          indice_url: indiceUrlPublico || indiceUrl || null,
          croqui_url: croquiUrlPublico || croquiUrl || null,
          modo_acesso_croqui: modoCroqui || null,
          storage_raw_screenshot_url: screenshotUrl || null,
        },
      };

      const { error: diagError } = await supabase
        .from('feedback_diagnosticos')
        .insert(diagnosticoPayload);

      if (diagError) {
        console.error('Erro ao salvar diagnóstico restrito no Supabase:', diagError);
        await relatarErroSentry(
          new Error(`Erro ao salvar diagnóstico restrito em feedback_diagnosticos: ${diagError.message || JSON.stringify(diagError)}`),
          {
            dsn: obterDsnSentryPadrao(sentryDsn),
            servico: 'supabase-app-feedback',
            requisicao: req,
            tags: { etapa: 'feedback_diagnosticos' },
          },
          opcoes?.relatorSentry,
        );
      }
    }

    // 9. Manutenção Automática (TTL 30 dias na tabela de idempotência)
    if (supabase) {
      try {
        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
        await supabase.from('processed_feedbacks').delete().lt('created_at', thirtyDaysAgo);
      } catch (e) {
        console.error('Erro ao limpar feedbacks antigos:', e);
      }
    }

    const respostaSucesso: RespostaFeedback = {
      success: true,
      message: 'Feedback enviado com sucesso!',
      issue_url: issueUrl,
    };
    return new Response(
      JSON.stringify(respostaSucesso),
      {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      }
    );

  } catch (error: any) {
    console.error('Erro na execução da função:', error);
    await relatarErroSentry(
      error,
      {
        dsn: obterDsnSentryPadrao(lerVariavelAmbiente('SENTRY_DSN', opcoes)),
        servico: 'supabase-app-feedback',
        requisicao: req,
      },
      opcoes?.relatorSentry,
    );
    const respostaErro: ErroFeedback = {
      error: error.message || 'Erro interno do servidor.',
    };
    return new Response(
      JSON.stringify(respostaErro),
      {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 500,
      }
    );
  }
};

