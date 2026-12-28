// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertRejects } from "@std/assert";
import { calcularSha256Hex } from "../../supabase/functions/atualizar-dados-dinamicos/publicador_r2_sigv4.ts";
import { ClienteGoogleDriveFake } from "./cliente_google_drive_fake.ts";

Deno.test("cliente_google_drive_fake: gerencia pastas idempotentes, lixeira, idempotência SHA-256, PATCH sem duplicar e Fail-Fast", async () => {
  const drive = new ClienteGoogleDriveFake();
  const raiz = await drive.criarPastaRaiz("aresta-clima-historico");
  const raizRepetida = await drive.criarPastaRaiz("aresta-clima-historico");
  assertEquals(raiz.id, raizRepetida.id);

  const pastaMes = await drive.garantirPasta(raiz.id, [
    "v2",
    "ano=2026",
    "mes=12",
  ]);
  const pastaMes2 = await drive.garantirPasta(raiz.id, [
    "v2",
    "ano=2026",
    "mes=12",
  ]);
  assertEquals(pastaMes, pastaMes2);

  const bytes1 = new TextEncoder().encode("conteudo-tar-1");
  const sha1 = await calcularSha256Hex(bytes1);
  const meta1 = await drive.enviarArquivoResumable({
    pastaPaiId: pastaMes,
    nomeArquivo: "previsoes_2026-12-10.tar",
    contentType: "application/x-tar",
    bytes: bytes1,
    sha256Esperado: sha1,
  });
  assertEquals(meta1.sha256Checksum, sha1);
  assertEquals(drive.uploadsExecutados, 1);

  // Reenvio com mesmo SHA-256 -> idempotente (não dispara novo upload)
  const metaSkip = await drive.enviarArquivoResumable({
    pastaPaiId: pastaMes,
    nomeArquivo: "previsoes_2026-12-10.tar",
    contentType: "application/x-tar",
    bytes: bytes1,
    sha256Esperado: sha1,
  });
  assertEquals(metaSkip.id, meta1.id);
  assertEquals(drive.uploadsExecutados, 1);

  // Reenvio com conteúdo diferente -> atualiza in-place (mesmo ID, novo SHA)
  const bytes2 = new TextEncoder().encode("conteudo-tar-2");
  const sha2 = await calcularSha256Hex(bytes2);
  const metaPatch = await drive.enviarArquivoResumable({
    pastaPaiId: pastaMes,
    nomeArquivo: "previsoes_2026-12-10.tar",
    contentType: "application/x-tar",
    bytes: bytes2,
    sha256Esperado: sha2,
  });
  assertEquals(metaPatch.id, meta1.id);
  assertEquals(metaPatch.sha256Checksum, sha2);
  assertEquals(drive.uploadsExecutados, 2);

  // Item na lixeira é ignorado (cria novo arquivo ativo)
  assertEquals(drive.obterBytesArquivo(meta1.id), bytes2);
  drive.moverParaLixeira(meta1.id);
  assertEquals(drive.obterBytesArquivo(meta1.id), undefined);
  assertEquals(
    await drive.buscarArquivoPorNome(pastaMes, "previsoes_2026-12-10.tar"),
    null,
  );
  const metaNovoAtivo = await drive.enviarArquivoResumable({
    pastaPaiId: pastaMes,
    nomeArquivo: "previsoes_2026-12-10.tar",
    contentType: "application/x-tar",
    bytes: bytes2,
    sha256Esperado: sha2,
  });
  assert(metaNovoAtivo.id !== meta1.id);

  // Duplicata ativa homônima dispara erro Fail-Fast
  drive.injetarDuplicataAtiva(pastaMes, "previsoes_2026-12-10.tar", bytes2, sha2);
  await assertRejects(
    () => drive.buscarArquivoPorNome(pastaMes, "previsoes_2026-12-10.tar"),
    Error,
    "duplicados",
  );
});

