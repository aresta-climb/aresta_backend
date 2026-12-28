// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Cliente OAuth 2.0 (`drive.file`) compartilhado para a Google Drive API v3 (utilizado pela
 * camada fria do Data Lake `PEA-0040` e pelos backups criptografados `PMA-0058`, sempre sob
 * credenciais isoladas por aplicativo OAuth).
 *
 * Garantias de protocolo e integridade:
 * - Troca `refresh_token` por `access_token` com renovação preventiva `-60s` e sem jamais
 *   expor `client_secret`, `refresh_token` ou `access_token` em logs/exceções.
 * - Todas as consultas `files.list` escapam `\` e `'`, impõem `trashed = false` e filtram
 *   explicitamente `mimeType`, falhando Fail-Fast em duplicatas ativas homônimas.
 * - Upload *resumable* multi-chunk (`redirect: "manual"`, `308 -> 200`, `PATCH` sem `parents`)
 *   e verificação estrita `sha256Checksum === sha256Esperado`.
 */

export const MIME_PASTA_GOOGLE_DRIVE = "application/vnd.google-apps.folder";

/** Metadados verificados devolvidos pela Google Drive API v3 (`fields=id,name,size,sha256Checksum`). */
export interface MetadadosArquivoDrive {
  id: string;
  name: string;
  tamanhoBytes: number;
  sha256Checksum: string | null;
}

/** Parâmetros de upload resumable com verificação criptográfica obrigatória de SHA-256. */
export interface RequisicaoUploadDrive {
  pastaPaiId: string;
  nomeArquivo: string;
  contentType: string;
  bytes: Uint8Array;
  sha256Esperado: string;
}

/** Contrato da camada de persistência no Google Drive (OAuth 2.0 `drive.file`). */
export interface InterfaceClienteGoogleDrive {
  criarPastaRaiz(nomePasta: string): Promise<MetadadosArquivoDrive>;
  garantirPasta(
    pastaPaiId: string,
    segmentosCaminho: ReadonlyArray<string>,
  ): Promise<string>;
  buscarArquivoPorNome(
    pastaPaiId: string,
    nomeArquivo: string,
  ): Promise<MetadadosArquivoDrive | null>;
  listarArquivosEmPasta(
    pastaPaiId: string,
  ): Promise<MetadadosArquivoDrive[]>;
  baixarArquivo(fileId: string): Promise<Uint8Array>;
  moverArquivo(
    fileId: string,
    pastaOrigemId: string,
    pastaDestinoId: string,
  ): Promise<void>;
  excluirArquivoDefinitivamente(fileId: string): Promise<void>;
  enviarArquivoResumable(
    req: RequisicaoUploadDrive,
  ): Promise<MetadadosArquivoDrive>;
}

export const URL_OAUTH_TOKEN_GOOGLE = "https://oauth2.googleapis.com/token";
export const URL_BASE_DRIVE_API_V3 = "https://www.googleapis.com/drive/v3";
export const URL_BASE_DRIVE_UPLOAD_V3 =
  "https://www.googleapis.com/upload/drive/v3";
export const TAMANHO_BLOCO_RESUMABLE_PADRAO_BYTES = 8 * 1024 * 1024; // 8 MiB (múltiplo de 256 KiB)
export const TIMEOUT_DRIVE_PADRAO_MS = 60_000;

export interface OpcoesClienteGoogleDrive {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  urlTokenOAuth?: string;
  urlBaseApi?: string;
  urlBaseUpload?: string;
  tamanhoBlocoBytes?: number;
  timeoutMs?: number;
  relogio?: () => Date;
  fetchFn?: typeof fetch;
}

interface RespostaArquivoDriveApi {
  id?: string;
  name?: string;
  size?: string | number;
  sha256Checksum?: string;
}

