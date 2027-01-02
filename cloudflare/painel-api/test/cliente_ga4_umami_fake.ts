// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Biblioteca Fake determinística do cliente live de Analytics
 * (GA4 Data API `/v1beta/` + Umami Web) do Worker `aresta-painel-api`.
 */

import type {
  RespostaAnalyticsCroqui,
  RespostaAnalyticsPanorama,
} from "../../../aresta_api/openapi/generated/ts/painel.ts";
import type {
  InterfaceClienteAnalyticsPainel,
  ParametrosConsultaAnalyticsInterno,
} from "../src/cliente_ga4_umami.ts";

/**
 * Fake determinístico em memória para testes do roteador e jornada ponta a ponta
 * sem dependência de rede externa contra Google Analytics 4 ou Umami.
 */
export class ClienteAnalyticsPainelFake implements InterfaceClienteAnalyticsPainel {
  public erroForcado: string | null = null;
  public latenciaPendenteCadastroGa4 = true;
  public fonteGa4Indisponivel: string | null = null;
  public umamiErro: string | null = null;
  public umamiArestaCcErro: string | null = null;
  public chamadasPanorama: ParametrosConsultaAnalyticsInterno[] = [];
  public chamadasCroqui: Array<{
    croquiId: string;
    params: ParametrosConsultaAnalyticsInterno;
  }> = [];

  public consultarPanorama(
    params: ParametrosConsultaAnalyticsInterno,
  ): Promise<RespostaAnalyticsPanorama> {
    this.chamadasPanorama.push({ ...params });
    if (this.erroForcado) {
      return Promise.reject(new Error(this.erroForcado));
    }

    const fator = params.normalizarHistorico ? 1 : 2;
    return Promise.resolve({
      inicio: params.inicio,
      fim: params.fim,
      historico_normalizado: params.normalizarHistorico,
      latencia_pendente_cadastro_ga4: this.latenciaPendenteCadastroGa4,
      fonte_ga4_indisponivel: this.fonteGa4Indisponivel,
      umami_web: this.umamiErro
        ? null
        : {
          pageviews: 420,
          visitantes: 190,
          visitas: 230,
          rejeicoes: 75,
          tempo_total_segundos: 9800,
          paginas_principais: [
            { chave: "/", rotulo: "/", valor: 250, percentual: 59.5 },
          ],
          paises_principais: [
            { chave: "BR", rotulo: "BR", valor: 390, percentual: 92.9 },
          ],
        },
      umami_erro: this.umamiErro,
      umami_aresta_cc: this.umamiArestaCcErro
        ? null
        : {
          pageviews: 140,
          visitantes: 95,
          visitas: 110,
          rejeicoes: 30,
          tempo_total_segundos: 1200,
          paginas_principais: [
            { chave: "/c/br_mg_cipo", rotulo: "/c/br_mg_cipo", valor: 90, percentual: 64.3 },
          ],
          paises_principais: [
            { chave: "BR", rotulo: "BR", valor: 130, percentual: 92.9 },
          ],
        },
      umami_aresta_cc_erro: this.umamiArestaCcErro,
      escaladores_ativos: { valor_atual: 180, valor_anterior: 150, variacao_pct: 20 },
      tempo_sessao_segundos: { valor_atual: 215, valor_anterior: 200, variacao_pct: 7.5 },
      eventos_por_sessao: { valor_atual: 7.4, valor_anterior: 7.0, variacao_pct: 5.7 },
      croquis_abertos: {
        valor_atual: 120 * fator,
        valor_anterior: 100 * fator,
        variacao_pct: 20,
      },
      setores_visualizados: {
        valor_atual: 90 * fator,
        valor_anterior: 80 * fator,
        variacao_pct: 12.5,
      },
      escaladas_consultadas: {
        valor_atual: 60 * fator,
        valor_anterior: 50 * fator,
        variacao_pct: 20,
      },
      sessoes_por_dia: [{ data: params.fim, valor: 45 }],
      picos_mais_acessados: [
        {
          id_croqui: "br_mg_cipo",
          rotulo: "Serra do Cipó",
          sessoes: 60,
          aberturas: 75 * fator,
          percentual_sessoes: 60,
        },
      ],
      novos_escaladores_por_dia: [{ data: params.fim, valor: 14 }],
      distribuicao_plataforma: [
        { chave: "Android", rotulo: "Android", valor: 140, percentual: 77.8 },
        { chave: "iOS", rotulo: "iOS", valor: 40, percentual: 22.2 },
      ],
      distribuicao_versao_por_dia: [
        { data: params.fim, usuarios_por_versao: { "0.7.4": 120, "0.7.3": 60 } },
      ],
      uso_por_aba: [
        { chave: "inicio", rotulo: "inicio", valor: 180, percentual: 60 },
        { chave: "explorar", rotulo: "explorar", valor: 120, percentual: 40 },
      ],
      aberturas_online_vs_offline: [
        { chave: "offline", rotulo: "offline", valor: 70 * fator, percentual: 58.3 },
        { chave: "online", rotulo: "online", valor: 50 * fator, percentual: 41.7 },
      ],
      origens_home: [
        {
          chave: "home_salvos_offline",
          rotulo: "home_salvos_offline",
          valor: 45 * fator,
          percentual: 100,
        },
      ],
      latencia_por_tier: this.latenciaPendenteCadastroGa4
        ? []
        : [{ tier_dispositivo: "medio", media_ms: 142.5, amostras: 40 }],
    });
  }

