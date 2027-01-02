// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import { RelatorSentryFake } from "../../../supabase/functions/compartilhado/relator_sentry_fake.ts";
import { ProvedorTokenGoogle } from "../src/autenticacao_google.ts";
import {
  calcularPeriodoAnterior,
  calcularScorecard,
  ClienteGa4UmamiHttp,
  ehVersaoDuplicadaGa4,
  extrairNumeroUmami,
} from "../src/cliente_ga4_umami.ts";
import { CacheVolatilPainelFake } from "./cliente_sentry_api_fake.ts";

Deno.test("cliente_ga4_umami: ehVersaoDuplicadaGa4 identifica exatamente 0.6.* e 0.7.0-0.7.3", () => {
  assertEquals(ehVersaoDuplicadaGa4("0.6.0"), true);
  assertEquals(ehVersaoDuplicadaGa4("0.6.12+45"), true);
  assertEquals(ehVersaoDuplicadaGa4("0.7.0"), true);
  assertEquals(ehVersaoDuplicadaGa4("0.7.3"), true);
  assertEquals(ehVersaoDuplicadaGa4("0.7.3+99"), true);

  assertEquals(ehVersaoDuplicadaGa4("0.7.4"), false);
  assertEquals(ehVersaoDuplicadaGa4("0.7.10"), false);
  assertEquals(ehVersaoDuplicadaGa4("0.7.30"), false);
  assertEquals(ehVersaoDuplicadaGa4("0.8.0"), false);
  assertEquals(ehVersaoDuplicadaGa4("1.0.0"), false);
  assertEquals(ehVersaoDuplicadaGa4(""), false);
});

Deno.test("cliente_ga4_umami: calcularPeriodoAnterior, calcularScorecard e extrairNumeroUmami (v2.x e v2.15+)", () => {
  assertEquals(calcularPeriodoAnterior("2026-12-10", "2026-12-19"), {
    inicioAnterior: "2026-11-30",
    fimAnterior: "2026-12-09",
  });
  assertEquals(calcularScorecard(120, 100), {
    valor_atual: 120,
    valor_anterior: 100,
    variacao_pct: 20,
  });
  assertEquals(calcularScorecard(50, 0), {
    valor_atual: 50,
    valor_anterior: 0,
    variacao_pct: null,
  });
  assertEquals(extrairNumeroUmami({ value: 42 }), 42);
  assertEquals(extrairNumeroUmami(99), 99);
  assertEquals(extrairNumeroUmami(null), 0);
});

