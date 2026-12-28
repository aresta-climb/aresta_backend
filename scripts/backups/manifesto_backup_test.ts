// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  analisarManifestoBackup,
  calcularDataLimiteDiasUtc,
  calcularNomeArquivoDrivePorChave,
  criarManifestoVazio,
  planejarSincronizacaoObjetos,
  selecionarSnapshotsExpiradosParaRotacao,
  VERSAO_SCHEMA_MANIFESTO_BACKUP,
} from "./manifesto_backup.ts";

Deno.test("manifesto_backup: cria, analisa, valida Fail-Fast e gera nome plano SHA-256 sem PII", async () => {
  const vazio = criarManifestoVazio(
    "r2_fixalog_laudos",
    "2026-12-28T05:00:00Z",
  );
  assertEquals(vazio.versao_schema, VERSAO_SCHEMA_MANIFESTO_BACKUP);
  assertEquals(vazio.alvo, "r2_fixalog_laudos");
  assertEquals(vazio.ativos, {});
  assertEquals(vazio.quarentena, []);

  const analisado = analisarManifestoBackup(
    JSON.stringify(vazio),
    "r2_fixalog_laudos",
  );
  assertEquals(analisado, vazio);

  const nomeDrive = await calcularNomeArquivoDrivePorChave("laudos/abc123/v1.epub");
  assert(/^[0-9a-f]{64}\.age$/.test(nomeDrive));

  // Rejeições Fail-Fast
  assertThrows(() => analisarManifestoBackup("{invalido", "r2_fixalog_laudos"));
  assertThrows(() =>
    analisarManifestoBackup(
      JSON.stringify({ ...vazio, versao_schema: 2 }),
      "r2_fixalog_laudos",
    )
  );
  assertThrows(() =>
    analisarManifestoBackup(JSON.stringify(vazio), "r2_aresta_perfil")
  );
  assertThrows(() =>
    analisarManifestoBackup(
      JSON.stringify({ ...vazio, ativos: null }),
      "r2_fixalog_laudos",
    )
  );
  assertThrows(() =>
    analisarManifestoBackup(
      JSON.stringify({ ...vazio, quarentena: "invalido" }),
      "r2_fixalog_laudos",
    )
  );
  let rejeitouChaveVazia = false;
  try {
    await calcularNomeArquivoDrivePorChave("   ");
  } catch {
    rejeitouChaveVazia = true;
  }
  assert(rejeitouChaveVazia);
});

