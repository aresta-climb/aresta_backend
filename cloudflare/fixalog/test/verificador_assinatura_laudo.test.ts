// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import { construirZipEpubEmMemoria } from "../src/extrator_indice_epub.ts";
import {
  AmbienteFixalogFake,
  construirTokensAssinadosTeste,
} from "./ambiente_fixalog_fake.ts";
import {
  calcularSha256Base64,
  extrairUsuarioJwtSupabase,
  validarAtestadoOidcOpenPubkey,
  validarTokenAppCheck,
  verificarAssinaturaEpubXmlDsig,
} from "../src/verificador_assinatura_laudo.ts";

Deno.test("verificador_assinatura_laudo: valida criptograficamente Firebase App Check (JWKS RS256 + exp + aud), JWT Supabase (/auth/v1/user) e atestado OIDC OpenPubkey (JWKS RS256 + aud)", async () => {
  const env = new AmbienteFixalogFake();
  const tokens = await construirTokensAssinadosTeste({
    userId: "usr_abc",
    provedor: "apple",
    env,
  });

  // App Check: rejeita ausente, arbitrário sem assinatura e expirado; aceita RS256 assinado por JWKS oficial
  assertEquals(
    await validarTokenAppCheck(null, { fetchFn: env.fetchExterno }),
    false,
  );
  assertEquals(
    await validarTokenAppCheck("app_check_string_aleatoria_nao_jwt", {
      fetchFn: env.fetchExterno,
    }),
    false,
  );
  const tokensExpirado = await construirTokensAssinadosTeste({
    expAppCheckSegundos: Math.floor(Date.now() / 1000) - 60,
  });
  assertEquals(
    await validarTokenAppCheck(tokensExpirado.tokenAppCheck, {
      fetchFn: env.fetchExterno,
    }),
    false,
  );
  const tokensAudInvalida = await construirTokensAssinadosTeste({
    audienceAppCheck: ["projects/projeto-terceiro-malicioso"],
  });
  assertEquals(
    await validarTokenAppCheck(tokensAudInvalida.tokenAppCheck, {
      fetchFn: env.fetchExterno,
    }),
    false,
  );
  assertEquals(
    await validarTokenAppCheck(tokens.tokenAppCheck, {
      fetchFn: env.fetchExterno,
    }),
    true,
  );

  // Supabase JWT: rejeita token forjado mesmo com payload 'sub' válido; aceita apenas validado por /auth/v1/user e não banido
  const jwtForjado = `${btoa('{"alg":"HS256","typ":"JWT"}')}.${btoa('{"sub":"usr_vitima"}')}.assinatura_falsa`;
  assertEquals(
    await extrairUsuarioJwtSupabase(`Bearer ${jwtForjado}`, {
      supabaseUrl: env.SUPABASE_URL,
      supabasePublishableKey: env.SUPABASE_PUBLISHABLE_KEY,
      fetchFn: env.fetchExterno,
    }),
    null,
  );
  const usr = await extrairUsuarioJwtSupabase(`Bearer ${tokens.jwtSupabase}`, {
    supabaseUrl: env.SUPABASE_URL,
    supabasePublishableKey: env.SUPABASE_PUBLISHABLE_KEY,
    fetchFn: env.fetchExterno,
  });
  assertEquals(usr?.userId, "usr_abc");

  // Rejeita usuário banido
  env.registrarUsuarioSupabase("jwt_usuario_banido", {
    id: "usr_banido",
    banned_until: new Date(Date.now() + 86_400_000).toISOString(),
  });
  assertEquals(
    await extrairUsuarioJwtSupabase("Bearer jwt_usuario_banido", {
      supabaseUrl: env.SUPABASE_URL,
      supabasePublishableKey: env.SUPABASE_PUBLISHABLE_KEY,
      fetchFn: env.fetchExterno,
    }),
    null,
  );

  // OIDC OpenPubkey: valida assinatura RS256 contra JWKS Apple/Google, aud e nonce
  const validacaoOidc = await validarAtestadoOidcOpenPubkey({
    atestadoOidcJwt: tokens.atestadoOidcJwt,
    chavePublicaPem: tokens.chavePublicaPem,
    fetchFn: env.fetchExterno,
  });
  assertEquals(validacaoOidc.valido, true);
  assertEquals(validacaoOidc.provedorOidc, "apple");

  // Rejeita OIDC com assinatura adulterada
  const partesOidc = tokens.atestadoOidcJwt.split(".");
  const oidcAdulterado = `${partesOidc[0]}.${partesOidc[1]}.AAAA_assinatura_invalida`;
  const resOidcForjado = await validarAtestadoOidcOpenPubkey({
    atestadoOidcJwt: oidcAdulterado,
    chavePublicaPem: tokens.chavePublicaPem,
    fetchFn: env.fetchExterno,
  });
  assertEquals(resOidcForjado.valido, false);

  // Rejeita OIDC emitido para client_id (aud) de outro aplicativo
  const tokensOutroApp = await construirTokensAssinadosTeste({
    provedor: "google",
    audienceOidc: "999999999-outroapp.apps.googleusercontent.com",
  });
  const resAudInvalida = await validarAtestadoOidcOpenPubkey({
    atestadoOidcJwt: tokensOutroApp.atestadoOidcJwt,
    chavePublicaPem: tokensOutroApp.chavePublicaPem,
    fetchFn: env.fetchExterno,
  });
  assertEquals(resAudInvalida.valido, false);

  // Rejeita quando a chave pública não corresponde ao nonce
  const validacaoChaveErrada = await validarAtestadoOidcOpenPubkey({
    atestadoOidcJwt: tokens.atestadoOidcJwt,
    chavePublicaPem: "OUTRA_CHAVE_PUBLICA",
    fetchFn: env.fetchExterno,
  });
  assertEquals(validacaoChaveErrada.valido, false);
});

