// SPDX-License-Identifier: MPL-2.0
// Copyright (C) 2026 Aresta Contributors

import { SessaoAtiva, MetadadosEditor, RespostaProxy } from "./tipos.ts";

const CARACTERES_BASE36 = "0123456789abcdefghijklmnopqrstuvwxyz";
const PADRAO_CODIGO_SESSAO_VALIDO = /^[0-9a-z]{4,32}$/;
const PADRAO_IPV4_PRIVADO_RFC1918 =
  /^(?:10(?:\.(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])){3}|172\.(?:1[6-9]|2[0-9]|3[0-1])(?:\.(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])){2}|192\.168(?:\.(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])){2})$/;
const PADRAO_URL_LOCAL_LIMPA = /^http:\/\/([0-9.]+):([0-9]+)\/?$/;

function ehIpv4PrivadoRfc1918(ip: unknown): ip is string {
  return typeof ip === "string" && PADRAO_IPV4_PRIVADO_RFC1918.test(ip.trim());
}

function ehPortaLocalValida(porta: unknown): porta is number {
  return typeof porta === "number" && Number.isInteger(porta) && porta >= 1024 && porta <= 65535;
}

export class GerenciadorSessao {
  private sessoes = new Map<string, SessaoAtiva>();
  private readonly tempoLimiteInatividadeMs = 30 * 60 * 1000; // 30 minutos
  public aoEncerrarSessao?: (sessao: SessaoAtiva, motivo: string, duracaoSegundos: number) => void;
  public aoAtualizarMetadados?: (sessao: SessaoAtiva) => void;

  /**
   * Sanitiza metadados de descoberta LAN anunciados pelo Editor Desktop, aceitando
   * estritamente endereços IPv4 privados RFC-1918 (`10.0.0.0/8`, `172.16.0.0/12`,
   * `192.168.0.0/16`) e portas não privilegiadas (`1024..65535`) sem caminho, query
   * ou credenciais. Qualquer endereço fora desse padrão é descartado para manter a
   * sessão operando com segurança pelo túnel `previa.arestaclimb.com`.
   */
  public sanitizarMetadadosEditor(metadadosBrutos: MetadadosEditor = {}): MetadadosEditor {
    const limpos: Record<string, any> = { ...metadadosBrutos };
    const urlCandidata = typeof limpos.urlLocal === "string" ? limpos.urlLocal.trim() : undefined;
    const ipCandidato = typeof limpos.ipLocal === "string" ? limpos.ipLocal.trim() : undefined;
    const portaCandidata = limpos.portaLocal;

    delete limpos.ipLocal;
    delete limpos.portaLocal;
    delete limpos.urlLocal;
    delete limpos.local_url;

    if (urlCandidata !== undefined) {
      const m = PADRAO_URL_LOCAL_LIMPA.exec(urlCandidata);
      if (m) {
        const ipExtraido = m[1];
        const portaExtraida = Number(m[2]);
        const ipCompativel = ipCandidato === undefined || ipCandidato === ipExtraido;
        const portaCompativel = portaCandidata === undefined || portaCandidata === portaExtraida;
        if (ehIpv4PrivadoRfc1918(ipExtraido) && ehPortaLocalValida(portaExtraida) && ipCompativel && portaCompativel) {
          limpos.ipLocal = ipExtraido;
          limpos.portaLocal = portaExtraida;
          limpos.urlLocal = `http://${ipExtraido}:${portaExtraida}`;
        }
      }
      return limpos as MetadadosEditor;
    }

    if (ipCandidato !== undefined && ehIpv4PrivadoRfc1918(ipCandidato)) {
      if (portaCandidata === undefined) {
        limpos.ipLocal = ipCandidato;
      } else if (ehPortaLocalValida(portaCandidata)) {
        limpos.ipLocal = ipCandidato;
        limpos.portaLocal = portaCandidata;
        limpos.urlLocal = `http://${ipCandidato}:${portaCandidata}`;
      }
    }

    return limpos as MetadadosEditor;
  }

  public normalizarCodigo(codigo: string): string {
    return codigo.replace(/[\s\-]+/g, "").toLowerCase();
  }