Deno.test("cliente_ga4_umami: Panorama divide batchRunReports em lotes <= 5, aplica normalizacao 2x->1x, trata 400 de latencia e integra Umami v2.15+", async () => {
  const tamanhosLotes: number[] = [];
  const urlsChamadas: string[] = [];
  const cache = new CacheVolatilPainelFake();
  const relatorSentry = new RelatorSentryFake();

  const fetchMock: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    urlsChamadas.push(url);

    if (url === "https://oauth2.googleapis.com/token") {
      return Promise.resolve(
        new Response(JSON.stringify({ access_token: "tok-ga4", expires_in: 3600 }), {
          status: 200,
        }),
      );
    }

    if (url.includes("/v1beta/properties/540204745:batchRunReports")) {
      const corpo = JSON.parse(String(init?.body ?? "{}")) as {
        requests: Array<{ metrics?: Array<{ name: string }> }>;
      };
      tamanhosLotes.push(corpo.requests.length);
      assertEquals(corpo.requests.length <= 5, true);

      // Lote isolado de latência
      if (
        corpo.requests.length === 1 &&
        corpo.requests[0].metrics?.some((m) => m.name === "customEvent:duracao_ms")
      ) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: {
                code: 400,
                status: "INVALID_ARGUMENT",
                message: "Field customEvent:duracao_ms is not a valid metric.",
              },
            }),
            { status: 400 },
          ),
        );
      }

      // Lote 1 (5 relatórios)
      if (tamanhosLotes.length === 1) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              reports: [
                // 0: Scorecards base (2 dateRanges)
                {
                  rows: [
                    {
                      dimensionValues: [{ value: "date_range_0" }],
                      metricValues: [{ value: "150" }, { value: "240.5" }, { value: "8.2" }],
                    },
                    {
                      dimensionValues: [{ value: "date_range_1" }],
                      metricValues: [{ value: "100" }, { value: "200.0" }, { value: "8.0" }],
                    },
                  ],
                },
                // 1: Eventos normalizáveis (eventName, acao, appVersion, dateRange)
                {
                  rows: [
                    {
                      dimensionValues: [
                        { value: "acao_croqui" },
                        { value: "abrir_croqui" },
                        { value: "0.7.3" },
                        { value: "date_range_0" },
                      ],
                      metricValues: [{ value: "200" }],
                    },
                    {
                      dimensionValues: [
                        { value: "acao_croqui" },
                        { value: "abrir_croqui" },
                        { value: "0.7.4" },
                        { value: "date_range_0" },
                      ],
                      metricValues: [{ value: "50" }],
                    },
                    {
                      dimensionValues: [
                        { value: "acao_croqui" },
                        { value: "abrir_croqui" },
                        { value: "0.7.3" },
                        { value: "date_range_1" },
                      ],
                      metricValues: [{ value: "100" }],
                    },
                    {
                      dimensionValues: [
                        { value: "abrir_setor" },
                        { value: "(not set)" },
                        { value: "0.6.9" },
                        { value: "date_range_0" },
                      ],
                      metricValues: [{ value: "80" }],
                    },
                    {
                      dimensionValues: [
                        { value: "acao_escalada" },
                        { value: "(not set)" },
                        { value: "0.7.4" },
                        { value: "date_range_0" },
                      ],
                      metricValues: [{ value: "30" }],
                    },
                    {
                      dimensionValues: [
                        { value: "abrir_setor" },
                        { value: "(not set)" },
                        { value: "0.7.4" },
                        { value: "date_range_1" },
                      ],
                      metricValues: [{ value: "20" }],
                    },
                    {
                      dimensionValues: [
                        { value: "acao_escalada" },
                        { value: "(not set)" },
                        { value: "0.7.4" },
                        { value: "date_range_1" },
                      ],
                      metricValues: [{ value: "15" }],
                    },
                  ],
                },
                // 2: sessoes_por_dia
                {
                  rows: [
                    {
                      dimensionValues: [{ value: "20261225" }],
                      metricValues: [{ value: "40" }],
                    },
                  ],
                },
                // 3: picos_mais_acessados (id_croqui, appVersion) -> sessions, eventCount
                {
                  rows: [
                    {
                      dimensionValues: [{ value: "(not set)" }, { value: "0.7.4" }],
                      metricValues: [{ value: "5" }, { value: "5" }],
                    },
                    {
                      dimensionValues: [{ value: "br_mg_cipo" }, { value: "0.7.3" }],
                      metricValues: [{ value: "60" }, { value: "120" }],
                    },
                    {
                      dimensionValues: [{ value: "br_rj_urca" }, { value: "0.7.4" }],
                      metricValues: [{ value: "40" }, { value: "40" }],
                    },
                  ],
                },
                // 4: novos_escaladores_por_dia
                {
                  rows: [
                    {
                      dimensionValues: [{ value: "20261225" }],
                      metricValues: [{ value: "12" }],
                    },
                  ],
                },
              ],
            }),
            { status: 200 },
          ),
        );
      }

      // Lote 2 (5 relatórios)
      return Promise.resolve(
        new Response(
          JSON.stringify({
            reports: [
              // 5: distribuicao_plataforma
              {
                rows: [
                  { dimensionValues: [{ value: "(not set)" }], metricValues: [{ value: "1" }] },
                  { dimensionValues: [{ value: "Android" }], metricValues: [{ value: "120" }] },
                  { dimensionValues: [{ value: "iOS" }], metricValues: [{ value: "30" }] },
                ],
              },
              // 6: distribuicao_versao_por_dia
              {
                rows: [
                  {
                    dimensionValues: [{ value: "20261225" }, { value: "(not set)" }],
                    metricValues: [{ value: "1" }],
                  },
                  {
                    dimensionValues: [{ value: "20261225" }, { value: "0.7.4" }],
                    metricValues: [{ value: "90" }],
                  },
                ],
              },
              // 7: uso_por_aba
              {
                rows: [
                  { dimensionValues: [{ value: "inicio" }], metricValues: [{ value: "200" }] },
                  { dimensionValues: [{ value: "explorar" }], metricValues: [{ value: "100" }] },
                ],
              },
              // 8: online_vs_offline (detalhe, appVersion)
              {
                rows: [
                  {
                    dimensionValues: [{ value: "(not set)" }, { value: "0.7.4" }],
                    metricValues: [{ value: "2" }],
                  },
                  {
                    dimensionValues: [{ value: "offline" }, { value: "0.7.3" }],
                    metricValues: [{ value: "80" }],
                  },
                  {
                    dimensionValues: [{ value: "online" }, { value: "0.7.4" }],
                    metricValues: [{ value: "60" }],
                  },
                ],
              },
              // 9: origens_home (origem, appVersion) — "explorar" não pode contaminar origens_home
              {
                rows: [
                  {
                    dimensionValues: [{ value: "explorar" }, { value: "0.7.4" }],
                    metricValues: [{ value: "100" }],
                  },
                  {
                    dimensionValues: [{ value: "home_salvos_offline" }, { value: "0.7.4" }],
                    metricValues: [{ value: "35" }],
                  },
                ],
              },
            ],
          }),
          { status: 200 },
        ),
      );
    }

    if (url.includes("/api/websites/site-1/stats")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            pageviews: 500,
            visitors: 210,
            visits: 260,
            bounces: 80,
            totaltime: 12000,
          }),
          { status: 200 },
        ),
      );
    }
    if (url.includes("/api/websites/site-cc/stats")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            pageviews: 180,
            visitors: 110,
            visits: 130,
            bounces: 35,
            totaltime: 1900,
          }),
          { status: 200 },
        ),
      );
    }
    if (url.includes("type=path")) {
      return Promise.resolve(
        new Response(JSON.stringify([{ x: "/", y: 300 }, { x: "/croquis", y: 200 }]), {
          status: 200,
        }),
      );
    }
    if (url.includes("type=url")) {
      return Promise.resolve(new Response("Bad Request", { status: 400 }));
    }
    if (url.includes("type=country")) {
      return Promise.resolve(new Response(JSON.stringify([{ x: "BR", y: 450 }]), { status: 200 }));
    }

    return Promise.resolve(new Response("nao esperado", { status: 404 }));
  };

  const cliente = new ClienteGa4UmamiHttp({
    propertyIdGa4: "540204745",
    oauthFallback: { clientId: "cid", clientSecret: "sec", refreshToken: "rtok" },
    umamiWebsiteId: "site-1",
    umamiWebsiteIdArestaCc: "site-cc",
    umamiApiToken: "umami-tok",
    obterMapaNomesCroquis: () => Promise.resolve(new Map([["br_mg_cipo", "Serra do Cipó"]])),
    cache,
    provedorToken: new ProvedorTokenGoogle({ fetchFn: fetchMock }),
    relatorSentry,
    fetchFn: fetchMock,
  });

  const res = await cliente.consultarPanorama({
    inicio: "2026-12-01",
    fim: "2026-12-26",
    normalizarHistorico: true,
    papel: "admin",
  });

  assertEquals(tamanhosLotes, [5, 5, 1]);
  assertEquals(res.latencia_pendente_cadastro_ga4, true);
  assertEquals(res.latencia_por_tier, []);
  assertEquals(res.fonte_ga4_indisponivel, null);
  assertEquals(res.umami_erro, null);
  assertEquals(res.umami_aresta_cc_erro, null);
  assertEquals(res.escaladores_ativos.valor_atual, 150);
  assertEquals(res.escaladores_ativos.variacao_pct, 50);
  // 200/2 (0.7.3) + 50 (0.7.4) = 150 atual; 100/2 = 50 anterior -> +200%
  assertEquals(res.croquis_abertos.valor_atual, 150);
  assertEquals(res.croquis_abertos.valor_anterior, 50);
  assertEquals(res.croquis_abertos.variacao_pct, 200);
  assertEquals(res.setores_visualizados.valor_atual, 40);
  assertEquals(res.escaladas_consultadas.valor_atual, 30);
  assertEquals(res.picos_mais_acessados[0].rotulo, "Serra do Cipó");
  assertEquals(res.picos_mais_acessados[0].aberturas, 60);
  assertEquals(res.picos_mais_acessados[0].percentual_sessoes, 60);
  assertEquals(res.origens_home, [
    {
      chave: "home_salvos_offline",
      rotulo: "home_salvos_offline",
      valor: 35,
      percentual: 100,
    },
  ]);
  assertEquals(res.aberturas_online_vs_offline[0].chave, "online");
  assertEquals(res.umami_web?.pageviews, 500);
  assertEquals(res.umami_web?.paginas_principais[0].chave, "/");
  assertEquals(res.umami_aresta_cc?.pageviews, 180);
  assertEquals(urlsChamadas.some((u) => u.includes("/api/websites/site-cc/stats")), true);

  // Segunda chamada idêntica deve vir do cache (nenhuma chamada de rede extra)
  const totalUrlsAntes = urlsChamadas.length;
  const resCache = await cliente.consultarPanorama({
    inicio: "2026-12-01",
    fim: "2026-12-26",
    normalizarHistorico: true,
    papel: "admin",
  });
  assertEquals(resCache.croquis_abertos.valor_atual, 150);
  assertEquals(urlsChamadas.length, totalUrlsAntes);
});

