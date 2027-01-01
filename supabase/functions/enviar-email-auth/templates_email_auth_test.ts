// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  assert,
  assertEquals,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import {
  URL_REDIRECT_OTP_APP,
  URL_REDIRECT_OTP_EDITOR,
} from "../../../aresta_api/openapi/generated/ts/identidade_perfil.ts";
import {
  CATALOGO_IDIOMAS_OFICIAIS_ARESTA,
  IDIOMAS_OFICIAIS_ARESTA,
} from "../../../aresta_api/openapi/generated/ts/idiomas_oficiais.ts";
import { ROTA_VERIFICAR_OTP_AUTH } from "../../../aresta_api/openapi/generated/ts/perfil.ts";
import {
  acoesSuportadasEmailAuth,
  listarIdiomasTemplateEmailAuth,
  montarDespachosEmailAuth,
  resolverIdiomaEmailAuth,
} from "./templates_email_auth.ts";

Deno.test("templates_email_auth: paridade 1:1 com CATALOGO_IDIOMAS_OFICIAIS_ARESTA de aresta_api", () => {
  assertEquals(
    [...listarIdiomasTemplateEmailAuth()].sort(),
    [...IDIOMAS_OFICIAIS_ARESTA].sort(),
  );
  assertEquals(
    [...acoesSuportadasEmailAuth()].sort(),
    [
      "email",
      "email_change",
      "invite",
      "magiclink",
      "reauthentication",
      "recovery",
      "signup",
    ],
  );
});

Deno.test("resolverIdiomaEmailAuth: respeita cascata fechada perfis -> user_metadata -> pt-BR", () => {
  // Perfil prevalece sobre user_metadata
  assertEquals(resolverIdiomaEmailAuth("ja-JP", "en-US"), "ja");
  assertEquals(resolverIdiomaEmailAuth("de", "fr"), "de");

  // Perfil explicitamente fora dos 9 oficiais cai para pt (não degrada para user_metadata nem en)
  assertEquals(resolverIdiomaEmailAuth("ko-KR", "en-US"), "pt");

  // Sem perfil -> usa user_metadata normalizado
  assertEquals(resolverIdiomaEmailAuth(null, "ar-SA"), "ar");
  assertEquals(resolverIdiomaEmailAuth("  ", "nl_NL"), "nl");

  // Ausentes ou fora dos 9 oficiais -> fallback obrigatório pt (nunca en)
  assertEquals(resolverIdiomaEmailAuth(null, null), "pt");
  assertEquals(resolverIdiomaEmailAuth(undefined, undefined), "pt");
  assertEquals(resolverIdiomaEmailAuth(null, "zh-CN"), "pt");
});

Deno.test("montarDespachosEmailAuth: acoes somente-OTP omitem /auth/v1/verify mesmo com token_hash preenchido e suportam os 9 idiomas e RTL Gmail", () => {
  const acoesSomenteOtp = [
    "magiclink",
    "email",
    "signup",
    "reauthentication",
  ] as const;

  for (const meta of CATALOGO_IDIOMAS_OFICIAIS_ARESTA) {
    for (const acao of acoesSomenteOtp) {
      const despachos = montarDespachosEmailAuth({
        evento: {
          user: {
            id: "11111111-1111-4111-8111-111111111111",
            email: "escalador@exemplo.com",
          },
          email_data: {
            email_action_type: acao,
            token: "482910",
            token_hash: "hash-que-nao-deve-virar-link",
            redirect_to: "https://arestaclimb.com/app",
          },
        },
        idiomaPerfil: meta.codigo_bcp47,
        supabaseUrl: "https://yzkhiaoqtxvvcyyuwmqg.supabase.co",
        webhookId: "msg_otp_1",
      });

      assertEquals(despachos.length, 1);
      const item = despachos[0];
      assertEquals(item.idiomaResolvido, meta.codigo_base);
      assertEquals(item.destinatarioEmail, "escalador@exemplo.com");
      assertEquals(item.chaveIdempotencia, "auth-email-msg_otp_1");
      assertStringIncludes(item.texto, "482910");
      assertStringIncludes(item.html, "482910");
      assertStringIncludes(item.html, `lang="${meta.codigo_bcp47}"`);
      const dirEsperado = meta.eh_rtl ? "rtl" : "ltr";
      assertStringIncludes(item.html, `dir="${dirEsperado}"`);
      assertStringIncludes(
        item.html,
        `<div role="presentation" lang="${meta.codigo_bcp47}" dir="${dirEsperado}"`,
      );
      if (meta.eh_rtl) {
        assertStringIncludes(item.html, "direction:rtl;text-align:right;");
      }
      assertStringIncludes(
        item.html,
        'dir="ltr" style="direction:ltr;unicode-bidi:isolate;',
      );
      // NUNCA emite link /auth/v1/verify em ações somente-OTP
      assert(!item.html.includes(ROTA_VERIFICAR_OTP_AUTH));
      assert(!item.texto.includes(ROTA_VERIFICAR_OTP_AUTH));
    }
  }
});

