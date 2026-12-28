// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import { DDL_COMPLETO as DDL_CATALOGO } from "../../aresta_api/sql/generated/ts/catalogo_d1_sql.ts";
import { DDL_COMPLETO as DDL_FIXALOG } from "../../aresta_api/sql/generated/ts/fixalog_d1_sql.ts";
import { ClienteD1ExportFake } from "./cliente_d1_export_fake.ts";

Deno.test("cliente_d1_export_fake: retorna dump SQL determinístico, contabiliza chamadas e injeta falhas", async () => {
  const bytesEsperados = new TextEncoder().encode(
    `${DDL_FIXALOG}\n\n${DDL_CATALOGO}\n`,
  );
  const fake = new ClienteD1ExportFake(bytesEsperados);

  const exportado = await fake.exportarBancoSql();
  assertEquals(exportado, bytesEsperados);
  assertEquals(fake.exportacoesExecutadas, 1);

  // Alterar buffer retornado não corrompe estado interno do Fake
  exportado[0] = 0;
  const segunda = await fake.exportarBancoSql();
  assertEquals(segunda, bytesEsperados);
  assertEquals(fake.exportacoesExecutadas, 2);

  fake.falharProximaExportacao("Cloudflare D1 503");
  await assertRejects(() => fake.exportarBancoSql(), Error, "Cloudflare D1 503");

  // Após consumir a falha única, volta a funcionar normalmente
  assertEquals(await fake.exportarBancoSql(), bytesEsperados);

  fake.definirDumpSql(new TextEncoder().encode("CREATE TABLE t (id INT);"));
  assertEquals(
    new TextDecoder().decode(await fake.exportarBancoSql()),
    "CREATE TABLE t (id INT);",
  );
});
