// SPDX-License-Identifier: MPL-2.0
// Copyright (C) 2026 Aresta Contributors

import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { VerificadorLojasPublicacaoFake } from "../src/verificador_lojas_publicacao_fake.ts";

Deno.test("VerificadorLojasPublicacaoFake: retorna verificadoNaLoja=false quando o aplicativo nao possui faixa configurada no fake", async () => {
  const fake = new VerificadorLojasPublicacaoFake();

  const resultado = await fake.verificarBuildEmProducao({
    plataforma: "android",
    identificadorApp: "app.escalada.croquis",
    build: "108",
    versao: "0.7.0",
  });

  assertEquals(resultado, {
    sucesso: true,
    verificadoNaLoja: false,
    statusHttp: 200,
  });
  assertEquals(fake.consultasRealizadas.length, 1);
});

Deno.test("VerificadorLojasPublicacaoFake: identifica builds e versoes publicados em producao versus restritos a faixas de teste", async () => {
  const fake = new VerificadorLojasPublicacaoFake();
  fake.registrarBuildsProducao("android", "app.escalada.croquis", {
    builds: ["102", "108"],
  });
  fake.registrarBuildsProducao("ios", "app.escalada.croquis", {
    builds: ["108"],
    versoes: ["0.7.0"],
  });

  const androidEmProd = await fake.verificarBuildEmProducao({
    plataforma: "android",
    identificadorApp: "app.escalada.croquis",
    build: "108",
  });
  assertEquals(androidEmProd.emProducao, true);
  assertEquals(androidEmProd.verificadoNaLoja, true);

  const androidEmTeste = await fake.verificarBuildEmProducao({
    plataforma: "android",
    identificadorApp: "app.escalada.croquis",
    build: "110",
  });
  assertEquals(androidEmTeste.emProducao, false);
  assertEquals(androidEmTeste.verificadoNaLoja, true);

  const iosPorVersao = await fake.verificarBuildEmProducao({
    plataforma: "ios",
    identificadorApp: "app.escalada.croquis",
    versao: "0.7.0",
  });
  assertEquals(iosPorVersao.emProducao, true);

  const iosEmTestFlight = await fake.verificarBuildEmProducao({
    plataforma: "ios",
    identificadorApp: "app.escalada.croquis",
    build: "111",
    versao: "0.7.1",
  });
  assertEquals(iosEmTestFlight.emProducao, false);
});

Deno.test("VerificadorLojasPublicacaoFake: simula falha deterministica de API e permite limpar estado completo", async () => {
  const fake = new VerificadorLojasPublicacaoFake();
  fake.registrarBuildsProducao("android", "app.escalada.croquis", { builds: ["108"] });
  fake.deveFalhar = true;
  fake.statusFalha = 503;
  fake.mensagemFalha = "Google Play Developer API indisponível";

  const falha = await fake.verificarBuildEmProducao({
    plataforma: "android",
    identificadorApp: "app.escalada.croquis",
    build: "108",
  });

  assertEquals(falha, {
    sucesso: false,
    verificadoNaLoja: true,
    statusHttp: 503,
    erro: "Google Play Developer API indisponível",
  });

  fake.limpar();
  assertEquals(fake.consultasRealizadas.length, 0);
  const aposLimpar = await fake.verificarBuildEmProducao({
    plataforma: "android",
    identificadorApp: "app.escalada.croquis",
    build: "108",
  });
  assertEquals(aposLimpar.verificadoNaLoja, false);
});
