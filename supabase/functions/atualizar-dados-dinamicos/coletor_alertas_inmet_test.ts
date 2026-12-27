// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import http from "node:http";
import { NivelAlertaInmet_Enum } from "../../../aresta_api/proto/generated/ts/dinamico.ts";
import {
  calcularNivelMaximoAlertaInmet,
  coletarAlertasInmet,
  TIMEOUT_INMET_AVISOS_PADRAO_MS,
} from "./coletor_alertas_inmet.ts";
import { RegistroSaudeFontes } from "./saude_fontes.ts";
import type { PicoCoordenada } from "./tipos_clima.ts";

const PICOS: PicoCoordenada[] = [
  { id: "br_mg_dentro", latitude: -19.5, longitude: -43.5 },
  { id: "br_mg_no_furo", latitude: -19.5, longitude: -43.0 },
  { id: "br_sp_fora", latitude: -23.5, longitude: -46.6 },
];

Deno.test("coletor_alertas_inmet: filtra encerrados/expirados, deduplica retificações por id_sequencia, respeita furos de polígono e descarta icone", async () => {
  const poligonoComFuro = JSON.stringify({
    type: "Polygon",
    coordinates: [
      // Anel externo: [-44..-42] x [-20..-19]
      [
        [-44, -20],
        [-42, -20],
        [-42, -19],
        [-44, -19],
        [-44, -20],
      ],
      // Furo interno: [-43.2..-42.8] x [-19.7..-19.3] (contém br_mg_no_furo)
      [
        [-43.2, -19.7],
        [-42.8, -19.7],
        [-42.8, -19.3],
        [-43.2, -19.3],
        [-43.2, -19.7],
      ],
    ],
  });

  const multiPoligono = {
    type: "MultiPolygon",
    coordinates: [
      [
        [
          [-44, -20],
          [-43, -20],
          [-43, -19],
          [-44, -19],
          [-44, -20],
        ],
      ],
    ],
  };

  let statusHttp = 200;
  const servidor = http.createServer((_req, res) => {
    res.setHeader("connection", "close");
    if (statusHttp !== 200) {
      res.writeHead(statusHttp).end("erro");
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        hoje: [
          // Versão 1 do aviso 1001 (deve ser substituída pela sequência 2)
          {
            id: 10,
            id_aviso: 1001,
            id_sequencia: 1,
            encerrado: false,
            data_inicio: "2026-12-19T00:00:00.000Z",
            hora_inicio: "08:00",
            data_fim: "2026-12-19T00:00:00.000Z",
            hora_fim: "23:59",
            descricao: "Tempestade",
            severidade: "Perigo Potencial",
            riscos: ["Chuva moderada"],
            instrucoes: ["Evite abrigos sob árvores."],
            icone: "BASE64_GIGANTE_DESCARTAR",
            poligono: poligonoComFuro,
          },
          // Retificação (sequência 2) do aviso 1001 promovida para Perigo
          {
            id: 11,
            id_aviso: 1001,
            id_sequencia: 2,
            encerrado: false,
            inicio: "2026-12-19 08:00",
            fim: "2026-12-19 23:59",
            descricao: "Tempestade",
            severidade: "Perigo",
            riscos: ["Chuva forte", "Granizo"],
            instrucoes: ["Não enfrente o mau tempo.", "Ligue 199."],
            icone: "BASE64_GIGANTE_DESCARTAR",
            poligono: poligonoComFuro,
          },
          // Aviso encerrado (deve ser descartado)
          {
            id: 12,
            id_aviso: 1002,
            id_sequencia: 1,
            encerrado: true,
            inicio: "2026-12-19 06:00",
            fim: "2026-12-19 23:00",
            descricao: "Onda de Calor",
            severidade: "Grande Perigo",
            riscos: ["Calor extremo"],
            poligono: multiPoligono,
          },
          // Aviso já expirado (fim_utc <= agora)
          {
            id: 13,
            id_aviso: 1003,
            id_sequencia: 1,
            encerrado: false,
            data_inicio: "2026-12-19T00:00:00.000Z",
            hora_inicio: "01:00",
            data_fim: "2026-12-19T00:00:00.000Z",
            hora_fim: "05:00",
            descricao: "Vendaval",
            severidade: "Perigo",
            poligono: multiPoligono,
          },
        ],
        futuro: [
          // Aviso Grande Perigo cobrindo br_mg_dentro via MultiPolygon
          {
            id: 14,
            id_aviso: 1004,
            id_sequencia: 1,
            encerrado: false,
            data_inicio: "2026-12-19T00:00:00.000Z",
            hora_inicio: "12:00",
            data_fim: "2026-12-20T00:00:00.000Z",
            hora_fim: "10:00",
            descricao: "Chuvas Intensas",
            severidade: "Grande Perigo",
            riscos: ["Risco de deslizamentos"],
            instrucoes: ["Desligue aparelhos elétricos."],
            poligono: multiPoligono,
          },
          // Aviso Perigo Potencial válido + entradas malformadas ignoradas sem falhar o lote
          {
            id: 15,
            id_aviso: 1005,
            id_sequencia: 1,
            encerrado: false,
            inicio: "2026-12-19 10:00",
            fim: "2026-12-20 10:00",
            descricao: "Baixa Umidade",
            severidade: "Perigo Potencial",
            poligono: multiPoligono,
          },
          { id_aviso: "", severidade: "Perigo", poligono: multiPoligono },
          { id_aviso: 1006, severidade: "Desconhecida", inicio: "2026-12-19 10:00", fim: "2026-12-20 10:00", poligono: multiPoligono },
          { id_aviso: 1007, severidade: "Perigo", inicio: "2026-12-19 10:00", fim: "2026-12-20 10:00", poligono: "{json_quebrado" },
          { id_aviso: 1011, severidade: "Perigo", poligono: multiPoligono },
          { id_aviso: 1008, severidade: "Perigo", inicio: "2026-12-19 10:00", fim: "2026-12-20 10:00", poligono: null },
          { id_aviso: 1009, severidade: "Perigo", inicio: "2026-12-19 10:00", fim: "2026-12-20 10:00", poligono: { type: "Point", coordinates: [0, 0] } },
          { id_aviso: 1010, severidade: "Perigo", inicio: "2026-12-19 10:00", fim: "2026-12-20 10:00", poligono: { type: "Polygon", coordinates: [[]] } },
        ],
      }),
    );
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

  try {
    assertEquals(TIMEOUT_INMET_AVISOS_PADRAO_MS, 12_000);
    const agora = new Date("2026-12-19T15:00:00.000Z"); // 12:00 BRT
    const saude = new RegistroSaudeFontes(() => agora);

    const res = await coletarAlertasInmet({
      picos: PICOS,
      agora,
      urlEndpoint: `${base}/avisos/ativos`,
      saude,
    });
    assertEquals(res.ok, true);
    assertEquals(res.alertasHistoricoR2.length, 3);

    const alertasDentro = res.alertasPorPico.br_mg_dentro;
    assertEquals(alertasDentro.length, 3);
    assertEquals(alertasDentro[0].id_aviso, "1001");
    assertEquals(alertasDentro[0].evento, "Tempestade");
    assertEquals(alertasDentro[0].nivel, NivelAlertaInmet_Enum.PERIGO);
    assertEquals(alertasDentro[0].inicio_utc, "2026-12-19T11:00:00.000Z");
    assertEquals(alertasDentro[0].fim_utc, "2026-12-20T02:59:00.000Z");
    assertEquals(
      alertasDentro[0].descricao,
      "Não enfrente o mau tempo. Ligue 199.",
    );
    assertEquals(alertasDentro[1].id_aviso, "1004");
    assertEquals(alertasDentro[1].nivel, NivelAlertaInmet_Enum.GRANDE_PERIGO);

    // Pico no furo interno e pico fora não recebem alertas
    assertEquals(res.alertasPorPico.br_mg_no_furo, []);
    assertEquals(res.alertasPorPico.br_sp_fora, []);

    assertEquals(
      calcularNivelMaximoAlertaInmet(alertasDentro),
      NivelAlertaInmet_Enum.GRANDE_PERIGO,
    );
    assertEquals(
      calcularNivelMaximoAlertaInmet([]),
      NivelAlertaInmet_Enum.NENHUM,
    );

    // Falha HTTP registra erro na saúde sem inventar alertas
    statusHttp = 503;
    const saudeFalha = new RegistroSaudeFontes(() => agora);
    const resFalha = await coletarAlertasInmet({
      picos: PICOS,
      agora,
      urlEndpoint: `${base}/avisos/ativos`,
      saude: saudeFalha,
    });
    assertEquals(resFalha.ok, false);
    assertEquals(saudeFalha.paraJson().inmet_avisos.status, "falha");
  } finally {
    servidor.closeAllConnections?.();
    servidor.close();
  }
});