Deno.test("manifesto_backup: planeja sync incremental, trava bucket vazio, separa substituição de remoção e calibra alertas Sentry por alvo", () => {
  const agora = new Date("2026-12-28T05:00:00Z");
  assertEquals(calcularDataLimiteDiasUtc(agora, 30), "2026-11-28");

  const manifestoAnterior = criarManifestoVazio(
    "r2_fixalog_laudos",
    "2026-12-27T05:00:00Z",
  );
  manifestoAnterior.ativos["laudos/a/v1.epub"] = {
    drive_file_id: "id-a",
    nome_arquivo_drive: "aaa.age",
    etag_origem: '"e1"',
    tamanho_origem_bytes: 100,
    sha256_origem: "1".repeat(64),
    sha256_age: "2".repeat(64),
    enviado_em: "2026-12-20T05:00:00Z",
  };
  manifestoAnterior.ativos["laudos/b/v1.epub"] = {
    drive_file_id: "id-b",
    nome_arquivo_drive: "bbb.age",
    etag_origem: '"e2"',
    tamanho_origem_bytes: 200,
    sha256_origem: "3".repeat(64),
    sha256_age: "4".repeat(64),
    enviado_em: "2026-12-20T05:00:00Z",
  };
  manifestoAnterior.ativos["laudos/c/v1.epub"] = {
    drive_file_id: "id-c",
    nome_arquivo_drive: "ccc.age",
    etag_origem: '"e3"',
    tamanho_origem_bytes: 300,
    sha256_origem: "5".repeat(64),
    sha256_age: "6".repeat(64),
    enviado_em: "2026-12-20T05:00:00Z",
  };
  manifestoAnterior.quarentena.push(
    {
      chave_origem: "laudos/expirado/v1.epub",
      drive_file_id: "id-exp",
      nome_arquivo_drive: "exp.age",
      sha256_origem: "7".repeat(64),
      sha256_age: "8".repeat(64),
      quarentena_em: "2026-11-27", // < 2026-11-28 -> expurgar
      motivo: "removido_na_origem",
    },
    {
      chave_origem: "laudos/limite/v1.epub",
      drive_file_id: "id-lim",
      nome_arquivo_drive: "lim.age",
      sha256_origem: "9".repeat(64),
      sha256_age: "0".repeat(64),
      quarentena_em: "2026-11-28", // === 2026-11-28 -> manter ainda
      motivo: "removido_na_origem",
    },
  );

  // 1. Trava Fail-Fast contra bucket vazio diante de manifesto populado
  assertThrows(
    () =>
      planejarSincronizacaoObjetos({
        alvo: "r2_fixalog_laudos",
        manifestoAnterior,
        objetosAtuais: [],
        agoraUtc: agora,
      }),
    Error,
    "vazia",
  );

  // 2. Bucket vazio sobre manifesto vazio é permitido (primeiro backup de bucket ainda sem itens)
  const planoVazioInicial = planejarSincronizacaoObjetos({
    alvo: "supabase_storage_feedback",
    manifestoAnterior: criarManifestoVazio(
      "supabase_storage_feedback",
      "2026-12-27T05:00:00Z",
    ),
    objetosAtuais: [],
    agoraUtc: agora,
  });
  assertEquals(planoVazioInicial.novosOuAlterados, []);
  assertEquals(planoVazioInicial.dispararAlertaRemocao, false);

  // 3. Em r2_fixalog_laudos: a inalterado, b substituído (etag mudou), c removido, d novo
  const planoLaudos = planejarSincronizacaoObjetos({
    alvo: "r2_fixalog_laudos",
    manifestoAnterior,
    objetosAtuais: [
      { chave: "laudos/a/v1.epub", tamanhoBytes: 100, etag: '"e1"' },
      { chave: "laudos/b/v1.epub", tamanhoBytes: 200, etag: '"e2-novo"' },
      { chave: "laudos/d/v1.epub", tamanhoBytes: 400, etag: '"e4"' },
    ],
    agoraUtc: agora,
  });
  assertEquals(
    planoLaudos.novosOuAlterados.map((o) => o.chave),
    ["laudos/b/v1.epub", "laudos/d/v1.epub"],
  );
  assertEquals(planoLaudos.substituidosParaQuarentena.length, 1);
  assertEquals(planoLaudos.substituidosParaQuarentena[0].chaveOrigem, "laudos/b/v1.epub");
  assertEquals(planoLaudos.substituidosParaQuarentena[0].motivo, "substituido_na_origem");
  assertEquals(planoLaudos.removidosParaQuarentena.length, 1);
  assertEquals(planoLaudos.removidosParaQuarentena[0].chaveOrigem, "laudos/c/v1.epub");
  assertEquals(planoLaudos.removidosParaQuarentena[0].motivo, "removido_na_origem");
  assertEquals(
    planoLaudos.expiradosQuarentenaParaPurgar.map((q) => q.drive_file_id),
    ["id-exp"],
  );
  assertEquals(planoLaudos.dispararAlertaRemocao, true);
  assert(planoLaudos.motivoAlerta !== null);

  // 4. Em supabase_storage_feedback: substituição sem remoção também dispara alerta imediato
  const manifestoFb = criarManifestoVazio(
    "supabase_storage_feedback",
    "2026-12-27T05:00:00Z",
  );
  manifestoFb.ativos["fb/1.png"] = {
    drive_file_id: "fb-1",
    nome_arquivo_drive: "f1.age",
    etag_origem: '"e1"',
    tamanho_origem_bytes: 50,
    sha256_origem: "a".repeat(64),
    sha256_age: "b".repeat(64),
    enviado_em: "2026-12-27T05:00:00Z",
  };
  const planoFbSub = planejarSincronizacaoObjetos({
    alvo: "supabase_storage_feedback",
    manifestoAnterior: manifestoFb,
    objetosAtuais: [{ chave: "fb/1.png", tamanhoBytes: 60, etag: '"e1"' }],
    agoraUtc: agora,
  });
  assertEquals(planoFbSub.dispararAlertaRemocao, true);

  // 5. Em r2_aresta_perfil: 1 remoção em 20 (5% <= 10% e <= 10) NÃO dispara alerta;
  //    3 remoções em 20 (15% > 10%) dispara alerta; 11 remoções em 200 (> 10) dispara alerta
  const manifestoPerfil20 = criarManifestoVazio(
    "r2_aresta_perfil",
    "2026-12-27T05:00:00Z",
  );
  const objetos20 = [];
  for (let i = 1; i <= 20; i++) {
    const chave = `u${i}/avatar.webp`;
    manifestoPerfil20.ativos[chave] = {
      drive_file_id: `p-${i}`,
      nome_arquivo_drive: `p${i}.age`,
      etag_origem: `"ep-${i}"`,
      tamanho_origem_bytes: 100,
      sha256_origem: "a".repeat(64),
      sha256_age: "b".repeat(64),
      enviado_em: "2026-12-20T05:00:00Z",
    };
    objetos20.push({ chave, tamanhoBytes: 100, etag: `"ep-${i}"` });
  }

  // 2 remoções em 20 (exatamente 10% e <= 10) -> NÃO dispara alerta (limite estrito > 0.10)
  const planoPerfil10Pct = planejarSincronizacaoObjetos({
    alvo: "r2_aresta_perfil",
    manifestoAnterior: manifestoPerfil20,
    objetosAtuais: objetos20.slice(2),
    agoraUtc: agora,
  });
  assertEquals(planoPerfil10Pct.dispararAlertaRemocao, false);
  assertEquals(planoPerfil10Pct.motivoAlerta, null);

  // 3 remoções em 20 (15% > 10%) -> DISPARA alerta
  const planoPerfil15Pct = planejarSincronizacaoObjetos({
    alvo: "r2_aresta_perfil",
    manifestoAnterior: manifestoPerfil20,
    objetosAtuais: objetos20.slice(3),
    agoraUtc: agora,
  });
  assertEquals(planoPerfil15Pct.dispararAlertaRemocao, true);

  // 11 remoções em 200 (5.5%, mas > 10 absolutos) -> DISPARA alerta
  const manifestoPerfil200 = criarManifestoVazio(
    "r2_aresta_perfil",
    "2026-12-27T05:00:00Z",
  );
  const objetos200 = [];
  for (let i = 1; i <= 200; i++) {
    const chave = `a${i}/avatar.webp`;
    manifestoPerfil200.ativos[chave] = {
      drive_file_id: `q-${i}`,
      nome_arquivo_drive: `q${i}.age`,
      etag_origem: `"eq-${i}"`,
      tamanho_origem_bytes: 100,
      sha256_origem: "a".repeat(64),
      sha256_age: "b".repeat(64),
      enviado_em: "2026-12-20T05:00:00Z",
    };
    objetos200.push({ chave, tamanhoBytes: 100, etag: `"eq-${i}"` });
  }
  const planoPerfil11Abs = planejarSincronizacaoObjetos({
    alvo: "r2_aresta_perfil",
    manifestoAnterior: manifestoPerfil200,
    objetosAtuais: objetos200.slice(11),
    agoraUtc: agora,
  });
  assertEquals(planoPerfil11Abs.dispararAlertaRemocao, true);
});

