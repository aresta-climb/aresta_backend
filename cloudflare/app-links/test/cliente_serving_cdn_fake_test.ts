// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import {
  codificarPacoteTraducaoCroqui,
  OrigemTraducaoPacote_Enum,
} from "../../../aresta_api/proto/generated/ts/traducao_croqui.ts";
import {
  GrauVia_GrauVia,
  TipoParede_TipoParede,
} from "../../../aresta_api/proto/generated/ts/croqui.ts";
import {
  ClienteServingCdnFake,
  construirBytesCroquiTeste,
  construirBytesIndiceTeste,
} from "./cliente_serving_cdn_fake.ts";

Deno.test("ClienteServingCdnFake retorna estruturas vazias e 404 por padrão", async () => {
  const fake = new ClienteServingCdnFake();
  const snap = await fake.obterSnapshotIndice();
  assertEquals(snap.mapaLastmodPorCroquiUid.size, 0);
  assertEquals(snap.mapaChecksumThumbnailCurtoPorSlug.size, 0);
  assertEquals(snap.mapaTotaisPorCroquiUid.size, 0);
  assertEquals(snap.tetoEntradasSitemap, null);

  const pacote = await fake.obterPacoteCroqui("inexistente");
  assertEquals(pacote, { croqui: null, checksumThumbnailCurto: null });

  const thumb404 = await fake.obterThumbnail("inexistente", "GET");
  assertEquals(thumb404.status, 404);
});

Deno.test("ClienteServingCdnFake decodifica índice, pacote croqui completo e miniatura GET/HEAD", async () => {
  const fake = new ClienteServingCdnFake();
  fake.definirIndiceBytes(
    construirBytesIndiceTeste([
      {
        id: "br_mg_cipo",
        croquiUid: "CROQUI12345678",
        caminhoRelativo: "br_mg_cipo/compilado.binarypb",
        checksumSha256Croqui: "aaaa1111bbbb2222cccc3333",
        checksumSha256Thumbnail: "f07945364407d969d520d40a",
        segundosUnix: 1764288000,
        precomputados: {
          totalGrupos: 1,
          totalSetores: 4,
          totalEscaladas: 30,
        },
      },
      {
        id: "br_sem_data",
        croquiUid: "CROQUI87654321",
      },
    ])
  );
  fake.inserirPacoteCroqui(
    "br_mg_cipo",
    construirBytesCroquiTeste({
      idSlug: "br_mg_cipo",
      croquiUid: "CROQUI12345678",
      nomeCroqui: "Serra do Cipó",
      descricaoCroqui: "Calcário clássico",
      descricaoPico: "Acesso MG-010",
      creditos: ["Autor 1"],
      nomeAssociacao: "ACECMG",
      urlFiliacaoAssociacao: "https://acecmg.org",
      arquivosExternos: [
        {
          caminho: "imagens/setor_grande.webp",
          checksumSha256: "sha256_mapa_setor_grande",
        },
      ],
      setor: {
        uid: "SETOR123456789",
        nome: "Setor Grande",
        descricao: "Sombra",
        sinalCelular: true,
        amigavelCriancas: true,
        mapas: [
          {
            caminhoImagem: "imagens/setor_grande.webp",
            largura: 1600,
            altura: 1200,
            destaquesVias: [
              {
                alvoUid: "ESCALA12345678",
                pontoUid: "POI_RAPA_NUI",
                cx: 600,
                cy: 500,
                raio: 30,
              },
            ],
          },
        ],
        vias: [
          {
            uid: "ESCALA12345678",
            nome: "Rapa Nui",
            grauEnum: GrauVia_GrauVia.BR_7B,
            paredeEnum: TipoParede_TipoParede.NEGATIVO,
            extensao: 25,
            protecoesIntermediarias: 10,
            protecoesParada: 2,
            tipoAncoragem: "Argola dupla",
            conquistadores: ["Fulano"],
            dataAbertura: "2004",
            descricao: "Clássica",
            destaque: true,
            betasFontes: [1],
          },
        ],
      },
    })
  );
  fake.inserirThumbnail("br_mg_cipo", new Uint8Array([1, 2, 3]));

  const snap = await fake.obterSnapshotIndice();
  assertEquals(snap.mapaLastmodPorCroquiUid.get("CROQUI12345678"), "2025-11-28");
  assertEquals(
    snap.mapaChecksumThumbnailCurtoPorSlug.get("br_mg_cipo"),
    "f07945364407"
  );
  assertEquals(snap.mapaTotaisPorCroquiUid.get("CROQUI12345678"), {
    totalGrupos: 1,
    totalSetores: 4,
    totalEscaladas: 30,
  });
  assertEquals(snap.tetoEntradasSitemap, null);

  const pacote = await fake.obterPacoteCroqui("br_mg_cipo");
  assertEquals(pacote.croqui?.uid, "CROQUI12345678");
  assertEquals(pacote.croqui?.arquivos_externos.length, 1);
  assertEquals(
    pacote.croqui?.picos[0].setores_ou_grupos[0].setor?.conteudo?.mapas.length,
    1
  );
  assertEquals(pacote.checksumThumbnailCurto, "f07945364407");

  const thumbGet = await fake.obterThumbnail("br_mg_cipo", "GET");
  assertEquals(thumbGet.status, 200);
  assertEquals(thumbGet.corpo, new Uint8Array([1, 2, 3]));

  const thumbHead = await fake.obterThumbnail("br_mg_cipo", "HEAD");
  assertEquals(thumbHead.corpo, null);

  fake.definirIndiceBytes(null);
  assertEquals((await fake.obterSnapshotIndice()).mapaLastmodPorCroquiUid.size, 0);
});

