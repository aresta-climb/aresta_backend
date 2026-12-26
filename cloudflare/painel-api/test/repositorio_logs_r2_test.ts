// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import type { LinhaLogUptimeBackends, LinhaLogVmGcp } from "../../../aresta_api/openapi/generated/ts/painel.ts";
import { BucketR2PainelFake } from "../src/repositorio_logs_r2_fake.ts";
import {
  agregarDisponibilidadeAlvos,
  anexarLinhaNdjsonR2,
  compactarLogsDiaAnteriorR2,
  construirChaveLogSaude,
  lerLinhasPeriodoR2,
} from "../src/repositorio_logs_r2.ts";

Deno.test("repositorio_logs_r2: anexa NDJSON, compacta D-1 mesclando sem sobrescrita destrutiva e deduplica leitura", async () => {
  const bucket = new BucketR2PainelFake();
  const chaveDiaAnteriorBruto = construirChaveLogSaude("vm_gcp", "2026-12-25", false);
  const chaveDiaAnteriorGz = construirChaveLogSaude("vm_gcp", "2026-12-25", true);

  const linha1: LinhaLogVmGcp = {
    ts: "2026-12-25T23:50:00Z",
    ram_pct: 42.1,
    disco_pct: 55.0,
    load_1m: 0.2,
    load_5m: 0.3,
    load_15m: 0.25,
    containers_saudaveis: 5,
    containers_degradados: [],
  };
  const linha2: LinhaLogVmGcp = {
    ts: "2026-12-25T23:55:00Z",
    ram_pct: 43.0,
    disco_pct: 55.0,
    load_1m: 0.25,
    load_5m: 0.31,
    load_15m: 0.26,
    containers_saudaveis: 5,
    containers_degradados: [],
  };

  assertEquals(await anexarLinhaNdjsonR2(bucket, "vm_gcp", linha1), chaveDiaAnteriorBruto);
  await anexarLinhaNdjsonR2(bucket, "vm_gcp", linha2);

  // Primeira compactação às 00:05 UTC gera .ndjson.gz e remove .ndjson bruto
  const compactados1 = await compactarLogsDiaAnteriorR2(bucket, "2026-12-25");
  assertEquals(compactados1, [chaveDiaAnteriorGz]);
  assertEquals(await bucket.get(chaveDiaAnteriorBruto), null);
  assertEquals((await bucket.get(chaveDiaAnteriorGz)) !== null, true);

  // Chegada tardia às 00:06 UTC recria .ndjson de D-1 (com 1 linha duplicada + 1 nova)
  const linhaTardia: LinhaLogVmGcp = {
    ts: "2026-12-25T23:59:59Z",
    ram_pct: 44.5,
    disco_pct: 55.1,
    load_1m: 0.3,
    load_5m: 0.32,
    load_15m: 0.27,
    containers_saudaveis: 5,
    containers_degradados: [],
  };
  await anexarLinhaNdjsonR2(bucket, "vm_gcp", linha2);
  await anexarLinhaNdjsonR2(bucket, "vm_gcp", linhaTardia);

  // Antes da segunda compactação, leitura com .ndjson.gz + .ndjson coexistindo deduplica por ts
  const lidosCoexistentes = await lerLinhasPeriodoR2<LinhaLogVmGcp>(
    bucket,
    "vm_gcp",
    ["2026-12-25"],
  );
  assertEquals(lidosCoexistentes.map((l) => l.ts), [
    "2026-12-25T23:50:00Z",
    "2026-12-25T23:55:00Z",
    "2026-12-25T23:59:59Z",
  ]);

  // Segunda compactação mescla com o .ndjson.gz existente SEM perder as 2 linhas anteriores!
  await compactarLogsDiaAnteriorR2(bucket, "2026-12-25");
  assertEquals(await bucket.get(chaveDiaAnteriorBruto), null);

  const lidosFinais = await lerLinhasPeriodoR2<LinhaLogVmGcp>(
    bucket,
    "vm_gcp",
    ["2026-12-25"],
  );
  assertEquals(lidosFinais.map((l) => l.ts), [
    "2026-12-25T23:50:00Z",
    "2026-12-25T23:55:00Z",
    "2026-12-25T23:59:59Z",
  ]);
});

Deno.test("repositorio_logs_r2: agregarDisponibilidadeAlvos calcula uptime, media, P95 e escala deterministica de 90 dias", () => {
  const logs: LinhaLogUptimeBackends[] = [];
  // Fixture sintética fixa de 90 dias (100 amostras determinísticas: 95 ok com ms=1..95, 5 falhas com status=null e ms=5000)
  const baseMs = Date.UTC(2026, 8, 28, 0, 0, 0);
  for (let i = 1; i <= 100; i++) {
    const ok = i <= 95;
    logs.push({
      ts: new Date(baseMs + i * 21 * 3_600_000).toISOString(),
      alvos: {
        "aresta-catalogo": ok
          ? { ok: true, status: 200, ms: i }
          : { ok: false, status: null, ms: 5000, erro: "TimeoutError" },
      },
    });
  }

  const resumos = agregarDisponibilidadeAlvos(logs);
  assertEquals(resumos.length, 1);
  assertEquals(resumos[0].alvo, "aresta-catalogo");
  assertEquals(resumos[0].uptime_pct, 95);
  assertEquals(resumos[0].total_sondas, 100);
  assertEquals(resumos[0].sondas_ok, 95);
  // 95 amostras bem-sucedidas (1..95 ms): P95 = ceil(95 * 0.95) = 91 ms
  assertEquals(resumos[0].latencia_p95_ms, 91);
  assertEquals(resumos[0].latencia_media_ms, 48);
  assertEquals(resumos[0].ultimo_ok, false);
  assertEquals(resumos[0].ultimo_status, null);
});
