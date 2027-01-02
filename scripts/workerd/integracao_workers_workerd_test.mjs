// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Suíte de integração real em `workerd` (Miniflare 5) para todos os 8 Cloudflare Workers
 * do `aresta_backend`, exercitando bundles reais compilados pelo Wrangler contra esquemas
 * SQL canônicos (`aresta_api/sql/*.sql`) no D1 SQLite real, Durable Objects SQLite, R2,
 * KV e Cache API.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  aplicarEsquemaCanonicoArestaApi,
  iniciarWorkerEmWorkerd,
  resolverWorkersAlvo,
} from "./executor_workerd.mjs";

const WORKERS_SELECIONADOS = new Set(
  resolverWorkersAlvo(process.env.ARESTA_WORKER_ALVO),
);

function habilitarWorker(nome) {
  return WORKERS_SELECIONADOS.has(nome);
}

function assinarHmacSha256Hex(segredo, texto) {
  return createHmac("sha256", segredo).update(texto, "utf8").digest("hex");
}

/**
 * Constrói um payload binário mínimo compatível com `lerBytesEntradaDoR2` para teste
 * real de leitura Byte-Range no bucket R2 `LAUDOS_BUCKET` do Fixalog.
 */
function criarEpubSinteticoComIndice(conteudoXhtml) {
  const bytesXhtml = Buffer.from(conteudoXhtml, "utf8");
  const cabecalhoLocal = Buffer.alloc(30);
  cabecalhoLocal.writeUInt32LE(0x04034b50, 0);
  cabecalhoLocal.writeUInt16LE(20, 4);
  cabecalhoLocal.writeUInt16LE(0, 8); // método STORE (0)
  cabecalhoLocal.writeUInt32LE(bytesXhtml.length, 18);
  cabecalhoLocal.writeUInt32LE(bytesXhtml.length, 22);
  const nomeEntrada = Buffer.from("OEBPS/relatorio.xhtml", "utf8");
  cabecalhoLocal.writeUInt16LE(nomeEntrada.length, 26);

  const inicioDados = cabecalhoLocal.length + nomeEntrada.length;
  const epubBytes = Buffer.concat([cabecalhoLocal, nomeEntrada, bytesXhtml]);
  const indicesZip = {
    "OEBPS/relatorio.xhtml": {
      offset: inicioDados,
      length: bytesXhtml.length,
      metodo: 0,
      tamanhoDescomprimido: bytesXhtml.length,
      mimeType: "application/xhtml+xml; charset=utf-8",
    },
  };
  return { epubBytes, indicesZip };
}