Deno.test("ClienteServingCdnFake propaga falha determinística e gerencia PacoteTraducaoCroqui", async () => {
  const fake = new ClienteServingCdnFake();
  fake.configurarFalha("Falha CDN simulada");

  await assertRejects(() => fake.obterSnapshotIndice(), Error, "Falha CDN simulada");
  await assertRejects(() => fake.obterPacoteCroqui("cipo"), Error, "Falha CDN simulada");
  await assertRejects(() => fake.obterPacoteTraducaoCroqui("cipo", "en", "sha"), Error, "Falha CDN simulada");
  await assertRejects(() => fake.obterThumbnail("cipo", "GET"), Error, "Falha CDN simulada");

  fake.configurarFalha(null);
  assertEquals((await fake.obterThumbnail("cipo", "GET")).status, 404);
  await assertRejects(
    () => fake.obterPacoteTraducaoCroqui("cipo", "en", "sha"),
    Error,
    "Falha HTTP 404"
  );

  const bytesTrad = codificarPacoteTraducaoCroqui({
    croqui_uid: "CROQUI12345678",
    idioma: "en",
    idioma_original: "pt-BR",
    precomputados: {
      origem_geral: OrigemTraducaoPacote_Enum.TOTALMENTE_HUMANA,
      contem_traducao_desatualizada: false,
      total_campos_traduzidos: 1,
      total_campos_desatualizados: 0,
    },
    entidades: {
      CROQUI12345678: { campos: { resumo: "English summary" } },
    },
  });
  fake.inserirPacoteTraducao("cipo", "en", bytesTrad);
  const dec = await fake.obterPacoteTraducaoCroqui("cipo", "en", "sha", "CROQUI12345678");
  assertEquals(dec.entidades["CROQUI12345678"].campos["resumo"], "English summary");

  await assertRejects(
    () => fake.obterPacoteTraducaoCroqui("cipo", "en", "sha", "UID_ERRADO_123"),
    Error,
    "croqui_uid"
  );

  fake.configurarFalhaTraducao("Erro 502 tradução");
  await assertRejects(
    () => fake.obterPacoteTraducaoCroqui("cipo", "en", "sha"),
    Error,
    "Erro 502 tradução"
  );
  fake.configurarFalhaTraducao(null);
});
