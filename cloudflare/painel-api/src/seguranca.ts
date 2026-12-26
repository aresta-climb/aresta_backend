// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Utilitários puros de segurança HTTP, validação de intervalos UTC e padronização
 * de respostas privadas anti-indexação do Worker `aresta-painel-api`.
 */

import type { ErroApiPainel } from "../../../aresta_api/openapi/generated/ts/painel.ts";

export const LIMITE_DIAS_CONSULTA_SAUDE = 90;
export const DIAS_JANELA_PADRAO_SAUDE = 7;

/** Cabeçalhos defensivos obrigatórios em 100% das respostas externas do painel privado. */
export const CABECALHOS_SEGURANCA_PAINEL: Readonly<Record<string, string>> = {
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
};

/**
 * Compara dois segredos em tempo constante para evitar vazamento por tempo de resposta.
 * Retorna `false` caso qualquer dos valores esteja vazio.
 */
export function compararSegredoTempoConstante(a: string, b: string): boolean {
  if (a.length === 0 || b.length === 0) {
    return false;
  }
  const encoder = new TextEncoder();
  const bytesA = encoder.encode(a);
  const bytesB = encoder.encode(b);
  if (bytesA.length !== bytesB.length) {
    return false;
  }
  let diferenca = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diferenca |= bytesA[i] ^ bytesB[i];
  }
  return diferenca === 0;
}

/** Remove barras finais repetidas em tempo linear O(n), evitando regex polinomial. */
export function removerBarrasFinais(texto: string): string {
  let fim = texto.length;
  while (fim > 0 && texto.charCodeAt(fim - 1) === 47) {
    fim--;
  }
  return fim === texto.length ? texto : texto.slice(0, fim);
}

/** Extrai o token de um cabeçalho `Authorization: Bearer <token>` ou retorna `null`. */
export function extrairBearerToken(req: Request): string | null {
  const bruto = req.headers.get("Authorization")?.trim() ?? "";
  const prefixo = "Bearer ";
  if (!bruto.startsWith(prefixo)) {
    return null;
  }
  const token = bruto.slice(prefixo.length).trim();
  return token.length > 0 ? token : null;
}

/** Constrói uma resposta JSON com cabeçalhos de privacidade e `Cache-Control: no-store`. */
export function responderJsonPainel(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: {
      ...CABECALHOS_SEGURANCA_PAINEL,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

/** Constrói uma resposta de erro estruturada conforme `ErroApiPainel` do contrato OpenAPI. */
export function responderErroPainel(
  codigo: string,
  erro: string,
  status: number,
  detalhes?: string | null,
): Response {
  const payload: ErroApiPainel = detalhes === undefined
    ? { codigo, erro }
    : { codigo, erro, detalhes };
  return responderJsonPainel(payload, status);
}

/** Constrói uma resposta `text/plain` com cabeçalhos anti-indexação (ex.: `/robots.txt`). */
export function responderTextoPainel(texto: string, status = 200): Response {
  return new Response(texto, {
    status,
    headers: {
      ...CABECALHOS_SEGURANCA_PAINEL,
      "Content-Type": "text/plain; charset=utf-8",
    },
  });
}

/** Formata uma data no formato canônico UTC `AAAA-MM-DD`. */
export function formatarDataUtc(data: Date): string {
  const ano = data.getUTCFullYear();
  const mes = String(data.getUTCMonth() + 1).padStart(2, "0");
  const dia = String(data.getUTCDate()).padStart(2, "0");
  return `${ano}-${mes}-${dia}`;
}

/** Valida e converte uma data estrita no formato `AAAA-MM-DD` no calendário UTC real. */
export function parsearDataUtcEstrita(texto: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(texto.trim());
  if (!match) {
    throw new Error(
      `Data '${texto}' deve estar no formato AAAA-MM-DD.`,
    );
  }
  const ano = Number(match[1]);
  const mes = Number(match[2]);
  const dia = Number(match[3]);
  const data = new Date(Date.UTC(ano, mes - 1, dia));
  if (
    data.getUTCFullYear() !== ano ||
    data.getUTCMonth() !== mes - 1 ||
    data.getUTCDate() !== dia
  ) {
    throw new Error(`Data inválida no calendário UTC: '${texto}'.`);
  }
  return data;
}

/**
 * Resolve e valida o intervalo inclusivo de datas UTC (`inicio`, `fim`) respeitando o limite
 * máximo permitido de dias para consultas operacionais.
 */
export function resolverIntervaloDatasUtc(
  inicioBruto: string | null,
  fimBruto: string | null,
  agora: Date = new Date(),
  diasPadrao: number = DIAS_JANELA_PADRAO_SAUDE,
  limiteDias: number = LIMITE_DIAS_CONSULTA_SAUDE,
): { inicio: string; fim: string; datasUtc: string[] } {
  const fimDate = fimBruto && fimBruto.trim()
    ? parsearDataUtcEstrita(fimBruto)
    : new Date(
      Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth(), agora.getUTCDate()),
    );
  const inicioDate = inicioBruto && inicioBruto.trim()
    ? parsearDataUtcEstrita(inicioBruto)
    : new Date(fimDate.getTime() - (diasPadrao - 1) * 86_400_000);

  if (inicioDate.getTime() > fimDate.getTime()) {
    throw new Error("A data inicial deve ser anterior ou igual à data final.");
  }

  const totalDias = Math.floor((fimDate.getTime() - inicioDate.getTime()) / 86_400_000) + 1;
  if (totalDias > limiteDias) {
    throw new Error(
      `O intervalo solicitado (${totalDias} dias) excede o limite máximo de ${limiteDias} dias.`,
    );
  }

  const datasUtc: string[] = [];
  for (let i = 0; i < totalDias; i++) {
    datasUtc.push(formatarDataUtc(new Date(inicioDate.getTime() + i * 86_400_000)));
  }

  return {
    inicio: datasUtc[0],
    fim: datasUtc[datasUtc.length - 1],
    datasUtc,
  };
}
