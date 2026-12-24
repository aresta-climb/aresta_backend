// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertStringIncludes } from "@std/assert";
import { IDIOMAS_OFICIAIS_ARESTA } from "../../../aresta_api/openapi/generated/ts/idiomas_oficiais.ts";
import {
  escaparHtml,
  listarIdiomasTemplateEmail,
  renderizarEmailConfirmacaoExclusao,
  resolverIdiomaEmailExclusao,
} from "./templates_email_exclusao.ts";

Deno.test("templates_email_exclusao: mantém paridade exata 1:1 com IDIOMAS_OFICIAIS_ARESTA de aresta_api", () => {
  assertEquals(listarIdiomasTemplateEmail(), [...IDIOMAS_OFICIAIS_ARESTA]);
});

Deno.test("templates_email_exclusao: retorna pt quando idiomaPreferido é nulo, indefinido ou vazio", () => {
  assertEquals(resolverIdiomaEmailExclusao(null), "pt");
  assertEquals(resolverIdiomaEmailExclusao(undefined), "pt");
  assertEquals(resolverIdiomaEmailExclusao("   "), "pt");
});

Deno.test("templates_email_exclusao: mapeia subtags BCP-47 dos 9 idiomas oficiais da PEA-0023", () => {
  assertEquals(resolverIdiomaEmailExclusao("pt-BR"), "pt");
  assertEquals(resolverIdiomaEmailExclusao("en-US"), "en");
  assertEquals(resolverIdiomaEmailExclusao("es-419"), "es");
  assertEquals(resolverIdiomaEmailExclusao("fr-CA"), "fr");
  assertEquals(resolverIdiomaEmailExclusao("de-DE"), "de");
  assertEquals(resolverIdiomaEmailExclusao("it-IT"), "it");
  assertEquals(resolverIdiomaEmailExclusao("nl-BE"), "nl");
  assertEquals(resolverIdiomaEmailExclusao("ja-JP"), "ja");
  assertEquals(resolverIdiomaEmailExclusao("ar-SA"), "ar");
});

Deno.test("templates_email_exclusao: faz fallback para inglês quando idioma está fora dos 9 oficiais", () => {
  assertEquals(resolverIdiomaEmailExclusao("ko"), "en");
  assertEquals(resolverIdiomaEmailExclusao("zh-CN"), "en");
});

Deno.test("templates_email_exclusao: escapa caracteres especiais HTML em nomes definidos pelo usuário", () => {
  assertEquals(
    escaparHtml(`<script>alert("x" & 'y')</script>`),
    "&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;",
  );
});

Deno.test("templates_email_exclusao: renderiza assunto, texto e HTML escapado com dir=rtl para árabe nos 9 idiomas", () => {
  for (const idioma of IDIOMAS_OFICIAIS_ARESTA) {
    const email = renderizarEmailConfirmacaoExclusao({
      autorNomePublico: `Ana <"Climb"> & 'Rocha'`,
      idiomaPreferido: idioma,
    });
    assertEquals(email.idiomaResolvido, idioma);
    assertEquals(email.assunto.trim().length > 0, true);
    assertStringIncludes(email.texto, `Ana <"Climb"> & 'Rocha'`);
    assertStringIncludes(email.texto, "contato@arestaclimb.com");
    assertStringIncludes(
      email.html,
      "Ana &lt;&quot;Climb&quot;&gt; &amp; &#39;Rocha&#39;",
    );
    assertEquals(email.html.includes(`<"Climb">`), false);
    assertStringIncludes(email.html, `lang="${idioma}"`);
    assertStringIncludes(email.html, `dir="${idioma === "ar" ? "rtl" : "ltr"}"`);
  }
});

Deno.test("templates_email_exclusao: utiliza saudação neutra quando autorNomePublico é nulo, indefinido ou vazio", () => {
  for (const nomeVazio of [null, undefined, "   "]) {
    const email = renderizarEmailConfirmacaoExclusao({
      autorNomePublico: nomeVazio,
      idiomaPreferido: null,
    });
    assertEquals(email.idiomaResolvido, "pt");
    assertStringIncludes(email.html, "Olá,");
    assertStringIncludes(email.texto, "Olá,");
  }
});
