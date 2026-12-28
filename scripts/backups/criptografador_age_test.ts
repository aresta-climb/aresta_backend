// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertRejects } from "@std/assert";
import {
  comprimirBytesComZstd,
  criptografarBytesComAge,
  descomprimirBytesComZstd,
  descriptografarBytesComAge,
  executarSubprocessoDeno,
  interpretarChavesPublicasAgePqc,
} from "./criptografador_age.ts";

const CHAVE_PQ_1 = "age1pq1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq2x4z";
const CHAVE_PQ_2 = "age1pq1zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz9k3m";

Deno.test("criptografador_age: valida múltiplas chaves age1pq1..., deduplica e rejeita chave clássica ou secreta sem vazar conteúdo", () => {
  const chaves = interpretarChavesPublicasAgePqc(`
    # Chave principal de backup
    ${CHAVE_PQ_1}

    ${CHAVE_PQ_2}
    # Duplicata ignorada
    ${CHAVE_PQ_1}
  `);
  assertEquals(chaves, [CHAVE_PQ_1, CHAVE_PQ_2]);

  // Segredo vazio ou apenas comentários falha Fail-Fast
  let falhouVazio = false;
  try {
    interpretarChavesPublicasAgePqc("  # apenas comentario\n\n  ");
  } catch (e) {
    falhouVazio = String(e).includes("BACKUP_AGE_PUBLIC_KEYS");
  }
  assert(falhouVazio);

  // Chave clássica age1... (não pós-quântica) é rejeitada sem ecoar o valor
  let msgClassica = "";
  try {
    interpretarChavesPublicasAgePqc(
      "age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p",
    );
  } catch (e) {
    msgClassica = e instanceof Error ? e.message : String(e);
  }
  assert(msgClassica.includes("Linha 1"));
  assert(!msgClassica.includes("ql3z7hjy"));

  // Chave privada PQC colada por acidente NUNCA é ecoada na mensagem de erro
  const segredoAcidental = "AGE-SECRET-KEY-PQ-1SUPERSEGREDOPRIVADO";
  let msgSegredo = "";
  try {
    interpretarChavesPublicasAgePqc(`${CHAVE_PQ_1}\n${segredoAcidental}`);
  } catch (e) {
    msgSegredo = e instanceof Error ? e.message : String(e);
  }
  assert(msgSegredo.includes("Linha 2"));
  assert(!msgSegredo.includes("SUPERSEGREDOPRIVADO"));
  assert(!msgSegredo.includes("AGE-SECRET-KEY"));
});