Deno.test("cliente_ga4_umami: nao cacheia resposta quando Umami ou GA4 falham e reporta contingencia OAuth ao Sentry", async () => {
  const cache = new CacheVolatilPainelFake();
  const relatorSentry = new RelatorSentryFake();
  let chamadasUmami = 0;

  const fetchMock: typeof fetch = (input) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === "https://oauth2.googleapis.com/token") {
      return Promise.resolve(
        new Response(JSON.stringify({ access_token: "tok-oauth", expires_in: 3600 }), {
          status: 200,
        }),
      );
    }
    if (url.includes(":batchRunReports")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            reports: [
              {
                rows: [
                  {
                    dimensionValues: [{ value: "(not set)" }],
                    metricValues: [{ value: "100" }, { value: "1" }],
                  },
                  {
                    dimensionValues: [{ value: "alto" }],
                    metricValues: [{ value: "450" }, { value: "3" }],
                  },
                ],
              },
              { rows: [] },
              { rows: [] },
              {
                rows: [
                  {
                    dimensionValues: [{ value: "br_mg_cipo" }, { value: "0.7.4" }],
                    metricValues: [{ value: "0" }, { value: "10" }],
                  },
                ],
              },
              { rows: [] },
            ],
          }),
          { status: 200 },
        ),
      );
    }
    if (url.includes("/api/websites/")) {
      chamadasUmami += 1;
      return Promise.resolve(new Response("erro umami", { status: 503 }));
    }
    return Promise.resolve(new Response("nao esperado", { status: 404 }));
  };

  // Service Account JSON inválido dispara contingência OAuth + alerta Sentry
  const cliente = new ClienteGa4UmamiHttp({
    propertyIdGa4: "540204745",
    serviceAccountJson: "{json-invalido}",
    oauthFallback: { clientId: "cid", clientSecret: "sec", refreshToken: "rtok" },
    umamiWebsiteId: "site-1",
    umamiWebsiteIdArestaCc: "site-cc",
    umamiApiToken: "tok",
    cache,
    provedorToken: new ProvedorTokenGoogle({ fetchFn: fetchMock }),
    relatorSentry,
    sentryDsn: "https://k@o1.ingest.sentry.io/1",
    fetchFn: fetchMock,
  });

  const r1 = await cliente.consultarPanorama({
    inicio: "2026-12-20",
    fim: "2026-12-26",
    normalizarHistorico: false,
    papel: "admin",
  });
  assertEquals(r1.umami_web, null);
  assertEquals(r1.umami_erro !== null, true);
  assertEquals(r1.umami_aresta_cc, null);
  assertEquals(r1.umami_aresta_cc_erro !== null, true);
  assertEquals(r1.latencia_pendente_cadastro_ga4, false);
  assertEquals(r1.latencia_por_tier[0].media_ms, 150);
  // Reportou contingência OAuth + erro do Umami ao Sentry
  assertEquals(relatorSentry.eventos.length >= 2, true);

  // Como umami_erro !== null, NÃO pode ter gravado no cache
  const chamadasAntes = chamadasUmami;
  await cliente.consultarPanorama({
    inicio: "2026-12-20",
    fim: "2026-12-26",
    normalizarHistorico: false,
    papel: "admin",
  });
  assertEquals(chamadasUmami > chamadasAntes, true);
});