  /**
   * Valida se o código de sessão ou Pull Request informado na URL contém exclusivamente
   * caracteres alfanuméricos permitidos (`4..32` caracteres após remover hífens), impedindo
   * instanciar Durable Objects com chaves arbitrárias ou injetar HTML/JS na página de prévia.
   */
  public ehCodigoSessaoValido(codigo: string): boolean {
    if (!codigo || codigo.length > 48) return false;
    const limpo = codigo.trim();
    if (!/^[0-9a-zA-Z-]+$/.test(limpo)) return false;
    return PADRAO_CODIGO_SESSAO_VALIDO.test(this.normalizarCodigo(limpo));
  }

  private async calcularHashTicketSha256(ticket: string): Promise<string> {
    const buf = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(ticket),
    );
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  private static compararHexTempoConstante(a: string, b: string): boolean {
    if (a.length !== b.length || a.length === 0) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) {
      diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return diff === 0;
  }

  /**
   * Emite um ticket criptográfico opaco de uso único e curta duração (padrão 120s)
   * associado à sessão para autenticação do handshake WebSocket (`/ws`) sem expor
   * o JWT do Supabase na query string.
   */
  public async emitirTicketWs(
    codigo: string,
    ttlMs = 120_000,
  ): Promise<string | null> {
    const sessao = this.obterSessao(codigo);
    if (!sessao) return null;
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    const ticket = btoa(bin)
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    sessao.ticketWsHash = await this.calcularHashTicketSha256(ticket);
    sessao.ticketWsExpiraEm = Date.now() + Math.max(1000, ttlMs);
    return ticket;
  }

  /**
   * Valida e consome imediatamente um ticket WebSocket de uso único.
   * Retorna `true` apenas se o ticket corresponder ao hash armazenado e não tiver expirado.
   */
  public async consumirTicketWs(
    codigo: string,
    ticket: string,
  ): Promise<boolean> {
    const sessao = this.obterSessao(codigo);
    if (!sessao || !sessao.ticketWsHash || !sessao.ticketWsExpiraEm) {
      return false;
    }
    const expiraEm = sessao.ticketWsExpiraEm;
    const hashEsperado = sessao.ticketWsHash;
    if (Date.now() > expiraEm) {
      sessao.ticketWsHash = undefined;
      sessao.ticketWsExpiraEm = undefined;
      return false;
    }
    const hashRecebido = await this.calcularHashTicketSha256(ticket.trim());
    if (!GerenciadorSessao.compararHexTempoConstante(hashRecebido, hashEsperado)) {
      return false;
    }
    // Uso único: invalida o ticket imediatamente após consumo bem-sucedido
    sessao.ticketWsHash = undefined;
    sessao.ticketWsExpiraEm = undefined;
    return true;
  }

  public formatarCodigo(codigo: string): string {
    const norm = this.normalizarCodigo(codigo);
    if (norm.length >= 8) {
      return `${norm.substring(0, 4)}-${norm.substring(4)}`;
    }
    return norm;
  }

  public extrairNumeroPullRequest(codigo: string): number | null {
    const norm = this.normalizarCodigo(codigo);
    if (norm.length < 8) return null;
    const match = /^pr0*([1-9]\d*)$/.exec(norm);
    if (!match) return null;
    return parseInt(match[1], 10);
  }

  public ehCodigoPullRequest(codigo: string): boolean {
    return this.extrairNumeroPullRequest(codigo) !== null;
  }

  /**
   * Gera um código de sessão Base36 aleatório seguro e garantidamente único,
   * evitando o prefixo reservado "pr" de Pull Requests.
   */
  public gerarCodigoUnico(tamanho = 8): string {
    let codigo = "";
    let tentativas = 0;
    do {
      const bytes = new Uint8Array(tamanho);
      crypto.getRandomValues(bytes);
      codigo = Array.from(bytes)
        .map((b) => CARACTERES_BASE36[b % CARACTERES_BASE36.length])
        .join("");
      tentativas++;
    } while ((this.sessoes.has(codigo) || codigo.startsWith("pr")) && tentativas < 100);

    return codigo;
  }

