// SPDX-License-Identifier: MPL-2.0
// Copyright (C) 2026 Aresta Contributors

import {
  InterfaceVerificadorLojasPublicacao,
  OpcoesVerificarBuildProducaoLoja,
  PlataformaLojaMobile,
  ResultadoVerificacaoLoja,
} from "./verificador_lojas_publicacao_fake.ts";

/**
 * Subconjunto compatível do Cloudflare KV para cache de faixas de produção das lojas.
 */
export interface KvCacheLojasCompativel {
  put(chave: string, valor: string, opcoes?: { expirationTtl?: number }): Promise<void>;
  get(chave: string): Promise<string | null>;
}

export const TIMEOUT_LOJAS_HTTP_PADRAO_MS = 10_000;

/**
 * Parâmetros de configuração do cliente HTTP real de verificação nas lojas mobile.
 */
export interface ConfiguracaoVerificadorLojasHttp {
  googlePlayServiceAccountJson?: string;
  appStoreKeyId?: string;
  appStoreIssuerId?: string;
  appStorePrivateKey?: string;
  appStoreIdsPorBundle?: Record<string, string>;
  kvCache?: KvCacheLojasCompativel;
  ttlSegundos?: number;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

interface DadosProducaoCacheKv {
  builds: string[];
  versoes: string[];
}

function codificarBase64UrlBytes(entrada: Uint8Array | string): string {
  const bytes = typeof entrada === "string" ? new TextEncoder().encode(entrada) : entrada;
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
): Promise<string> {
  const chave = await crypto.subtle.importKey(
    "pkcs8",
    extrairDerDePemPkcs8(privateKeyPem),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const agora = Math.floor(Date.now() / 1000);
  const cabecalho = codificarBase64UrlBytes(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const corpo = codificarBase64UrlBytes(
    JSON.stringify({
      iss: clientEmail,
      scope: "https://www.googleapis.com/auth/androidpublisher",
      aud: "https://oauth2.googleapis.com/token",
      iat: agora - 30,
      exp: agora + 3300,
    }),
  );
  const entradaAssinatura = `${cabecalho}.${corpo}`;
  const assinatura = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    chave,
    new TextEncoder().encode(entradaAssinatura),
  );
  return `${entradaAssinatura}.${codificarBase64UrlBytes(new Uint8Array(assinatura))}`;
}

async function assinarJwtAppStoreEs256(
  keyId: string,
  issuerId: string,
  privateKeyPem: string,
): Promise<string> {
  const chave = await crypto.subtle.importKey(
    "pkcs8",
    extrairDerDePemPkcs8(privateKeyPem),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const agora = Math.floor(Date.now() / 1000);
  const cabecalho = codificarBase64UrlBytes(
    JSON.stringify({ alg: "ES256", kid: keyId, typ: "JWT" }),
  );
  const corpo = codificarBase64UrlBytes(
    JSON.stringify({
      iss: issuerId,
      iat: agora - 30,
      exp: agora + 1100,
      aud: "appstoreconnect-v1",
    }),
  );
  const entradaAssinatura = `${cabecalho}.${corpo}`;
  const assinatura = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    chave,
    new TextEncoder().encode(entradaAssinatura),
  );
  return `${entradaAssinatura}.${codificarBase64UrlBytes(new Uint8Array(assinatura))}`;
}

function avaliarPresencaEmProducao(
  registro: DadosProducaoCacheKv,
  opcoes: OpcoesVerificarBuildProducaoLoja,
): boolean {
  const build = (opcoes.build ?? "").trim();
  const versao = (opcoes.versao ?? "").trim();
  const matchBuild = build.length > 0 && registro.builds.includes(build);
  const matchVersao = versao.length > 0 && registro.versoes.includes(versao);
  return matchBuild || matchVersao;
}

/**
 * Cliente HTTP de borda para verificação da faixa `production` na Google Play Developer API v3
 * e `READY_FOR_SALE` na App Store Connect API v1 com cache em Cloudflare KV.
 */
export class VerificadorLojasPublicacaoHttp implements InterfaceVerificadorLojasPublicacao {
  private readonly cfg: ConfiguracaoVerificadorLojasHttp;
  private readonly fetchImpl: typeof fetch;
  private readonly ttlSegundos: number;

  constructor(cfg: ConfiguracaoVerificadorLojasHttp) {
    this.cfg = cfg;
    const fetchBase = cfg.fetchImpl ?? globalThis.fetch.bind(globalThis);
    const timeoutMs = cfg.timeoutMs ?? TIMEOUT_LOJAS_HTTP_PADRAO_MS;
    this.fetchImpl = (input, init) =>
      fetchBase(input, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
      });
    this.ttlSegundos = cfg.ttlSegundos ?? 900;
  }

  private montarChaveKv(plataforma: PlataformaLojaMobile, identificadorApp: string): string {
    return `loja:producao:${plataforma}:${identificadorApp.trim().toLowerCase()}`;
  }

  private resolverAppStoreId(bundleId: string): string | null {
    const normalizado = bundleId.trim().toLowerCase();
    for (const [chave, valor] of Object.entries(this.cfg.appStoreIdsPorBundle ?? {})) {
      if (chave.trim().toLowerCase() === normalizado && valor.trim().length > 0) {
        return valor.trim();
      }
    }
    return null;
  }

  private possuiCredenciaisConfiguradas(
    plataforma: PlataformaLojaMobile,
    identificadorApp: string,
  ): boolean {
    if (plataforma === "android") {
      return Boolean(this.cfg.googlePlayServiceAccountJson?.trim());
    }
    return Boolean(
      this.cfg.appStoreKeyId?.trim() &&
        this.cfg.appStoreIssuerId?.trim() &&
        this.cfg.appStorePrivateKey?.trim() &&
        this.resolverAppStoreId(identificadorApp),
    );
  }

  private async lerCacheKv(chaveKv: string): Promise<DadosProducaoCacheKv | null> {
    if (!this.cfg.kvCache) {
      return null;
    }
    const bruto = await this.cfg.kvCache.get(chaveKv);
    if (!bruto) {
      return null;
    }
    try {
      const lido = JSON.parse(bruto) as DadosProducaoCacheKv;
      if (Array.isArray(lido.builds) && Array.isArray(lido.versoes)) {
        return lido;
      }
    } catch {
      // Cache inválido será sobrescrito pela consulta fresca à API da loja
    }
    return null;
  }

  private async consultarGooglePlayProducao(
    packageName: string,
  ): Promise<{ sucesso: true; dados: DadosProducaoCacheKv } | ResultadoVerificacaoLoja> {
    const credenciais = JSON.parse(this.cfg.googlePlayServiceAccountJson!) as {
      client_email?: string;
      private_key?: string;
    };
    if (!credenciais.client_email || !credenciais.private_key) {
      throw new Error("Service Account JSON do Google Play sem client_email ou private_key.");
    }

    const assertionJwt = await assinarJwtGoogleOauthRs256(
      credenciais.client_email,
      credenciais.private_key,
    );
    const resToken = await this.fetchImpl("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: assertionJwt,
      }).toString(),
    });
    if (!resToken.ok) {
      const detalhe = await resToken.text();
      return {
        sucesso: false,
        verificadoNaLoja: true,
        statusHttp: resToken.status,
        erro: `Falha OAuth Google Play (HTTP ${resToken.status}): ${detalhe}`,
      };
    }

    const { access_token: accessToken } = (await resToken.json()) as { access_token: string };
    const baseAppUrl =
      `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(packageName)}`;
    const cabecalhosAuth = {
      "Authorization": `Bearer ${accessToken}`,
      "Accept": "application/json",
    };

    const resEdit = await this.fetchImpl(`${baseAppUrl}/edits`, {
      method: "POST",
      headers: { ...cabecalhosAuth, "Content-Type": "application/json" },
      body: "{}",
    });
    if (!resEdit.ok) {
      const detalhe = await resEdit.text();
      return {
        sucesso: false,
        verificadoNaLoja: true,
        statusHttp: resEdit.status,
        erro: `Falha ao abrir edit Google Play (HTTP ${resEdit.status}): ${detalhe}`,
      };
    }

    const { id: editId } = (await resEdit.json()) as { id: string };
    const resTrack = await this.fetchImpl(
      `${baseAppUrl}/edits/${encodeURIComponent(editId)}/tracks/production`,
      { method: "GET", headers: cabecalhosAuth },
    );

    await this.fetchImpl(`${baseAppUrl}/edits/${encodeURIComponent(editId)}`, {
      method: "DELETE",
      headers: cabecalhosAuth,
    });

    if (!resTrack.ok) {
      const detalhe = await resTrack.text();
      return {
        sucesso: false,
        verificadoNaLoja: true,
        statusHttp: resTrack.status,
        erro: `Falha ao ler track production Google Play (HTTP ${resTrack.status}): ${detalhe}`,
      };
    }

    const dadosTrack = (await resTrack.json()) as {
      releases?: Array<{ status?: string; versionCodes?: Array<string | number> }>;
    };
    const buildsSet = new Set<string>();
    for (const rel of dadosTrack.releases ?? []) {
      if (rel.status === "completed" || rel.status === "inProgress") {
        for (const vc of rel.versionCodes ?? []) {
          buildsSet.add(String(vc).trim());
        }
      }
    }

    return {
      sucesso: true,
      dados: { builds: Array.from(buildsSet), versoes: [] },
    };
  }

  private async consultarAppStoreProducao(
    bundleId: string,
  ): Promise<{ sucesso: true; dados: DadosProducaoCacheKv } | ResultadoVerificacaoLoja> {
    const appId = this.resolverAppStoreId(bundleId)!;
    const jwt = await assinarJwtAppStoreEs256(
      this.cfg.appStoreKeyId!,
      this.cfg.appStoreIssuerId!,
      this.cfg.appStorePrivateKey!,
    );

    const url =
      `https://api.appstoreconnect.apple.com/v1/apps/${encodeURIComponent(appId)}/appStoreVersions?filter%5BappStoreState%5D=READY_FOR_SALE&include=build`;
    const resposta = await this.fetchImpl(url, {
      method: "GET",
      headers: {
        "Authorization": `Bearer ${jwt}`,
        "Accept": "application/json",
      },
    });

    if (!resposta.ok) {
      const detalhe = await resposta.text();
      return {
        sucesso: false,
        verificadoNaLoja: true,
        statusHttp: resposta.status,
        erro: `Falha App Store Connect (HTTP ${resposta.status}): ${detalhe}`,
      };
    }

    const corpo = (await resposta.json()) as {
      data?: Array<{ attributes?: { versionString?: string } }>;
      included?: Array<{ type?: string; attributes?: { version?: string } }>;
    };
    const versoes = new Set<string>();
    for (const item of corpo.data ?? []) {
      const ver = item.attributes?.versionString?.trim();
      if (ver) {
        versoes.add(ver);
      }
    }
    const builds = new Set<string>();
    for (const inc of corpo.included ?? []) {
      if (inc.type === "builds" && inc.attributes?.version?.trim()) {
        builds.add(inc.attributes.version.trim());
      }
    }

    return {
      sucesso: true,
      dados: {
        builds: Array.from(builds),
        versoes: Array.from(versoes),
      },
    };
  }

  async verificarBuildEmProducao(
    opcoes: OpcoesVerificarBuildProducaoLoja,
  ): Promise<ResultadoVerificacaoLoja> {
    const idLimpo = opcoes.identificadorApp.trim();
    if (!this.possuiCredenciaisConfiguradas(opcoes.plataforma, idLimpo)) {
      return {
        sucesso: true,
        verificadoNaLoja: false,
        statusHttp: 200,
      };
    }

    const chaveKv = this.montarChaveKv(opcoes.plataforma, idLimpo);
    const emCache = await this.lerCacheKv(chaveKv);
    if (emCache) {
      return {
        sucesso: true,
        verificadoNaLoja: true,
        emProducao: avaliarPresencaEmProducao(emCache, opcoes),
        origemCacheKv: true,
        statusHttp: 200,
      };
    }

    try {
      const consulta = opcoes.plataforma === "android"
        ? await this.consultarGooglePlayProducao(idLimpo)
        : await this.consultarAppStoreProducao(idLimpo);

      if (!("dados" in consulta)) {
        return consulta;
      }

      if (this.cfg.kvCache) {
        await this.cfg.kvCache.put(chaveKv, JSON.stringify(consulta.dados), {
          expirationTtl: this.ttlSegundos,
        });
      }

      return {
        sucesso: true,
        verificadoNaLoja: true,
        emProducao: avaliarPresencaEmProducao(consulta.dados, opcoes),
        origemCacheKv: false,
        statusHttp: 200,
      };
    } catch (erro: unknown) {
      const msg = erro instanceof Error ? erro.message : String(erro);
      return {
        sucesso: false,
        verificadoNaLoja: true,
        statusHttp: 0,
        erro: msg,
      };
    }
  }
}
