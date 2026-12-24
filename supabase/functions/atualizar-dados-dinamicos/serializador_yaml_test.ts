// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertFalse, assertStringIncludes } from "@std/assert";
import {
  CategoriaAlertaComunidade_Enum,
  type ComunidadePico,
  FonteDeslocamentoChuva_Enum,
  type IndiceDinamico,
  NivelAlertaInmet_Enum,
  type PrevisaoPicoDetalhada,
  StatusMedicaoChuvaDinamico_Enum,
  StatusSaudeFonteDinamica_Enum,
  TipoArtefatoDinamico_Enum,
  TipoAscensaoComunidade_Enum,
} from "../../../aresta_api/proto/generated/ts/dinamico.ts";
import {
  serializarComunidadePicoParaYaml,
  serializarIndiceDinamicoParaYaml,
  serializarPrevisaoPicoParaYaml,
  serializarYaml,
} from "./serializador_yaml.ts";

Deno.test("serializador_yaml: serializa escalares, null/NaN, arrays compactos, arrays de objetos e escape YAML 1.2", () => {
  const texto = serializarYaml({
    identificador: "cipo_mg",
    vazio: "",
    reservado: "true",
    numerico_texto: "42",
    com_espaco_borda: " texto ",
    com_dois_pontos: "2026-12-19T12:00:00Z",
    booleano: true,
    numero: 12.5,
    ausente_nan: Number.NaN,
    ausente_inf: Number.POSITIVE_INFINITY,
    ausente_null: null,
    array_vazio: [],
    objeto_vazio: {},
    escalares: [1.5, Number.NaN, "ok", false],
    matriz_compacta: [
      [1, 2],
      [3, 4],
    ],
    itens: [
      { nome: "A", lista: [1, 2] },
      { nome: "B", vazio: {} },
    ],
  });

  assertStringIncludes(texto, "identificador: cipo_mg\n");
  assertStringIncludes(texto, 'vazio: ""\n');
  assertStringIncludes(texto, 'reservado: "true"\n');
  assertStringIncludes(texto, 'numerico_texto: "42"\n');
  assertStringIncludes(texto, 'com_espaco_borda: " texto "\n');
  assertStringIncludes(texto, 'com_dois_pontos: "2026-12-19T12:00:00Z"\n');
  assertStringIncludes(texto, "booleano: true\n");
  assertStringIncludes(texto, "numero: 12.5\n");
  assertStringIncludes(texto, "ausente_nan: null\n");
  assertStringIncludes(texto, "ausente_inf: null\n");
  assertStringIncludes(texto, "ausente_null: null\n");
  assertStringIncludes(texto, "array_vazio: []\n");
  assertStringIncludes(texto, "objeto_vazio: {}\n");
  assertStringIncludes(texto, "escalares: [1.5, null, ok, false]\n");
  assertStringIncludes(texto, "matriz_compacta:\n  - [1, 2]\n  - [3, 4]\n");
  assertStringIncludes(texto, "itens:\n  - nome: A\n    lista: [1, 2]\n  - nome: B\n    vazio: {}\n");
  assertEquals(serializarYaml("simples"), "simples\n");
});

