// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import { construirRotaAdminMidiaPerfil } from "../../../aresta_api/openapi/generated/ts/identidade_perfil.ts";
import {
  ROTA_VERIFICAR_SAUDE_ADMIN_MIDIA_PERFIL,
  URL_SERVIDOR_PADRAO,
} from "../../../aresta_api/openapi/generated/ts/midia_perfil.ts";
import { ClienteMidiaAdminR2Http } from "./cliente_midia_admin_r2.ts";

const TOKEN_ADMIN = "token-admin-aresta-r2-super-seguro-32-chars-ok";

Deno.test("ClienteMidiaAdminR2Http: verifica saúde e remove mídia em micro-servidor HTTP local autenticado", async () => {
  const ac = new AbortController();
  const servidor = Deno.serve(
    { port: 0, hostname: "127.0.0.1", signal: ac.signal, onListen: () => {} },
    (req) => {
      const url = new URL(req.url);
      if (req.headers.get("Authorization") !== `Bearer ${TOKEN_ADMIN}`) {
        return new Response("nao autorizado", { status: 403 });
      }
      if (
        req.method === "GET" &&
        url.pathname === ROTA_VERIFICAR_SAUDE_ADMIN_MIDIA_PERFIL
      ) {
        return new Response(
          JSON.stringify({
            status: "ok",
            servico: "cloudflare-app-links-midia-perfil",
            verificado_em: "2026-12-24T04:15:00.000Z",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (
        req.method === "DELETE" &&
        url.pathname === construirRotaAdminMidiaPerfil("hv7YWgTBQGyWOX")
      ) {
        return new Response(
          JSON.stringify({
            autor_id_publico: "hv7YWgTBQGyWOX",
            arquivos_removidos: 3,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("erro interno", { status: 500 });
    },
  );

  try {
    const cliente = new ClienteMidiaAdminR2Http({
      tokenAdmin: TOKEN_ADMIN,
      urlBase: `http://127.0.0.1:${servidor.addr.port}`,
    });

    assertEquals((await cliente.verificarSaude()).status, "ok");
    assertEquals(await cliente.removerMidiaPerfil("hv7YWgTBQGyWOX"), {
      autor_id_publico: "hv7YWgTBQGyWOX",
      arquivos_removidos: 3,
    });
  } finally {
    ac.abort();
    await servidor.finished;
  }
});

Deno.test("ClienteMidiaAdminR2Http: utiliza URL_SERVIDOR_PADRAO de aresta_api quando urlBase é omitida", async () => {
  let urlChamada = "";
  const cliente = new ClienteMidiaAdminR2Http({
    tokenAdmin: TOKEN_ADMIN,
    fetchFn: (input) => {
      urlChamada = String(input);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            status: "ok",
            servico: "cloudflare-app-links-midia-perfil",
            verificado_em: "2026-12-24T04:15:00.000Z",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    },
  });

  await cliente.verificarSaude();

  assertEquals(
    urlChamada,
    `${URL_SERVIDOR_PADRAO}${ROTA_VERIFICAR_SAUDE_ADMIN_MIDIA_PERFIL}`,
  );
});

Deno.test("ClienteMidiaAdminR2Http: propaga erro HTTP na remoção de mídia", async () => {
  const cliente = new ClienteMidiaAdminR2Http({
    tokenAdmin: TOKEN_ADMIN,
    fetchFn: () => Promise.resolve(new Response("erro", { status: 500 })),
  });

  await assertRejects(
    () => cliente.removerMidiaPerfil("FALHA123456789"),
    Error,
    "500",
  );
});

Deno.test("ClienteMidiaAdminR2Http: propaga erro HTTP 403 na verificação de saúde", async () => {
  const cliente = new ClienteMidiaAdminR2Http({
    tokenAdmin: "token-errado",
    fetchFn: () => Promise.resolve(new Response("negado", { status: 403 })),
  });

  await assertRejects(() => cliente.verificarSaude(), Error, "403");
});

Deno.test("ClienteMidiaAdminR2Http: rejeita payload de saúde cujo status seja diferente de ok", async () => {
  const cliente = new ClienteMidiaAdminR2Http({
    tokenAdmin: TOKEN_ADMIN,
    fetchFn: () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            status: "degradado",
            servico: "cloudflare-app-links-midia-perfil",
            verificado_em: "2026-12-24T04:15:00.000Z",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
  });

  await assertRejects(() => cliente.verificarSaude(), Error, "saúde inválido");
});
