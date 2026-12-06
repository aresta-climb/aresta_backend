// SPDX-License-Identifier: MPL-2.0
// Copyright (C) 2026 Aresta Contributors

/**
 * Plataforma de loja móvel consultada para verificar disponibilidade em produção.
 */
export type PlataformaLojaMobile = "android" | "ios";

/**
 * Parâmetros para consultar se um build/versão de aplicativo móvel já está ativo em produção na loja oficial.
 */
export interface OpcoesVerificarBuildProducaoLoja {
  plataforma: PlataformaLojaMobile;
  identificadorApp: string;
  build?: string;
  versao?: string;
}

/**
 * Resultado determinístico da verificação de publicação em produção nas lojas mobile.
 */
export interface ResultadoVerificacaoLoja {
  sucesso: boolean;
  verificadoNaLoja: boolean;
  emProducao?: boolean;
  origemCacheKv?: boolean;
  statusHttp: number;
  erro?: string;
}

/**
 * Contrato de fronteira para verificação de builds publicados na faixa `production` (Google Play)
 * ou `READY_FOR_SALE` (App Store Connect).
 */
export interface InterfaceVerificadorLojasPublicacao {
  verificarBuildEmProducao(
    opcoes: OpcoesVerificarBuildProducaoLoja,
  ): Promise<ResultadoVerificacaoLoja>;
}

interface RegistroProducaoFake {
  builds: Set<string>;
  versoes: Set<string>;
}

/**
 * Implementação Fake determinística em memória do verificador de publicação em lojas mobile.
 */
export class VerificadorLojasPublicacaoFake implements InterfaceVerificadorLojasPublicacao {
  public readonly consultasRealizadas: OpcoesVerificarBuildProducaoLoja[] = [];
  private readonly registrosPorChave = new Map<string, RegistroProducaoFake>();
  public deveFalhar = false;
  public statusFalha = 503;
  public mensagemFalha = "API da loja móvel indisponível";

  private montarChave(plataforma: PlataformaLojaMobile, identificadorApp: string): string {
    return `${plataforma}:${identificadorApp.trim().toLowerCase()}`;
  }

  registrarBuildsProducao(
    plataforma: PlataformaLojaMobile,
    identificadorApp: string,
    dados: { builds?: string[]; versoes?: string[] },
  ): void {
    const chave = this.montarChave(plataforma, identificadorApp);
    this.registrosPorChave.set(chave, {
      builds: new Set((dados.builds ?? []).map((b) => b.trim()).filter(Boolean)),
      versoes: new Set((dados.versoes ?? []).map((v) => v.trim()).filter(Boolean)),
    });
  }

  async verificarBuildEmProducao(
    opcoes: OpcoesVerificarBuildProducaoLoja,
  ): Promise<ResultadoVerificacaoLoja> {
    this.consultasRealizadas.push({ ...opcoes });

    if (this.deveFalhar) {
      return {
        sucesso: false,
        verificadoNaLoja: true,
        statusHttp: this.statusFalha,
        erro: this.mensagemFalha,
      };
    }

    const chave = this.montarChave(opcoes.plataforma, opcoes.identificadorApp);
    const registro = this.registrosPorChave.get(chave);
    if (!registro) {
      return {
        sucesso: true,
        verificadoNaLoja: false,
        statusHttp: 200,
      };
    }

    const buildNormalizado = (opcoes.build ?? "").trim();
    const versaoNormalizada = (opcoes.versao ?? "").trim();
    const matchBuild = buildNormalizado.length > 0 && registro.builds.has(buildNormalizado);
    const matchVersao = versaoNormalizada.length > 0 && registro.versoes.has(versaoNormalizada);

    return {
      sucesso: true,
      verificadoNaLoja: true,
      emProducao: matchBuild || matchVersao,
      statusHttp: 200,
    };
  }

  limpar(): void {
    this.consultasRealizadas.length = 0;
    this.registrosPorChave.clear();
    this.deveFalhar = false;
    this.statusFalha = 503;
    this.mensagemFalha = "API da loja móvel indisponível";
  }
}
