// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import { ClienteGoogleDriveFake } from "../src/cliente_google_drive_fake.ts";

Deno.test("cliente_google_drive_fake: fatia intervalo exato por offset e tamanho e respeita erroForcado", async () => {
  const fake = new ClienteGoogleDriveFake();
  fake.registrarArquivo("drv-1", new Uint8Array([10, 20, 30, 40, 50, 60]));

  const fatia = await fake.baixarIntervaloTar("drv-1", 2, 3);
  assertEquals(fatia, new Uint8Array([30, 40, 50]));
  assertEquals(fake.chamadas, [{ driveFileId: "drv-1", offsetDados: 2, tamanhoBytes: 3 }]);

  await assertRejects(
    () => fake.baixarIntervaloTar("drv-inexistente", 0, 2),
    Error,
    "não encontrado",
  );
  await assertRejects(
    () => fake.baixarIntervaloTar("drv-1", 4, 10),
    Error,
    "fora dos limites",
  );

  fake.erroForcado = "Falha forçada no Drive";
  await assertRejects(
    () => fake.baixarIntervaloTar("drv-1", 0, 1),
    Error,
    "Falha forçada no Drive",
  );
});
