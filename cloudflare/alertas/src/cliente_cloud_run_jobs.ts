// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Cliente HTTP nativo (Web Crypto RS256) para acionamento de GCP Cloud Run Jobs via REST API v2
 * (`POST /v2/projects/{project}/locations/{region}/jobs/{job}:run`), enviando corpo `{}` vazio
 * para operar sob o papel mínimo `roles/run.invoker` (sem `run.jobs.runWithOverrides`).
 */

import type {
  InterfaceClienteCloudRunJobs,
  OpcoesExecutarCloudRunJob,
  ResultadoExecutarCloudRunJob,
} from "./tipos.ts";

export const TIMEOUT_CLOUD_RUN_HTTP_PADRAO_MS = 10_000;
const URL_TOKEN_OAUTH_GOOGLE = "https://oauth2.googleapis.com/token";
const ESCOPO_CLOUD_PLATFORM = "https://www.googleapis.com/auth/cloud-platform";

function codificarBase64Url(entrada: Uint8Array | string): string {
  const bytes = typeof entrada === "string"
    ? new TextEncoder().encode(entrada)
    : entrada;
  let binario = "";
  for (let i = 0; i < bytes.length; i++) {
    binario += String.fromCharCode(bytes[i]);
  }
  return btoa(binario).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function extrairDerDePemPkcs8(pem: string): ArrayBuffer {
  const base64Limpo = pem
    .replace(/\\n/g, "\n")
    .replace(/-----BEGIN [A-Z0-9 ]+-----/g, "")
    .replace(/-----END [A-Z0-9 ]+-----/g, "")
    .replace(/\s+/g, "");
  const binario = atob(base64Limpo);
  const bytes = new Uint8Array(binario.length);
  for (let i = 0; i < binario.length; i++) {
    bytes[i] = binario.charCodeAt(i);
  }
  return bytes.buffer as ArrayBuffer;
}

async function assinarJwtGoogleOauthRs256(
  clientEmail: string,
  privateKeyPem: string,
  agoraMs: number,
): Promise<string> {
  const chave = await crypto.subtle.importKey(
    "pkcs8",
    extrairDerDePemPkcs8(privateKeyPem),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const agoraSegundos = Math.floor(agoraMs / 1000);
  const cabecalho = codificarBase64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const corpo = codificarBase64Url(
    JSON.stringify({
      iss: clientEmail,
      scope: ESCOPO_CLOUD_PLATFORM,
      aud: URL_TOKEN_OAUTH_GOOGLE,
      iat: agoraSegundos - 30,
      exp: agoraSegundos + 3300,
    }),
  );
  const entradaAssinatura = `${cabecalho}.${corpo}`;
  const assinatura = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    chave,
    new TextEncoder().encode(entradaAssinatura),
  );
  return `${entradaAssinatura}.${codificarBase64Url(new Uint8Array(assinatura))}`;
}

/**
 * Implementação HTTP de produção para acionar GCP Cloud Run Jobs via OAuth2 Service Account JWT.
 */
export class ClienteCloudRunJobsHttp implements InterfaceClienteCloudRunJobs {
  private readonly fetchImpl: typeof fetch;
  private readonly agoraMsFn: () => number;

  constructor(
    fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis),
    timeoutMs: number = TIMEOUT_CLOUD_RUN_HTTP_PADRAO_MS,
    agoraMsFn: () => number = () => Date.now(),
  ) {
    this.fetchImpl = (input, init) =>
      fetchImpl(input, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
      });
    this.agoraMsFn = agoraMsFn;
  }

  async executarJob(
    opcoes: OpcoesExecutarCloudRunJob,
  ): Promise<ResultadoExecutarCloudRunJob> {
    try {
      const saBruto = opcoes.serviceAccountJson.trim();
      if (!saBruto) {
        return {
          sucesso: false,
          statusHttp: 0,
          erro: "Credencial GCP_ALERTAS_CLOUD_RUN_SA_JSON ausente ou vazia.",
        };
      }

      let credenciais: {
        client_email?: string;
        private_key?: string;
      };
      try {
        const parsed = JSON.parse(saBruto);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return {
            sucesso: false,
            statusHttp: 0,
            erro: "Credencial GCP_ALERTAS_CLOUD_RUN_SA_JSON não contém objeto JSON válido.",
          };
        }
        credenciais = parsed as { client_email?: string; private_key?: string };
      } catch {
        return {
          sucesso: false,
          statusHttp: 0,
          erro: "Credencial GCP_ALERTAS_CLOUD_RUN_SA_JSON não contém JSON válido.",
        };
      }

      if (!credenciais.client_email || !credenciais.private_key) {
        return {
          sucesso: false,
          statusHttp: 0,
          erro: "Service Account JSON do Cloud Run sem client_email ou private_key.",
        };
      }

      let assertionJwt: string;
      try {
        assertionJwt = await assinarJwtGoogleOauthRs256(
          credenciais.client_email,
          credenciais.private_key,
          this.agoraMsFn(),
        );
      } catch {
        return {
          sucesso: false,
          statusHttp: 0,
          erro: "Falha ao assinar JWT RS256 com private_key da Service Account do Cloud Run.",
        };
      }

      const resToken = await this.fetchImpl(URL_TOKEN_OAUTH_GOOGLE, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion: assertionJwt,
        }).toString(),
      });

      if (!resToken.ok) {
        const detalhe = (await resToken.text()).slice(0, 300);
        return {
          sucesso: false,
          statusHttp: resToken.status,
          erro: `Falha OAuth2 GCP Cloud Run (HTTP ${resToken.status}): ${detalhe}`,
        };
      }

      const dadosToken = (await resToken.json()) as { access_token?: string };
      if (!dadosToken.access_token) {
        return {
          sucesso: false,
          statusHttp: resToken.status,
          erro: "Resposta OAuth2 GCP Cloud Run sem access_token.",
        };
      }

      const urlRun =
        `https://run.googleapis.com/v2/projects/${encodeURIComponent(opcoes.projectId)}` +
        `/locations/${encodeURIComponent(opcoes.region)}` +
        `/jobs/${encodeURIComponent(opcoes.jobName)}:run`;

      const resRun = await this.fetchImpl(urlRun, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${dadosToken.access_token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: "{}",
      });

      if (!resRun.ok) {
        const detalhe = (await resRun.text()).slice(0, 300);
        return {
          sucesso: false,
          statusHttp: resRun.status,
          erro: `Falha ao acionar Cloud Run Job (${opcoes.jobName}, HTTP ${resRun.status}): ${detalhe}`,
        };
      }

      const dadosRun = (await resRun.json()) as { name?: string };
      return {
        sucesso: true,
        statusHttp: resRun.status,
        ...(dadosRun.name ? { operacaoNome: dadosRun.name } : {}),
      };
    } catch (erro: unknown) {
      const msg = erro instanceof Error ? erro.message : String(erro);
      return {
        sucesso: false,
        statusHttp: 0,
        erro: `Erro ao acionar Cloud Run Job (${opcoes.jobName}): ${msg}`,
      };
    }
  }
}