Deno.test("montarDespachosEmailAuth: diferencia textos de OTP (magiclink/email/signup) entre App Aresta Climb, Aresta Editor e fallback neutro nos 9 idiomas", () => {
  const acoesOrigem = ["magiclink", "email", "signup"] as const;

  for (const meta of CATALOGO_IDIOMAS_OFICIAIS_ARESTA) {
    for (const acao of acoesOrigem) {
      const [appMsg] = montarDespachosEmailAuth({
        evento: {
          user: {
            id: "11111111-1111-4111-8111-111111111111",
            email: "escalador@exemplo.com",
          },
          email_data: {
            email_action_type: acao,
            token: "654321",
            redirect_to: URL_REDIRECT_OTP_APP,
          },
        },
        idiomaPerfil: meta.codigo_bcp47,
        supabaseUrl: "https://yzkhiaoqtxvvcyyuwmqg.supabase.co",
        webhookId: `msg_app_${meta.codigo_base}_${acao}`,
      });

      const [editorMsg] = montarDespachosEmailAuth({
        evento: {
          user: {
            id: "11111111-1111-4111-8111-111111111111",
            email: "editor@exemplo.com",
          },
          email_data: {
            email_action_type: acao,
            token: "654321",
            redirect_to: URL_REDIRECT_OTP_EDITOR,
          },
        },
        idiomaPerfil: meta.codigo_bcp47,
        supabaseUrl: "https://yzkhiaoqtxvvcyyuwmqg.supabase.co",
        webhookId: `msg_editor_${meta.codigo_base}_${acao}`,
      });

      const [genericoMsg] = montarDespachosEmailAuth({
        evento: {
          user: {
            id: "11111111-1111-4111-8111-111111111111",
            email: "neutro@exemplo.com",
          },
          email_data: {
            email_action_type: acao,
            token: "654321",
            redirect_to: "http://localhost:3000",
          },
        },
        idiomaPerfil: meta.codigo_bcp47,
        supabaseUrl: "https://yzkhiaoqtxvvcyyuwmqg.supabase.co",
        webhookId: `msg_gen_${meta.codigo_base}_${acao}`,
      });

      // App jamais menciona Aresta Editor; Editor sempre menciona Aresta Editor no assunto e corpo
      assert(!appMsg.assunto.includes("Aresta Editor"));
      assert(!appMsg.texto.includes("Aresta Editor"));
      assertStringIncludes(appMsg.texto, "Aresta Climb");
      assert(!appMsg.html.includes(ROTA_VERIFICAR_OTP_AUTH));

      assertStringIncludes(editorMsg.assunto, "Aresta Editor");
      assertStringIncludes(editorMsg.texto, "Aresta Editor");
      assert(!editorMsg.html.includes(ROTA_VERIFICAR_OTP_AUTH));

      // Fallback neutro mantém referência ao ecossistema sem vazar link /auth/v1/verify
      assertStringIncludes(genericoMsg.texto, "Aresta Editor");
      assert(!genericoMsg.html.includes(ROTA_VERIFICAR_OTP_AUTH));
      assert(appMsg.assunto !== editorMsg.assunto);
      assert(appMsg.texto !== editorMsg.texto);
    }
  }
});

