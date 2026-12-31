// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Verificação criptográfica Standard Webhooks (HMAC-SHA256) em Web Crypto puro
 * para autenticação do Supabase Send Email Auth Hook (`SEND_EMAIL_HOOK_SECRET`).
 */

export const TOLERANCIA_TIMESTAMP_WEBHOOK_SEGUNDOS = 300;
export const TAMANHO_MINIMO_CHAVE_WEBHOOK_BYTES = 16;

const PREFIXOS_SEGREDO_WEBHOOK = ["v1,whsec_", "whsec_"] as const;
const REGEX_BASE64_ESTRITO = /^[A-Za-z0-9+/]+={0,2}$/;
const REGEX_INTEIRO_POSITIVO = /^\d+$/;

export interface ParametrosAssinaturaWebhookAuth {
  segredo: string;
  webhookId: string;
  webhookTimestamp: string;
  corpoBruto: string;
}

export interface ParametrosVerificacaoWebhookAuth {
  cabecalhos: Headers;
  corpoBruto: string;
  segredo: string;
  agoraMs?: () => number;
  toleranciaSegundos?: number;
}

export type ResultadoVerificacaoWebhookAuth =
  | { valido: true; webhookId: string }
  | { valido: false; motivo: string };

function decodificarBase64Estrito(valor: string): Uint8Array {
  if (!valor || valor.length % 4 !== 0 || !REGEX_BASE64_ESTRITO.test(valor)) {
    throw new Error("Base64 inválido no segredo Standard Webhooks.");
  }
  const binario = atob(valor);
  const bytes = new Uint8Array(binario.length);
  for (let i = 0; i < binario.length; i++) {
    bytes[i] = binario.charCodeAt(i);
  }
  return bytes;
}

function codificarBase64(bytes: Uint8Array): string {
  let binario = "";
  for (let i = 0; i < bytes.length; i++) {
    binario += String.fromCharCode(bytes[i]);
  }
  return btoa(binario);
}

function compararBytesTempoConstante(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) {
    return false;
  }
  let diferenca = 0;
  for (let i = 0; i < a.byteLength; i++) {
    diferenca |= a[i] ^ b[i];
  }
  return diferenca === 0;
}

/**
 * Extrai e valida os bytes da chave HMAC a partir de `SEND_EMAIL_HOOK_SECRET`.
 * Exige prefixo obrigatório `v1,whsec_` ou `whsec_` e ao menos 16 bytes decodificados.
 */
export function extrairChaveSegredoWebhook(segredoBruto: string): Uint8Array {
  const limpo = segredoBruto.trim();
  let parteBase64: string | null = null;
  for (const prefixo of PREFIXOS_SEGREDO_WEBHOOK) {
    if (limpo.startsWith(prefixo)) {
      parteBase64 = limpo.slice(prefixo.length);
      break;
    }
  }
  if (!parteBase64) {
    throw new Error(
      "SEND_EMAIL_HOOK_SECRET inválido: esperado prefixo obrigatório 'v1,whsec_' ou 'whsec_'.",
    );
  }
  const bytes = decodificarBase64Estrito(parteBase64);
  if (bytes.byteLength < TAMANHO_MINIMO_CHAVE_WEBHOOK_BYTES) {
    throw new Error(
      `SEND_EMAIL_HOOK_SECRET inválido: entropia mínima exigida de ${TAMANHO_MINIMO_CHAVE_WEBHOOK_BYTES} bytes.`,
    );
  }
  return bytes;
}

/**
 * Indica se uma string representa um segredo Standard Webhooks estruturalmente válido.
 */
export function segredoWebhookEhValido(segredoBruto: string | null | undefined): boolean {
  if (!segredoBruto) {
    return false;
  }
  try {
    extrairChaveSegredoWebhook(segredoBruto);
    return true;
  } catch {
    return false;
  }
}

async function calcularDigestHmacSha256(
  chaveBytes: Uint8Array,
  mensagem: string,
): Promise<Uint8Array> {
  const chaveCopiada = new Uint8Array(chaveBytes);
  const chaveCrypto = await crypto.subtle.importKey(
    "raw",
    chaveCopiada,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const assinatura = await crypto.subtle.sign(
    "HMAC",
    chaveCrypto,
    new TextEncoder().encode(mensagem),
  );
  return new Uint8Array(assinatura);
}

/**
 * Gera uma assinatura Standard Webhooks (`v1,<base64>`) para o payload fornecido.
 */
export async function assinarCorpoWebhookAuth(
  parametros: ParametrosAssinaturaWebhookAuth,
): Promise<string> {
  const chaveBytes = extrairChaveSegredoWebhook(parametros.segredo);
  const mensagem =
    `${parametros.webhookId}.${parametros.webhookTimestamp}.${parametros.corpoBruto}`;
  const digest = await calcularDigestHmacSha256(chaveBytes, mensagem);
  return `v1,${codificarBase64(digest)}`;
}

/**
 * Verifica os cabeçalhos Standard Webhooks (`webhook-id`, `webhook-timestamp` e
 * `webhook-signature`) contra o corpo bruto recebido e o segredo configurado.
 */
export async function verificarAssinaturaWebhookAuth(
  parametros: ParametrosVerificacaoWebhookAuth,
): Promise<ResultadoVerificacaoWebhookAuth> {
  const webhookId = (parametros.cabecalhos.get("webhook-id") ?? "").trim();
  const webhookTimestamp = (parametros.cabecalhos.get("webhook-timestamp") ?? "").trim();
  const webhookSignature = (parametros.cabecalhos.get("webhook-signature") ?? "").trim();

  if (!webhookId || !webhookTimestamp || !webhookSignature) {
    return { valido: false, motivo: "Cabeçalhos Standard Webhooks obrigatórios ausentes." };
  }

  if (!REGEX_INTEIRO_POSITIVO.test(webhookTimestamp)) {
    return { valido: false, motivo: "Cabeçalho webhook-timestamp inválido." };
  }

  const timestampSegundos = Number(webhookTimestamp);
  const agoraSegundos = Math.floor((parametros.agoraMs ?? Date.now)() / 1000);
  const tolerancia = parametros.toleranciaSegundos ?? TOLERANCIA_TIMESTAMP_WEBHOOK_SEGUNDOS;
  if (Math.abs(agoraSegundos - timestampSegundos) > tolerancia) {
    return { valido: false, motivo: "Timestamp do webhook fora da janela anti-replay." };
  }

  const chaveBytes = extrairChaveSegredoWebhook(parametros.segredo);
  const mensagem = `${webhookId}.${webhookTimestamp}.${parametros.corpoBruto}`;
  const digestEsperado = await calcularDigestHmacSha256(chaveBytes, mensagem);

  const candidatos = webhookSignature.split(/\s+/).filter(Boolean);
  for (const entrada of candidatos) {
    if (!entrada.startsWith("v1,")) {
      continue;
    }
    const assinaturaBase64 = entrada.slice(3);
    try {
      const bytesRecebidos = decodificarBase64Estrito(assinaturaBase64);
      if (compararBytesTempoConstante(bytesRecebidos, digestEsperado)) {
        return { valido: true, webhookId };
      }
    } catch {
      // Assinatura candidata malformada segue para as demais em rotação
    }
  }

  return { valido: false, motivo: "Assinatura HMAC Standard Webhooks inválida." };
}
