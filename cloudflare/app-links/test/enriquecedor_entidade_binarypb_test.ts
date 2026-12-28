// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  assert,
  assertEquals,
  assertFalse,
} from "@std/assert";
import {
  Croqui,
  decodificarCroqui,
  decodificarEscalada,
  decodificarPico,
  decodificarSetor,
  GrauArtificial_GrauArtificial,
  GrauBoulder_GrauBoulder,
  GrauDuracao_GrauDuracao,
  GrauExposicao_GrauExposicao,
  GrauVia_GrauVia,
  TipoParede_TipoParede,
  ViaMultiplasEnfiadas_TipoViaMultiplasEnfiadas,
} from "../../../aresta_api/proto/generated/ts/croqui.ts";
import {
  OrigemTraducaoPacote_Enum,
  PacoteTraducaoCroqui,
} from "../../../aresta_api/proto/generated/ts/traducao_croqui.ts";
import {
  ehNomeEscaladaPlaceholder,
  extrairDetalhesEntidadeBinaryPb,
  localizarPacoteTraducaoCroqui,
  obterEquivalenciaGrauVia,
  renderizarMarkdownSeguroHtml,
} from "../src/enriquecedor_entidade_binarypb.ts";

function criarCroquiBase(): Croqui {
  return decodificarCroqui(new Uint8Array(0));
}

Deno.test("ehNomeEscaladaPlaceholder identifica marcadores genéricos e preserva nomes reais", () => {
  assert(ehNomeEscaladaPlaceholder(""));
  assert(ehNomeEscaladaPlaceholder("   "));
  assert(ehNomeEscaladaPlaceholder("?"));
  assert(ehNomeEscaladaPlaceholder("???"));
  assert(ehNomeEscaladaPlaceholder("-"));
  assert(ehNomeEscaladaPlaceholder("Sem nome"));
  assert(ehNomeEscaladaPlaceholder("sem nome 2"));
  assert(ehNomeEscaladaPlaceholder("Via sem informação"));
  assert(ehNomeEscaladaPlaceholder("(via inacabada)"));
  assert(ehNomeEscaladaPlaceholder("[Projeto]"));
  assert(ehNomeEscaladaPlaceholder("Projeto 3"));
  assert(ehNomeEscaladaPlaceholder("S/N"));

  assertFalse(ehNomeEscaladaPlaceholder("Rapa Nui"));
  assertFalse(ehNomeEscaladaPlaceholder("Projeto Marte"));
  assertFalse(ehNomeEscaladaPlaceholder("14 Bis"));
  assertFalse(ehNomeEscaladaPlaceholder("2001"));
});

