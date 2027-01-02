// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects, assertStringIncludes, assertThrows } from "@std/assert";
import { ClienteR2MigracaoFake } from "./cliente_r2_migracao_fake.ts";
import {
  analisarArgumentosCliMigracao,
  analisarChaveLegadaMidiaPerfil,
  executarCliMigracaoMidiaPerfil,
  migrarMidiaPerfilR2,
} from "./migrar_midia_perfil_r2.ts";

function criarWebpValido(semente: number): Uint8Array {
  return new Uint8Array([
    0x52, 0x49, 0x46, 0x46,
    0x10, 0x00, 0x00, 0x00,
    0x57, 0x45, 0x42, 0x50,
    0x56, 0x50, 0x38, semente,
  ]);
}

Deno.test("analisarChaveLegadaMidiaPerfil: aceita exatamente 3 segmentos válidos e falha em chaves malformadas", () => {
  assertEquals(
    analisarChaveLegadaMidiaPerfil("perfil/hv7YWgTBQGyWOX/avatar.webp"),
    {
      autorIdPublico: "hv7YWgTBQGyWOX",
      arquivo: "avatar.webp",
      chaveDestino: "hv7YWgTBQGyWOX/avatar.webp",
    },
  );

  for (
    const chaveInvalida of [
      "perfil/",
      "perfil/hv7YWgTBQGyWOX",
      "perfil/hv7YWgTBQGyWOX/",
      "perfil/hv7YWgTBQGyWOX/avatar.webp/extra.webp",
      "outro/hv7YWgTBQGyWOX/avatar.webp",
      "perfil/id_curto/avatar.webp",
      "perfil/hv7YWgTBQGyWOX/avatar.png",
      "perfil/hv7YWgTBQGyWOX/../avatar.webp",
    ]
  ) {
    assertThrows(
      () => analisarChaveLegadaMidiaPerfil(chaveInvalida),
      Error,
    );
  }
});

Deno.test("analisarArgumentosCliMigracao: interpreta flags conhecidas e falha em argumento desconhecido", () => {
  assertEquals(analisarArgumentosCliMigracao([]), {
    dryRun: false,
    limparOrigem: false,
  });
  assertEquals(analisarArgumentosCliMigracao(["--dry-run"]), {
    dryRun: true,
    limparOrigem: false,
  });
  assertEquals(analisarArgumentosCliMigracao(["--limpar-origem"]), {
    dryRun: false,
    limparOrigem: true,
  });
  assertEquals(analisarArgumentosCliMigracao(["--dry-run", "--limpar-origem"]), {
    dryRun: true,
    limparOrigem: true,
  });
  assertThrows(
    () => analisarArgumentosCliMigracao(["--forcar"]),
    Error,
    "desconhecido",
  );
});

Deno.test("migrarMidiaPerfilR2: copia objetos válidos preservando Content-Type e Cache-Control, valida SHA-256 na releitura e preserva origem sem --limpar-origem", async () => {
  const origem = new ClienteR2MigracaoFake();
  const destino = new ClienteR2MigracaoFake();
  const bytesA = criarWebpValido(0x20);
  const bytesB = criarWebpValido(0x21);

  await origem.gravarObjeto({
    bucket: "aresta-serving",
    chave: "perfil/hv7YWgTBQGyWOX/avatar.webp",
    corpo: bytesA,
    contentType: "image/webp",
    cacheControl: "public, max-age=31536000, s-maxage=31536000, immutable",
  });
  await origem.gravarObjeto({
    bucket: "aresta-serving",
    chave: "perfil/OUTRO123456789/avatar.webp",
    corpo: bytesB,
    contentType: "image/webp; charset=binary",
  });

  const logs: string[] = [];
  const relatorio = await migrarMidiaPerfilR2({
    clienteOrigem: origem,
    clienteDestino: destino,
    bucketOrigem: "aresta-serving",
    bucketDestino: "aresta-perfil",
    dryRun: false,
    limparOrigem: false,
    relatarLog: (m) => logs.push(m),
  });

  assertEquals(relatorio.modoDryRun, false);
  assertEquals(relatorio.totalListados, 2);
  assertEquals(relatorio.totalMigrados, 2);
  assertEquals(relatorio.totalRemovidosOrigem, 0);
  assertEquals(origem.remocoes.length, 0);
  assertEquals(logs.length > 0, true);

  const salvoA = await destino.baixarObjeto("aresta-perfil", "hv7YWgTBQGyWOX/avatar.webp");
  assertEquals(salvoA?.corpo, bytesA);
  assertEquals(salvoA?.contentType, "image/webp");
  assertEquals(
    salvoA?.cacheControl,
    "public, max-age=31536000, s-maxage=31536000, immutable",
  );

  const salvoB = await destino.baixarObjeto("aresta-perfil", "OUTRO123456789/avatar.webp");
  assertEquals(salvoB?.corpo, bytesB);
  assertEquals(salvoB?.cacheControl, null);
});