  /**
   * Cria e reserva uma sessão autorizada no servidor.
   */
  public criarSessao(
    usuarioId: string,
    usuarioEmail: string,
    metadados: MetadadosEditor = {},
    ipOrigem?: string,
    userAgent?: string,
    idAuditoria?: string,
    codigoCustom?: string,
  ): SessaoAtiva {
    const codigo = codigoCustom ? this.normalizarCodigo(codigoCustom) : this.gerarCodigoUnico();
    const agora = Date.now();

    // Se o mesmo usuário já possui uma sessão ativa, encerra a anterior
    if (usuarioId) {
      for (const [cod, s] of Array.from(this.sessoes.entries())) {
        if (s.usuarioId === usuarioId) {
          this.removerSessao(cod, 1000, "Nova sessão iniciada pelo mesmo usuário");
        }
      }
    }

    if (this.sessoes.has(codigo)) {
      this.removerSessao(codigo, 1000, "Nova sessão sobrepôs a anterior");
    }

    const sessao: SessaoAtiva = {
      codigo,
      metadados: this.sanitizarMetadadosEditor(metadados),
      ouvintes: new Set(),
      criadoEm: agora,
      ultimoAcessoEm: agora,
      usuarioId,
      usuarioEmail,
      idAuditoria,
      ipOrigem,
      userAgent,
      requisicoesPendentes: new Map(),
    };

    this.sessoes.set(codigo, sessao);
    return sessao;
  }

  /**
   * Vincula ou registra a conexão WebSocket do editor à sessão.
   */
  public registrarSessao(codigo: string, socketEditor: WebSocket, metadados: MetadadosEditor = {}): SessaoAtiva {
    const normalizado = this.normalizarCodigo(codigo);
    let sessao = this.sessoes.get(normalizado);

    if (sessao) {
      sessao.socketEditor = socketEditor;
      sessao.metadados = this.mesclarMetadadosSanitizados(sessao.metadados, metadados);
      sessao.ultimoAcessoEm = Date.now();
    } else {
      sessao = {
        codigo: normalizado,
        socketEditor,
        metadados: this.sanitizarMetadadosEditor(metadados),
        ouvintes: new Set(),
        criadoEm: Date.now(),
        ultimoAcessoEm: Date.now(),
        requisicoesPendentes: new Map(),
      };
      this.sessoes.set(normalizado, sessao);
    }

    return sessao;
  }

  /**
   * Atualiza e sanitiza os metadados de uma sessão ativa (ex.: mensagem WebSocket `registro`).
   */
  public atualizarMetadados(codigo: string, novosMetadados: MetadadosEditor = {}): SessaoAtiva | undefined {
    const normalizado = this.normalizarCodigo(codigo);
    const sessao = this.sessoes.get(normalizado);
    if (!sessao) return undefined;
    sessao.metadados = this.mesclarMetadadosSanitizados(sessao.metadados, novosMetadados);
    sessao.ultimoAcessoEm = Date.now();
    this.aoAtualizarMetadados?.(sessao);
    return sessao;
  }

  private mesclarMetadadosSanitizados(atuais: MetadadosEditor, novos: MetadadosEditor): MetadadosEditor {
    const tocaLan = "ipLocal" in novos || "portaLocal" in novos || "urlLocal" in novos;
    if (!tocaLan) {
      return this.sanitizarMetadadosEditor({ ...atuais, ...novos });
    }
    const baseSemLan: Record<string, any> = { ...atuais };
    delete baseSemLan.ipLocal;
    delete baseSemLan.portaLocal;
    delete baseSemLan.urlLocal;
    delete baseSemLan.local_url;
    return this.sanitizarMetadadosEditor({ ...baseSemLan, ...novos });
  }

  public limparTodas(): void {
    this.sessoes.clear();
  }

