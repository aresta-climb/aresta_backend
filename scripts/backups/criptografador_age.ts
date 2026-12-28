// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Compressão `zstd` e criptografia híbrida pós-quântica `age` (`X-Wing`: `ML-KEM-768` +
 * `X25519`, chaves públicas `age1pq1...`) para os backups diários da `PMA-0058`.
 *
 * Garantias de segurança:
 * - Valida estritamente cada chave pública contra `^age1pq1[a-z0-9]+$` (rejeitando chaves
 *   clássicas não-PQC ou segredos vazios).
 * - Jamais ecoa o conteúdo bruto de linhas rejeitadas nas mensagens de erro (impedindo
 *   vazamento caso uma chave privada `AGE-SECRET-KEY-PQ-1...` seja colada por engano).
 */

export const REGEX_CHAVE_PUBLICA_AGE_PQC = /^age1pq1[a-z0-9]+$/;

export interface ResultadoComandoSubprocesso {
  sucesso: boolean;
  codigo: number;
  stdout: Uint8Array;
  stderr: Uint8Array;
}

export type ExecutorComandoSubprocesso = (
  comando: string,
  args: string[],
  entrada?: Uint8Array,
) => Promise<ResultadoComandoSubprocesso>;

/**
 * Interpreta e deduplica a lista de chaves públicas `age` pós-quânticas (`age1pq1...`),
 * ignorando linhas vazias e comentários `#` e falhando Fail-Fast sem ecoar a chave inválida.
 */
export function interpretarChavesPublicasAgePqc(textoBruto: string): string[] {
  const linhas = textoBruto.split(/\r?\n/);
  const vistas = new Set<string>();
  const chaves: string[] = [];

  for (let i = 0; i < linhas.length; i++) {
    const limpa = linhas[i].trim();
    if (!limpa || limpa.startsWith("#")) continue;
    if (!REGEX_CHAVE_PUBLICA_AGE_PQC.test(limpa)) {
      throw new Error(
        `Linha ${i + 1} de BACKUP_AGE_PUBLIC_KEYS não contém chave pública PQC válida (esperado prefixo age1pq1...).`,
      );
    }
    if (!vistas.has(limpa)) {
      vistas.add(limpa);
      chaves.push(limpa);
    }
  }

  if (chaves.length === 0) {
    throw new Error(
      "BACKUP_AGE_PUBLIC_KEYS não contém nenhuma chave pública age PQC válida.",
    );
  }
  return chaves;
}

/** Executor padrão de subprocesso via `Deno.Command` com `stdin` opcional em pipe. */
export async function executarSubprocessoDeno(
  comando: string,
  args: string[],
  entrada?: Uint8Array,
): Promise<ResultadoComandoSubprocesso> {
  if (entrada === undefined) {
    const cmd = new Deno.Command(comando, {
      args,
      stdout: "piped",
      stderr: "piped",
    });
    const out = await cmd.output();
    return {
      sucesso: out.success,
      codigo: out.code,
      stdout: out.stdout,
      stderr: out.stderr,
    };
  }

  const cmd = new Deno.Command(comando, {
    args,
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  });
  const processo = cmd.spawn();
  // Inicia a drenagem de stdout/stderr concorrentemente com a escrita em stdin
  // para evitar deadlock de buffer de pipe (>64 KiB) e preservar stderr em BrokenPipe.
  const promessaSaida = processo.output();
  let erroEscritaStdin: unknown = null;
  const writer = processo.stdin.getWriter();
  try {
    await writer.write(entrada);
    await writer.close();
  } catch (erro) {
    erroEscritaStdin = erro;
  } finally {
    writer.releaseLock();
  }
  const out = await promessaSaida;
  if (erroEscritaStdin && out.success) {
    throw erroEscritaStdin;
  }
  return {
    sucesso: out.success,
    codigo: out.code,
    stdout: out.stdout,
    stderr: out.stderr,
  };
}