Deno.test("montarDespachosEmailAuth: Secure Email Change duplo gera 2 despachos com mapeamento invertido e filtro estrito de redirect_to", () => {
  const despachos = montarDespachosEmailAuth({
    evento: {
      user: {
        id: "11111111-1111-4111-8111-111111111111",
        email: "atual@exemplo.com",
        new_email: "novo@exemplo.com",
      },
      email_data: {
        email_action_type: "email_change",
        token: "111222",
        token_hash: "hash-para-novo-email",
        token_new: "333444",
        token_hash_new: "hash-para-email-atual",
        redirect_to: "https://arestaclimb.com/conta",
      },
    },
    idiomaPerfil: "ar",
    supabaseUrl: "https://yzkhiaoqtxvvcyyuwmqg.supabase.co/",
    webhookId: "msg_change_1",
  });

  assertEquals(despachos.length, 2);

  // 1º despacho: e-mail atual recebe token + token_hash_new
  assertEquals(despachos[0].destinatarioEmail, "atual@exemplo.com");
  assertEquals(despachos[0].chaveIdempotencia, "auth-email-msg_change_1-atual");
  assertStringIncludes(despachos[0].html, "111222");
  assertStringIncludes(
    despachos[0].html,
    `https://yzkhiaoqtxvvcyyuwmqg.supabase.co${ROTA_VERIFICAR_OTP_AUTH}?token=hash-para-email-atual&amp;type=email_change&amp;redirect_to=https%3A%2F%2Farestaclimb.com%2Fconta`,
  );

  // 2º despacho: novo e-mail recebe token_new + token_hash
  assertEquals(despachos[1].destinatarioEmail, "novo@exemplo.com");
  assertEquals(despachos[1].chaveIdempotencia, "auth-email-msg_change_1-novo");
  assertStringIncludes(despachos[1].html, "333444");
  assertStringIncludes(
    despachos[1].html,
    `https://yzkhiaoqtxvvcyyuwmqg.supabase.co${ROTA_VERIFICAR_OTP_AUTH}?token=hash-para-novo-email&amp;type=email_change&amp;redirect_to=https%3A%2F%2Farestaclimb.com%2Fconta`,
  );
});