Deno.test("cliente_ga4_umami: faz retry unico em HTTP 5xx transitorio do Umami, evita concorrencia entre os dois sites e inclui detalhe do corpo no Sentry quando persiste", async () => {
  const relatorSentry = new RelatorSentryFake();
  let tentativasStatsSite1 = 0;
  let tentativasStatsSiteCc = 0;
  let site1Concluido = false;
  let siteCcIniciouAntesDeSite1Terminar = false;

  const fetchMock: typeof fetch = (input) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === "https://oauth2.googleapis.com/token") {
      return Promise.resolve(
        new Response(JSON.stringify({ access_token: "tok-ga4", expires_in: 3600 }), {
          status: 200,
        }),
      );
    }
    if (url.includes(":batchRunReports")) {
      return Promise.resolve(
        new Response(JSON.stringify({ reports: [{}, {}, {}, {}, {}] }), { status: 200 }),
      );
    }
    if (url.includes("/api/websites/site-1/stats")) {
      tentativasStatsSite1 += 1;
      if (tentativasStatsSite1 === 1) {
        return Promise.resolve(new Response("Database pool timeout", { status: 500 }));
      }
      site1Concluido = true;
      return Promise.resolve(
        new Response(
          JSON.stringify({ pageviews: 320, visitors: 120, visits: 150, bounces: 40, totaltime: 8000 }),
          { status: 200 },
        ),
      );
    }
    if (url.includes("/api/websites/site-cc/stats")) {
      if (!site1Concluido) {
        siteCcIniciouAntesDeSite1Terminar = true;
      }
      tentativasStatsSiteCc += 1;
      return Promise.resolve(new Response("PrismaClientInitializationError", { status: 500 }));
    }
    if (url.includes("type=path")) {
      return Promise.resolve(new Response(JSON.stringify([{ x: "/", y: 100 }]), { status: 200 }));
    }
    if (url.includes("type=country")) {
      return Promise.resolve(new Response(JSON.stringify([{ x: "BR", y: 100 }]), { status: 200 }));
    }
    return Promise.resolve(new Response("nao esperado", { status: 404 }));
  };

  const cliente = new ClienteGa4UmamiHttp({
    propertyIdGa4: "540204745",
    oauthFallback: { clientId: "cid", clientSecret: "sec", refreshToken: "rtok" },
    umamiWebsiteId: "site-1",
    umamiWebsiteIdArestaCc: "site-cc",
    umamiApiToken: "umami-tok",
    provedorToken: new ProvedorTokenGoogle({ fetchFn: fetchMock }),
    relatorSentry,
    sentryDsn: "https://k@o1.ingest.sentry.io/1",
    fetchFn: fetchMock,
  });

  const res = await cliente.consultarPanorama({
    inicio: "2026-12-20",
    fim: "2026-12-26",
    normalizarHistorico: true,
    papel: "admin",
  });

  // site-1 recuperou no retry único (2 tentativas) antes de iniciar site-cc
  assertEquals(tentativasStatsSite1, 2);
  assertEquals(siteCcIniciouAntesDeSite1Terminar, false);
  assertEquals(res.umami_erro, null);
  assertEquals(res.umami_web?.pageviews, 320);

  // site-cc persistiu em 500 após 2 tentativas -> falha explícita + corpo sanitizado no Sentry
  assertEquals(tentativasStatsSiteCc, 2);
  assertEquals(res.umami_aresta_cc, null);
  assertEquals(res.umami_aresta_cc_erro !== null, true);
  assertEquals(
    relatorSentry.eventos.some((e) =>
      e.mensagem.includes("PrismaClientInitializationError")
    ),
    true,
  );
});