Deno.test("serializador_yaml: converte IndiceDinamico em YAML legível com nomes de enums e ausência honesta em null", () => {
  const indice: IndiceDinamico = {
    gerado_em: "2026-12-19T15:00:00Z",
    bolhas_chuva: [
      {
        id: "b1",
        lat: -19.34,
        lon: -43.62,
        intensidade_mm_h: 3.4,
        deslocamento_rumo_graus: 90,
        deslocamento_kmh: 18,
        fonte_deslocamento: FonteDeslocamentoChuva_Enum.RADAR,
        contorno_externo_lon_lat_graus: [-44, -19.8, -43.1, -19.7, -43.5, -18.9],
        nucleos_intensos: [{ lon_lat_graus: [-43.7, -19.5, -43.5, -19.5, -43.6, -19.2] }],
        rastros_passados: [{ horas_atras: 2, contorno_lon_lat_graus: [-44.1, -19.9, -43.2, -19.8, -43.6, -19] }],
      },
      {
        id: "b2",
        lat: -20,
        lon: -44,
        intensidade_mm_h: 1,
        deslocamento_rumo_graus: 0,
        deslocamento_kmh: 0,
        fonte_deslocamento: FonteDeslocamentoChuva_Enum.INDISPONIVEL,
        contorno_externo_lon_lat_graus: [-44.1, -20.1, -43.9, -20.1, -44, -19.9],
        nucleos_intensos: [],
        rastros_passados: [],
      },
    ],
    bolhas_incendio: [
      {
        id: "f1",
        lat: -19.4,
        lon: -43.6,
        potencia_frp_mw: 35,
        total_focos: 4,
        fonte_satelite: "NASA_FIRMS",
        contorno_externo_lon_lat_graus: [-43.7, -19.5, -43.5, -19.5, -43.6, -19.3],
        nucleos_intensos: [],
      },
    ],
    chuva_24h_por_pico: [
      {
        pico_id: "cipo",
        status: StatusMedicaoChuvaDinamico_Enum.MEDIDO,
        mm: 0,
        estacao_nome: "Santana do Riacho",
        distancia_km: 7.2,
        leitura_em: "2026-12-19T14:50:00Z",
      },
      {
        pico_id: "urca",
        status: StatusMedicaoChuvaDinamico_Enum.SEM_MEDICAO,
        mm: Number.NaN,
        estacao_nome: "",
        distancia_km: Number.NaN,
        leitura_em: "",
      },
      {
        pico_id: "remoto",
        status: StatusMedicaoChuvaDinamico_Enum.SEM_PLUVIOMETRO,
        mm: Number.NaN,
        estacao_nome: "",
        distancia_km: Number.NaN,
        leitura_em: "",
      },
    ],
    picos_sob_radar: ["cipo"],
    saude_fontes: [
      {
        fonte_id: "rainviewer",
        status: StatusSaudeFonteDinamica_Enum.OK,
        verificado_em: "2026-12-19T15:00:00Z",
        ultima_coleta_valida_em: "2026-12-19T15:00:00Z",
        detalhe: "ok",
      },
      {
        fonte_id: "pardig",
        status: StatusSaudeFonteDinamica_Enum.PARCIAL,
        verificado_em: "2026-12-19T15:00:00Z",
        ultima_coleta_valida_em: "2026-12-19T14:00:00Z",
        detalhe: "",
      },
      {
        fonte_id: "inmet_avisos",
        status: StatusSaudeFonteDinamica_Enum.DEGRADADA,
        verificado_em: "2026-12-19T15:00:00Z",
        ultima_coleta_valida_em: "2026-12-19T13:00:00Z",
        detalhe: "HTTP 503",
      },
      {
        fonte_id: "met_norway",
        status: StatusSaudeFonteDinamica_Enum.INDISPONIVEL,
        verificado_em: "2026-12-19T15:00:00Z",
        ultima_coleta_valida_em: "",
        detalhe: "timeout",
      },
    ],
    resumos_picos: [
      {
        pico_id: "cipo",
        arquivos: [
          {
            tipo: TipoArtefatoDinamico_Enum.PREVISAO,
            caminho_relativo: "v1/picos/cipo/previsao.binarypb",
            checksum_sha256: "abc123",
          },
          {
            tipo: TipoArtefatoDinamico_Enum.INDEFINIDO,
            caminho_relativo: "v1/picos/cipo/desconhecido.binarypb",
            checksum_sha256: "def456",
          },
        ],
        atualizado_em: "2026-12-19T15:00:00Z",
        alerta_inmet_maximo: NivelAlertaInmet_Enum.GRANDE_PERIGO,
        dias_previsao: [
          {
            data_local: "2026-12-19",
            modelos_com_chuva: 4,
            total_modelos: 7,
            chuva_min_mm: 0,
            chuva_mediana_mm: 2.5,
            chuva_max_mm: 10.2,
            temp_min_c: 18,
            temp_max_c: 28,
          },
          {
            data_local: "2026-12-20",
            modelos_com_chuva: 0,
            total_modelos: 0,
            chuva_min_mm: Number.NaN,
            chuva_mediana_mm: Number.NaN,
            chuva_max_mm: Number.NaN,
            temp_min_c: Number.NaN,
            temp_max_c: Number.NaN,
          },
        ],
      },
    ],
  };

  const yaml = new TextDecoder().decode(serializarIndiceDinamicoParaYaml(indice));
  assertStringIncludes(yaml, 'gerado_em: "2026-12-19T15:00:00Z"');
  assertStringIncludes(yaml, "fonte_deslocamento: RADAR");
  assertStringIncludes(yaml, "fonte_deslocamento: INDISPONIVEL");
  assertStringIncludes(yaml, "status: MEDIDO");
  assertStringIncludes(yaml, "status: SEM_MEDICAO");
  assertStringIncludes(yaml, "status: SEM_PLUVIOMETRO");
  assertStringIncludes(yaml, "mm: 0\n");
  assertStringIncludes(yaml, "mm: null\n");
  assertStringIncludes(yaml, "status: DEGRADADA");
  assertStringIncludes(yaml, "status: PARCIAL");
  assertStringIncludes(yaml, "status: INDISPONIVEL");
  assertStringIncludes(yaml, "alerta_inmet_maximo: GRANDE_PERIGO");
  assertStringIncludes(yaml, "tipo: PREVISAO");
  assertStringIncludes(yaml, "tipo: INDEFINIDO");
  assertStringIncludes(yaml, "caminho_relativo: v1/picos/cipo/previsao.binarypb");
  assertStringIncludes(yaml, "checksum_sha256: abc123");
  assertStringIncludes(yaml, "chuva_mediana_mm: null");
  assertStringIncludes(yaml, "picos_sob_radar: [cipo]");
});