Deno.test("criptografador_age: executa zstd e age com argumentos canônicos, cobre erros Fail-Fast e executarSubprocessoDeno real", async () => {
  const chamadas: Array<{ cmd: string; args: string[]; bytes: number }> = [];
  const dados = new TextEncoder().encode("dados-sensiveis-aresta");

  const execSimulado = (cmd: string, args: string[], entrada?: Uint8Array) => {
    chamadas.push({ cmd, args, bytes: entrada?.byteLength ?? 0 });
    return Promise.resolve({
      sucesso: true,
      codigo: 0,
      stdout: new Uint8Array([0xaa, 0xbb, 0xcc]),
      stderr: new Uint8Array(0),
    });
  };

  const comprimido = await comprimirBytesComZstd(dados, {
    executarComando: execSimulado,
  });
  assertEquals(comprimido, new Uint8Array([0xaa, 0xbb, 0xcc]));

  const descomprimido = await descomprimirBytesComZstd(comprimido, {
    executarComando: execSimulado,
  });
  assertEquals(descomprimido, new Uint8Array([0xaa, 0xbb, 0xcc]));

  const cifrado = await criptografarBytesComAge(
    comprimido,
    [CHAVE_PQ_1, CHAVE_PQ_2],
    { executarComando: execSimulado },
  );
  assertEquals(cifrado, new Uint8Array([0xaa, 0xbb, 0xcc]));

  const decifrado = await descriptografarBytesComAge(
    cifrado,
    "/tmp/chave-pq.txt",
    { executarComando: execSimulado },
  );
  assertEquals(decifrado, new Uint8Array([0xaa, 0xbb, 0xcc]));

  assertEquals(chamadas, [
    { cmd: "zstd", args: ["-3", "-c"], bytes: dados.byteLength },
    { cmd: "zstd", args: ["-d", "-c"], bytes: 3 },
    {
      cmd: "age",
      args: ["--encrypt", "-r", CHAVE_PQ_1, "-r", CHAVE_PQ_2],
      bytes: 3,
    },
    { cmd: "age", args: ["--decrypt", "-i", "/tmp/chave-pq.txt"], bytes: 3 },
  ]);

  // Falhas Fail-Fast: entrada vazia, chave inválida, caminho vazio, erro de processo e stdout vazio
  await assertRejects(
    () => comprimirBytesComZstd(new Uint8Array(0), { executarComando: execSimulado }),
    Error,
    "vazia",
  );
  await assertRejects(
    () => descomprimirBytesComZstd(new Uint8Array(0), { executarComando: execSimulado }),
    Error,
    "vazia",
  );
  // Objetos de 0 bytes (ex.: .emptyFolderPlaceholder no Supabase Storage) são criptografados normalmente
  const cifradoVazio = await criptografarBytesComAge(
    new Uint8Array(0),
    [CHAVE_PQ_1],
    { executarComando: execSimulado },
  );
  assertEquals(cifradoVazio, new Uint8Array([0xaa, 0xbb, 0xcc]));
  await assertRejects(
    () => criptografarBytesComAge(dados, [], { executarComando: execSimulado }),
    Error,
    "chave",
  );
  let msgChaveInvalida = "";
  try {
    await criptografarBytesComAge(dados, ["AGE-SECRET-KEY-PQ-1VAZA"], {
      executarComando: execSimulado,
    });
  } catch (e) {
    msgChaveInvalida = e instanceof Error ? e.message : String(e);
  }
  assert(msgChaveInvalida.includes("age1pq1"));
  assert(!msgChaveInvalida.includes("VAZA"));

  await assertRejects(
    () => descriptografarBytesComAge(new Uint8Array(0), "/tmp/k.txt", { executarComando: execSimulado }),
    Error,
    "vazia",
  );
  await assertRejects(
    () => descriptografarBytesComAge(cifrado, "  ", { executarComando: execSimulado }),
    Error,
    "caminho",
  );

  const execFalha = () =>
    Promise.resolve({
      sucesso: false,
      codigo: 2,
      stdout: new Uint8Array(0),
      stderr: new TextEncoder().encode("erro binario"),
    });
  const execVazio = () =>
    Promise.resolve({
      sucesso: true,
      codigo: 0,
      stdout: new Uint8Array(0),
      stderr: new Uint8Array(0),
    });

  await assertRejects(
    () => comprimirBytesComZstd(dados, { executarComando: execFalha }),
    Error,
    "zstd",
  );
  await assertRejects(
    () => comprimirBytesComZstd(dados, { executarComando: execVazio }),
    Error,
    "vazia",
  );
  await assertRejects(
    () => descomprimirBytesComZstd(comprimido, { executarComando: execFalha }),
    Error,
    "zstd",
  );
  await assertRejects(
    () => criptografarBytesComAge(dados, [CHAVE_PQ_1], { executarComando: execFalha }),
    Error,
    "age",
  );
  await assertRejects(
    () => criptografarBytesComAge(dados, [CHAVE_PQ_1], { executarComando: execVazio }),
    Error,
    "vazia",
  );
  await assertRejects(
    () => descriptografarBytesComAge(cifrado, "/tmp/k.txt", { executarComando: execFalha }),
    Error,
    "age",
  );

  // Exercita executarSubprocessoDeno real com payload multi-MiB (>> buffer de pipe 64 KiB)
  // provando ausência de deadlock quando stdin e stdout fluem concorrentemente
  const payloadGrande = new Uint8Array(2 * 1024 * 1024);
  for (let i = 0; i < payloadGrande.length; i++) {
    payloadGrande[i] = i & 0xff;
  }
  const resReal = await executarSubprocessoDeno(
    Deno.execPath(),
    [
      "eval",
      "await Deno.stdin.readable.pipeTo(Deno.stdout.writable);",
    ],
    payloadGrande,
  );
  assertEquals(resReal.sucesso, true);
  assertEquals(resReal.codigo, 0);
  assertEquals(resReal.stdout.byteLength, payloadGrande.byteLength);
  assertEquals(resReal.stdout[0], 0);
  assertEquals(resReal.stdout[payloadGrande.length - 1], 0xff);

  // Payload de 8 MiB ultrapassa buffers de pipe de Linux (64 KiB) e Windows (~4 MiB)
  const payloadPipeOverflow = new Uint8Array(8 * 1024 * 1024);

  // Exercita saída precoce com exit 1 + stderr sem que BrokenPipe descarte o diagnóstico
  const resSaidaPrecoceErro = await executarSubprocessoDeno(
    Deno.execPath(),
    [
      "eval",
      "Deno.stdin.close(); console.error('erro-sintaxe-precoce'); Deno.exit(1);",
    ],
    payloadPipeOverflow,
  );
  assertEquals(resSaidaPrecoceErro.sucesso, false);
  assertEquals(resSaidaPrecoceErro.codigo, 1);
  assert(
    new TextDecoder().decode(resSaidaPrecoceErro.stderr).includes(
      "erro-sintaxe-precoce",
    ),
  );

  // Exercita saída precoce com exit 0 sem drenar stdin -> propaga erro para evitar truncamento silencioso
  await assertRejects(
    () =>
      executarSubprocessoDeno(
        Deno.execPath(),
        ["eval", "Deno.stdin.close(); Deno.exit(0);"],
        payloadPipeOverflow,
      ),
    Error,
  );

  // Exercita executarSubprocessoDeno sem stdin
  const resSemStdin = await executarSubprocessoDeno(Deno.execPath(), [
    "eval",
    "console.log('ok');",
  ]);
  assertEquals(resSemStdin.sucesso, true);
  assertEquals(new TextDecoder().decode(resSemStdin.stdout).trim(), "ok");
});