/** Comprime bytes via `zstd -<nivel> -c` sob política Fail-Fast. */
export async function comprimirBytesComZstd(
  bytes: Uint8Array,
  opcoes: {
    executarComando?: ExecutorComandoSubprocesso;
    nivel?: number;
  } = {},
): Promise<Uint8Array> {
  if (bytes.byteLength === 0) {
    throw new Error("Entrada vazia para compressão zstd.");
  }
  const nivel = opcoes.nivel ?? 3;
  const executar = opcoes.executarComando ?? executarSubprocessoDeno;
  const res = await executar("zstd", [`-${nivel}`, "-c"], bytes);
  if (!res.sucesso) {
    const detalhe = new TextDecoder().decode(res.stderr).trim();
    throw new Error(
      `Falha ao comprimir com zstd (exit ${res.codigo}): ${detalhe}`,
    );
  }
  if (res.stdout.byteLength === 0) {
    throw new Error("Compressão zstd produziu saída vazia.");
  }
  return res.stdout;
}

/** Descomprime bytes via `zstd -d -c` sob política Fail-Fast. */
export async function descomprimirBytesComZstd(
  bytesComprimidos: Uint8Array,
  opcoes: { executarComando?: ExecutorComandoSubprocesso } = {},
): Promise<Uint8Array> {
  if (bytesComprimidos.byteLength === 0) {
    throw new Error("Entrada vazia para descompressão zstd.");
  }
  const executar = opcoes.executarComando ?? executarSubprocessoDeno;
  const res = await executar("zstd", ["-d", "-c"], bytesComprimidos);
  if (!res.sucesso) {
    const detalhe = new TextDecoder().decode(res.stderr).trim();
    throw new Error(
      `Falha ao descomprimir com zstd (exit ${res.codigo}): ${detalhe}`,
    );
  }
  return res.stdout;
}

/**
 * Criptografa bytes com `age --encrypt` para 1 ou mais destinatários pós-quânticos `age1pq1...`.
 * Aceita objetos de `0 bytes` (ex.: `.emptyFolderPlaceholder` no Supabase Storage ou objetos
 * vazios no R2), mantendo a exigência de que o ciphertext `.age` resultante seja não vazio.
 */
export async function criptografarBytesComAge(
  bytes: Uint8Array,
  chavesPublicas: ReadonlyArray<string>,
  opcoes: { executarComando?: ExecutorComandoSubprocesso } = {},
): Promise<Uint8Array> {
  if (chavesPublicas.length === 0) {
    throw new Error("Informe ao menos uma chave pública age PQC.");
  }
  const args = ["--encrypt"];
  for (let i = 0; i < chavesPublicas.length; i++) {
    const chave = chavesPublicas[i].trim();
    if (!REGEX_CHAVE_PUBLICA_AGE_PQC.test(chave)) {
      throw new Error(
        `Chave pública no índice ${i} não é uma chave pós-quântica age1pq1 válida.`,
      );
    }
    args.push("-r", chave);
  }

  const executar = opcoes.executarComando ?? executarSubprocessoDeno;
  const res = await executar("age", args, bytes);
  if (!res.sucesso) {
    const detalhe = new TextDecoder().decode(res.stderr).trim();
    throw new Error(
      `Falha ao criptografar com age (exit ${res.codigo}): ${detalhe}`,
    );
  }
  if (res.stdout.byteLength === 0) {
    throw new Error("Criptografia age produziu saída vazia.");
  }
  return res.stdout;
}

/** Descriptografa bytes localmente via `age --decrypt -i <caminhoChavePrivada>`. */
export async function descriptografarBytesComAge(
  bytesCifrados: Uint8Array,
  caminhoChavePrivada: string,
  opcoes: { executarComando?: ExecutorComandoSubprocesso } = {},
): Promise<Uint8Array> {
  if (bytesCifrados.byteLength === 0) {
    throw new Error("Entrada vazia para descriptografia age.");
  }
  const caminho = caminhoChavePrivada.trim();
  if (!caminho) {
    throw new Error(
      "Informe o caminho do arquivo de chave privada age para descriptografia.",
    );
  }
  const executar = opcoes.executarComando ?? executarSubprocessoDeno;
  const res = await executar("age", ["--decrypt", "-i", caminho], bytesCifrados);
  if (!res.sucesso) {
    const detalhe = new TextDecoder().decode(res.stderr).trim();
    throw new Error(
      `Falha ao descriptografar com age (exit ${res.codigo}): ${detalhe}`,
    );
  }
  return res.stdout;
}