Deno.test("manifesto_backup: rotação de snapshots de 30 dias respeita piso mínimo de 7 íntegros e ignora nomes inválidos", () => {
  const agora = new Date("2026-12-28T05:00:00Z"); // limite 30d: 2026-11-28

  // 8 snapshots antigos (< 2026-11-28) + 1 recente (2026-12-28) = 9 válidos -> pode remover no máximo 2 (os mais antigos)
  const arquivos9 = [
    { id: "1", name: "supabase_pg_2026-11-01.dump.zst.age" },
    { id: "2", name: "supabase_pg_2026-11-02.dump.zst.age" },
    { id: "3", name: "supabase_pg_2026-11-03.dump.zst.age" },
    { id: "4", name: "supabase_pg_2026-11-04.dump.zst.age" },
    { id: "5", name: "supabase_pg_2026-11-05.dump.zst.age" },
    { id: "6", name: "supabase_pg_2026-11-06.dump.zst.age" },
    { id: "7", name: "supabase_pg_2026-11-07.dump.zst.age" },
    { id: "8", name: "supabase_pg_2026-11-27.dump.zst.age" },
    { id: "9", name: "supabase_pg_2026-12-28.dump.zst.age" },
    // Arquivos fora do padrão, data inválida ou tamanhoBytes 0 são ignorados (não contam para o piso de 7 íntegros)
    { id: "x1", name: "README.txt", tamanhoBytes: 10 },
    { id: "x2", name: "supabase_pg_2026-02-30.dump.zst.age", tamanhoBytes: 100 },
    { id: "x3", name: "supabase_pg_manual.dump.zst.age", tamanhoBytes: 100 },
    { id: "x4", name: "supabase_pg_2026-12-27.dump.zst.age", tamanhoBytes: 0 },
  ];
  const removerDe9 = selecionarSnapshotsExpiradosParaRotacao(
    arquivos9,
    "supabase_pg_",
    ".dump.zst.age",
    agora,
  );
  assertEquals(removerDe9.map((r) => r.id), ["1", "2"]);

  // Apenas 7 snapshots antigos -> piso mínimo 7 impede qualquer remoção
  const removerDe7 = selecionarSnapshotsExpiradosParaRotacao(
    arquivos9.slice(0, 7),
    "supabase_pg_",
    ".dump.zst.age",
    agora,
  );
  assertEquals(removerDe7, []);

  // 8 snapshots todos recentes (>= 2026-11-28) -> 0 removidos
  const recentes8 = [
    { id: "r1", name: "supabase_pg_2026-11-28.dump.zst.age" },
    { id: "r2", name: "supabase_pg_2026-12-01.dump.zst.age" },
    { id: "r3", name: "supabase_pg_2026-12-05.dump.zst.age" },
    { id: "r4", name: "supabase_pg_2026-12-10.dump.zst.age" },
    { id: "r5", name: "supabase_pg_2026-12-15.dump.zst.age" },
    { id: "r6", name: "supabase_pg_2026-12-20.dump.zst.age" },
    { id: "r7", name: "supabase_pg_2026-12-25.dump.zst.age" },
    { id: "r8", name: "supabase_pg_2026-12-28.dump.zst.age" },
  ];
  assertEquals(
    selecionarSnapshotsExpiradosParaRotacao(
      recentes8,
      "supabase_pg_",
      ".dump.zst.age",
      agora,
    ),
    [],
  );
});