describe("Integração Real em Workerd/Miniflare — 8 Cloudflare Workers", () => {
  it(
    "catalogo: executa Delta Squash real sobre D1 SQLite inicializado com aresta_api/sql/catalogo_d1.sql",
    { skip: !habilitarWorker("catalogo") },
    async () => {
      const instancia = await iniciarWorkerEmWorkerd("catalogo", {
        d1Databases: ["DB"],
      });
      try {
        const db = await instancia.mf.getD1Database("DB");
        await aplicarEsquemaCanonicoArestaApi(db, "catalogo_d1.sql");

        await db
          .prepare(
            "INSERT INTO deltas_catalogo (versao_hash, criado_em, upserts_json, deletes_json) VALUES (?, ?, ?, ?)",
          )
          .bind(
            "aaaa111122223333",
            "2026-12-27 10:00:00",
            JSON.stringify({ croquis: [], entidades: [] }),
            JSON.stringify({ croquis: [], entidades: [] }),
          )
          .run();

        await db
          .prepare(
            "INSERT INTO deltas_catalogo (versao_hash, criado_em, upserts_json, deletes_json) VALUES (?, ?, ?, ?)",
          )
          .bind(
            "bbbb111122223333",
            "2026-12-27 11:00:00",
            JSON.stringify({
              croquis: [
                {
                  croqui_uid: "crq_01",
                  id_slug: "serra-do-cipo",
                  nome: "Serra do Cipó",
                },
              ],
              entidades: [
                {
                  uid: "via_01",
                  tipo: "escalada",
                  croqui_uid: "crq_01",
                  nome: "Via Temporária",
                },
                {
                  uid: "via_02",
                  tipo: "escalada",
                  croqui_uid: "crq_01",
                  nome: "Via Clássica",
                },
              ],
            }),
            JSON.stringify({ croquis: [], entidades: [] }),
          )
          .run();

        await db
          .prepare(
            "INSERT INTO deltas_catalogo (versao_hash, criado_em, upserts_json, deletes_json) VALUES (?, ?, ?, ?)",
          )
          .bind(
            "cccc111122223333",
            "2026-12-27 12:00:00",
            JSON.stringify({ croquis: [], entidades: [] }),
            JSON.stringify({ croquis: [], entidades: ["via_01"] }),
          )
          .run();

        const resSaude = await instancia.mf.dispatchFetch(
          "https://catalogo.arestaclimb.com/health",
        );
        assert.equal(resSaude.status, 200);
        assert.equal(resSaude.headers.get("x-robots-tag"), "noindex, nofollow");

        const resSync = await instancia.mf.dispatchFetch(
          "https://catalogo.arestaclimb.com/sync?versao_local=aaaa111122223333&versao_destino=cccc111122223333",
        );
        assert.equal(resSync.status, 200);
        assert.match(resSync.headers.get("cache-control") ?? "", /immutable/);
        const dados = await resSync.json();
        assert.equal(dados.acao, "apply_delta");
        assert.equal(dados.total_deltas, 2);
        assert.deepEqual(
          dados.upserts.entidades.map((e) => e.uid),
          ["via_02"],
        );
        assert.deepEqual(dados.deletes.entidades, ["via_01"]);

        const resInvertido = await instancia.mf.dispatchFetch(
          "https://catalogo.arestaclimb.com/sync?versao_local=cccc111122223333&versao_destino=aaaa111122223333",
        );
        assert.equal(resInvertido.status, 200);
        const invertido = await resInvertido.json();
        assert.equal(invertido.acao, "full_download");

        const resPost = await instancia.mf.dispatchFetch(
          "https://catalogo.arestaclimb.com/sync",
          { method: "POST" },
        );
        assert.equal(resPost.status, 405);
      } finally {
        await instancia.encerrar();
      }
    },
  );

  it(
    "app-links: consulta índice de busca no D1 real (aresta_api/sql/catalogo.sql), valida .well-known, robots.txt e auth R2",
    { skip: !habilitarWorker("app-links") },
    async () => {
      const instancia = await iniciarWorkerEmWorkerd("app-links", {
        d1Databases: ["DB"],
        r2Buckets: ["PERFIL_BUCKET"],
        outboundService() {
          return new Response(null, { status: 404 });
        },
        bindings: {
          SUPABASE_URL: "https://yzkhiaoqtxvvcyyuwmqg.supabase.co",
          SUPABASE_PUBLISHABLE_KEY: "sb_publishable_teste_workerd",
        },
      });
      try {
        const db = await instancia.mf.getD1Database("DB");
        await aplicarEsquemaCanonicoArestaApi(db, "catalogo.sql");

        await db
          .prepare(
            "INSERT INTO catalogo_croquis (croqui_uid, id_slug, nome, cidade, estado, latitude_e7, longitude_e7) VALUES (?, ?, ?, ?, ?, ?, ?)",
          )
          .bind(
            "crq_workerd_01",
            "pedra-do-bau",
            "Pedra do Baú",
            "São Bento do Sapucaí",
            "SP",
            -226875000,
            -456589000,
          )
          .run();

        await db
          .prepare(
            "INSERT INTO catalogo_aresta (uid, tipo, croqui_uid, nome, escalada_grau, escalada_tipo) VALUES (?, ?, ?, ?, ?, ?)",
          )
          .bind(
            "via_workerd_01",
            "escalada",
            "crq_workerd_01",
            "Face Leste Clássica",
            "5º",
            "tradicional",
          )
          .run();

        await db
          .prepare(
            "INSERT INTO catalogo_aresta (uid, tipo, croqui_uid, nome, escalada_grau, escalada_tipo) VALUES (?, ?, ?, ?, ?, ?)",
          )
          .bind(
            "VIAWORKERD0001",
            "escalada",
            "crq_workerd_01",
            "Face Leste Clássica",
            "5º",
            "tradicional",
          )
          .run();

        const resSaude = await instancia.mf.dispatchFetch(
          "https://aresta.cc/health",
        );
        assert.equal(resSaude.status, 200);

        const resAssetlinks = await instancia.mf.dispatchFetch(
          "https://aresta.cc/.well-known/assetlinks.json",
        );
        assert.equal(resAssetlinks.status, 200);
        const assetlinks = await resAssetlinks.json();
        assert.ok(Array.isArray(assetlinks) && assetlinks.length > 0);

        const resRobotsWaha = await instancia.mf.dispatchFetch(
          "https://waha.arestaclimb.com/robots.txt",
        );
        assert.equal(resRobotsWaha.status, 200);
        assert.equal(
          resRobotsWaha.headers.get("x-robots-tag"),
          "noindex, nofollow",
        );
        assert.match(await resRobotsWaha.text(), /Disallow:\s*\//);

        const resRobotsPerfil = await instancia.mf.dispatchFetch(
          "https://perfil.arestaclimb.com/robots.txt",
        );
        assert.equal(resRobotsPerfil.status, 200);
        assert.equal(
          resRobotsPerfil.headers.get("x-robots-tag"),
          "noindex, nofollow",
        );
        assert.equal(await resRobotsPerfil.text(), "User-agent: *\nDisallow: /\n");

        const resRobotsServing = await instancia.mf.dispatchFetch(
          "https://serving.arestaclimb.com/robots.txt",
        );
        assert.equal(resRobotsServing.status, 200);
        assert.equal((await resRobotsServing.text()).includes("Disallow: /perfil/"), false);

        const resIndice = await instancia.mf.dispatchFetch(
          "https://arestaclimb.com/croquis/busca.json",
        );
        assert.equal(resIndice.status, 200);
        const itensBusca = await resIndice.json();
        assert.ok(
          itensBusca.some((item) => item.uid === "via_workerd_01"),
          "Índice de busca deve retornar entidade consultada no D1 real",
        );

        const resVitrineAr = await instancia.mf.dispatchFetch(
          "https://arestaclimb.com/ar/croquis",
        );
        const htmlAr = await resVitrineAr.text();
        assert.equal(resVitrineAr.status, 200, htmlAr);
        assert.match(htmlAr, /<html lang="ar" dir="rtl"/);
        assert.match(htmlAr, /hreflang="x-default" href="https:\/\/arestaclimb\.com\/croquis"/);

        const resEntidadeJa = await instancia.mf.dispatchFetch(
          "https://arestaclimb.com/ja/croquis/VIAWORKERD0001/sp-pedra-do-bau-face-leste-classica",
        );
        const htmlJa = await resEntidadeJa.text();
        assert.equal(resEntidadeJa.status, 200, htmlJa);
        assert.match(htmlJa, /<html lang="ja" dir="ltr"/);
        assert.match(
          htmlJa,
          /aresta:\/\/arestaclimb\.com\/croquis\/VIAWORKERD0001\/sp-pedra-do-bau-face-leste-classica/,
        );
        assert.match(
          htmlJa,
          /app-argument=https:\/\/arestaclimb\.com\/croquis\/VIAWORKERD0001\/sp-pedra-do-bau-face-leste-classica/,
        );

        const resSitemapIndex = await instancia.mf.dispatchFetch(
          "https://arestaclimb.com/croquis/sitemap.xml",
        );
        assert.equal(resSitemapIndex.status, 200);
        const xmlIndex = await resSitemapIndex.text();
        assert.match(xmlIndex, /<sitemapindex/);
        assert.match(xmlIndex, /https:\/\/arestaclimb\.com\/croquis\/sitemap-ja\.xml/);

        const resSubsitemapJa = await instancia.mf.dispatchFetch(
          "https://arestaclimb.com/croquis/sitemap-ja.xml",
        );
        assert.equal(resSubsitemapJa.status, 200);
        const xmlJa = await resSubsitemapJa.text();
        assert.match(xmlJa, /xmlns:xhtml="http:\/\/www\.w3\.org\/1999\/xhtml"/);
        assert.match(xmlJa, /hreflang="x-default"/);

        const resCurtoEs = await instancia.mf.dispatchFetch(
          "https://aresta.cc/q/VIAWORKERD0001",
          {
            headers: { "Accept-Language": "es-MX,es;q=0.9" },
            redirect: "manual",
          },
        );
        assert.equal(resCurtoEs.status, 302);
        assert.equal(resCurtoEs.headers.get("vary"), "Accept-Language");
        assert.match(
          resCurtoEs.headers.get("cache-control") ?? "",
          /private/,
        );
        assert.match(
          resCurtoEs.headers.get("location") ?? "",
          /^https:\/\/arestaclimb\.com\/es\/croquis\/VIAWORKERD0001\//,
        );

        const resCurtoFr = await instancia.mf.dispatchFetch(
          "https://aresta.cc/sm/VIAWORKERD0001?lang=fr&campanha=verao",
          { redirect: "manual" },
        );
        assert.equal(resCurtoFr.status, 301);
        assert.equal(resCurtoFr.headers.get("vary"), null);
        const locFr = resCurtoFr.headers.get("location") ?? "";
        assert.match(
          locFr,
          /^https:\/\/arestaclimb\.com\/fr\/croquis\/VIAWORKERD0001\//,
        );
        assert.equal(locFr.includes("lang=fr"), false);

        const resMidiaHostInvalido = await instancia.mf.dispatchFetch(
          "https://serving.arestaclimb.com/api/v1/perfil/midia/avatar.webp",
          { method: "PUT", body: new Uint8Array([1, 2, 3]) },
        );
        assert.equal(resMidiaHostInvalido.status, 405);

        const resMidiaSemAuth = await instancia.mf.dispatchFetch(
          "https://perfil.arestaclimb.com/api/v1/perfil/midia/avatar.webp",
          { method: "PUT", body: new Uint8Array([1, 2, 3]) },
        );
        assert.equal(resMidiaSemAuth.status, 401);
      } finally {
        await instancia.encerrar();
      }
    },
  );

  it(
    "fixalog: renderiza laudo SSR com CSP estrita e serve EPUB real a partir de D1 (fixalog_d1.sql) e R2",
    { skip: !habilitarWorker("fixalog") },
    async () => {
      const instancia = await iniciarWorkerEmWorkerd("fixalog", {
        d1Databases: ["DB"],
        r2Buckets: ["LAUDOS_BUCKET"],
        bindings: {
          ALERTA_URL: "https://alertas.arestaclimb.com/api/v1/alertas",
          SUPABASE_PUBLISHABLE_KEY: "sb_publishable_teste_workerd",
        },
      });
      try {
        const db = await instancia.mf.getD1Database("DB");
        const r2 = await instancia.mf.getR2Bucket("LAUDOS_BUCKET");
        await aplicarEsquemaCanonicoArestaApi(db, "fixalog_d1.sql");

        const { epubBytes, indicesZip } = criarEpubSinteticoComIndice(
          "<!DOCTYPE html><html><body><article><h1>Laudo Técnico Workerd</h1><p>Chapeleta Inox 316L inspecionada.</p></article></body></html>",
        );
        const idSessao = "laudo-workerd-01";
        const r2Key = `laudos/${idSessao}/v1.epub`;
        const fingerprint = "a".repeat(64);
        const agora = "2026-12-27T12:00:00.000Z";

        await r2.put(r2Key, epubBytes);

        await db
          .prepare(
            "INSERT INTO chaves_usuario_fixalog VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .bind(
            fingerprint,
            "user-workerd-1",
            "-----BEGIN PUBLIC KEY-----\nTEST\n-----END PUBLIC KEY-----",
            "-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----",
            "eyJhbGciOiJFUzI1NiJ9.e30.sig",
            "google",
            "Equipe Workerd",
            "Clube Aresta",
            agora,
          )
          .run();

        await db
          .prepare(
            "INSERT INTO laudos_fixalog VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .bind(
            idSessao,
            "user-workerd-1",
            "manutencao",
            "PROT-01",
            "Inspeção Chapeleta Workerd",
            null,
            -22.95,
            -43.21,
            1,
            agora,
            agora,
          )
          .run();

        await db
          .prepare(
            "INSERT INTO versoes_laudo_fixalog (id_sessao, versao, r2_key, tamanho_bytes, hash_epub_sha256, fingerprint_chave, nome_mantenedor, clube_mantenedor, indices_zip_json, materiais_referenciados_json, status_moderacao, motivo_moderacao, verificacao_concluida, verificacao_total, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .bind(
            idSessao,
            1,
            r2Key,
            epubBytes.length,
            "b".repeat(64),
            fingerprint,
            "Equipe Workerd",
            "Clube Aresta",
            JSON.stringify(indicesZip),
            "[]",
            "ativo",
            null,
            1,
            1,
            agora,
          )
          .run();

        const resSaude = await instancia.mf.dispatchFetch(
          "https://fixalog.app/health",
        );
        assert.equal(resSaude.status, 200);

        const resSitemap = await instancia.mf.dispatchFetch(
          "https://fixalog.app/sitemap.xml",
        );
        assert.equal(resSitemap.status, 200);
        const xmlSitemap = await resSitemap.text();
        assert.match(xmlSitemap, /https:\/\/fixalog\.app\/v\/laudo-workerd-01/);

        const resPagina = await instancia.mf.dispatchFetch(
          `https://fixalog.app/v/${idSessao}`,
        );
        assert.equal(resPagina.status, 200);
        assert.equal(resPagina.headers.get("x-frame-options"), "DENY");
        assert.equal(resPagina.headers.get("vary"), "Accept-Language");
        assert.ok(resPagina.headers.get("content-security-policy"));
        const html = await resPagina.text();
        assert.match(html, /Inspeção Chapeleta Workerd/);
        assert.match(html, /Chapeleta Inox 316L inspecionada/);

        // Negociação multilíngue real no workerd: Accept-Language: ja vs ?lang=ja (sem colisão nem mutação de headers) e ?lang=ar RTL
        const resAlJa = await instancia.mf.dispatchFetch(
          `https://fixalog.app/v/${idSessao}`,
          { headers: { "Accept-Language": "ja-JP,ja;q=0.9" } },
        );
        assert.equal(resAlJa.status, 200);
        assert.equal(resAlJa.headers.get("vary"), "Accept-Language");
        assert.match(await resAlJa.text(), /<html lang="ja" dir="ltr">/);

        const resQJa = await instancia.mf.dispatchFetch(
          `https://fixalog.app/v/${idSessao}?lang=ja`,
        );
        assert.equal(resQJa.status, 200);
        assert.equal(resQJa.headers.get("vary"), null);
        const htmlQJa = await resQJa.text();
        assert.match(htmlQJa, /<html lang="ja" dir="ltr">/);
        assert.match(htmlQJa, /v=1&amp;lang=ja/);

        // Hit real do cacheBorda no workerd (sem TypeError de Headers imutáveis)
        const resQJaHit = await instancia.mf.dispatchFetch(
          `https://fixalog.app/v/${idSessao}?lang=ja`,
        );
        assert.equal(resQJaHit.status, 200);
        assert.equal(resQJaHit.headers.get("vary"), null);

        const resAr = await instancia.mf.dispatchFetch(
          `https://fixalog.app/v/${idSessao}?lang=ar`,
        );
        assert.equal(resAr.status, 200);
        const htmlAr = await resAr.text();
        assert.match(htmlAr, /<html lang="ar" dir="rtl">/);
        assert.match(htmlAr, /<div class="conteudo-laudo-epub" lang="pt-BR" dir="ltr">/);

        // ?v= inválido retorna 400 HTML localizado (sem D1_TYPE_ERROR no workerd)
        const resVersaoInvalida = await instancia.mf.dispatchFetch(
          `https://fixalog.app/v/${idSessao}?v=abc&lang=en`,
        );
        assert.equal(resVersaoInvalida.status, 400);
        assert.equal(resVersaoInvalida.headers.get("cache-control"), "no-store");
        assert.match(await resVersaoInvalida.text(), /<html lang="en" dir="ltr">/);

        const resEpub = await instancia.mf.dispatchFetch(
          `https://fixalog.app/v/${idSessao}/epub`,
        );
        assert.equal(resEpub.status, 200);
        const baixado = Buffer.from(await resEpub.arrayBuffer());
        assert.equal(baixado.length, epubBytes.length);

        const resUploadSemAuth = await instancia.mf.dispatchFetch(
          "https://fixalog.app/api/v1/laudos/laudo-workerd-01",
          { method: "PUT", body: epubBytes },
        );
        assert.equal(resUploadSemAuth.status, 401);
      } finally {
        await instancia.encerrar();
      }
    },
  );

  it(
    "alertas: valida HMAC fail-closed na borda, roteia webhook assinado para Durable Object SQLite e opera KV real",
    { skip: !habilitarWorker("alertas") },
    async () => {
      const segredoSentry = "segredo-sentry-workerd";
      const segredoGithub = "segredo-github-workerd";

      const instancia = await iniciarWorkerEmWorkerd("alertas", {
        kvNamespaces: ["FILA_RETENTATIVAS_ALERTAS"],
        r2Buckets: ["DINAMICO_BUCKET"],
        durableObjects: {
          COORDENADOR_ALERTAS_DO: {
            className: "CoordenadorAlertasDurableObject",
            useSQLite: true,
          },
        },
        bindings: {
          CANAL_ALERTAS_ATIVO: "discord",
          SENTRY_WEBHOOK_SECRET: segredoSentry,
          GITHUB_WEBHOOK_SECRET: segredoGithub,
          RESEND_API_KEY: "re_teste_workerd",
        },
      });
      try {
        const resSaude = await instancia.mf.dispatchFetch(
          "https://alertas.arestaclimb.com/health",
        );
        assert.equal(resSaude.status, 200);

        const resHmacInvalido = await instancia.mf.dispatchFetch(
          "https://alertas.arestaclimb.com/webhook/sentry",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "sentry-hook-signature": "assinatura-invalida",
            },
            body: JSON.stringify({ action: "ignored", data: {} }),
          },
        );
        assert.equal(resHmacInvalido.status, 401);

        // Webhook GitHub autenticado com link Sentry: roteia pelo Durable Object SQLite real
        const corpoGithub = JSON.stringify({
          action: "labeled",
          repository: { full_name: "aresta-climb/aresta_backend" },
          issue: {
            number: 999,
            body: "Referência https://aresta-climb.sentry.io/issues/123456789/",
          },
        });
        const assinaturaGithub = `sha256=${assinarHmacSha256Hex(segredoGithub, corpoGithub)}`;
        const resDo = await instancia.mf.dispatchFetch(
          "https://alertas.arestaclimb.com/webhook/github",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-github-event": "issues",
              "x-hub-signature-256": assinaturaGithub,
            },
            body: corpoGithub,
          },
        );
        assert.equal(resDo.status, 200);

        const kv = await instancia.mf.getKVNamespace("FILA_RETENTATIVAS_ALERTAS");
        await kv.put("retentativa:workerd-smoke", JSON.stringify({ ok: true }));
        const lido = await kv.get("retentativa:workerd-smoke");
        assert.equal(lido, JSON.stringify({ ok: true }));

        const r2Dinamico = await instancia.mf.getR2Bucket("DINAMICO_BUCKET");
        await r2Dinamico.put(
          "v2/meta/estado_consenso.binarypb",
          new Uint8Array([1, 2, 3, 4]),
        );
        const objConsenso = await r2Dinamico.get("v2/meta/estado_consenso.binarypb");
        assert.ok(objConsenso);
        assert.deepEqual(
          new Uint8Array(await objConsenso.arrayBuffer()),
          new Uint8Array([1, 2, 3, 4]),
        );
      } finally {
        await instancia.encerrar();
      }
    },
  );

  it(
    "previa: valida healthcheck, rejeição fail-closed 401 e roteamento ao Durable Object SQLite real",
    { skip: !habilitarWorker("previa") },
    async () => {
      const instancia = await iniciarWorkerEmWorkerd("previa", {
        durableObjects: {
          SESSAO_DO: {
            className: "SessaoDurableObject",
            useSQLite: true,
          },
        },
        bindings: {
          SUPABASE_URL: "https://yzkhiaoqtxvvcyyuwmqg.supabase.co",
          SUPABASE_PUBLISHABLE_KEY: "sb_publishable_teste_workerd",
        },
      });
      try {
        const resSaude = await instancia.mf.dispatchFetch(
          "https://previa.arestaclimb.com/health",
        );
        assert.equal(resSaude.status, 200);
        assert.equal(resSaude.headers.get("x-robots-tag"), "noindex, nofollow");

        const resSemJwt = await instancia.mf.dispatchFetch(
          "https://previa.arestaclimb.com/sessoes",
          { method: "POST" },
        );
        assert.equal(resSemJwt.status, 401);

        const resCodigoInvalido = await instancia.mf.dispatchFetch(
          "https://previa.arestaclimb.com/INVALIDO$$$",
        );
        assert.equal(resCodigoInvalido.status, 400);

        // Código sintaticamente válido (6 alfanuméricos) aciona o Durable Object SQLite real
        const resPaginaSessao = await instancia.mf.dispatchFetch(
          "https://previa.arestaclimb.com/abc123",
        );
        assert.equal(resPaginaSessao.status, 200);

        const resInfoAusente = await instancia.mf.dispatchFetch(
          "https://previa.arestaclimb.com/abc123/info",
        );
        assert.equal(resInfoAusente.status, 404);
      } finally {
        await instancia.encerrar();
      }
    },
  );

  it(
    "feedback: valida healthcheck, redirecionamento de diagnóstico, bloqueio de path traversal e Cache API real",
    { skip: !habilitarWorker("feedback") },
    async () => {
      const instancia = await iniciarWorkerEmWorkerd("feedback", {
        cache: true,
        bindings: {
          SUPABASE_STORAGE_URL:
            "https://yzkhiaoqtxvvcyyuwmqg.supabase.co/storage/v1/object/public/feedback_anexos",
          SUPABASE_DASHBOARD_URL:
            "https://supabase.com/dashboard/project/yzkhiaoqtxvvcyyuwmqg/editor/42715",
        },
      });
      try {
        const resSaude = await instancia.mf.dispatchFetch(
          "https://feedback.arestaclimb.com/health",
        );
        assert.equal(resSaude.status, 200);
        assert.equal(resSaude.headers.get("x-frame-options"), "DENY");
        assert.equal(resSaude.headers.get("x-content-type-options"), "nosniff");

        const resDiagnostico = await instancia.mf.dispatchFetch(
          "https://feedback.arestaclimb.com/diagnostico/fb-workerd-42",
          { redirect: "manual" },
        );
        assert.equal(resDiagnostico.status, 307);
        assert.match(
          resDiagnostico.headers.get("location") ?? "",
          /filter=id%3Aeq%3Afb-workerd-42/,
        );

        const resTraversal = await instancia.mf.dispatchFetch(
          "https://feedback.arestaclimb.com/anexos/..%2F..%2Fsegredo.txt",
        );
        assert.equal(resTraversal.status, 400);

        const resPost = await instancia.mf.dispatchFetch(
          "https://feedback.arestaclimb.com/health",
          { method: "POST" },
        );
        assert.equal(resPost.status, 405);
      } finally {
        await instancia.encerrar();
      }
    },
  );

  it(
    "cemaden-proxy: valida healthcheck com cabeçalhos de segurança, fail-closed 401 e rejeição 405",
    { skip: !habilitarWorker("cemaden-proxy") },
    async () => {
      const instancia = await iniciarWorkerEmWorkerd("cemaden-proxy", {
        compatibilityDate: "2026-12-26",
        bindings: {
          CEMADEN_PROXY_TOKEN: "segredo-cemaden-workerd",
        },
      });
      try {
        const resSaude = await instancia.mf.dispatchFetch(
          "https://cemaden-proxy.arestaclimb.com/health",
        );
        assert.equal(resSaude.status, 200);
        assert.equal(resSaude.headers.get("x-robots-tag"), "noindex, nofollow");
        assert.equal(resSaude.headers.get("cache-control"), "no-store");
        assert.equal(resSaude.headers.get("x-content-type-options"), "nosniff");

        const resSemToken = await instancia.mf.dispatchFetch(
          "https://cemaden-proxy.arestaclimb.com/v1/cemaden/lote?ufs=RJ",
        );
        assert.equal(resSemToken.status, 401);

        const resTokenErrado = await instancia.mf.dispatchFetch(
          "https://cemaden-proxy.arestaclimb.com/v1/cemaden/lote?ufs=RJ",
          { headers: { Authorization: "Bearer token-errado" } },
        );
        assert.equal(resTokenErrado.status, 401);

        const resPost = await instancia.mf.dispatchFetch(
          "https://cemaden-proxy.arestaclimb.com/health",
          { method: "POST" },
        );
        assert.equal(resPost.status, 405);
      } finally {
        await instancia.encerrar();
      }
    },
  );

  it(
    "painel-api: valida health, robots, fail-closed 401 e ingestão autenticada persistindo NDJSON no R2 real",
    { skip: !habilitarWorker("painel-api") },
    async () => {
      const tokenIngestao = "token-vm-workerd-12345";
      const instancia = await iniciarWorkerEmWorkerd("painel-api", {
        r2Buckets: [
          "CLIMA_HISTORICO_BUCKET",
          "SERVING_BUCKET",
          "DINAMICO_BUCKET",
        ],
        bindings: {
          SUPABASE_URL: "https://yzkhiaoqtxvvcyyuwmqg.supabase.co",
          SUPABASE_PUBLISHABLE_KEY: "sb_publishable_teste_workerd",
          PAINEL_INGESTAO_VM_TOKEN: tokenIngestao,
          SENTRY_ORG_SLUG: "aresta-climb",
          SENTRY_ENVIRONMENT: "teste",
        },
      });
      try {
        const resSaude = await instancia.mf.dispatchFetch(
          "https://painel.arestaclimb.com/health",
        );
        assert.equal(resSaude.status, 200);
        const saude = await resSaude.json();
        assert.equal(saude.ok, true);
        assert.equal(saude.servico, "aresta-painel-api");
        assert.equal(
          resSaude.headers.get("x-robots-tag"),
          "noindex, nofollow, noarchive",
        );

        const resRobots = await instancia.mf.dispatchFetch(
          "https://painel.arestaclimb.com/robots.txt",
        );
        assert.equal(resRobots.status, 200);
        assert.match(await resRobots.text(), /Disallow:\s*\//);

        const resSessaoSemAuth = await instancia.mf.dispatchFetch(
          "https://painel.arestaclimb.com/api/v1/painel/sessao",
        );
        assert.equal(resSessaoSemAuth.status, 401);

        const resIngestao = await instancia.mf.dispatchFetch(
          "https://painel.arestaclimb.com/api/v1/painel/ingestao/vm-gcp",
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${tokenIngestao}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              ts: "2026-12-27T15:00:00.000Z",
              ram_pct: 42.5,
              disco_pct: 31.2,
              load_1m: 0.4,
              load_5m: 0.35,
              load_15m: 0.3,
              containers_saudaveis: 6,
              containers_degradados: [],
            }),
          },
        );
        assert.equal(resIngestao.status, 202);
        const retornoIngestao = await resIngestao.json();
        assert.equal(retornoIngestao.aceito, true);
        assert.ok(retornoIngestao.chave_r2);

        const bucket = await instancia.mf.getR2Bucket("CLIMA_HISTORICO_BUCKET");
        const objeto = await bucket.get(retornoIngestao.chave_r2);
        assert.ok(objeto, "NDJSON de métricas da VM deve ser persistido no R2 real");
        const linhaSalva = JSON.parse((await objeto.text()).trim());
        assert.equal(linhaSalva.ram_pct, 42.5);
        assert.equal(linhaSalva.containers_saudaveis, 6);
      } finally {
        await instancia.encerrar();
      }
    },
  );
});