Deno.test("renderizarMarkdownSeguroHtml converte blocos, formatação inline e preserva apenas <small> escapando XSS", () => {
  assertEquals(renderizarMarkdownSeguroHtml("   \n  "), "");

  const md = [
    "# Acesso Geral",
    "### Dicas",
    "Parede com **sombra** e *regletes* em `calcário` <small>fresco à tarde</small>.",
    "Tentativa XSS: <script>alert(1)</script> e <small onclick=\"evil()\">ruim</small>.",
    "Veja [Guia Oficial](https://arestaclimb.com/guia) ou [Interno](/croquis) e ignore [XSS](javascript:alert(1)).",
    "",
    "- Levar 12 costuras",
    "- Capacete obrigatório",
    "",
    "1. Subir pelo diedro",
    "2. Virar no teto",
  ].join("\n");

  const html = renderizarMarkdownSeguroHtml(md);
  assert(html.includes("<h3>Acesso Geral</h3>"));
  assert(html.includes("<h4>Dicas</h4>"));
  assert(html.includes("<strong>sombra</strong>"));
  assert(html.includes("<em>regletes</em>"));
  assert(html.includes("<code>calcário</code>"));
  assert(html.includes("<small>fresco à tarde</small>"));
  assert(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assertFalse(html.includes("<script>"));
  assertFalse(html.includes("onclick=\"evil()\""));
  assert(
    html.includes(
      '<a href="https://arestaclimb.com/guia" target="_blank" rel="noopener noreferrer">Guia Oficial</a>'
    )
  );
  assert(html.includes('<a href="/croquis">Interno</a>'));
  assertFalse(html.includes('href="javascript:'));
  assert(html.includes("<ul><li>Levar 12 costuras</li><li>Capacete obrigatório</li></ul>"));
  assert(html.includes("<ol><li>Subir pelo diedro</li><li>Virar no teto</li></ol>"));
});

Deno.test("obterEquivalenciaGrauVia retorna tabela BR, Francesa e YDS para graus inteiros e intermediários", () => {
  assertEquals(obterEquivalenciaGrauVia(GrauVia_GrauVia.INDEFINIDO), null);
  assertEquals(obterEquivalenciaGrauVia(9999), null);
  assertEquals(obterEquivalenciaGrauVia(GrauVia_GrauVia.PROJETO), {
    br: "Projeto",
    fr: null,
    yds: null,
  });
  assertEquals(obterEquivalenciaGrauVia(GrauVia_GrauVia.BR_7B), {
    br: "7b",
    fr: "6c+",
    yds: "5.11c",
  });
  assertEquals(obterEquivalenciaGrauVia(GrauVia_GrauVia.BR_6SUP_BARRA_7A), {
    br: "6sup/7a",
    fr: "6b+/6c",
    yds: "5.10d/5.11a",
  });
});

Deno.test("extrairDetalhesEntidadeBinaryPb extrai descrições, botões inline, estatísticas e dados institucionais de Croqui", () => {
  const croqui = criarCroquiBase();
  croqui.uid = "CROQUI12345678";
  croqui.nome = "Serra do Cipó";
  croqui.descricao = "Calcário clássico de Minas Gerais.";
  croqui.creditos = ["Autor A", "  ", "Autora B"];
  croqui.botoes = [
    {
      uid: "BTN1",
      texto: "Regras de Visitação",
      destino: { secao_textual: { conteudo: "Respeite as trilhas demarcadas." } },
    },
    {
      uid: "BTN2",
      texto: "Externo Ignorado",
      destino: { secao_textual: { caminho: "regras.md" } },
    },
  ];
  croqui.picos = [
    {
      nome: "Serra do Cipó",
      descricao: "Acesso principal pela rodovia MG-010.",
      cidade: "Santana do Riacho",
      estado: "MG",
      url_google_maps: "",
      nome_associacao: "ACECMG",
      url_filiacao_associacao: "https://acecmg.org",
      chave_pix_manutencao: "",
      patrocinadores: [
        {
          uid: "PATROC12345678",
          nome: "Loja Montanha",
          mensagem: "Apoio à manutenção",
          url_logo: "",
          url_link: "https://lojamontanha.com.br",
        },
      ],
      setores_ou_grupos: [],
      precomputados: {
        total_escaladas: 12,
        total_setores: 3,
        total_grupos: 1,
        total_esportivas: 8,
        total_moveis: 2,
        total_boulders: 1,
        total_multiplas_enfiadas: 1,
        total_highlines: 0,
        idiomas_traducao_disponiveis: [],
      },
    },
  ];

  const detalhes = extrairDetalhesEntidadeBinaryPb(croqui, "croqui", "CROQUI12345678");
  assert(detalhes !== null);
  assertEquals(detalhes.descricoesHtml.length, 2);
  assertEquals(detalhes.secoesExtras, [
    {
      titulo: "Regras de Visitação",
      html: "<p>Respeite as trilhas demarcadas.</p>",
    },
  ]);
  assert(detalhes.textoResumoPlano?.includes("Calcário clássico"));
  assertEquals(detalhes.estatisticasModalidades, [
    { rotulo: "Esportivas", quantidade: 8 },
    { rotulo: "Tradicional / Móvel", quantidade: 2 },
    { rotulo: "Boulders", quantidade: 1 },
    { rotulo: "Múltiplas enfiadas", quantidade: 1 },
  ]);
  assertEquals(detalhes.institucionalPico, {
    creditos: ["Autor A", "Autora B"],
    nomeAssociacao: "ACECMG",
    urlFiliacaoAssociacao: "https://acecmg.org",
    patrocinadores: [
      {
        nome: "Loja Montanha",
        mensagem: "Apoio à manutenção",
        urlLink: "https://lojamontanha.com.br",
      },
    ],
  });
});

Deno.test("extrairDetalhesEntidadeBinaryPb localiza Grupo e Setor (direto ou aninhado em grupo) com logística", () => {
  const croqui = criarCroquiBase();
  croqui.uid = "CROQUI12345678";
  croqui.picos = [
    {
      nome: "Pico",
      descricao: "",
      cidade: "",
      estado: "",
      url_google_maps: "",
      nome_associacao: "",
      url_filiacao_associacao: "",
      chave_pix_manutencao: "",
      patrocinadores: [],
      setores_ou_grupos: [
        {
          grupo: {
            conteudo: {
              uid: "GRUPO123456789",
              nome: "Grupo Vale",
              caminho_imagem_capa: "",
              descricao: "Conjunto de paredes na sombra.",
              mapas: [],
              precomputados: {
                total_escaladas: 5,
                total_esportivas: 0,
                total_moveis: 0,
                total_boulders: 4,
                total_multiplas_enfiadas: 0,
                total_highlines: 1,
                idiomas_traducao_disponiveis: [],
              },
              setores: [
                {
                  conteudo: {
                    uid: "SETOR123456789",
                    nome: "Setor Bloco Maior",
                    caminho_imagem_capa: "",
                    descricao: "Base plana e sombreada.",
                    sinal_de_celular: true,
                    amigavel_a_criancas: true,
                    amigavel_a_bebes: true,
                    mapas: [],
                    escaladas: [],
                    precomputados: {
                      total_escaladas: 4,
                      total_esportivas: 0,
                      total_moveis: 0,
                      total_boulders: 4,
                      total_multiplas_enfiadas: 0,
                      total_highlines: 0,
                      idiomas_traducao_disponiveis: [],
                    },
                  },
                },
              ],
            },
          },
        },
      ],
    },
  ];

  const detGrupo = extrairDetalhesEntidadeBinaryPb(croqui, "grupo", "GRUPO123456789");
  assert(detGrupo !== null);
  assertEquals(detGrupo.estatisticasModalidades, [
    { rotulo: "Boulders", quantidade: 4 },
    { rotulo: "Highlines", quantidade: 1 },
  ]);

  const detSetor = extrairDetalhesEntidadeBinaryPb(croqui, "setor", "SETOR123456789");
  assert(detSetor !== null);
  assertEquals(detSetor.logisticaSetor, {
    sinalDeCelular: true,
    amigavelACriancas: true,
    amigavelABebes: true,
  });
});

Deno.test("extrairDetalhesEntidadeBinaryPb extrai ficha técnica completa para todas as modalidades de Escalada e filtra vias irmãs placeholder", () => {
  const croqui = criarCroquiBase();
  croqui.uid = "CROQUI12345678";
  croqui.picos = [
    {
      nome: "Pico",
      descricao: "",
      cidade: "",
      estado: "",
      url_google_maps: "",
      nome_associacao: "",
      url_filiacao_associacao: "",
      chave_pix_manutencao: "",
      patrocinadores: [],
      setores_ou_grupos: [
        {
          setor: {
            conteudo: {
              uid: "SETOR123456789",
              nome: "Setor Principal",
              caminho_imagem_capa: "",
              descricao: "",
              sinal_de_celular: false,
              amigavel_a_criancas: false,
              amigavel_a_bebes: false,
              mapas: [],
              escaladas: [
                {
                  uid: "ESC_ESPORTIVA1",
                  betas: [],
                  mapas: [],
                  via_esportiva: {
                    nome: "Rapa Nui",
                    destaque: true,
                    dificuldade: GrauVia_GrauVia.BR_7B,
                    dificuldade_artificial: GrauArtificial_GrauArtificial.A1,
                    exposicao: GrauExposicao_GrauExposicao.E2,
                    tipo_parede: TipoParede_TipoParede.NEGATIVO,
                    extensao: 28,
                    quantidade_protecoes_intermediarias: 11,
                    quantidade_protecoes_parada: 2,
                    tipo_ancoragem: "Argola dupla",
                    conquistadores: ["Fulano", "Beltrano"],
                    data_abertura: "2004-07",
                    data_manutencao: "2022-05",
                    descricao: "Crux atlético no teto.",
                    url_video_beta: "ignorado.mp4",
                    chave_pix_manutencao: "",
                  },
                },
                {
                  uid: "ESC_MOVEL12345",
                  betas: [],
                  mapas: [],
                  via_movel: {
                    nome: "Fenda Clássica",
                    destaque: false,
                    dificuldade: GrauVia_GrauVia.BR_6SUP,
                    dificuldade_artificial: 0,
                    dificuldade_artificial_em_livre: 0,
                    exposicao: GrauExposicao_GrauExposicao.E3,
                    tipo_parede: TipoParede_TipoParede.VERTICAL,
                    extensao: 35,
                    quantidade_protecoes_intermediarias: 2,
                    quantidade_protecoes_parada: 2,
                    protecoes_moveis: "Camalots #0.4 a #3",
                    tipo_ancoragem: "Parabolt duplo",
                    conquistadores: ["Ciclano"],
                    data_abertura: "1998",
                    data_manutencao: "",
                    descricao: "Entalamento perfeito de mãos.",
                    url_video_beta: "",
                    chave_pix_manutencao: "",
                  },
                },
                {
                  uid: "ESC_BOULDER123",
                  betas: [],
                  mapas: [],
                  boulder: {
                    nome: "Teto Solar",
                    destaque: true,
                    dificuldade: GrauBoulder_GrauBoulder.V6,
                    tipo_parede: TipoParede_TipoParede.POSITIVO,
                    conquistadores: ["Ana"],
                    data_abertura: "2019",
                    descricao: "Saída sentada com dois pads.",
                    url_video_beta: "",
                    chave_pix_manutencao: "",
                  },
                },
                {
                  uid: "ESC_MULTIP1234",
                  betas: [],
                  mapas: [],
                  via_multiplas_enfiadas: {
                    nome: "Diedro Infinito",
                    destaque: true,
                    dificuldade_media: GrauVia_GrauVia.BR_5SUP,
                    dificuldade_maxima: GrauVia_GrauVia.BR_7A,
                    dificuldade_artificial: GrauArtificial_GrauArtificial.A2_MAIS,
                    dificuldade_artificial_em_livre: 0,
                    exposicao: GrauExposicao_GrauExposicao.E4,
                    duracao: GrauDuracao_GrauDuracao.D3,
                    numero_enfiadas: 6,
                    comprimento_total: 210,
                    comprimento_maior_enfiada: 45,
                    quantidade_costuras_intermediarias: 14,
                    quantidade_equipamentos_parada: 2,
                    tipo_via_multiplas_enfiadas:
                      ViaMultiplasEnfiadas_TipoViaMultiplasEnfiadas.MISTA,
                    equipamento_recomendado: "Jogo duplo de friends",
                    enfiadas: [],
                    descricao: "Parede alpina clássica.",
                    conquistadores: ["Dupla Histórica"],
                    data_abertura: "1985",
                    data_manutencao: "2020",
                    url_video_beta: "",
                    chave_pix_manutencao: "",
                  },
                },
                {
                  uid: "ESC_HIGHLINE12",
                  betas: [],
                  mapas: [],
                  highline: {
                    nome: "Travessia dos Ventos",
                    destaque: false,
                    distancia: 85,
                    altura: 120,
                    exposicao: 0,
                    conquistadores: ["Equipe Slack"],
                    data_abertura: "2021",
                    data_manutencao: "",
                    descricao_acesso: "Trilha pelo cume norte.",
                    descricao_ancoragem: "4 chapeletas inox em cada lado.",
                    descricao: " Fita principal no vão central. ",
                    url_video_beta: "",
                    chave_pix_manutencao: "",
                  },
                },
                {
                  uid: "ESC_PLACEHOLDR",
                  betas: [],
                  mapas: [],
                  via_esportiva: {
                    nome: "Sem nome",
                    destaque: false,
                    dificuldade: 0,
                    dificuldade_artificial: 0,
                    exposicao: 0,
                    tipo_parede: 0,
                    extensao: 0,
                    quantidade_protecoes_intermediarias: 0,
                    quantidade_protecoes_parada: 0,
                    tipo_ancoragem: "",
                    conquistadores: [],
                    data_abertura: "",
                    data_manutencao: "",
                    descricao: "",
                    url_video_beta: "",
                    chave_pix_manutencao: "",
                  },
                },
              ],
            },
          },
        },
      ],
    },
  ];

  const detEsp = extrairDetalhesEntidadeBinaryPb(croqui, "escalada", "ESC_ESPORTIVA1");
  assert(detEsp !== null);
  assertEquals(detEsp.fichaTecnicaEscalada?.destaque, true);
  assertEquals(detEsp.fichaTecnicaEscalada?.equivalenciaGrau?.fr, "6c+");
  assertEquals(detEsp.fichaTecnicaEscalada?.grauArtificial, "A1");
  assertEquals(detEsp.fichaTecnicaEscalada?.exposicao, "E2");
  assertEquals(detEsp.fichaTecnicaEscalada?.tipoParede, "Negativo");
  assertEquals(detEsp.fichaTecnicaEscalada?.extensaoMetros, 28);
  assertEquals(detEsp.fichaTecnicaEscalada?.protecoesIntermediarias, 11);
  assertEquals(detEsp.fichaTecnicaEscalada?.protecoesParada, 2);
  // 4 vias irmãs válidas (exclui a própria e exclui "Sem nome")
  assertEquals(detEsp.viasIrmasSetor.length, 4);
  assertFalse(detEsp.viasIrmasSetor.some((v) => v.uid === "ESC_PLACEHOLDR"));

  const detMovel = extrairDetalhesEntidadeBinaryPb(croqui, "escalada", "ESC_MOVEL12345");
  assertEquals(detMovel?.fichaTecnicaEscalada?.equipamentoMovel, "Camalots #0.4 a #3");
  assertEquals(detMovel?.fichaTecnicaEscalada?.tipoParede, "Vertical");

  const detBoulder = extrairDetalhesEntidadeBinaryPb(croqui, "escalada", "ESC_BOULDER123");
  assertEquals(detBoulder?.fichaTecnicaEscalada?.grauBoulder, "V6");
  assertEquals(detBoulder?.fichaTecnicaEscalada?.tipoParede, "Positivo");

  const detMult = extrairDetalhesEntidadeBinaryPb(croqui, "escalada", "ESC_MULTIP1234");
  assertEquals(detMult?.fichaTecnicaEscalada?.numeroEnfiadas, 6);
  assertEquals(detMult?.fichaTecnicaEscalada?.extensaoMetros, 210);
  assertEquals(detMult?.fichaTecnicaEscalada?.comprimentoMaiorEnfiadaMetros, 45);
  assertEquals(detMult?.fichaTecnicaEscalada?.estiloProtecaoMultiplas, "Mista (fixa e móvel)");
  assertEquals(detMult?.fichaTecnicaEscalada?.duracao, "D3");
  assertEquals(detMult?.fichaTecnicaEscalada?.grauArtificial, "A2+");

  const detHigh = extrairDetalhesEntidadeBinaryPb(croqui, "escalada", "ESC_HIGHLINE12");
  assertEquals(detHigh?.fichaTecnicaEscalada?.extensaoMetros, 85);
  assertEquals(detHigh?.fichaTecnicaEscalada?.alturaMetros, 120);
  assertEquals(detHigh?.secoesExtras.length, 2);

  assertEquals(extrairDetalhesEntidadeBinaryPb(croqui, "escalada", "UID_INEXISTENTE"), null);
  assertEquals(extrairDetalhesEntidadeBinaryPb(croqui, "croqui", "UID_INEXISTENTE"), null);
  assertEquals(extrairDetalhesEntidadeBinaryPb(croqui, "grupo", "UID_INEXISTENTE"), null);
  assertEquals(extrairDetalhesEntidadeBinaryPb(croqui, "setor", "UID_INEXISTENTE"), null);
});

Deno.test("extrairDetalhesEntidadeBinaryPb lida com entidades sem opcionais, resumos longos e irmãs sem uid", () => {
  const croquiVazio = criarCroquiBase();
  croquiVazio.uid = "CROQUI_MINIMAL";
  const detCroquiMin = extrairDetalhesEntidadeBinaryPb(croquiVazio, "croqui", "CROQUI_MINIMAL");
  assertEquals(detCroquiMin?.textoResumoPlano, null);
  assertEquals(detCroquiMin?.estatisticasModalidades, []);
  assertEquals(detCroquiMin?.institucionalPico, undefined);

  const textoLongo = "Rocha excelente ".repeat(20);
  const croquiLongo = criarCroquiBase();
  croquiLongo.uid = "CROQUI_LONGO12";
  croquiLongo.descricao = textoLongo;
  croquiLongo.botoes = [{ uid: "B", texto: "", destino: {} }];
  croquiLongo.picos = [
    {
      nome: "Pico",
      descricao: textoLongo, // idêntica à do croqui: deve deduplicar
      cidade: "",
      estado: "",
      url_google_maps: "",
      nome_associacao: "",
      url_filiacao_associacao: "",
      chave_pix_manutencao: "",
      patrocinadores: [{ uid: "PATROC_VAZIO01", nome: "  ", mensagem: "", url_logo: "", url_link: "" }],
      setores_ou_grupos: [
        {},
        {
          grupo: {
            conteudo: {
              uid: "GRUPO_VAZIO123",
              nome: "Grupo",
              caminho_imagem_capa: "",
              descricao: "",
              mapas: [],
              setores: [{}],
            },
          },
        },
        {
          setor: {
            conteudo: {
              uid: "SETOR_VAZIO123",
              nome: "Setor",
              caminho_imagem_capa: "",
              descricao: "",
              sinal_de_celular: false,
              amigavel_a_criancas: false,
              amigavel_a_bebes: false,
              mapas: [],
              escaladas: [
                { uid: "", betas: [], mapas: [] },
                { uid: "ESC_SEM_TIPO12", betas: [], mapas: [] },
                {
                  uid: "ESC_MINIMAL123",
                  betas: [],
                  mapas: [],
                  via_multiplas_enfiadas: {
                    nome: "Via Minimal",
                    destaque: false,
                    dificuldade_media: GrauVia_GrauVia.BR_5,
                    dificuldade_maxima: 0,
                    dificuldade_artificial: 0,
                    dificuldade_artificial_em_livre: 0,
                    exposicao: 0,
                    duracao: 0,
                    numero_enfiadas: 0,
                    comprimento_total: 0,
                    comprimento_maior_enfiada: 0,
                    quantidade_costuras_intermediarias: 0,
                    quantidade_equipamentos_parada: 0,
                    tipo_via_multiplas_enfiadas: 0,
                    equipamento_recomendado: "",
                    enfiadas: [],
                    descricao: "",
                    conquistadores: [],
                    data_abertura: "",
                    data_manutencao: "",
                    url_video_beta: "",
                    chave_pix_manutencao: "",
                  },
                },
                {
                  uid: "ESC_HIGH_MIN12",
                  betas: [],
                  mapas: [],
                  highline: {
                    nome: "Highline Curto",
                    destaque: false,
                    distancia: 0,
                    altura: 0,
                    exposicao: 0,
                    conquistadores: [],
                    data_abertura: "",
                    data_manutencao: "",
                    descricao_acesso: "",
                    descricao_ancoragem: "",
                    descricao: "",
                    url_video_beta: "",
                    chave_pix_manutencao: "",
                  },
                },
              ],
            },
          },
        },
      ],
    },
  ];

  const detLongo = extrairDetalhesEntidadeBinaryPb(croquiLongo, "croqui", "CROQUI_LONGO12");
  assertEquals(detLongo?.descricoesHtml.length, 1);
  assert(detLongo?.textoResumoPlano?.endsWith("..."));

  const detGrupoMin = extrairDetalhesEntidadeBinaryPb(croquiLongo, "grupo", "GRUPO_VAZIO123");
  assertEquals(detGrupoMin?.descricoesHtml, []);

  const detSetorMin = extrairDetalhesEntidadeBinaryPb(croquiLongo, "setor", "SETOR_VAZIO123");
  assertEquals(detSetorMin?.logisticaSetor, undefined);

  assertEquals(extrairDetalhesEntidadeBinaryPb(croquiLongo, "escalada", "ESC_SEM_TIPO12"), null);

  const detViaMin = extrairDetalhesEntidadeBinaryPb(croquiLongo, "escalada", "ESC_MINIMAL123");
  assertEquals(detViaMin?.fichaTecnicaEscalada?.equivalenciaGrau?.br, "5");
  assertEquals(detViaMin?.viasIrmasSetor.length, 1);
  assertEquals(detViaMin?.viasIrmasSetor[0].escalada_grau, null);

  const detHighMin = extrairDetalhesEntidadeBinaryPb(croquiLongo, "escalada", "ESC_HIGH_MIN12");
  assertEquals(detHighMin?.secoesExtras, []);
  assertEquals(detHighMin?.viasIrmasSetor[0].escalada_grau, "5");
});

Deno.test("extrairDetalhesEntidadeBinaryPb propaga bannerMapaThumbnail em croqui/grupo/setor e previaMapaEscalada na escalada", () => {
  const croqui = criarCroquiBase();
  croqui.id = "serra-do-cipo";
  croqui.uid = "CROQUI_MAPAS_1";
  croqui.arquivos_externos = [
    { caminho: "imagens/setor_a.webp", checksum_sha256: "sha_setor_a" },
  ];
  croqui.picos = [
    {
      nome: "Serra do Cipó",
      descricao: "",
      cidade: "Santana do Riacho",
      estado: "MG",
      url_google_maps: "",
      nome_associacao: "",
      url_filiacao_associacao: "",
      chave_pix_manutencao: "",
      patrocinadores: [],
      setores_ou_grupos: [
        {
          grupo: {
            conteudo: {
              uid: "GRUPO_MAPAS_01",
              nome: "Grupo Principal",
              caminho_imagem_capa: "",
              descricao: "",
              mapas: [],
              setores: [
                {
                  conteudo: {
                    uid: "SETOR_MAPAS_01",
                    nome: "Setor A",
                    caminho_imagem_capa: "",
                    descricao: "",
                    sinal_de_celular: false,
                    amigavel_a_criancas: false,
                    amigavel_a_bebes: false,
                    mapas: [
                      {
                        caminho_imagem_mapa: "imagens/setor_a.webp",
                        largura_mapa: 1600,
                        altura_mapa: 1200,
                        pontos_de_interesse: [
                          {
                            uid: "POI_1",
                            id: "1",
                            label: "",
                            rotulo: "1",
                            texto_visivel: "",
                            tamanho_fonte: 0,
                            cor: "#FFD600",
                            preenchido: false,
                            circulo: { x: 400, y: 600, raio: 20 },
                          },
                        ],
                        referencias: [
                          {
                            alvo_uid: "ESC_MAPAS_0001",
                            pontos_uids: ["POI_1"],
                            ids: [],
                            grupo: "",
                            setor: "",
                            escalada: "",
                          },
                        ],
                      },
                    ],
                    escaladas: [
                      {
                        uid: "ESC_MAPAS_0001",
                        betas: [],
                        mapas: [],
                        via_esportiva: {
                          nome: "Via com Mapa",
                          destaque: false,
                          dificuldade: GrauVia_GrauVia.BR_6,
                          dificuldade_artificial: 0,
                          exposicao: 0,
                          tipo_parede: 0,
                          extensao: 20,
                          quantidade_protecoes_intermediarias: 8,
                          quantidade_protecoes_parada: 2,
                          tipo_ancoragem: "",
                          conquistadores: [],
                          data_abertura: "",
                          data_manutencao: "",
                          descricao: "",
                          url_video_beta: "",
                          chave_pix_manutencao: "",
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
        },
      ],
    },
  ];

  const detCroqui = extrairDetalhesEntidadeBinaryPb(croqui, "croqui", "CROQUI_MAPAS_1");
  assertEquals(
    detCroqui?.bannerMapaThumbnail?.textoBotao,
    "🗺 Abrir 1 mapa interativo deste pico no App"
  );

  const detGrupo = extrairDetalhesEntidadeBinaryPb(croqui, "grupo", "GRUPO_MAPAS_01");
  assertEquals(
    detGrupo?.bannerMapaThumbnail?.textoBotao,
    "🗺 Abrir 1 mapa interativo deste grupo no App"
  );

  const detSetor = extrairDetalhesEntidadeBinaryPb(croqui, "setor", "SETOR_MAPAS_01");
  assertEquals(
    detSetor?.bannerMapaThumbnail?.textoBotao,
    "🗺 Abrir 1 mapa interativo deste setor no App"
  );

  const detEscalada = extrairDetalhesEntidadeBinaryPb(croqui, "escalada", "ESC_MAPAS_0001");
  assert(detEscalada?.previaMapaEscalada !== undefined);
  assertEquals(
    detEscalada?.previaMapaEscalada?.urlImagem,
    "https://serving.arestaclimb.com/v4/serra-do-cipo/imagens/setor_a.webp?v=sha_setor_a"
  );
});

Deno.test("enriquecedor_entidade_binarypb: bloqueia links protocol-relative (// e /\\), localiza enums, suporta v4 raiz e aplica overlay PacoteTraducaoCroqui com transparencia editorial", () => {
  const htmlProtocolRel = renderizarMarkdownSeguroHtml(
    "Veja [Evil](//evil.test/phish) e [Win](/\\evil.test/x) e [Ok](/croquis)"
  );
  assertEquals(
    htmlProtocolRel,
    '<p>Veja Evil e Win e <a href="/croquis">Ok</a></p>'
  );

  assertEquals(obterEquivalenciaGrauVia(GrauVia_GrauVia.PROJETO, "en")?.br, "Project");

  const croquiV4 = criarCroquiBase();
  croquiV4.uid = "CROQUIV4_12345";
  croquiV4.id = "cipo_v4";
  croquiV4.nome = "Serra do Cipó";
  croquiV4.idioma_original = "pt-BR";
  croquiV4.resumo = "Calcário clássico.";
  croquiV4.nome_associacao = "ACECMG";
  croquiV4.url_filiacao_associacao = "https://acecmg.org";
  croquiV4.patrocinadores = [
    {
      uid: "PATROC_V4_0001",
      nome: "Apoio Local",
      mensagem: "Manutenção das vias",
      url_logo: "",
      url_link: "https://apoio.test",
    },
  ];
  croquiV4.paginas = {
    regras: {
      conteudo: { conteudo: "Use capacete." },
      subpaginas: [
        {
          uid: "SUBPAG_0000001",
          titulo: "Estacionamento",
          subtitulo: "Acesso pela portaria",
          conteudo: { conteudo: "Estacione na área demarcada." },
        },
      ],
    },
    explorar: {
      conteudo: { conteudo: "Melhor época: inverno." },
      subpaginas: [],
    },
    comunidade: {
      conteudo: { conteudo: "Associe-se à ACECMG." },
      subpaginas: [],
    },
  };
  croquiV4.precomputados = {
    total_escaladas: 3,
    total_setores: 1,
    total_grupos: 0,
    total_esportivas: 1,
    total_moveis: 1,
    total_boulders: 1,
    total_multiplas_enfiadas: 0,
    total_highlines: 0,
    idiomas_traducao_disponiveis: ["en", "fr"],
  };
  croquiV4.arquivos_externos = [
    { caminho: "traducoes/en.binarypb", checksum_sha256: "sha_en_123" },
    { caminho: "imagens/geral.webp", checksum_sha256: "sha_geral_123" },
  ];
  croquiV4.mapas_gerais = {
    conteudo: {
      mapas: [
        {
          caminho_imagem_mapa: "imagens/geral.webp",
          largura_mapa: 1200,
          altura_mapa: 800,
          pontos_de_interesse: [
            {
              uid: "POI_TEXTO_0001",
              id: "",
              label: "",
              rotulo: "",
              cor: "#FFD600",
              preenchido: false,
              texto_visivel: "Início da via",
              tamanho_fonte: 14,
              circulo: { x: 200, y: 200, raio: 20 },
            },
          ],
          referencias: [
            {
              alvo_uid: "VIA_V4_0000001",
              pontos_uids: ["POI_TEXTO_0001"],
              ids: [],
              grupo: "",
              setor: "",
              escalada: "",
            },
          ],
        },
      ],
    },
  };
  croquiV4.setores_ou_grupos = [
    {
      setor: {
        conteudo: {
          uid: "SETOR_V4_00001",
          nome: "Setor Raiz",
          caminho_imagem_capa: "",
          descricao: "Parede principal.",
          sinal_de_celular: true,
          amigavel_a_criancas: false,
          amigavel_a_bebes: false,
          mapas: [],
          escaladas: [
            {
              uid: "VIA_V4_0000001",
              mapas: [],
              betas: [],
              via_esportiva: {
                nome: "Rapa Nui",
                destaque: true,
                dificuldade: GrauVia_GrauVia.PROJETO,
                dificuldade_artificial: 0,
                exposicao: 0,
                tipo_parede: TipoParede_TipoParede.NEGATIVO,
                extensao: 25,
                quantidade_protecoes_intermediarias: 8,
                quantidade_protecoes_parada: 2,
                tipo_ancoragem: "Parada dupla",
                conquistadores: [],
                data_abertura: "",
                data_manutencao: "",
                descricao: "Crux no teto.",
                url_video_beta: "",
                chave_pix_manutencao: "",
              },
            },
            {
              uid: "VIA_SEM_TEXTO1",
              mapas: [],
              betas: [],
              boulder: {
                nome: "Bloco V4",
                destaque: false,
                dificuldade: GrauBoulder_GrauBoulder.PROJETO,
                tipo_parede: TipoParede_TipoParede.POSITIVO,
                conquistadores: [],
                data_abertura: "",
                descricao: "",
                url_video_beta: "",
                chave_pix_manutencao: "",
              },
            },
          ],
        },
      },
    },
  ];

  // Localização de tradução: mesmo idioma, disponível, inconsistente e ausente
  assertEquals(localizarPacoteTraducaoCroqui(croquiV4, "pt"), {
    status: "mesmo_idioma",
    idiomaOriginal: "pt-BR",
  });
  assertEquals(localizarPacoteTraducaoCroqui(croquiV4, "en"), {
    status: "disponivel",
    locale: "en",
    checksumSha256: "sha_en_123",
    idiomaOriginal: "pt-BR",
  });
  assertEquals(localizarPacoteTraducaoCroqui(croquiV4, "fr"), {
    status: "inconsistente",
    locale: "fr",
    idiomaOriginal: "pt-BR",
  });
  assertEquals(localizarPacoteTraducaoCroqui(croquiV4, "ja"), {
    status: "ausente",
    idiomaOriginal: "pt-BR",
  });

  // Pacote traduzido IA em inglês
  const pacoteEnIa: PacoteTraducaoCroqui = {
    croqui_uid: "CROQUIV4_12345",
    idioma: "en",
    idioma_original: "pt-BR",
    precomputados: {
      origem_geral: OrigemTraducaoPacote_Enum.TOTALMENTE_IA,
      contem_traducao_desatualizada: false,
      total_campos_traduzidos: 10,
      total_campos_desatualizados: 0,
    },
    entidades: {
      CROQUIV4_12345: {
        campos: {
          resumo: "Classic limestone.",
          "paginas.regras.conteudo": "Wear a helmet.",
          "paginas.explorar.conteudo": "Best season: winter.",
          "paginas.comunidade.conteudo": "Join ACECMG.",
        },
      },
      SUBPAG_0000001: {
        campos: {
          titulo: "Parking",
          subtitulo: "Gate access",
          conteudo: "Park in the marked area.",
        },
      },
      PATROC_V4_0001: { campos: { mensagem: "Bolt maintenance" } },
      VIA_V4_0000001: {
        campos: {
          descricao: "Roof crux.",
          tipo_ancoragem: "Double ring anchor",
        },
      },
      POI_TEXTO_0001: { campos: { texto_visivel: "Route start" } },
    },
  };

  const detCroquiEn = extrairDetalhesEntidadeBinaryPb(
    croquiV4,
    "croqui",
    "CROQUIV4_12345",
    { idioma: "en", pacoteTraducao: pacoteEnIa }
  );
  assert(detCroquiEn !== null);
  assert(detCroquiEn.descricoesHtml[0].includes("Classic limestone."));
  assertEquals(detCroquiEn.secoesExtras.map((s) => s.titulo), [
    "Rules",
    "Parking",
    "Explore",
    "Community",
  ]);
  assertEquals(detCroquiEn.secoesExtras[1].subtitulo, "Gate access");
  assertEquals(detCroquiEn.institucionalPico?.patrocinadores[0].mensagem, "Bolt maintenance");
  assertEquals(detCroquiEn.estatisticasModalidades[0].rotulo, "Sport");
  assertEquals(detCroquiEn.transparenciaTraducao?.status, "ia");
  assert(detCroquiEn.bannerMapaThumbnail?.textoBotao.includes("Open 1 interactive map"));

  const detViaEn = extrairDetalhesEntidadeBinaryPb(
    croquiV4,
    "escalada",
    "VIA_V4_0000001",
    { idioma: "en", pacoteTraducao: pacoteEnIa }
  );
  assert(detViaEn !== null);
  assertEquals(detViaEn.fichaTecnicaEscalada?.equivalenciaGrau?.br, "Project");
  assertEquals(detViaEn.fichaTecnicaEscalada?.tipoParede, "Overhanging");
  assertEquals(detViaEn.fichaTecnicaEscalada?.tipoAncoragem, "Double ring anchor");
  assert(detViaEn.descricoesHtml[0].includes("Roof crux."));
  assertEquals(
    detViaEn.previaMapaEscalada?.elementosDestaque[0].tipo === "circulo"
      ? detViaEn.previaMapaEscalada.elementosDestaque[0].textoVisivel
      : null,
    "Route start"
  );
  assertEquals(detViaEn.viasIrmasSetor[0].escalada_grau, "Project");
  assertEquals(detViaEn.transparenciaTraducao?.status, "ia");

  // Entidade sem nenhum campo autoral não-vazio -> transparencia "nenhum" mesmo sem tradução
  const detSemTexto = extrairDetalhesEntidadeBinaryPb(
    croquiV4,
    "escalada",
    "VIA_SEM_TEXTO1",
    { idioma: "ja", pacoteTraducao: null }
  );
  assertEquals(detSemTexto?.transparenciaTraducao?.status, "nenhum");
  assertEquals(detSemTexto?.fichaTecnicaEscalada?.grauBoulder, "プロジェクト");

  // Entidade com texto em idioma diferente sem pacote -> original_fallback
  const detFallback = extrairDetalhesEntidadeBinaryPb(
    croquiV4,
    "setor",
    "SETOR_V4_00001",
    { idioma: "ja", pacoteTraducao: null }
  );
  assertEquals(detFallback?.transparenciaTraducao, {
    status: "original_fallback",
    idiomaOriginal: "pt-BR",
    dirConteudoOriginal: "ltr",
  });

  // Pacote desatualizado e pacote totalmente humano
  const detDesatualizada = extrairDetalhesEntidadeBinaryPb(
    croquiV4,
    "croqui",
    "CROQUIV4_12345",
    {
      idioma: "en",
      pacoteTraducao: {
        ...pacoteEnIa,
        precomputados: {
          origem_geral: OrigemTraducaoPacote_Enum.TOTALMENTE_HUMANA,
          contem_traducao_desatualizada: true,
          total_campos_traduzidos: 1,
          total_campos_desatualizados: 1,
        },
      },
    }
  );
  assertEquals(detDesatualizada?.transparenciaTraducao?.status, "desatualizada");

  const detHumanaAtualizada = extrairDetalhesEntidadeBinaryPb(
    croquiV4,
    "escalada",
    "VIA_V4_0000001",
    {
      idioma: "en",
      pacoteTraducao: {
        ...pacoteEnIa,
        precomputados: {
          origem_geral: OrigemTraducaoPacote_Enum.TOTALMENTE_HUMANA,
          contem_traducao_desatualizada: false,
          total_campos_traduzidos: 2,
          total_campos_desatualizados: 0,
        },
      },
    }
  );
  assertEquals(detHumanaAtualizada?.transparenciaTraducao?.status, "nenhum");

  // Tradução parcial em árabe: resumo traduzido (emIdiomaOriginal=false), regras em fallback (emIdiomaOriginal=true)
  // e rejeição de esquemas não HTTP(S) em links institucionais
  croquiV4.url_filiacao_associacao = "javascript:alert(1)";
  croquiV4.patrocinadores = [
    {
      uid: "PATROC_V4_0001",
      nome: "Apoio Malicioso",
      mensagem: "Apoio",
      url_logo: "",
      url_link: "data:text/html,<script>alert(1)</script>",
    },
  ];
  const detParcialAr = extrairDetalhesEntidadeBinaryPb(
    croquiV4,
    "croqui",
    "CROQUIV4_12345",
    {
      idioma: "ar",
      pacoteTraducao: {
        croqui_uid: "CROQUIV4_12345",
        idioma: "ar",
        idioma_original: "pt-BR",
        precomputados: {
          origem_geral: OrigemTraducaoPacote_Enum.TOTALMENTE_IA,
          contem_traducao_desatualizada: false,
          total_campos_traduzidos: 1,
          total_campos_desatualizados: 0,
        },
        entidades: {
          CROQUIV4_12345: {
            campos: { resumo: "حجر جيري كلاسيكي." },
          },
        },
      },
    }
  );
  assertEquals(detParcialAr?.descricoesEmIdiomaOriginal, [false]);
  assertEquals(detParcialAr?.secoesExtras[0]?.emIdiomaOriginal, true);
  assertEquals(detParcialAr?.secoesExtras[1]?.tituloEmIdiomaOriginal, true);
  assertEquals(detParcialAr?.institucionalPico?.urlFiliacaoAssociacao, null);
  assertEquals(detParcialAr?.institucionalPico?.patrocinadores[0]?.urlLink, null);

  // Cobertura completa de estilos multiplas enfiadas (TODA_FIXA / TODA_MOVEL),
  // secao opcional ausente, subpagina vazia e descricaoPico distinta de resumo
  const croquiBordas = criarCroquiBase();
  croquiBordas.uid = "CROQUIBRD12345";
  croquiBordas.idioma_original = "pt-BR";
  croquiBordas.resumo = "Resumo raiz v4.";
  const picoLeg = decodificarPico(new Uint8Array(0));
  picoLeg.descricao = "Nota complementar do pico.";
  croquiBordas.picos = [picoLeg];
  croquiBordas.paginas = {
    regras: undefined,
    explorar: {
      conteudo: undefined,
      subpaginas: [
        { uid: "SUB_VAZIA_0001", titulo: "   ", subtitulo: "", conteudo: { conteudo: "x" } },
      ],
    },
    comunidade: undefined,
  };
  const setorMulti = decodificarSetor(new Uint8Array(0));
  setorMulti.uid = "SETOR_MULTI_01";
  const escFixa = decodificarEscalada(new Uint8Array(0));
  escFixa.uid = "ESC_FIXA_00001";
  const viaFixa = {
    nome: "Via Fixa",
    dificuldade_maxima: 0,
    dificuldade_media: 0,
    dificuldade_artificial: 0,
    dificuldade_artificial_em_livre: 0,
    exposicao: 0,
    duracao: 0,
    comprimento_total: 100,
    numero_enfiadas: 3,
    comprimento_maior_enfiada: 40,
    tipo_via_multiplas_enfiadas: ViaMultiplasEnfiadas_TipoViaMultiplasEnfiadas.TODA_FIXA,
    quantidade_costuras_intermediarias: 0,
    quantidade_equipamentos_parada: 0,
    equipamento_recomendado: "",
    conquistadores: [],
    data_abertura: "",
    data_manutencao: "",
    descricao: "",
    destaque: false,
    enfiadas: [],
    chave_pix_manutencao: "",
    url_video_beta: "",
  };
  escFixa.via_multiplas_enfiadas = viaFixa;
  const escMovel = decodificarEscalada(new Uint8Array(0));
  escMovel.uid = "ESC_MOVEL_0001";
  escMovel.via_multiplas_enfiadas = {
    ...viaFixa,
    nome: "Via Movel",
    tipo_via_multiplas_enfiadas: ViaMultiplasEnfiadas_TipoViaMultiplasEnfiadas.TODA_MOVEL,
  };
  setorMulti.escaladas = [escFixa, escMovel];
  croquiBordas.setores_ou_grupos = [{ setor: { conteudo: setorMulti } }];

  const detBordas = extrairDetalhesEntidadeBinaryPb(croquiBordas, "croqui", "CROQUIBRD12345", {
    idioma: "en",
  });
  assertEquals(detBordas?.descricoesEmIdiomaOriginal, [true, true]);
  assertEquals(detBordas?.secoesExtras.length, 0);
  assertEquals(
    extrairDetalhesEntidadeBinaryPb(croquiBordas, "escalada", "ESC_FIXA_00001", { idioma: "en" })
      ?.fichaTecnicaEscalada?.estiloProtecaoMultiplas,
    "All bolted"
  );
  assertEquals(
    extrairDetalhesEntidadeBinaryPb(croquiBordas, "escalada", "ESC_MOVEL_0001", { idioma: "en" })
      ?.fichaTecnicaEscalada?.estiloProtecaoMultiplas,
    "All trad gear"
  );
});
