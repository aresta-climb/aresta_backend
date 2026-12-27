// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Autenticação máquina-a-máquina via `Authorization: Bearer <token>` em tempo constante
 * usando HMAC-SHA256 com chave aleatória efêmera (`crypto.subtle`), protegendo contra
 * vazamento por timing attack independentemente do comprimento do segredo enviado.
 */

export type ResultadoAutenticacaoProxy =
  | { ok: true }
  | {
    ok: false;
    status: 401 | 500;
    motivo: string;
    erroConfiguracao: boolean;
  };

const encoder = new TextEncoder();

/** Extrai o token de um cabeçalho `Authorization: Bearer <token>`, ou `null` se ausente/malformado. */
export function extrairTokenBearer(
  cabecalhoAuthorization: string | null,
): string | null {
  if (!cabecalhoAuthorization) return null;
  const correspondencia = /^Bearer\s+(\S+)\s*$/i.exec(
    cabecalhoAuthorization.trim(),
  );
  if (!correspondencia) return null;
  return correspondencia[1];
}

async function compararSegredosTempoConstante(
  recebido: string,
  esperado: string,
): Promise<boolean> {
  // Chave aleatória efêmera garante HMAC de 32 bytes de tamanho fixo para ambos os textos
  const chaveAleatoria = crypto.getRandomValues(new Uint8Array(32));
  const chaveHmac = await crypto.subtle.importKey(
    "raw",
    chaveAleatoria,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const [macRecebido, macEsperado] = await Promise.all([
    crypto.subtle.sign("HMAC", chaveHmac, encoder.encode(recebido)),
    crypto.subtle.sign("HMAC", chaveHmac, encoder.encode(esperado)),
  ]);
  const a = new Uint8Array(macRecebido);
  const b = new Uint8Array(macEsperado);
  let diferenca = 0;
  for (let i = 0; i < a.length; i++) {
    diferenca |= a[i] ^ b[i];
  }
  return diferenca === 0;
}

/**
 * Valida o token Bearer da requisição contra `CEMADEN_PROXY_TOKEN`.
 * Aplica Fail-Fast (`HTTP 500`) se o segredo não estiver configurado no ambiente do Worker.
 */
export async function validarAutenticacaoProxy(
  req: Request,
  tokenEsperadoBruto: string | undefined,
): Promise<ResultadoAutenticacaoProxy> {
  const tokenEsperado = (tokenEsperadoBruto ?? "").trim();
  if (!tokenEsperado) {
    return {
      ok: false,
      status: 500,
      motivo: "Segredo CEMADEN_PROXY_TOKEN não configurado no Worker.",
      erroConfiguracao: true,
    };
  }

  const tokenRecebido = extrairTokenBearer(req.headers.get("Authorization"));
  if (!tokenRecebido) {
    return {
      ok: false,
      status: 401,
      motivo: "Cabeçalho Authorization Bearer ausente ou malformado.",
      erroConfiguracao: false,
    };
  }

  const valido = await compararSegredosTempoConstante(
    tokenRecebido,
    tokenEsperado,
  );
  if (!valido) {
    return {
      ok: false,
      status: 401,
      motivo: "Token de autenticação inválido.",
      erroConfiguracao: false,
    };
  }

  return { ok: true };
}