  public obterSessao(codigo: string): SessaoAtiva | undefined {
    const normalizado = this.normalizarCodigo(codigo);
    const sessao = this.sessoes.get(normalizado);
    if (!sessao) return undefined;

    // Verifica expiração por inatividade
    if (Date.now() - sessao.ultimoAcessoEm > this.tempoLimiteInatividadeMs) {
      this.removerSessao(normalizado, 1000, "Sessão expirada por inatividade");
      return undefined;
    }

    sessao.ultimoAcessoEm = Date.now();
    return sessao;
  }

  public desconectarSocketEditor(codigo: string, toleranciaMs = 600000): void {
    const normalizado = this.normalizarCodigo(codigo);
    const sessao = this.sessoes.get(normalizado);
    if (!sessao) return;

    sessao.socketEditor = undefined;
    sessao.ultimoAcessoEm = Date.now();

    // Se não houver reconexão durante o período de tolerância, remove a sessão
    setTimeout(() => {
      const s = this.sessoes.get(normalizado);
      if (s && !s.socketEditor) {
        this.removerSessao(normalizado, 1000, "Editor não reconectou no tempo limite");
      }
    }, toleranciaMs);
  }

  public adicionarOuvinte(codigo: string, socketOuvinte: WebSocket): boolean {
    const sessao = this.obterSessao(codigo);
    if (!sessao) return false;

    sessao.ouvintes.add(socketOuvinte);
    return true;
  }

  public removerOuvinte(codigo: string, socketOuvinte: WebSocket): void {
    const sessao = this.sessoes.get(this.normalizarCodigo(codigo));
    if (sessao) {
      sessao.ouvintes.delete(socketOuvinte);
    }
  }

  public emitirEventoParaOuvintes(codigo: string, eventoPayload: any): void {
    const sessao = this.obterSessao(codigo);
    if (!sessao) return;

    const mensagem = JSON.stringify(eventoPayload);
    for (const ouvinte of sessao.ouvintes) {
      try {
        ouvinte.send(mensagem);
      } catch {
        sessao.ouvintes.delete(ouvinte);
      }
    }
  }

  public registrarRespostaProxy(codigo: string, resposta: RespostaProxy): boolean {
    const sessao = this.obterSessao(codigo);
    if (!sessao) return false;

    const callback = sessao.requisicoesPendentes.get(resposta.id);
    if (callback) {
      callback(resposta);
      sessao.requisicoesPendentes.delete(resposta.id);
      return true;
    }
    return false;
  }

  public removerSessao(codigo: string, codigoFechamento = 1000, motivo = "Sessão encerrada"): void {
    const normalizado = this.normalizarCodigo(codigo);
    const sessao = this.sessoes.get(normalizado);
    if (!sessao) return;

    const duracaoSegundos = Math.max(0, Math.round((Date.now() - sessao.criadoEm) / 1000));

    if (this.aoEncerrarSessao) {
      try {
        this.aoEncerrarSessao(sessao, motivo, duracaoSegundos);
      } catch (e) {
        console.warn(`Erro no callback aoEncerrarSessao: ${e}`);
      }
    }

    if (sessao.socketEditor) {
      try {
        sessao.socketEditor.close(codigoFechamento, motivo);
      } catch (erroFechamento) {
        console.warn("[Previa] Socket do editor já estava fechado ao encerrar sessão:", erroFechamento);
      }
    }

    for (const ouvinte of sessao.ouvintes) {
      try {
        ouvinte.close(codigoFechamento, motivo);
      } catch (erroOuvinte) {
        console.warn("[Previa] Socket de ouvinte já estava fechado ao encerrar sessão:", erroOuvinte);
      }
    }

    for (const [, callback] of sessao.requisicoesPendentes) {
      try {
        callback({
          id: "",
          status: 504,
          cabecalhos: { "content-type": "application/json" },
          corpoBase64: btoa(JSON.stringify({ erro: "Sessão encerrada antes da resposta" })),
        });
      } catch (erroCallback) {
        console.warn("[Previa] Callback de requisição pendente falhou ao encerrar sessão:", erroCallback);
      }
    }
    sessao.requisicoesPendentes.clear();
    this.sessoes.delete(normalizado);
  }

  public quantidadeSessoesAtivas(): number {
    return this.sessoes.size;
  }
}