  public consultarCroqui(
    croquiId: string,
    params: ParametrosConsultaAnalyticsInterno,
  ): Promise<RespostaAnalyticsCroqui> {
    this.chamadasCroqui.push({ croquiId, params: { ...params } });
    if (this.erroForcado) {
      return Promise.reject(new Error(this.erroForcado));
    }

    const fator = params.normalizarHistorico ? 1 : 2;
    return Promise.resolve({
      croqui_id: croquiId,
      nome_croqui: croquiId === "br_mg_cipo" ? "Serra do Cipó" : croquiId,
      inicio: params.inicio,
      fim: params.fim,
      historico_normalizado: params.normalizarHistorico,
      fonte_ga4_indisponivel: this.fonteGa4Indisponivel,
      escaladores_no_pico: { valor_atual: 40, valor_anterior: 32, variacao_pct: 25 },
      tempo_engajamento_medio_segundos: {
        valor_atual: 135,
        valor_anterior: 120,
        variacao_pct: 12.5,
      },
      acoes_por_visita: {
        valor_atual: 3.5 * fator,
        valor_anterior: 3.0 * fator,
        variacao_pct: 16.7,
      },
      acessos_ao_croqui: {
        valor_atual: 50 * fator,
        valor_anterior: 40 * fator,
        variacao_pct: 25,
      },
      setores_explorados: {
        valor_atual: 30 * fator,
        valor_anterior: 25 * fator,
        variacao_pct: 20,
      },
      escaladas_consultadas: {
        valor_atual: 25 * fator,
        valor_anterior: 20 * fator,
        variacao_pct: 25,
      },
      top_setores: [
        { chave: "Setor Gruta", rotulo: "Setor Gruta", valor: 20 * fator, percentual: 100 },
      ],
      top_escaladas: [
        { chave: "Via Clássica", rotulo: "Via Clássica", valor: 15 * fator, percentual: 100 },
      ],
      sessoes_por_dia: [{ data: params.fim, valor: 12 }],
      downloads_offline_por_dia: [{ data: params.fim, valor: 5 }],
      online_vs_offline: [
        { chave: "offline", rotulo: "offline", valor: 30 * fator, percentual: 60 },
        { chave: "online", rotulo: "online", valor: 20 * fator, percentual: 40 },
      ],
      origens_descoberta: [
        { chave: "explorar", rotulo: "explorar", valor: 30 * fator, percentual: 60 },
        { chave: "home_salvos_offline", rotulo: "home_salvos_offline", valor: 20 * fator, percentual: 40 },
      ],
    });
  }
}