Deno.test("serializador_yaml: converte PrevisaoPicoDetalhada omitindo variáveis não fornecidas e traduzindo WMO -1 e NaN para null", () => {
  const previsao: PrevisaoPicoDetalhada = {
    pico_id: "cipo",
    gerado_em: "2026-12-19T15:00:00Z",
    alertas_inmet: [
      {
        id_aviso: "av1",
        nivel: NivelAlertaInmet_Enum.PERIGO_POTENCIAL,
        evento: "Chuvas Intensas",
        inicio_utc: "2026-12-19T14:00:00Z",
        fim_utc: "2026-12-20T14:00:00Z",
        descricao: "Chuva entre 20 e 30 mm/h",
        riscos: ["Alagamentos"],
      },
      {
        id_aviso: "av2",
        nivel: NivelAlertaInmet_Enum.PERIGO,
        evento: "Tempestade",
        inicio_utc: "2026-12-19T14:00:00Z",
        fim_utc: "2026-12-20T14:00:00Z",
        descricao: "",
        riscos: [],
      },
      {
        id_aviso: "av3",
        nivel: NivelAlertaInmet_Enum.NENHUM,
        evento: "Sem aviso",
        inicio_utc: "2026-12-19T14:00:00Z",
        fim_utc: "2026-12-20T14:00:00Z",
        descricao: "",
        riscos: [],
      },
    ],
    series: [
      {
        fonte_id: "open_meteo_gfs",
        nome_fonte: "GFS",
        coletado_em: "2026-12-19T15:00:00Z",
        rodada_modelo_utc: "",
        inicio_utc: "2026-12-19T15:00:00Z",
        passo_horas: 1,
        horizonte_horas: 2,
        resolucao_nativa_horas: 1,
        temp_c: [24.5, Number.NaN],
        ponto_orvalho_c: [],
        umidade_pct: [70, 75],
        chuva_mm: [0, 1.4],
        prob_chuva_pct: [],
        vento_kmh: [10, 12],
        rajada_kmh: [],
        vento_dir_graus: [],
        radiacao_solar_wm2: [],
        codigo_wmo: [3, -1],
        indice_uv: [8.2, 6.1],
        indice_uv_ceu_limpo: [],
        neblina_pct: [],
      },
    ],
  };

  const yaml = new TextDecoder().decode(serializarPrevisaoPicoParaYaml(previsao));
  assertStringIncludes(yaml, "pico_id: cipo\n");
  assertStringIncludes(yaml, "nivel: PERIGO_POTENCIAL");
  assertStringIncludes(yaml, "nivel: PERIGO\n");
  assertStringIncludes(yaml, "nivel: NENHUM");
  assertStringIncludes(yaml, "temp_c: [24.5, null]");
  assertStringIncludes(yaml, "codigo_wmo: [3, null]");
  assertStringIncludes(yaml, "indice_uv: [8.2, 6.1]");
  assertStringIncludes(yaml, "rodada_modelo_utc: null");
  assertFalse(yaml.includes("ponto_orvalho_c:"));
  assertFalse(yaml.includes("neblina_pct:"));
});