Deno.test("cliente_ga4_umami: Detalhes por Croqui aplica escopo corrigido (engajamento/ativos e acoes/sessoes) e trata indisponibilidade GA4", async () => {
  const relatorSentry = new RelatorSentryFake();
  let falharGa4 = false;

  const fetchMock: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === "https://oauth2.googleapis.com/token") {
      return Promise.resolve(
        new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), {
          status: 200,
        }),
      );
    }
    if (url.includes(":batchRunReports")) {
      if (falharGa4) {
        return Promise.resolve(new Response("upstream indisponivel", { status: 503 }));
      }
      const corpo = JSON.parse(String(init?.body ?? "{}")) as { requests: unknown[] };
      if (corpo.requests.length === 5) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              reports: [
                // 0: activeUsers, userEngagementDuration, sessions
                {
                  rows: [
                    {
                      dimensionValues: [{ value: "date_range_0" }],
                      metricValues: [{ value: "20" }, { value: "2400" }, { value: "25" }],
                    },
                    {
                      dimensionValues: [{ value: "date_range_1" }],
                      metricValues: [{ value: "10" }, { value: "1000" }, { value: "10" }],
                    },
                  ],
                },
                // 1: eventos do croqui (eventName, acao, appVersion, dateRange)
                {
                  rows: [
                    {
                      dimensionValues: [
                        { value: "acao_croqui" },
                        { value: "abrir_croqui" },
                        { value: "0.7.3" },
                        { value: "date_range_0" },
                      ],
                      metricValues: [{ value: "100" }],
                    },
                    {
                      dimensionValues: [
                        { value: "abrir_setor" },
                        { value: "(not set)" },
                        { value: "0.7.4" },
                        { value: "date_range_0" },
                      ],
                      metricValues: [{ value: "25" }],
                    },
                    {
                      dimensionValues: [
                        { value: "acao_escalada" },
                        { value: "(not set)" },
                        { value: "0.7.4" },
                        { value: "date_range_0" },
                      ],
                      metricValues: [{ value: "25" }],
                    },
                  ],
                },
                // 2: top_setores
                {
                  rows: [
                    {
                      dimensionValues: [
                        { value: "Setor A" },
                        { value: "abrir_setor" },
                        { value: "0.7.3" },
                      ],
                      metricValues: [{ value: "40" }],
                    },
                  ],
                },
                // 3: top_escaladas
                {
                  rows: [
                    {
                      dimensionValues: [{ value: "Via X" }, { value: "0.7.4" }],
                      metricValues: [{ value: "15" }],
                    },
                  ],
                },
                // 4: sessoes_por_dia
                {
                  rows: [{ dimensionValues: [{ value: "20261225" }], metricValues: [{ value: "5" }] }],
                },
              ],
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            reports: [
              // 5: downloads_offline_por_dia
              { rows: [{ dimensionValues: [{ value: "20261225" }], metricValues: [{ value: "3" }] }] },
              // 6: online_vs_offline
              {
                rows: [
                  {
                    dimensionValues: [{ value: "offline" }, { value: "0.7.4" }],
                    metricValues: [{ value: "10" }],
                  },
                ],
              },
              // 7: origens_descoberta
              {
                rows: [
                  {
                    dimensionValues: [{ value: "explorar" }, { value: "0.7.4" }],
                    metricValues: [{ value: "12" }],
                  },
                ],
              },
            ],
          }),
          { status: 200 },
        ),
      );
    }
    return Promise.resolve(new Response("nao esperado", { status: 404 }));
  };

  const cacheCroqui = new CacheVolatilPainelFake();
  const cliente = new ClienteGa4UmamiHttp({
    propertyIdGa4: "540204745",
    oauthFallback: { clientId: "cid", clientSecret: "sec", refreshToken: "rtok" },
    obterMapaNomesCroquis: () => Promise.resolve(new Map([["br_mg_cipo", "Serra do Cipó"]])),
    cache: cacheCroqui,
    provedorToken: new ProvedorTokenGoogle({ fetchFn: fetchMock }),
    relatorSentry,
    sentryDsn: "https://k@o1.ingest.sentry.io/1",
    fetchFn: fetchMock,
  });

  const res = await cliente.consultarCroqui("br_mg_cipo", {
    inicio: "2026-12-01",
    fim: "2026-12-26",
    normalizarHistorico: true,
    papel: "autor_croqui",
  });
  assertEquals(res.nome_croqui, "Serra do Cipó");
  assertEquals(res.escaladores_no_pico.valor_atual, 20);
  // 2400 / 20 = 120s
  assertEquals(res.tempo_engajamento_medio_segundos.valor_atual, 120);
  // (100/2 + 25 + 25) / 25 = 100 / 25 = 4
  assertEquals(res.acoes_por_visita.valor_atual, 4);
  assertEquals(res.acessos_ao_croqui.valor_atual, 50);
  assertEquals(res.top_setores[0], { chave: "Setor A", rotulo: "Setor A", valor: 20, percentual: 100 });
  assertEquals(res.downloads_offline_por_dia[0], { data: "2026-12-25", valor: 3 });

  // Cache hit no croqui funciona mesmo com upstream offline
  falharGa4 = true;
  const resCacheCroqui = await cliente.consultarCroqui("br_mg_cipo", {
    inicio: "2026-12-01",
    fim: "2026-12-26",
    normalizarHistorico: true,
    papel: "autor_croqui",
  });
  assertEquals(resCacheCroqui.acessos_ao_croqui.valor_atual, 50);

  // Sem cache configurado também funciona normalmente
  falharGa4 = false;
  const clienteSemCache = new ClienteGa4UmamiHttp({
    propertyIdGa4: "540204745",
    oauthFallback: { clientId: "cid", clientSecret: "sec", refreshToken: "rtok" },
    provedorToken: new ProvedorTokenGoogle({ fetchFn: fetchMock }),
    fetchFn: fetchMock,
  });
  const resSemCache = await clienteSemCache.consultarCroqui("br_mg_cipo", {
    inicio: "2026-12-01",
    fim: "2026-12-26",
    normalizarHistorico: true,
    papel: "admin",
  });
  assertEquals(resSemCache.acessos_ao_croqui.valor_atual, 50);

  // Falha no GA4 (outra janela fora do cache) devolve fonte_ga4_indisponivel preenchido + reporta Sentry
  falharGa4 = true;
  const resFalha = await cliente.consultarCroqui("br_mg_cipo", {
    inicio: "2026-12-10",
    fim: "2026-12-26",
    normalizarHistorico: true,
    papel: "autor_croqui",
  });
  assertEquals(resFalha.fonte_ga4_indisponivel !== null, true);
  assertEquals(relatorSentry.eventos.length, 1);

  // Service Account inválida sem OAuth fallback propaga erro via fonte_ga4_indisponivel
  const saSemFallback = new ClienteGa4UmamiHttp({
    propertyIdGa4: "540204745",
    serviceAccountJson: "{invalido}",
    relatorSentry,
    fetchFn: fetchMock,
  });
  const resSaSemFallback = await saSemFallback.consultarPanorama({
    inicio: "2026-12-20",
    fim: "2026-12-26",
    normalizarHistorico: true,
    papel: "admin",
  });
  assertEquals(resSaSemFallback.fonte_ga4_indisponivel !== null, true);

  // Erro HTTP 500 na consulta de latência propaga (não é mascarado como pendente de cadastro)
  const clienteErroLatencia = new ClienteGa4UmamiHttp({
    propertyIdGa4: "540204745",
    oauthFallback: { clientId: "cid", clientSecret: "sec", refreshToken: "rtok" },
    relatorSentry,
    fetchFn: (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://oauth2.googleapis.com/token") {
        return Promise.resolve(
          new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), { status: 200 }),
        );
      }
      const corpo = JSON.parse(String(init?.body ?? "{}")) as {
        requests?: Array<{ metrics?: Array<{ name: string }> }>;
      };
      if (corpo.requests?.length === 1) {
        return Promise.resolve(new Response("erro 500", { status: 500 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ reports: [{}, {}, {}, {}, {}] }), { status: 200 }));
    },
  });
  const resErroLat = await clienteErroLatencia.consultarPanorama({
    inicio: "2026-12-20",
    fim: "2026-12-26",
    normalizarHistorico: true,
    papel: "admin",
  });
  assertEquals(resErroLat.fonte_ga4_indisponivel !== null, true);
  assertEquals(resErroLat.latencia_pendente_cadastro_ga4, false);

  // Sem credencial configurada -> falha explícita Fail-Fast
  const semCred = new ClienteGa4UmamiHttp({
    propertyIdGa4: "540204745",
    relatorSentry,
    fetchFn: fetchMock,
  });
  const resSemCred = await semCred.consultarPanorama({
    inicio: "2026-12-20",
    fim: "2026-12-26",
    normalizarHistorico: true,
    papel: "admin",
  });
  assertEquals(resSemCred.fonte_ga4_indisponivel !== null, true);
});