Deno.test("migrarMidiaPerfilR2: --dry-run prevalece sobre --limpar-origem e ainda valida chaves em Fail-Fast", async () => {
  const origem = new ClienteR2MigracaoFake();
  const destino = new ClienteR2MigracaoFake();
  await origem.gravarObjeto({
    bucket: "aresta-serving",
    chave: "perfil/hv7YWgTBQGyWOX/avatar.webp",
    corpo: criarWebpValido(0x20),
    contentType: "image/webp",
  });

  const relatorioDry = await migrarMidiaPerfilR2({
    clienteOrigem: origem,
    clienteDestino: destino,
    dryRun: true,
    limparOrigem: true,
  });

  assertEquals(relatorioDry.modoDryRun, true);
  assertEquals(relatorioDry.totalListados, 1);
  assertEquals(relatorioDry.totalMigrados, 0);
  assertEquals(relatorioDry.totalRemovidosOrigem, 0);
  assertEquals(destino.gravacoes.length, 0);
  assertEquals(origem.remocoes.length, 0);

  // Mesmo em --dry-run, chave malformada sob perfil/ falha em Fail-Fast
  await origem.gravarObjeto({
    bucket: "aresta-serving",
    chave: "perfil/invalido/avatar.webp",
    corpo: criarWebpValido(0x20),
    contentType: "image/webp",
  });
  await assertRejects(
    () =>
      migrarMidiaPerfilR2({
        clienteOrigem: origem,
        clienteDestino: destino,
        dryRun: true,
        limparOrigem: false,
      }),
    Error,
  );
});