Deno.test("cliente_google_drive_fake: simula divergência/ausência de sha256Checksum e falha explícita de upload", async () => {
  const drive = new ClienteGoogleDriveFake();
  const raiz = await drive.criarPastaRaiz("aresta-clima-historico");
  const bytes = new Uint8Array([1, 2, 3]);
  const sha = await calcularSha256Hex(bytes);

  drive.corromperSha256NoArquivo("corrompido.tar", "0".repeat(64));
  await assertRejects(
    () =>
      drive.enviarArquivoResumable({
        pastaPaiId: raiz.id,
        nomeArquivo: "corrompido.tar",
        contentType: "application/x-tar",
        bytes,
        sha256Esperado: sha,
      }),
    Error,
    "SHA-256",
  );

  drive.corromperSha256NoArquivo("sem_sha.tar", null);
  await assertRejects(
    () =>
      drive.enviarArquivoResumable({
        pastaPaiId: raiz.id,
        nomeArquivo: "sem_sha.tar",
        contentType: "application/x-tar",
        bytes,
        sha256Esperado: sha,
      }),
    Error,
    "sha256Checksum",
  );

  drive.falharNoArquivo("falha.tar", "Drive 503");
  await assertRejects(
    () =>
      drive.enviarArquivoResumable({
        pastaPaiId: raiz.id,
        nomeArquivo: "falha.tar",
        contentType: "application/x-tar",
        bytes,
        sha256Esperado: sha,
      }),
    Error,
    "Drive 503",
  );
});

Deno.test("cliente_google_drive_fake: lista arquivos ativos em pasta, baixa, move para quarentena, exclui definitivamente e injeta falhas", async () => {
  const drive = new ClienteGoogleDriveFake();
  const raiz = await drive.criarPastaRaiz("aresta-backups");
  const ativos = await drive.garantirPasta(raiz.id, ["ativos"]);
  const quarentena = await drive.garantirPasta(raiz.id, ["_quarentena", "2026-12-28"]);
  // Subpasta dentro de ativos não deve aparecer em listarArquivosEmPasta
  await drive.garantirPasta(ativos, ["subpasta_ignorada"]);

  const b1 = new Uint8Array([10, 20, 30]);
  const b2 = new Uint8Array([40, 50]);
  const s1 = await calcularSha256Hex(b1);
  const s2 = await calcularSha256Hex(b2);

  const m2 = await drive.enviarArquivoResumable({
    pastaPaiId: ativos,
    nomeArquivo: "b.age",
    contentType: "application/octet-stream",
    bytes: b2,
    sha256Esperado: s2,
  });
  const m1 = await drive.enviarArquivoResumable({
    pastaPaiId: ativos,
    nomeArquivo: "a.age",
    contentType: "application/octet-stream",
    bytes: b1,
    sha256Esperado: s1,
  });

  const listaAtivos = await drive.listarArquivosEmPasta(ativos);
  assertEquals(listaAtivos.map((f) => f.name), ["a.age", "b.age"]);

  assertEquals(await drive.baixarArquivo(m1.id), b1);
  await assertRejects(() => drive.baixarArquivo("inexistente"), Error, "não encontrado");

  await drive.moverArquivo(m1.id, ativos, quarentena);
  assertEquals(drive.arquivosMovidos, [{ id: m1.id, origem: ativos, destino: quarentena }]);
  assertEquals((await drive.listarArquivosEmPasta(ativos)).map((f) => f.name), ["b.age"]);
  assertEquals((await drive.listarArquivosEmPasta(quarentena)).map((f) => f.name), ["a.age"]);
  await assertRejects(
    () => drive.moverArquivo(m1.id, ativos, quarentena),
    Error,
    "origem",
  );
  await assertRejects(
    () => drive.moverArquivo("inexistente", ativos, quarentena),
    Error,
    "não encontrado",
  );

  await drive.excluirArquivoDefinitivamente(m1.id);
  assertEquals(drive.arquivosExcluidosDefinitivamente, [m1.id]);
  assertEquals(await drive.listarArquivosEmPasta(quarentena), []);
  await assertRejects(
    () => drive.excluirArquivoDefinitivamente(m1.id),
    Error,
    "não encontrado",
  );

  // Injeção de falhas determinísticas nos novos métodos
  drive.falharAoListarPasta(ativos, "list 503");
  await assertRejects(() => drive.listarArquivosEmPasta(ativos), Error, "list 503");

  drive.falharAoBaixarId(m2.id, "download 503");
  await assertRejects(() => drive.baixarArquivo(m2.id), Error, "download 503");

  drive.falharAoMoverId(m2.id, "move 503");
  await assertRejects(() => drive.moverArquivo(m2.id, ativos, quarentena), Error, "move 503");

  drive.falharAoExcluirId(m2.id, "delete 503");
  await assertRejects(() => drive.excluirArquivoDefinitivamente(m2.id), Error, "delete 503");
});