Deno.test("serializador_yaml: traduz TipoArtefatoDinamico.COMUNIDADE no índice e serializa ComunidadePico preservando delta_grau = 0 vs null", () => {
  const indice: IndiceDinamico = {
    gerado_em: "2026-12-24T12:00:00Z",
    bolhas_chuva: [],
    bolhas_incendio: [],
    chuva_24h_por_pico: [],
    picos_sob_radar: [],
    saude_fontes: [],
    resumos_picos: [
      {
        pico_id: "br_mg_cipo",
        atualizado_em: "",
        alerta_inmet_maximo: NivelAlertaInmet_Enum.NENHUM,
        dias_previsao: [],
        arquivos: [
          {
            tipo: TipoArtefatoDinamico_Enum.COMUNIDADE,
            caminho_relativo: "v1/picos/br_mg_cipo/comunidade.binarypb",
            checksum_sha256: "b".repeat(64),
          },
        ],
      },
    ],
  };
  const yamlIndice = new TextDecoder().decode(serializarIndiceDinamicoParaYaml(indice));
  assertStringIncludes(yamlIndice, "tipo: COMUNIDADE\n");

  const comunidade: ComunidadePico = {
    pico_id: "br_mg_cipo",
    gerado_em: "2026-12-24T12:00:00Z",
    escaladas: [
      {
        escalada_uid: "ESCALADA000001",
        votos_grau: [
          {
            autor_id_publico: "AUTOR000000001",
            delta_grau: 0,
            grau_sugerido: undefined,
            tipo_ascensao: TipoAscensaoComunidade_Enum.A_VISTA,
            criado_em: "2026-12-24T11:00:00Z",
          },
          {
            autor_id_publico: "AUTOR000000002",
            delta_grau: undefined,
            grau_sugerido: 12,
            tipo_ascensao: TipoAscensaoComunidade_Enum.FLASH,
            criado_em: "2026-12-24T11:05:00Z",
          },
          {
            autor_id_publico: "AUTOR000000003",
            delta_grau: -1,
            grau_sugerido: 10,
            tipo_ascensao: TipoAscensaoComunidade_Enum.TRABALHADO,
            criado_em: "2026-12-24T11:06:00Z",
          },
          {
            autor_id_publico: "AUTOR000000004",
            delta_grau: 1,
            tipo_ascensao: TipoAscensaoComunidade_Enum.TENTATIVA,
            criado_em: "2026-12-24T11:07:00Z",
          },
          {
            autor_id_publico: "AUTOR000000005",
            delta_grau: 2,
            tipo_ascensao: TipoAscensaoComunidade_Enum.INDEFINIDO,
            criado_em: "2026-12-24T11:08:00Z",
          },
        ],
        comentarios: [
          {
            uid: "coment-1",
            autor_id_publico: "AUTOR000000001",
            autor_nome_publico: "Renato",
            autor_avatar_url: "https://media.arestaclimb.com/perfil/AUTOR000000001/avatar.webp",
            tipo_ascensao: TipoAscensaoComunidade_Enum.A_VISTA,
            texto: "Agarra chave na esquerda",
            criado_em: "2026-12-24T11:10:00Z",
          },
          {
            uid: "coment-2",
            autor_id_publico: "AUTOR000000002",
            autor_nome_publico: "Ana",
            autor_avatar_url: "",
            tipo_ascensao: TipoAscensaoComunidade_Enum.INDEFINIDO,
            texto: "Levar 12 costuras",
            criado_em: "2026-12-24T11:09:00Z",
          },
        ],
        alertas_ativos: [
          {
            uid: "ALERTA00000001",
            categoria: CategoriaAlertaComunidade_Enum.FAUNA,
            detalhe: "Marimbondos na 3a chapa",
            autor_id_publico: "AUTOR000000001",
            autor_nome_publico: "Renato",
            criado_em: "2026-12-24T11:15:00Z",
            confirmadores_uids: ["AUTOR000000001", "AUTOR000000002"],
          },
          {
            uid: "ALERTA00000002",
            categoria: CategoriaAlertaComunidade_Enum.ROCHA_AGARRA_INSTAVEL,
            detalhe: "",
            autor_id_publico: "AUTOR000000002",
            autor_nome_publico: "Ana",
            criado_em: "2026-12-24T11:14:00Z",
            confirmadores_uids: ["AUTOR000000002"],
          },
          {
            uid: "ALERTA00000003",
            categoria: CategoriaAlertaComunidade_Enum.PROTECAO_PRECARIA,
            detalhe: "",
            autor_id_publico: "AUTOR000000002",
            autor_nome_publico: "Ana",
            criado_em: "2026-12-24T11:13:00Z",
            confirmadores_uids: ["AUTOR000000002"],
          },
          {
            uid: "ALERTA00000004",
            categoria: CategoriaAlertaComunidade_Enum.EXPOSICAO_E4_MAIS,
            detalhe: "",
            autor_id_publico: "AUTOR000000002",
            autor_nome_publico: "Ana",
            criado_em: "2026-12-24T11:12:00Z",
            confirmadores_uids: ["AUTOR000000002"],
          },
          {
            uid: "ALERTA00000005",
            categoria: CategoriaAlertaComunidade_Enum.INDEFINIDO,
            detalhe: "",
            autor_id_publico: "AUTOR000000002",
            autor_nome_publico: "Ana",
            criado_em: "2026-12-24T11:11:00Z",
            confirmadores_uids: ["AUTOR000000002"],
          },
        ],
      },
    ],
  };

  const yamlComunidade = new TextDecoder().decode(
    serializarComunidadePicoParaYaml(comunidade),
  );
  assertStringIncludes(yamlComunidade, "pico_id: br_mg_cipo\n");
  assertStringIncludes(yamlComunidade, "delta_grau: 0\n");
  assertStringIncludes(yamlComunidade, "grau_sugerido: null\n");
  assertStringIncludes(yamlComunidade, "delta_grau: null\n");
  assertStringIncludes(yamlComunidade, "grau_sugerido: 12\n");
  assertStringIncludes(yamlComunidade, "tipo_ascensao: A_VISTA\n");
  assertStringIncludes(yamlComunidade, "tipo_ascensao: FLASH\n");
  assertStringIncludes(yamlComunidade, "tipo_ascensao: TRABALHADO\n");
  assertStringIncludes(yamlComunidade, "tipo_ascensao: TENTATIVA\n");
  assertStringIncludes(yamlComunidade, "tipo_ascensao: null\n");
  assertStringIncludes(yamlComunidade, "autor_avatar_url: null\n");
  assertStringIncludes(yamlComunidade, "categoria: FAUNA\n");
  assertStringIncludes(yamlComunidade, "categoria: ROCHA_AGARRA_INSTAVEL\n");
  assertStringIncludes(yamlComunidade, "categoria: PROTECAO_PRECARIA\n");
  assertStringIncludes(yamlComunidade, "categoria: EXPOSICAO_E4_MAIS\n");
  assertStringIncludes(yamlComunidade, "categoria: INDEFINIDO\n");
  assertStringIncludes(yamlComunidade, "detalhe: null\n");
  assertStringIncludes(yamlComunidade, "confirmadores_uids: [AUTOR000000001, AUTOR000000002]\n");
});