Deno.test("migrarMidiaPerfilR2: aborta em Fail-Fast sem remover origem em objeto ausente, Content-Type inválido, WebP inválido ou divergência na releitura", async () => {
  // 1. Objeto desapareceu entre listagem e download
  const origemAusente = new ClienteR2MigracaoFake();
  await origemAusente.gravarObjeto({
    bucket: "aresta-serving",
    chave: "perfil/hv7YWgTBQGyWOX/avatar.webp",
    corpo: criarWebpValido(0x20),
    contentType: "image/webp",
  });
  origemAusente.sobrescreverLeitura(
    "aresta-serving",
    "perfil/hv7YWgTBQGyWOX/avatar.webp",
    null,
  );
  await assertRejects(
    () =>
      migrarMidiaPerfilR2({
        clienteOrigem: origemAusente,
        clienteDestino: new ClienteR2MigracaoFake(),
      }),
    Error,
    "não encontrado na origem",
  );
  assertEquals(origemAusente.remocoes.length, 0);

  // 2. Content-Type ausente ou diferente de image/webp na origem
  const origemMimeInvalido = new ClienteR2MigracaoFake();
  origemMimeInvalido.registrarObjetoBruto(
    "aresta-serving",
    "perfil/hv7YWgTBQGyWOX/avatar.webp",
    {
      corpo: criarWebpValido(0x20),
      contentType: "image/png",
      cacheControl: null,
    },
  );
  await assertRejects(
    () =>
      migrarMidiaPerfilR2({
        clienteOrigem: origemMimeInvalido,
        clienteDestino: new ClienteR2MigracaoFake(),
        limparOrigem: true,
      }),
    Error,
    "Content-Type inválido",
  );
  assertEquals(origemMimeInvalido.remocoes.length, 0);

  const origemSemMime = new ClienteR2MigracaoFake();
  origemSemMime.registrarObjetoBruto(
    "aresta-serving",
    "perfil/hv7YWgTBQGyWOX/avatar.webp",
    {
      corpo: criarWebpValido(0x20),
      contentType: null,
      cacheControl: null,
    },
  );
  await assertRejects(
    () =>
      migrarMidiaPerfilR2({
        clienteOrigem: origemSemMime,
        clienteDestino: new ClienteR2MigracaoFake(),
        limparOrigem: true,
      }),
    Error,
    "Content-Type inválido",
  );

  // 3. Bytes sem assinatura RIFF....WEBP na origem
  const origemBytesInvalidos = new ClienteR2MigracaoFake();
  await origemBytesInvalidos.gravarObjeto({
    bucket: "aresta-serving",
    chave: "perfil/hv7YWgTBQGyWOX/avatar.webp",
    corpo: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0]),
    contentType: "image/webp",
  });
  await assertRejects(
    () =>
      migrarMidiaPerfilR2({
        clienteOrigem: origemBytesInvalidos,
        clienteDestino: new ClienteR2MigracaoFake(),
        limparOrigem: true,
      }),
    Error,
    "assinatura WebP",
  );
  assertEquals(origemBytesInvalidos.remocoes.length, 0);

  // 4. Releitura no destino retorna null
  const origemOk = new ClienteR2MigracaoFake();
  await origemOk.gravarObjeto({
    bucket: "aresta-serving",
    chave: "perfil/hv7YWgTBQGyWOX/avatar.webp",
    corpo: criarWebpValido(0x20),
    contentType: "image/webp",
    cacheControl: "public, max-age=31536000, immutable",
  });
  const destinoSumiu = new ClienteR2MigracaoFake();
  destinoSumiu.sobrescreverLeitura("aresta-perfil", "hv7YWgTBQGyWOX/avatar.webp", null);
  await assertRejects(
    () =>
      migrarMidiaPerfilR2({
        clienteOrigem: origemOk,
        clienteDestino: destinoSumiu,
        limparOrigem: true,
      }),
    Error,
    "não encontrado no destino",
  );
  assertEquals(origemOk.remocoes.length, 0);

  // 5. Divergência SHA-256 na releitura do destino
  const destinoCorrompido = new ClienteR2MigracaoFake();
  destinoCorrompido.sobrescreverLeitura(
    "aresta-perfil",
    "hv7YWgTBQGyWOX/avatar.webp",
    {
      corpo: criarWebpValido(0xff),
      contentType: "image/webp",
      cacheControl: "public, max-age=31536000, immutable",
    },
  );
  await assertRejects(
    () =>
      migrarMidiaPerfilR2({
        clienteOrigem: origemOk,
        clienteDestino: destinoCorrompido,
        limparOrigem: true,
      }),
    Error,
    "Divergência SHA-256",
  );
  assertEquals(origemOk.remocoes.length, 0);

  // 6. Divergência de Content-Type na releitura do destino
  const destinoMimeDivergente = new ClienteR2MigracaoFake();
  destinoMimeDivergente.sobrescreverLeitura(
    "aresta-perfil",
    "hv7YWgTBQGyWOX/avatar.webp",
    {
      corpo: criarWebpValido(0x20),
      contentType: "application/octet-stream",
      cacheControl: "public, max-age=31536000, immutable",
    },
  );
  await assertRejects(
    () =>
      migrarMidiaPerfilR2({
        clienteOrigem: origemOk,
        clienteDestino: destinoMimeDivergente,
        limparOrigem: true,
      }),
    Error,
    "Content-Type divergente no destino",
  );
  assertEquals(origemOk.remocoes.length, 0);

  // 7. Divergência de Cache-Control na releitura do destino
  const destinoCacheDivergente = new ClienteR2MigracaoFake();
  destinoCacheDivergente.sobrescreverLeitura(
    "aresta-perfil",
    "hv7YWgTBQGyWOX/avatar.webp",
    {
      corpo: criarWebpValido(0x20),
      contentType: "image/webp",
      cacheControl: "no-store",
    },
  );
  await assertRejects(
    () =>
      migrarMidiaPerfilR2({
        clienteOrigem: origemOk,
        clienteDestino: destinoCacheDivergente,
        limparOrigem: true,
      }),
    Error,
    "Cache-Control divergente no destino",
  );
  assertEquals(origemOk.remocoes.length, 0);
});

