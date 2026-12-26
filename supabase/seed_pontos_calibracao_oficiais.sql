-- SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
-- SPDX-License-Identifier: MPL-2.0
--
-- Script opcional e idempotente de carga inicial das 53 estações públicas oficiais
-- de referência (52 CEMADEN + 1 INMET A537) da PEA-0040 (Anexo Técnico §4).
-- Coordenadas extraídas diretamente de:
--   - https://resources.cemaden.gov.br/dados/311_24.json (52 estações CEMADEN, status=0)
--   - https://apitempo.inmet.gov.br/estacoes/T (estação INMET A537 — Diamantina/MG)
--
-- ATENÇÃO (Privacidade / PEA-0040 §3.2):
--   Este arquivo contém EXCLUSIVAMENTE estações públicas oficiais CEMADEN/INMET.
--   Endereços residenciais (`tipo = 'residencia_camera'`) JAMAIS devem ser versionados
--   em Git — insira-os manualmente direto no Supabase Dashboard em produção.

INSERT INTO public.pontos_calibracao_privados (
    ponto_id,
    rotulo,
    tipo,
    uf,
    latitude,
    longitude,
    altitude_m,
    estacao_cemaden_id,
    estacao_inmet_codigo,
    ativo,
    observacoes
)
VALUES
    -- MG Central (15 CEMADEN + 2 pares bônus INMET + 1 INMET Diamantina)
    ('cal_mg_santa_luzia_carreira', 'Santa Luzia — Carreira Comprida', 'estacao_cemaden', 'MG', -19.75276, -43.88199, NULL, 9410, 'A521', true, 'MG Central — par INMET A521 (17,2 km)'),
    ('cal_mg_sjdr_tijuco2', 'São João del-Rei — Tijuco2', 'estacao_cemaden', 'MG', -21.141, -44.275, NULL, 3790, 'A514', true, 'MG Central — par INMET A514 (4,6 km)'),
    ('cal_mg_caete_cidade_jardim', 'Caeté — Cidade Jardim', 'estacao_cemaden', 'MG', -19.878, -43.658, NULL, 6219, 'A572', true, 'MG Central — par INMET A572 (31,4 km)'),
    ('cal_mg_betim_chacara', 'Betim — Chácara', 'estacao_cemaden', 'MG', -19.96499, -44.20156, NULL, 4137, 'A535', true, 'MG Central — par INMET A535 (24,2 km)'),
    ('cal_mg_cmd_centro', 'Conceição do Mato Dentro — Centro', 'estacao_cemaden', 'MG', -19.034, -43.426, NULL, 7170, 'A533', true, 'MG Central — par INMET A533 (57,8 km)'),
    ('cal_mg_sete_lagoas_g2', 'Sete Lagoas — G2-316720202A', 'estacao_cemaden', 'MG', -19.46834, -44.24576, NULL, 19562, 'A569', true, 'MG Central — G2, par INMET A569 (7,7 km)'),
    ('cal_mg_mariana_rosario', 'Mariana — Rosário', 'estacao_cemaden', 'MG', -20.365, -43.43, NULL, 4148, 'A513', true, 'MG Central — par INMET A513 (40,1 km)'),
    ('cal_mg_ouro_preto_melo_franco', 'Ouro Preto — Rodovia Melo Franco', 'estacao_cemaden', 'MG', -20.407, -43.49, NULL, 4161, 'A513', true, 'MG Central — par INMET A513 (32,3 km)'),
    ('cal_mg_matozinhos_g2', 'Matozinhos — G2-314110803A', 'estacao_cemaden', 'MG', -19.54828, -44.03406, NULL, 19445, 'A569', true, 'MG Central — G2, par INMET A569 (17,9 km)'),
    ('cal_mg_sabara_ravena', 'Sabará — Ravena', 'estacao_cemaden', 'MG', -19.79, -43.755, NULL, 6211, 'A521', true, 'MG Central — par INMET A521 (24,7 km)'),
    ('cal_mg_barao_cocais_g2', 'Barão de Cocais — G2-310540003A', 'estacao_cemaden', 'MG', -19.94849, -43.4973, NULL, 19285, 'A572', true, 'MG Central — G2, par INMET A572 (47,6 km)'),
    ('cal_mg_igarape_g2', 'Igarapé — G2-313010103A', 'estacao_cemaden', 'MG', -20.06621, -44.31805, NULL, 19397, 'A535', true, 'MG Central — G2, par INMET A535 (22,6 km)'),
    ('cal_mg_ferros_g2', 'Ferros — G2-312590301A', 'estacao_cemaden', 'MG', -19.21944, -43.02528, NULL, 19377, 'A533', true, 'MG Central — G2, par INMET A533 (48,9 km)'),
    ('cal_mg_formiga_g2', 'Formiga — G2-312610903A (polo Arcos)', 'estacao_cemaden', 'MG', -20.4464, -45.4589, NULL, 17272, 'A524', true, 'MG Central — G2, par INMET A524 (1,1 km)'),
    ('cal_mg_jaboticatubas_centro', 'Jaboticatubas — Centro (polo Serra do Cipó)', 'estacao_cemaden', 'MG', -19.51701, -43.74518, NULL, 9353, 'A569', true, 'MG Central — par INMET A569 (45,4 km)'),
    ('cal_mg_florestal_g2_inmet', 'Florestal — G2-312600003A', 'estacao_cemaden', 'MG', -19.88806, -44.42833, NULL, 19381, 'A535', true, 'MG Central (bônus) — G2, par INMET A535 (1,2 km)'),
    ('cal_mg_bh_jaragua_inmet', 'Belo Horizonte — AC Jaraguá', 'estacao_cemaden', 'MG', -19.86609, -43.93811, NULL, 3168, 'A521', true, 'MG Central (bônus) — par INMET A521 (3,8 km)'),
    ('cal_mg_diamantina_inmet', 'Diamantina — Estação INMET A537 (polo Diamaboulder)', 'estacao_inmet', 'MG', -18.231052, -43.648269, 1359.25, NULL, 'A537', true, 'MG Central (bônus) — estação oficial INMET A537'),

    -- RJ (6)
    ('cal_rj_teresopolis_parnaso', 'Teresópolis — PARNASO', 'estacao_cemaden', 'RJ', -22.44888, -42.98723, NULL, 13822, NULL, true, 'Polo RJ — Serra dos Órgãos'),
    ('cal_rj_petropolis_bingen', 'Petrópolis — Bingen', 'estacao_cemaden', 'RJ', -22.51221, -43.20948, NULL, 13817, NULL, true, 'Polo RJ — Petrópolis'),
    ('cal_rj_tres_picos_vieira2', 'Teresópolis — Vieira2 (Três Picos)', 'estacao_cemaden', 'RJ', -22.282, -42.723, NULL, 3349, NULL, true, 'Polo RJ — Três Picos'),
    ('cal_rj_rio_ciep', 'Rio de Janeiro — CIEP Samuel Wainer', 'estacao_cemaden', 'RJ', -22.921, -43.227, NULL, 7597, NULL, true, 'Polo RJ — Capital'),
    ('cal_rj_itatiaia_centro', 'Itatiaia — Centro', 'estacao_cemaden', 'RJ', -22.4913, -44.5636, NULL, 7553, NULL, true, 'Polo RJ — Agulhas Negras / Itatiaia'),
    ('cal_rj_marica_itaipuacu', 'Maricá — Itaipuaçu2', 'estacao_cemaden', 'RJ', -22.966, -43.01, NULL, 3717, NULL, true, 'Polo RJ — Litoral / Maricá'),

    -- ES + Leste MG (7)
    ('cal_es_vitoria_romao', 'Vitória — Romão', 'estacao_cemaden', 'ES', -20.313, -40.322, NULL, 4299, NULL, true, 'Polo ES — Vitória'),
    ('cal_es_colatina_centro', 'Colatina — Centro', 'estacao_cemaden', 'ES', -19.535, -40.63, NULL, 3136, NULL, true, 'Polo ES — Pancas / Colatina'),
    ('cal_es_venda_nova_pedra_azul', 'Venda Nova do Imigrante — Esplanada (Pedra Azul)', 'estacao_cemaden', 'ES', -20.32979, -41.13193, NULL, 9796, NULL, true, 'Polo ES — Pedra Azul'),
    ('cal_es_castelo_pouso_alto', 'Castelo — Pouso Alto', 'estacao_cemaden', 'ES', -20.598, -41.202, NULL, 6181, NULL, true, 'Polo ES — Castelo'),
    ('cal_es_sao_gabriel_palha_g2', 'São Gabriel da Palha — G2-P. São José', 'estacao_cemaden', 'ES', -19.0391, -40.6155, NULL, 17338, NULL, true, 'Polo ES — Norte ES (G2)'),
    ('cal_mg_gov_valadares_querosene', 'Governador Valadares — Morro do Querosene', 'estacao_cemaden', 'MG', -18.842, -41.943, NULL, 7180, NULL, true, 'Polo Leste MG — Ibituruna'),
    ('cal_mg_frei_gaspar_centro', 'Frei Gaspar — Centro (Teófilo Otoni)', 'estacao_cemaden', 'MG', -18.06458, -41.42867, NULL, 9337, NULL, true, 'Polo Leste MG — Teófilo Otoni'),

    -- Sul MG / Mantiqueira (2)
    ('cal_sp_campos_jordao_bau', 'Campos do Jordão — Alto da Boa Vista (Baú)', 'estacao_cemaden', 'SP', -22.726, -45.616, NULL, 6692, NULL, true, 'Polo Sul MG / Mantiqueira — Pedra do Baú'),
    ('cal_sp_aguas_prata_g2', 'Águas da Prata — G2-350040201A (Poços)', 'estacao_cemaden', 'SP', -21.94175, -46.71975, NULL, 17408, NULL, true, 'Polo Sul MG — Poços de Caldas (G2)'),

    -- SP (5)
    ('cal_sp_pedra_bela_centro', 'Pedra Bela — Centro', 'estacao_cemaden', 'SP', -22.79133, -46.44074, NULL, 8154, NULL, true, 'Polo SP — Pedra Bela / Bragança'),
    ('cal_sp_botucatu_g2', 'Botucatu — G2-350750601A', 'estacao_cemaden', 'SP', -22.88886, -48.4531, NULL, 19784, NULL, true, 'Polo SP — Cuesta de Botucatu (G2)'),
    ('cal_sp_analandia_01', 'Analândia — Analandia01', 'estacao_cemaden', 'SP', -22.12454, -47.66357, NULL, 8121, NULL, true, 'Polo SP — Cuscuzeiro / Analândia'),
    ('cal_sp_ubatuba_pereque', 'Ubatuba — Perequê-Açu', 'estacao_cemaden', 'SP', -23.42604, -45.06628, NULL, 3512, NULL, true, 'Polo SP — Litoral Norte'),
    ('cal_sp_mairipora_cantareira', 'Mairiporã — Apolinário (Cantareira)', 'estacao_cemaden', 'SP', -23.37046, -46.61099, NULL, 7075, NULL, true, 'Polo SP — Cantareira / RMSP'),

    -- Sul PR/SC/RS (6)
    ('cal_sc_urubici_centro', 'Urubici — Centro', 'estacao_cemaden', 'SC', -28.014, -49.595, NULL, 6284, NULL, true, 'Polo Sul — Serra Catarinense'),
    ('cal_sc_florianopolis_campeche', 'Florianópolis — Areias Campeche', 'estacao_cemaden', 'SC', -27.706, -48.5, NULL, 6291, NULL, true, 'Polo Sul — Ilha de Santa Catarina'),
    ('cal_pr_morretes_marumbi', 'Morretes — Vila dos Ferroviários (Marumbi)', 'estacao_cemaden', 'PR', -25.478, -48.834, NULL, 6356, NULL, true, 'Polo Sul — Serra do Mar / Marumbi'),
    ('cal_pr_rio_branco_sul', 'Rio Branco do Sul — Centro II', 'estacao_cemaden', 'PR', -25.205, -49.324, NULL, 6377, NULL, true, 'Polo Sul — Região de Curitiba'),
    ('cal_rs_caxias_do_sul_g2', 'Caxias do Sul — G2-430510806A', 'estacao_cemaden', 'RS', -29.1807, -51.1475, NULL, 17784, NULL, true, 'Polo Sul — Serra Gaúcha (G2)'),
    ('cal_rs_sao_sepe_g2', 'São Sepé — G2-431960403A', 'estacao_cemaden', 'RS', -30.3731, -53.6651, NULL, 17062, NULL, true, 'Polo Sul — Caçapava do Sul / Campanha (G2)'),

    -- Nordeste (5)
    ('cal_pb_remigio_araruna', 'Remígio — REMIGIO (polo Araruna)', 'estacao_cemaden', 'PB', -6.93008, -35.79, NULL, 8379, NULL, true, 'Polo Nordeste — Pedra da Boca / PB'),
    ('cal_pe_gravata_g2', 'Gravatá — G2-Janelas para o Rio', 'estacao_cemaden', 'PE', -8.20339, -35.57738, NULL, 17208, NULL, true, 'Polo Nordeste — Agreste PE (G2)'),
    ('cal_se_itabaiana_g2', 'Itabaiana — G2-280290804A', 'estacao_cemaden', 'SE', -10.7008, -37.4332, NULL, 17234, NULL, true, 'Polo Nordeste — Serra de Itabaiana (G2)'),
    ('cal_ce_itatira_g2', 'Itatira — G2-230660303A', 'estacao_cemaden', 'CE', -4.69347, -39.44795, NULL, 18710, NULL, true, 'Polo Nordeste — Quixadá / CE (G2)'),
    ('cal_ba_barro_alto', 'Barro Alto — BARRO ALTO', 'estacao_cemaden', 'BA', -11.81173, -41.90116, NULL, 7947, NULL, true, 'Polo Nordeste — Chapada Diamantina / BA'),

    -- Centro-Oeste e Norte (4)
    ('cal_go_pirenopolis_bonfim', 'Pirenópolis — Bonfim', 'estacao_cemaden', 'GO', -15.857, -48.945, NULL, 6779, NULL, true, 'Polo Centro-Oeste — Pirenópolis'),
    ('cal_ms_bonito_g2', 'Bonito — G2-500220902A', 'estacao_cemaden', 'MS', -21.1302, -56.4776, NULL, 17400, NULL, true, 'Polo Centro-Oeste — Bonito (G2)'),
    ('cal_mt_chapada_guimaraes', 'Chapada dos Guimarães — Hospital Municipal', 'estacao_cemaden', 'MT', -15.46445, -55.73732, NULL, 7889, NULL, true, 'Polo Centro-Oeste — Chapada dos Guimarães'),
    ('cal_am_presidente_figueiredo', 'Presidente Figueiredo — Praça das Torres', 'estacao_cemaden', 'AM', -2.04803, -60.0181, NULL, 9726, NULL, true, 'Polo Norte — Presidente Figueiredo')
ON CONFLICT (ponto_id) DO UPDATE SET
    rotulo = EXCLUDED.rotulo,
    tipo = EXCLUDED.tipo,
    uf = EXCLUDED.uf,
    latitude = EXCLUDED.latitude,
    longitude = EXCLUDED.longitude,
    altitude_m = COALESCE(EXCLUDED.altitude_m, public.pontos_calibracao_privados.altitude_m),
    estacao_cemaden_id = EXCLUDED.estacao_cemaden_id,
    estacao_inmet_codigo = EXCLUDED.estacao_inmet_codigo,
    observacoes = EXCLUDED.observacoes,
    atualizado_em = now();