Deno.test("montarDespachosEmailAuth: email_change simples, recovery e invite ignoram redirect_to perigoso e escapam XSS", () => {
  const simples = montarDespachosEmailAuth({
    evento: {
      user: {
        id: "11111111-1111-4111-8111-111111111111",
        new_email: "troca@exemplo.com",
      },
      email_data: {
        email_action_type: "email_change",
        token: "<b>999000</b>",
        token_hash: "hash-simples",
        redirect_to: "javascript:alert(1)",
        site_url: "https://arestaclimb.com",
      },
    },
    idiomaPerfil: "en",
    supabaseUrl: "https://yzkhiaoqtxvvcyyuwmqg.supabase.co",
    webhookId: "msg_simples",
  });
  assertEquals(simples.length, 1);
  assertEquals(simples[0].destinatarioEmail, "troca@exemplo.com");
  assertStringIncludes(simples[0].html, "&lt;b&gt;999000&lt;/b&gt;");
  assert(!simples[0].html.includes("javascript:"));
  // Não usa site_url como fallback em redirect_to
  assert(!simples[0].html.includes("redirect_to="));
  assertStringIncludes(
    simples[0].html,
    `${ROTA_VERIFICAR_OTP_AUTH}?token=hash-simples&amp;type=email_change"`,
  );

  // Recovery somente com link (sem token numérico) e URL redirect malformada ignorada
  const recoveryUrlRuim = montarDespachosEmailAuth({
    evento: {
      user: {
        id: "11111111-1111-4111-8111-111111111111",
        email: "rec@exemplo.com",
      },
      email_data: {
        email_action_type: "recovery",
        token_hash: "hash-rec-ruim",
        redirect_to: "nao-e-url",
      },
    },
    idiomaPerfil: "fr",
    supabaseUrl: "https://yzkhiaoqtxvvcyyuwmqg.supabase.co",
    webhookId: "msg_rec_ruim",
  });
  assertEquals(recoveryUrlRuim.length, 1);
  assert(!recoveryUrlRuim[0].texto.includes("redirect_to="));

  const recovery = montarDespachosEmailAuth({
    evento: {
      user: {
        id: "11111111-1111-4111-8111-111111111111",
        email: "rec@exemplo.com",
      },
      email_data: {
        email_action_type: "recovery",
        token_hash: "hash-rec",
        redirect_to: "http://localhost:3000/reset",
      },
    },
    idiomaPerfil: "fr",
    supabaseUrl: "https://yzkhiaoqtxvvcyyuwmqg.supabase.co",
    webhookId: "msg_rec",
  });
  assertEquals(recovery.length, 1);
  assertStringIncludes(
    recovery[0].texto,
    `${ROTA_VERIFICAR_OTP_AUTH}?token=hash-rec&type=recovery&redirect_to=http%3A%2F%2Flocalhost%3A3000%2Freset`,
  );

  // Invite somente com código OTP (sem token_hash)
  const invite = montarDespachosEmailAuth({
    evento: {
      user: {
        id: "11111111-1111-4111-8111-111111111111",
        email: "conv@exemplo.com",
      },
      email_data: {
        email_action_type: "invite",
        token: "555666",
        redirect_to: "nao-e-url",
      },
    },
    idiomaPerfil: "it",
    supabaseUrl: "https://yzkhiaoqtxvvcyyuwmqg.supabase.co",
    webhookId: "msg_inv",
  });
  assertEquals(invite.length, 1);
  assertStringIncludes(invite[0].html, "555666");
  assert(!invite[0].html.includes(ROTA_VERIFICAR_OTP_AUTH));

  // email_change simples com fallback para user.email quando new_email ausente
  const simplesEmailAtual = montarDespachosEmailAuth({
    evento: {
      user: {
        id: "11111111-1111-4111-8111-111111111111",
        email: "unico@exemplo.com",
      },
      email_data: {
        email_action_type: "email_change",
        token_hash: "hash-unico",
      },
    },
    idiomaPerfil: "es",
    supabaseUrl: "https://yzkhiaoqtxvvcyyuwmqg.supabase.co",
    webhookId: "msg_unico",
  });
  assertEquals(simplesEmailAtual[0].destinatarioEmail, "unico@exemplo.com");

  // Secure Email Change quando apenas token_hash_new está presente para atual e token_hash para novo
  const duploSoHash = montarDespachosEmailAuth({
    evento: {
      user: {
        id: "11111111-1111-4111-8111-111111111111",
        email: "old@exemplo.com",
        new_email: "new@exemplo.com",
      },
      email_data: {
        email_action_type: "email_change",
        token_hash: "h-new",
        token_hash_new: "h-old",
      },
    },
    idiomaPerfil: "pt",
    supabaseUrl: "https://yzkhiaoqtxvvcyyuwmqg.supabase.co",
    webhookId: "msg_duplo_hash",
  });
  assertEquals(duploSoHash.length, 2);

  // Secure Email Change somente com códigos OTP e email_change simples somente com token
  const duploSoOtp = montarDespachosEmailAuth({
    evento: {
      user: {
        id: "11111111-1111-4111-8111-111111111111",
        email: "old@exemplo.com",
        new_email: "new@exemplo.com",
      },
      email_data: {
        email_action_type: "email_change",
        token: "111222",
        token_new: "333444",
      },
    },
    idiomaPerfil: "pt",
    supabaseUrl: "https://yzkhiaoqtxvvcyyuwmqg.supabase.co",
    webhookId: "msg_duplo_otp",
  });
  assertEquals(duploSoOtp.length, 2);
  assert(!duploSoOtp[0].html.includes(ROTA_VERIFICAR_OTP_AUTH));
  assert(!duploSoOtp[1].html.includes(ROTA_VERIFICAR_OTP_AUTH));

  const simplesSoOtp = montarDespachosEmailAuth({
    evento: {
      user: {
        id: "11111111-1111-4111-8111-111111111111",
        new_email: "otp@exemplo.com",
      },
      email_data: { email_action_type: "email_change", token: "777888" },
    },
    idiomaPerfil: "pt",
    supabaseUrl: "https://yzkhiaoqtxvvcyyuwmqg.supabase.co",
    webhookId: "msg_simples_otp",
  });
  assertEquals(simplesSoOtp.length, 1);
  assert(!simplesSoOtp[0].html.includes(ROTA_VERIFICAR_OTP_AUTH));
});