Deno.test("executarCliMigracaoMidiaPerfil: jornada ponta a ponta via servidores HTTP S3 locais com SigV4, --dry-run, cópia verificada e --limpar-origem", async () => {
  const bytesA = criarWebpValido(0x31);
  const bytesB = criarWebpValido(0x32);
  const bucketOrigemDados = new Map<
    string,
    { corpo: Uint8Array; contentType: string; cacheControl: string | null }
  >([
    [
      "perfil/hv7YWgTBQGyWOX/avatar.webp",
      {
        corpo: bytesA,
        contentType: "image/webp",
        cacheControl: "public, max-age=31536000, immutable",
      },
    ],
    [
      "perfil/OUTRO123456789/avatar.webp",
      {
        corpo: bytesB,
        contentType: "image/webp",
        cacheControl: null,
      },
    ],
  ]);
  const bucketDestinoDados = new Map<
    string,
    { corpo: Uint8Array; contentType: string; cacheControl: string | null }
  >();
  const encodingsRecebidosOrigem: Array<string | null> = [];
  const encodingsRecebidosDestino: Array<string | null> = [];

  const criarServidorS3Local = (
    nomeBucket: string,
    credEsperada: string,
    mapa: Map<string, { corpo: Uint8Array; contentType: string; cacheControl: string | null }>,
    encodings: Array<string | null>,
  ) => {
    const ac = new AbortController();
    const servidor = Deno.serve(
      { port: 0, hostname: "127.0.0.1", signal: ac.signal, onListen: () => {} },
      async (req) => {
        const auth = req.headers.get("Authorization") ?? "";
        if (!auth.startsWith(`AWS4-HMAC-SHA256 Credential=${credEsperada}/`)) {
          return new Response("AccessDenied", { status: 403 });
        }
        const url = new URL(req.url);
        if (req.method === "GET" && url.pathname === `/${nomeBucket}`) {
          const prefixo = url.searchParams.get("prefix") ?? "";
          const itens = [...mapa.entries()]
            .filter(([k]) => k.startsWith(prefixo))
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, v]) =>
              `<Contents><Key>${k}</Key><Size>${v.corpo.byteLength}</Size><LastModified>2026-12-28T00:00:00Z</LastModified></Contents>`
            )
            .join("");
          return new Response(
            `<ListBucketResult><IsTruncated>false</IsTruncated>${itens}</ListBucketResult>`,
            { status: 200, headers: { "Content-Type": "application/xml" } },
          );
        }
        const prefixoBucket = `/${nomeBucket}/`;
        if (!url.pathname.startsWith(prefixoBucket)) {
          return new Response("NotFound", { status: 404 });
        }
        const chave = decodeURIComponent(url.pathname.slice(prefixoBucket.length));
        if (req.method === "GET") {
          encodings.push(req.headers.get("Accept-Encoding"));
          const reg = mapa.get(chave);
          if (!reg) return new Response("NotFound", { status: 404 });
          const headers = new Headers({ "Content-Type": reg.contentType });
          if (reg.cacheControl !== null) headers.set("Cache-Control", reg.cacheControl);
          return new Response(new Uint8Array(reg.corpo), { status: 200, headers });
        }
        if (req.method === "PUT") {
          mapa.set(chave, {
            corpo: new Uint8Array(await req.arrayBuffer()),
            contentType: req.headers.get("Content-Type") ?? "",
            cacheControl: req.headers.get("Cache-Control"),
          });
          return new Response(null, { status: 200 });
        }
        if (req.method === "DELETE") {
          const existia = mapa.delete(chave);
          return new Response(null, { status: existia ? 204 : 404 });
        }
        return new Response("MethodNotAllowed", { status: 405 });
      },
    );
    return { ac, servidor, url: `http://127.0.0.1:${servidor.addr.port}` };
  };

  const srvOrigem = criarServidorS3Local(
    "aresta-serving",
    "ak-origem",
    bucketOrigemDados,
    encodingsRecebidosOrigem,
  );
  const srvDestino = criarServidorS3Local(
    "aresta-perfil",
    "ak-destino",
    bucketDestinoDados,
    encodingsRecebidosDestino,
  );

  try {
    const envBase: Record<string, string | undefined> = {
      R2_ORIGEM_ACCOUNT_ID: "conta-origem",
      R2_ORIGEM_ACCESS_KEY_ID: "ak-origem",
      R2_ORIGEM_SECRET_ACCESS_KEY: "sk-origem",
      R2_ORIGEM_ENDPOINT_URL: srvOrigem.url,
      R2_DESTINO_ACCOUNT_ID: "conta-destino",
      R2_DESTINO_ACCESS_KEY_ID: "ak-destino",
      R2_DESTINO_SECRET_ACCESS_KEY: "sk-destino",
      R2_DESTINO_ENDPOINT_URL: srvDestino.url,
    };

    // Variáveis ausentes falham em Fail-Fast (inclusive usando Deno.env / console.log padrão)
    await assertRejects(
      () => executarCliMigracaoMidiaPerfil([]),
      Error,
      "R2_ORIGEM_ACCOUNT_ID",
    );
    await assertRejects(
      () =>
        executarCliMigracaoMidiaPerfil([], {
          lerEnv: (k) => (k === "R2_DESTINO_SECRET_ACCESS_KEY" ? undefined : envBase[k]),
          imprimir: () => {},
        }),
      Error,
      "R2_DESTINO_SECRET_ACCESS_KEY",
    );

    // 1. Execução em --dry-run (mesmo combinada com --limpar-origem) não altera nenhum bucket
    const saidasDry: string[] = [];
    const relDry = await executarCliMigracaoMidiaPerfil(
      ["--dry-run", "--limpar-origem"],
      {
        lerEnv: (k) => envBase[k],
        imprimir: (m) => saidasDry.push(m),
      },
    );
    assertEquals(relDry.totalListados, 2);
    assertEquals(relDry.totalMigrados, 0);
    assertEquals(bucketDestinoDados.size, 0);
    assertEquals(bucketOrigemDados.size, 2);
    assertStringIncludes(saidasDry.join("\n"), '"modoDryRun": true');

    // 2. Execução real com --limpar-origem copia, valida SHA-256 + identity em ambos lados e limpa origem
    const saidasReal: string[] = [];
    const relReal = await executarCliMigracaoMidiaPerfil(["--limpar-origem"], {
      lerEnv: (k) => envBase[k],
      imprimir: (m) => saidasReal.push(m),
    });
    assertEquals(relReal.totalMigrados, 2);
    assertEquals(relReal.totalRemovidosOrigem, 2);
    assertEquals(bucketOrigemDados.size, 0);
    assertEquals(bucketDestinoDados.size, 2);
    assertEquals(
      bucketDestinoDados.get("hv7YWgTBQGyWOX/avatar.webp")?.cacheControl,
      "public, max-age=31536000, immutable",
    );
    assertEquals(encodingsRecebidosOrigem, ["identity", "identity"]);
    assertEquals(encodingsRecebidosDestino, ["identity", "identity"]);

    // 3. Reexecução idempotente com origem vazia e buckets explícitos conclui com 0 migrados
    const relVazio = await executarCliMigracaoMidiaPerfil([], {
      lerEnv: (k) => ({
        ...envBase,
        R2_BUCKET_ORIGEM: "aresta-serving",
        R2_BUCKET_DESTINO: "aresta-perfil",
      })[k],
    });
    assertEquals(relVazio.totalListados, 0);
    assertEquals(relVazio.totalMigrados, 0);
  } finally {
    srvOrigem.ac.abort();
    srvDestino.ac.abort();
    await Promise.all([srvOrigem.servidor.finished, srvDestino.servidor.finished]);
  }
});