function escaparLiteralQueryDrive(valor: string): string {
  return valor.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

function converterMetadadosDrive(
  item: RespostaArquivoDriveApi,
): MetadadosArquivoDrive {
  if (!item.id || !item.name) {
    throw new Error("Resposta da Google Drive API v3 sem id ou name.");
  }
  const tamanho = typeof item.size === "number"
    ? item.size
    : Number(item.size ?? "0");
  return {
    id: item.id,
    name: item.name,
    tamanhoBytes: Number.isFinite(tamanho) ? tamanho : 0,
    sha256Checksum: typeof item.sha256Checksum === "string" &&
        item.sha256Checksum.trim().length > 0
      ? item.sha256Checksum.trim().toLowerCase()
      : null,
  };
}

/** Cliente de produção da Google Drive API v3 autenticado via OAuth 2.0 `refresh_token`. */
export class ClienteGoogleDriveOAuth implements InterfaceClienteGoogleDrive {
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly refreshToken: string;
  private readonly urlTokenOAuth: string;
  private readonly urlBaseApi: string;
  private readonly urlBaseUpload: string;
  private readonly tamanhoBlocoBytes: number;
  private readonly timeoutMs: number;
  private readonly relogio: () => Date;
  private readonly fetchFn: typeof fetch;
  private tokenEmCache: { valor: string; expiraEmMs: number } | null = null;

  constructor(opcoes: OpcoesClienteGoogleDrive) {
    const clientId = opcoes.clientId.trim();
    const clientSecret = opcoes.clientSecret.trim();
    const refreshToken = opcoes.refreshToken.trim();
    if (!clientId || !clientSecret || !refreshToken) {
      throw new Error(
        "Credenciais OAuth 2.0 do Google Drive incompletas (clientId, clientSecret e refreshToken são obrigatórios).",
      );
    }
    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.refreshToken = refreshToken;
    this.urlTokenOAuth = (opcoes.urlTokenOAuth ?? URL_OAUTH_TOKEN_GOOGLE)
      .replace(/\/+$/, "");
    this.urlBaseApi = (opcoes.urlBaseApi ?? URL_BASE_DRIVE_API_V3).replace(
      /\/+$/,
      "",
    );
    this.urlBaseUpload = (opcoes.urlBaseUpload ?? URL_BASE_DRIVE_UPLOAD_V3)
      .replace(/\/+$/, "");
    this.tamanhoBlocoBytes = opcoes.tamanhoBlocoBytes ??
      TAMANHO_BLOCO_RESUMABLE_PADRAO_BYTES;
    this.timeoutMs = opcoes.timeoutMs ?? TIMEOUT_DRIVE_PADRAO_MS;
    this.relogio = opcoes.relogio ?? (() => new Date());
    this.fetchFn = opcoes.fetchFn ?? fetch;
  }

  private async obterAccessToken(): Promise<string> {
    const agoraMs = this.relogio().getTime();
    if (this.tokenEmCache && agoraMs < this.tokenEmCache.expiraEmMs - 60_000) {
      return this.tokenEmCache.valor;
    }

    const corpo = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: this.clientId,
      client_secret: this.clientSecret,
      refresh_token: this.refreshToken,
    });
    const resp = await this.fetchFn(this.urlTokenOAuth, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: corpo.toString(),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!resp.ok) {
      await resp.body?.cancel();
      throw new Error(
        `Falha ao renovar access_token OAuth 2.0 do Google Drive: HTTP ${resp.status}.`,
      );
    }
    const json = (await resp.json()) as {
      access_token?: string;
      expires_in?: number;
    };
    if (
      !json.access_token ||
      typeof json.expires_in !== "number" ||
      !Number.isFinite(json.expires_in) ||
      json.expires_in <= 0
    ) {
      throw new Error(
        "Resposta OAuth 2.0 do Google Drive sem access_token ou expires_in válido.",
      );
    }
    this.tokenEmCache = {
      valor: json.access_token,
      expiraEmMs: agoraMs + json.expires_in * 1000,
    };
    return json.access_token;
  }

  private async listarPorNomeEPai(
    pastaPaiId: string,
    nome: string,
    ehPasta: boolean,
  ): Promise<MetadadosArquivoDrive | null> {
    const token = await this.obterAccessToken();
    const nomeEsc = escaparLiteralQueryDrive(nome);
    const paiEsc = escaparLiteralQueryDrive(pastaPaiId);
    const filtroMime = ehPasta
      ? `mimeType = '${MIME_PASTA_GOOGLE_DRIVE}'`
      : `mimeType != '${MIME_PASTA_GOOGLE_DRIVE}'`;
    const q =
      `name = '${nomeEsc}' and '${paiEsc}' in parents and ${filtroMime} and trashed = false`;
    const params = new URLSearchParams({
      q,
      fields: "files(id,name,size,sha256Checksum)",
      pageSize: "10",
    });

    const resp = await this.fetchFn(
      `${this.urlBaseApi}/files?${params.toString()}`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(this.timeoutMs),
      },
    );
    if (!resp.ok) {
      const txt = await resp.text();
      throw new Error(
        `Google Drive files.list falhou para '${nome}': HTTP ${resp.status} ${txt}`,
      );
    }
    const json = (await resp.json()) as { files?: RespostaArquivoDriveApi[] };
    const lista = Array.isArray(json.files) ? json.files : [];
    if (lista.length === 0) return null;
    if (lista.length > 1) {
      throw new Error(
        `Itens ativos duplicados no Google Drive para '${nome}' na pasta '${pastaPaiId}' (${lista.length} encontrados).`,
      );
    }
    return converterMetadadosDrive(lista[0]);
  }

  private async criarPasta(
    pastaPaiId: string,
    nomePasta: string,
  ): Promise<MetadadosArquivoDrive> {
    const token = await this.obterAccessToken();
    const corpo: Record<string, unknown> = {
      name: nomePasta,
      mimeType: MIME_PASTA_GOOGLE_DRIVE,
    };
    if (pastaPaiId !== "root") {
      corpo.parents = [pastaPaiId];
    }
    const resp = await this.fetchFn(
      `${this.urlBaseApi}/files?fields=id,name`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json; charset=utf-8",
        },
        body: JSON.stringify(corpo),
        signal: AbortSignal.timeout(this.timeoutMs),
      },
    );
    if (!resp.ok) {
      const txt = await resp.text();
      throw new Error(
        `Google Drive falhou ao criar pasta '${nomePasta}': HTTP ${resp.status} ${txt}`,
      );
    }
    return converterMetadadosDrive(
      (await resp.json()) as RespostaArquivoDriveApi,
    );
  }

  public async criarPastaRaiz(
    nomePasta: string,
  ): Promise<MetadadosArquivoDrive> {
    const existente = await this.listarPorNomeEPai("root", nomePasta, true);
    if (existente) return existente;
    return await this.criarPasta("root", nomePasta);
  }

  public async garantirPasta(
    pastaPaiId: string,
    segmentosCaminho: ReadonlyArray<string>,
  ): Promise<string> {
    let atual = pastaPaiId;
    for (const seg of segmentosCaminho) {
      const existente = await this.listarPorNomeEPai(atual, seg, true);
      if (existente) {
        atual = existente.id;
      } else {
        const criada = await this.criarPasta(atual, seg);
        atual = criada.id;
      }
    }
    return atual;
  }

  public buscarArquivoPorNome(
    pastaPaiId: string,
    nomeArquivo: string,
  ): Promise<MetadadosArquivoDrive | null> {
    return this.listarPorNomeEPai(pastaPaiId, nomeArquivo, false);
  }

  public async listarArquivosEmPasta(
    pastaPaiId: string,
  ): Promise<MetadadosArquivoDrive[]> {
    const pai = pastaPaiId.trim();
    if (!pai) {
      throw new Error("pastaPaiId é obrigatório para listar arquivos no Google Drive.");
    }
    const paiEsc = escaparLiteralQueryDrive(pai);
    const q =
      `'${paiEsc}' in parents and mimeType != '${MIME_PASTA_GOOGLE_DRIVE}' and trashed = false`;
    const resultados: MetadadosArquivoDrive[] = [];
    let pageToken: string | undefined;

    while (true) {
      const token = await this.obterAccessToken();
      const params = new URLSearchParams({
        q,
        fields: "nextPageToken,files(id,name,size,sha256Checksum)",
        pageSize: "100",
      });
      if (pageToken) {
        params.set("pageToken", pageToken);
      }
      const resp = await this.fetchFn(
        `${this.urlBaseApi}/files?${params.toString()}`,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(this.timeoutMs),
        },
      );
      if (!resp.ok) {
        const txt = await resp.text();
        throw new Error(
          `Google Drive files.list falhou para pasta '${pai}': HTTP ${resp.status} ${txt}`,
        );
      }
      const json = (await resp.json()) as {
        files?: RespostaArquivoDriveApi[];
        nextPageToken?: string;
      };
      const lista = Array.isArray(json.files) ? json.files : [];
      for (const item of lista) {
        resultados.push(converterMetadadosDrive(item));
      }
      if (!json.nextPageToken) break;
      pageToken = json.nextPageToken;
    }

    return resultados;
  }

  public async baixarArquivo(fileId: string): Promise<Uint8Array> {
    const id = fileId.trim();
    if (!id) {
      throw new Error("fileId é obrigatório para baixar arquivo do Google Drive.");
    }
    const token = await this.obterAccessToken();
    const resp = await this.fetchFn(
      `${this.urlBaseApi}/files/${encodeURIComponent(id)}?alt=media`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          "Accept-Encoding": "identity",
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      },
    );
    if (!resp.ok) {
      const txt = await resp.text();
      throw new Error(
        `Google Drive falhou ao baixar arquivo '${id}': HTTP ${resp.status} ${txt}`,
      );
    }
    return new Uint8Array(await resp.arrayBuffer());
  }

  public async moverArquivo(
    fileId: string,
    pastaOrigemId: string,
    pastaDestinoId: string,
  ): Promise<void> {
    const id = fileId.trim();
    const origem = pastaOrigemId.trim();
    const destino = pastaDestinoId.trim();
    if (!id || !origem || !destino) {
      throw new Error(
        "fileId, pastaOrigemId e pastaDestinoId são obrigatórios para mover arquivo no Google Drive.",
      );
    }
    const token = await this.obterAccessToken();
    const params = new URLSearchParams({
      addParents: destino,
      removeParents: origem,
      fields: "id,parents",
    });
    const resp = await this.fetchFn(
      `${this.urlBaseApi}/files/${encodeURIComponent(id)}?${params.toString()}`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json; charset=utf-8",
        },
        body: "{}",
        signal: AbortSignal.timeout(this.timeoutMs),
      },
    );
    if (!resp.ok) {
      const txt = await resp.text();
      throw new Error(
        `Google Drive falhou ao mover arquivo '${id}': HTTP ${resp.status} ${txt}`,
      );
    }
    await resp.body?.cancel();
  }

  public async excluirArquivoDefinitivamente(fileId: string): Promise<void> {
    const id = fileId.trim();
    if (!id) {
      throw new Error(
        "fileId é obrigatório para excluir definitivamente arquivo no Google Drive.",
      );
    }
    const token = await this.obterAccessToken();
    const resp = await this.fetchFn(
      `${this.urlBaseApi}/files/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(this.timeoutMs),
      },
    );
    if (!resp.ok) {
      const txt = await resp.text();
      throw new Error(
        `Google Drive falhou ao excluir definitivamente arquivo '${id}': HTTP ${resp.status} ${txt}`,
      );
    }
    await resp.body?.cancel();
  }

  public async enviarArquivoResumable(
    req: RequisicaoUploadDrive,
  ): Promise<MetadadosArquivoDrive> {
    const esperado = req.sha256Esperado.trim().toLowerCase();
    const existente = await this.buscarArquivoPorNome(
      req.pastaPaiId,
      req.nomeArquivo,
    );
    if (existente && existente.sha256Checksum === esperado) {
      return existente;
    }

    const token = await this.obterAccessToken();
    const campos = "id,name,size,sha256Checksum";
    const urlInicio = existente
      ? `${this.urlBaseUpload}/files/${
        encodeURIComponent(existente.id)
      }?uploadType=resumable&fields=${campos}`
      : `${this.urlBaseUpload}/files?uploadType=resumable&fields=${campos}`;
    // Drive API v3 proíbe `parents` em PATCH; só envia `parents` no POST de criação
    const metadados = existente
      ? { name: req.nomeArquivo }
      : { name: req.nomeArquivo, parents: [req.pastaPaiId] };

    const respInicio = await this.fetchFn(urlInicio, {
      method: existente ? "PATCH" : "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=utf-8",
        "X-Upload-Content-Type": req.contentType,
        "X-Upload-Content-Length": String(req.bytes.byteLength),
      },
      body: JSON.stringify(metadados),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!respInicio.ok) {
      const txt = await respInicio.text();
      throw new Error(
        `Google Drive falhou ao iniciar sessão resumable de '${req.nomeArquivo}': HTTP ${respInicio.status} ${txt}`,
      );
    }
    const urlSessao = respInicio.headers.get("location");
    await respInicio.body?.cancel();
    if (!urlSessao) {
      throw new Error(
        `Google Drive omitiu cabeçalho Location na sessão resumable de '${req.nomeArquivo}'.`,
      );
    }

    const total = req.bytes.byteLength;
    let respostaFinal: Response | null = null;
    if (total === 0) {
      respostaFinal = await this.fetchFn(urlSessao, {
        method: "PUT",
        headers: {
          "Content-Type": req.contentType,
          "Content-Length": "0",
        },
        body: new Uint8Array(0),
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } else {
      let inicio = 0;
      while (inicio < total) {
        const fimExclusivo = Math.min(total, inicio + this.tamanhoBlocoBytes);
        const pedaco = req.bytes.subarray(inicio, fimExclusivo);
        const respBloco = await this.fetchFn(urlSessao, {
          method: "PUT",
          headers: {
            "Content-Type": req.contentType,
            "Content-Range": `bytes ${inicio}-${fimExclusivo - 1}/${total}`,
          },
          body: new Uint8Array(pedaco),
          redirect: "manual",
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (respBloco.status === 308 && fimExclusivo < total) {
          await respBloco.body?.cancel();
          inicio = fimExclusivo;
          continue;
        }
        respostaFinal = respBloco;
        break;
      }
    }

    if (!respostaFinal || !respostaFinal.ok) {
      const status = respostaFinal?.status ?? 0;
      const txt = respostaFinal ? await respostaFinal.text() : "sem resposta";
      throw new Error(
        `Google Drive falhou no upload resumable de '${req.nomeArquivo}': HTTP ${status} ${txt}`,
      );
    }

    const metaFinal = converterMetadadosDrive(
      (await respostaFinal.json()) as RespostaArquivoDriveApi,
    );
    if (!metaFinal.sha256Checksum) {
      throw new Error(
        `Google Drive omitiu sha256Checksum na resposta final do upload de '${req.nomeArquivo}'.`,
      );
    }
    if (metaFinal.sha256Checksum !== esperado) {
      throw new Error(
        `Divergência de SHA-256 no upload de '${req.nomeArquivo}': esperado ${esperado}, Drive retornou ${metaFinal.sha256Checksum}.`,
      );
    }
    return metaFinal;
  }
}