Deno.test("montarDespachosEmailAuth: rejeita acao desconhecida, destinatario ausente ou credenciais obrigatorias ausentes", () => {
  const baseUrl = "https://yzkhiaoqtxvvcyyuwmqg.supabase.co";
  // Ação desconhecida
  assertThrows(() =>
    montarDespachosEmailAuth({
      evento: {
        user: { id: "11111111-1111-4111-8111-111111111111", email: "a@b.com" },
        email_data: { email_action_type: "acao_desconhecida", token: "123456" },
      },
      idiomaPerfil: "pt",
      supabaseUrl: baseUrl,
      webhookId: "msg_err_1",
    })
  );

  // Somente-OTP sem token
  assertThrows(() =>
    montarDespachosEmailAuth({
      evento: {
        user: { id: "11111111-1111-4111-8111-111111111111", email: "a@b.com" },
        email_data: { email_action_type: "magiclink", token_hash: "so-hash" },
      },
      idiomaPerfil: "pt",
      supabaseUrl: baseUrl,
      webhookId: "msg_err_2",
    })
  );

  // Sem destinatário
  assertThrows(() =>
    montarDespachosEmailAuth({
      evento: {
        user: { id: "11111111-1111-4111-8111-111111111111" },
        email_data: { email_action_type: "magiclink", token: "123456" },
      },
      idiomaPerfil: "pt",
      supabaseUrl: baseUrl,
      webhookId: "msg_err_3",
    })
  );

  // Link action sem token e sem token_hash
  assertThrows(() =>
    montarDespachosEmailAuth({
      evento: {
        user: { id: "11111111-1111-4111-8111-111111111111", email: "a@b.com" },
        email_data: { email_action_type: "recovery" },
      },
      idiomaPerfil: "pt",
      supabaseUrl: baseUrl,
      webhookId: "msg_err_4",
    })
  );

  // email_change sem destinatário
  assertThrows(() =>
    montarDespachosEmailAuth({
      evento: {
        user: { id: "11111111-1111-4111-8111-111111111111" },
        email_data: { email_action_type: "email_change", token: "123456" },
      },
      idiomaPerfil: "pt",
      supabaseUrl: baseUrl,
      webhookId: "msg_err_5",
    })
  );

  // email_change duplo faltando credenciais de um dos lados
  assertThrows(() =>
    montarDespachosEmailAuth({
      evento: {
        user: {
          id: "11111111-1111-4111-8111-111111111111",
          email: "old@exemplo.com",
          new_email: "new@exemplo.com",
        },
        email_data: {
          email_action_type: "email_change",
          token_new: "999888",
        },
      },
      idiomaPerfil: "pt",
      supabaseUrl: baseUrl,
      webhookId: "msg_err_6",
    })
  );

  // email_change simples sem credenciais e recovery sem destinatário
  assertThrows(() =>
    montarDespachosEmailAuth({
      evento: {
        user: { id: "11111111-1111-4111-8111-111111111111", email: "a@b.com" },
        email_data: { email_action_type: "email_change" },
      },
      idiomaPerfil: "pt",
      supabaseUrl: baseUrl,
      webhookId: "msg_err_7",
    })
  );

  assertThrows(() =>
    montarDespachosEmailAuth({
      evento: {
        user: { id: "11111111-1111-4111-8111-111111111111" },
        email_data: { email_action_type: "recovery", token_hash: "h" },
      },
      idiomaPerfil: "pt",
      supabaseUrl: baseUrl,
      webhookId: "msg_err_8",
    })
  );
});