Deno.test("verificador_assinatura_laudo: verifica assinatura ECDSA P-256 (DER e P1363) em META-INF/signatures.xml, cobertura obrigatória do XHTML/CSS e detecta adulteração", async () => {
  const env = new AmbienteFixalogFake();
  const encoder = new TextEncoder();
  const tokens = await construirTokensAssinadosTeste({ env });

  const xhtmlBytes = encoder.encode("<html><body>Relatório Íntegro</body></html>");
  const cssBytes = encoder.encode("body { color: #111; }");
  const digestXhtml = await calcularSha256Base64(xhtmlBytes);
  const digestCss = await calcularSha256Base64(cssBytes);

  const signedInfoXml = `<SignedInfo xmlns="http://www.w3.org/2000/09/xmldsig#">
  <CanonicalizationMethod Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"/>
  <SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256"/>
  <Reference URI="OEBPS/relatorio.xhtml">
    <DigestValue>${digestXhtml}</DigestValue>
  </Reference>
  <Reference URI="OEBPS/estilo.css">
    <DigestValue>${digestCss}</DigestValue>
  </Reference>
</SignedInfo>`;

  const sigDerBase64 = await tokens.assinarSignedInfoXml(signedInfoXml, "der");
  const sigP1363Base64 = await tokens.assinarSignedInfoXml(signedInfoXml, "p1363");

  const montarXml = (sigVal: string, signedInfo = signedInfoXml, incluirPubKey = true) =>
    `<?xml version="1.0" encoding="UTF-8"?>
<signatures xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <Signature xmlns="http://www.w3.org/2000/09/xmldsig#">
    ${signedInfo}
    <SignatureValue>${sigVal}</SignatureValue>
    <KeyInfo>
      <X509Data>
        <X509Certificate>${tokens.certificadoX509Base64}</X509Certificate>
      </X509Data>
      ${incluirPubKey ? `<PublicKeyPem>${tokens.chavePublicaPem}</PublicKeyPem>` : ""}
    </KeyInfo>
    <Object Id="oidc-attestation">
      <OidcIdToken>${tokens.atestadoOidcJwt}</OidcIdToken>
    </Object>
  </Signature>
</signatures>`;

  // 1. Assinatura ECDSA DER real (formato emitido pelo app Flutter) -> válida
  const epubValidoDer = construirZipEpubEmMemoria([
    { nome: "OEBPS/relatorio.xhtml", dados: xhtmlBytes },
    { nome: "OEBPS/estilo.css", dados: cssBytes },
    { nome: "META-INF/signatures.xml", dados: encoder.encode(montarXml(sigDerBase64)) },
  ]);
  const resDer = await verificarAssinaturaEpubXmlDsig(epubValidoDer, undefined, {
    fetchFn: env.fetchExterno,
  });
  assertEquals(resDer.valido, true);
  assertEquals(resDer.fingerprintChave, tokens.fingerprintSha256);
  assertEquals(resDer.nomeMantenedor, "Renato Ferreira");

  // 2. Assinatura ECDSA P1363 sem <PublicKeyPem> (extraindo SPKI P-256 de <X509Certificate>) -> válida
  const epubSemTagPubKey = construirZipEpubEmMemoria([
    { nome: "OEBPS/relatorio.xhtml", dados: xhtmlBytes },
    { nome: "OEBPS/estilo.css", dados: cssBytes },
    {
      nome: "META-INF/signatures.xml",
      dados: encoder.encode(montarXml(sigP1363Base64, signedInfoXml, false)),
    },
  ]);
  const resSemTag = await verificarAssinaturaEpubXmlDsig(epubSemTagPubKey, undefined, {
    fetchFn: env.fetchExterno,
  });
  assertEquals(resSemTag.valido, true);
  assertEquals(resSemTag.chavePublicaPem, tokens.chavePublicaPem);

  // 3. Rejeita SignatureValue arbitrário/falso mesmo quando os digests batem!
  const epubSigFalsa = construirZipEpubEmMemoria([
    { nome: "OEBPS/relatorio.xhtml", dados: xhtmlBytes },
    { nome: "OEBPS/estilo.css", dados: cssBytes },
    {
      nome: "META-INF/signatures.xml",
      dados: encoder.encode(
        montarXml("Y2hhdmVfYXNzaW5hdHVyYV9lY2RzYV92YWxpZGFfMTIzNDU2"),
      ),
    },
  ]);
  const resSigFalsa = await verificarAssinaturaEpubXmlDsig(epubSigFalsa, undefined, {
    fetchFn: env.fetchExterno,
  });
  assertEquals(resSigFalsa.valido, false);

  // 4. Rejeita adulteração de 1 byte do relatorio.xhtml
  const epubAdulterado = construirZipEpubEmMemoria([
    {
      nome: "OEBPS/relatorio.xhtml",
      dados: encoder.encode("<html><body>Relatório Adulterado</body></html>"),
    },
    { nome: "OEBPS/estilo.css", dados: cssBytes },
    { nome: "META-INF/signatures.xml", dados: encoder.encode(montarXml(sigDerBase64)) },
  ]);
  const resAdulterado = await verificarAssinaturaEpubXmlDsig(epubAdulterado, undefined, {
    fetchFn: env.fetchExterno,
  });
  assertEquals(resAdulterado.valido, false);
  assertEquals(
    resAdulterado.motivoErro?.includes("Divergência de hash SHA-256"),
    true,
  );

  // 5. Rejeita EPUB onde OEBPS/relatorio.xhtml não está assinado nas <Reference>
  const dummyBytes = encoder.encode("dummy");
  const digestDummy = await calcularSha256Base64(dummyBytes);
  const signedInfoSemXhtml = `<SignedInfo xmlns="http://www.w3.org/2000/09/xmldsig#">
  <Reference URI="OEBPS/dummy.txt"><DigestValue>${digestDummy}</DigestValue></Reference>
</SignedInfo>`;
  const sigDummy = await tokens.assinarSignedInfoXml(signedInfoSemXhtml, "der");
  const epubSemXhtmlAssinado = construirZipEpubEmMemoria([
    { nome: "OEBPS/dummy.txt", dados: dummyBytes },
    { nome: "OEBPS/relatorio.xhtml", dados: xhtmlBytes },
    {
      nome: "META-INF/signatures.xml",
      dados: encoder.encode(montarXml(sigDummy, signedInfoSemXhtml)),
    },
  ]);
  const resSemXhtml = await verificarAssinaturaEpubXmlDsig(
    epubSemXhtmlAssinado,
    undefined,
    { fetchFn: env.fetchExterno },
  );
  assertEquals(resSemXhtml.valido, false);

  // 6. Rejeições estruturais adicionais de XML-DSig e OIDC
  const epubSemSignatures = construirZipEpubEmMemoria([
    { nome: "OEBPS/relatorio.xhtml", dados: xhtmlBytes },
  ]);
  assertEquals(
    (await verificarAssinaturaEpubXmlDsig(epubSemSignatures, undefined, {
      fetchFn: env.fetchExterno,
    })).valido,
    false,
  );

  const epubSemSignedInfo = construirZipEpubEmMemoria([
    { nome: "OEBPS/relatorio.xhtml", dados: xhtmlBytes },
    {
      nome: "META-INF/signatures.xml",
      dados: encoder.encode("<signatures><Signature></Signature></signatures>"),
    },
  ]);
  assertEquals(
    (await verificarAssinaturaEpubXmlDsig(epubSemSignedInfo, undefined, {
      fetchFn: env.fetchExterno,
    })).valido,
    false,
  );

  const epubSemRefs = construirZipEpubEmMemoria([
    { nome: "OEBPS/relatorio.xhtml", dados: xhtmlBytes },
    {
      nome: "META-INF/signatures.xml",
      dados: encoder.encode(montarXml(sigDerBase64, "<SignedInfo></SignedInfo>")),
    },
  ]);
  assertEquals(
    (await verificarAssinaturaEpubXmlDsig(epubSemRefs, undefined, {
      fetchFn: env.fetchExterno,
    })).valido,
    false,
  );

  const signedInfoSemCss = `<SignedInfo xmlns="http://www.w3.org/2000/09/xmldsig#">
  <Reference URI="OEBPS/relatorio.xhtml"><DigestValue>${digestXhtml}</DigestValue></Reference>
</SignedInfo>`;
  const sigSemCss = await tokens.assinarSignedInfoXml(signedInfoSemCss, "der");
  const epubCssDescoberto = construirZipEpubEmMemoria([
    { nome: "OEBPS/relatorio.xhtml", dados: xhtmlBytes },
    { nome: "OEBPS/estilo.css", dados: cssBytes },
    {
      nome: "META-INF/signatures.xml",
      dados: encoder.encode(montarXml(sigSemCss, signedInfoSemCss)),
    },
  ]);
  assertEquals(
    (await verificarAssinaturaEpubXmlDsig(epubCssDescoberto, undefined, {
      fetchFn: env.fetchExterno,
    })).valido,
    false,
  );

  const epubSemOidc = construirZipEpubEmMemoria([
    { nome: "OEBPS/relatorio.xhtml", dados: xhtmlBytes },
    { nome: "OEBPS/estilo.css", dados: cssBytes },
    {
      nome: "META-INF/signatures.xml",
      dados: encoder.encode(
        `<signatures><Signature>${signedInfoXml}<SignatureValue>${sigDerBase64}</SignatureValue><KeyInfo><PublicKeyPem>${tokens.chavePublicaPem}</PublicKeyPem></KeyInfo></Signature></signatures>`,
      ),
    },
  ]);
  assertEquals(
    (await verificarAssinaturaEpubXmlDsig(epubSemOidc, undefined, {
      fetchFn: env.fetchExterno,
    })).valido,
    false,
  );

  // 7. Validação de rejeição de entradas malformadas em App Check, JWT Supabase e OIDC
  assertEquals(await validarTokenAppCheck(null), false);
  assertEquals(await validarTokenAppCheck("   "), false);
  assertEquals(await validarTokenAppCheck("nao-e-jwt"), false);
  assertEquals(await extrairUsuarioJwtSupabase(null), null);
  assertEquals(await extrairUsuarioJwtSupabase("Basic abc"), null);
  assertEquals(await extrairUsuarioJwtSupabase("Bearer curto"), null);

  const oidcMalformado = await validarAtestadoOidcOpenPubkey({
    chavePublicaPem: tokens.chavePublicaPem,
    atestadoOidcJwt: "token-invalido",
    fetchFn: env.fetchExterno,
  });
  assertEquals(oidcMalformado.valido, false);

  const jwtEmissorInvalido = `${btoa('{"alg":"RS256","kid":"k1"}')}.${btoa('{"iss":"https://evil.example","aud":"x","exp":9999999999}')}.sig`;
  const oidcEmissorInvalido = await validarAtestadoOidcOpenPubkey({
    chavePublicaPem: tokens.chavePublicaPem,
    atestadoOidcJwt: jwtEmissorInvalido,
    fetchFn: env.fetchExterno,
  });
  assertEquals(oidcEmissorInvalido.valido, false);

  // 8. Atalho confiável quando verificarChaveConfiavelNoBanco aprova a chave já registrada
  const resConfiavel = await verificarAssinaturaEpubXmlDsig(epubValidoDer, undefined, {
    fetchFn: env.fetchExterno,
    verificarChaveConfiavelNoBanco: () => Promise.resolve(true),
  });
  assertEquals(resConfiavel.valido, true);
});
