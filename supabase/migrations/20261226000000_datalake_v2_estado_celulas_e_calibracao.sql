-- SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
-- SPDX-License-Identifier: MPL-2.0
--
-- PEA-0040 (Fatia 1): Estado quente granular por célula (`public.estado_celulas_clima`),
-- cadastro privado de pontos de calibração (`public.pontos_calibracao_privados`),
-- RPCs transacionais restritas a `service_role` e backfill atômico `v1 -> v2` sem
-- downtime nas previsões públicas. A tabela legada `buffer_historico_clima_diario`
-- permanece preservada temporariamente até a migração one-off `v1 -> v2` e 48h em `v2`.


-- ============================================================================
-- 1. ESTADO QUENTE GRANULAR POR CÉLULA (7 MODELOS PÚBLICOS, 120 H)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.estado_celulas_clima (
    fonte_id TEXT NOT NULL,
    celula_id TEXT NOT NULL,
    grade_graus DOUBLE PRECISION NOT NULL,
    latitude_celula DOUBLE PRECISION NOT NULL,
    longitude_celula DOUBLE PRECISION NOT NULL,
    altitude_modelo_m DOUBLE PRECISION,
    rodada_modelo_utc TEXT,
    atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
    serie_120h JSONB NOT NULL,
    PRIMARY KEY (fonte_id, celula_id),
    CONSTRAINT chk_estado_celulas_fonte_publica
        CHECK (fonte_id IN (
            'open_meteo_ecmwf_ifs',
            'open_meteo_ecmwf_aifs',
            'open_meteo_gfs',
            'open_meteo_icon',
            'open_meteo_ukmo',
            'open_meteo_gem',
            'met_norway'
        )),
    CONSTRAINT chk_estado_celulas_celula_nao_vazia
        CHECK (length(trim(celula_id)) > 0),
    CONSTRAINT chk_estado_celulas_grade_positiva
        CHECK (grade_graus > 0),
    CONSTRAINT chk_estado_celulas_latitude_valida
        CHECK (latitude_celula BETWEEN -90 AND 90),
    CONSTRAINT chk_estado_celulas_longitude_valida
        CHECK (longitude_celula BETWEEN -180 AND 180),
    CONSTRAINT chk_estado_celulas_serie_obj
        CHECK (jsonb_typeof(serie_120h) = 'object')
);

COMMENT ON TABLE public.estado_celulas_clima IS
    'Estado quente granular (120 h, 1 linha por par fonte_id/celula_id) dos 7 modelos públicos para montagem de dinamico.arestaclimb.com (PEA-0040). Nunca armazena weathernext_3 nem células exclusivas de calibração.';

ALTER TABLE public.estado_celulas_clima ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.estado_celulas_clima FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.estado_celulas_clima TO service_role;


-- ============================================================================
-- 2. CADASTRO PRIVADO DE PONTOS DE CALIBRAÇÃO (RLS ESTRITO service_role)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.pontos_calibracao_privados (
    ponto_id TEXT PRIMARY KEY,
    rotulo TEXT NOT NULL,
    tipo TEXT NOT NULL,
    uf TEXT NOT NULL,
    latitude DOUBLE PRECISION NOT NULL,
    longitude DOUBLE PRECISION NOT NULL,
    altitude_m DOUBLE PRECISION,
    estacao_cemaden_id INTEGER,
    estacao_inmet_codigo TEXT,
    ativo BOOLEAN NOT NULL DEFAULT true,
    observacoes TEXT,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
    atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_pontos_calibracao_id_valido
        CHECK (ponto_id ~ '^[A-Za-z0-9_-]{1,128}$'),
    CONSTRAINT chk_pontos_calibracao_rotulo_nao_vazio
        CHECK (length(trim(rotulo)) > 0),
    CONSTRAINT chk_pontos_calibracao_tipo_valido
        CHECK (tipo IN ('estacao_cemaden', 'estacao_inmet', 'residencia_camera')),
    CONSTRAINT chk_pontos_calibracao_uf_valida
        CHECK (uf ~ '^[A-Z]{2}$'),
    CONSTRAINT chk_pontos_calibracao_latitude_valida
        CHECK (latitude BETWEEN -90 AND 90),
    CONSTRAINT chk_pontos_calibracao_longitude_valida
        CHECK (longitude BETWEEN -180 AND 180)
);

COMMENT ON TABLE public.pontos_calibracao_privados IS
    'Cadastro privado de estações oficiais de referência (CEMADEN/INMET) e endereços residenciais para futuras câmeras (PEA-0040). Acesso exclusivo de service_role; jamais exposto em rotas públicas.';

CREATE INDEX IF NOT EXISTS idx_pontos_calibracao_privados_ativos
    ON public.pontos_calibracao_privados (ponto_id)
    WHERE ativo = true;

ALTER TABLE public.pontos_calibracao_privados ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pontos_calibracao_privados FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.pontos_calibracao_privados TO service_role;


-- ============================================================================
-- 3. RPCS GRANULARES RESTRITAS A `service_role`
-- ============================================================================

CREATE OR REPLACE FUNCTION public.upsert_estado_celulas_clima(
    p_linhas JSONB
) RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_total INTEGER := 0;
BEGIN
    IF p_linhas IS NULL OR jsonb_typeof(p_linhas) <> 'array' THEN
        RAISE EXCEPTION 'p_linhas inválido: esperado array JSONB';
    END IF;

    IF jsonb_array_length(p_linhas) = 0 THEN
        RETURN 0;
    END IF;

    IF EXISTS (
        SELECT 1
        FROM jsonb_array_elements(p_linhas) AS elem
        WHERE jsonb_typeof(elem) <> 'object'
           OR COALESCE(elem->>'fonte_id', '') NOT IN (
               'open_meteo_ecmwf_ifs',
               'open_meteo_ecmwf_aifs',
               'open_meteo_gfs',
               'open_meteo_icon',
               'open_meteo_ukmo',
               'open_meteo_gem',
               'met_norway'
           )
           OR length(trim(COALESCE(elem->>'celula_id', ''))) = 0
           OR jsonb_typeof(elem->'serie_120h') <> 'object'
    ) THEN
        RAISE EXCEPTION 'p_linhas contém item inválido ou fonte_id não autorizada para estado_celulas_clima';
    END IF;

    WITH dedup AS (
        SELECT DISTINCT ON (elem->>'fonte_id', elem->>'celula_id')
            elem->>'fonte_id' AS fonte_id,
            elem->>'celula_id' AS celula_id,
            (elem->>'grade_graus')::DOUBLE PRECISION AS grade_graus,
            (elem->>'latitude_celula')::DOUBLE PRECISION AS latitude_celula,
            (elem->>'longitude_celula')::DOUBLE PRECISION AS longitude_celula,
            CASE
                WHEN elem->'altitude_modelo_m' IS NULL OR elem->'altitude_modelo_m' = 'null'::jsonb
                THEN NULL
                ELSE (elem->>'altitude_modelo_m')::DOUBLE PRECISION
            END AS altitude_modelo_m,
            NULLIF(elem->>'rodada_modelo_utc', '') AS rodada_modelo_utc,
            elem->'serie_120h' AS serie_120h
        FROM jsonb_array_elements(p_linhas) WITH ORDINALITY AS t(elem, ord)
        ORDER BY elem->>'fonte_id', elem->>'celula_id', ord DESC
    )
    INSERT INTO public.estado_celulas_clima (
        fonte_id,
        celula_id,
        grade_graus,
        latitude_celula,
        longitude_celula,
        altitude_modelo_m,
        rodada_modelo_utc,
        atualizado_em,
        serie_120h
    )
    SELECT
        fonte_id,
        celula_id,
        grade_graus,
        latitude_celula,
        longitude_celula,
        altitude_modelo_m,
        rodada_modelo_utc,
        now(),
        serie_120h
    FROM dedup
    ON CONFLICT (fonte_id, celula_id) DO UPDATE SET
        grade_graus = EXCLUDED.grade_graus,
        latitude_celula = EXCLUDED.latitude_celula,
        longitude_celula = EXCLUDED.longitude_celula,
        altitude_modelo_m = EXCLUDED.altitude_modelo_m,
        rodada_modelo_utc = EXCLUDED.rodada_modelo_utc,
        atualizado_em = now(),
        serie_120h = EXCLUDED.serie_120h;

    GET DIAGNOSTICS v_total = ROW_COUNT;
    RETURN v_total;
END;
$$;

CREATE OR REPLACE FUNCTION public.limpar_celulas_orfas_clima(
    p_fonte_id TEXT,
    p_celulas_validas TEXT[]
) RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_removidas INTEGER := 0;
BEGIN
    IF p_fonte_id IS NULL OR p_fonte_id NOT IN (
        'open_meteo_ecmwf_ifs',
        'open_meteo_ecmwf_aifs',
        'open_meteo_gfs',
        'open_meteo_icon',
        'open_meteo_ukmo',
        'open_meteo_gem',
        'met_norway'
    ) THEN
        RAISE EXCEPTION 'p_fonte_id inválido para limpar_celulas_orfas_clima: %', COALESCE(p_fonte_id, 'NULL');
    END IF;

    IF p_celulas_validas IS NULL OR COALESCE(array_length(p_celulas_validas, 1), 0) = 0 THEN
        RAISE EXCEPTION 'p_celulas_validas não pode ser nulo ou vazio em limpar_celulas_orfas_clima';
    END IF;

    DELETE FROM public.estado_celulas_clima
    WHERE fonte_id = p_fonte_id
      AND NOT (celula_id = ANY(p_celulas_validas));

    GET DIAGNOSTICS v_removidas = ROW_COUNT;
    RETURN v_removidas;
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_estado_celulas_clima(JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.limpar_celulas_orfas_clima(TEXT, TEXT[]) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.upsert_estado_celulas_clima(JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.limpar_celulas_orfas_clima(TEXT, TEXT[]) TO service_role;


-- ============================================================================
-- 4. BACKFILL ATÔMICO `v1 -> v2` SEM DOWNTIME (ESTADO_PICOS -> ESTADO_CELULAS)
-- ============================================================================

DO $$
DECLARE
    v_estado_picos JSONB;
    v_picos_coords JSONB;
BEGIN
    SELECT estado_picos
    INTO v_estado_picos
    FROM public.estado_orquestrador_clima
    WHERE chave = 'principal'
    FOR UPDATE;

    IF v_estado_picos IS NULL OR jsonb_typeof(v_estado_picos) <> 'object' THEN
        RETURN;
    END IF;

    -- Localiza o snapshot mais recente de coordenadas no buffer legado (quando existir)
    IF to_regclass('public.buffer_historico_clima_diario') IS NOT NULL THEN
        SELECT picos_coordenadas
        INTO v_picos_coords
        FROM public.buffer_historico_clima_diario
        WHERE jsonb_typeof(picos_coordenadas) = 'array'
          AND jsonb_array_length(picos_coordenadas) > 0
        ORDER BY data_utc DESC
        LIMIT 1;
    END IF;

    IF v_picos_coords IS NOT NULL THEN
        WITH grades(fonte_id, grade_str, grade_num) AS (
            VALUES
                ('open_meteo_ecmwf_ifs', '0.09', 0.09::DOUBLE PRECISION),
                ('open_meteo_ukmo', '0.09', 0.09::DOUBLE PRECISION),
                ('met_norway', '0.09', 0.09::DOUBLE PRECISION),
                ('open_meteo_icon', '0.125', 0.125::DOUBLE PRECISION),
                ('open_meteo_gfs', '0.125', 0.125::DOUBLE PRECISION),
                ('open_meteo_gem', '0.15', 0.15::DOUBLE PRECISION),
                ('open_meteo_ecmwf_aifs', '0.25', 0.25::DOUBLE PRECISION)
        ),
        coords AS (
            SELECT
                c->>'pico_id' AS pico_id,
                (c->>'latitude')::DOUBLE PRECISION AS lat,
                (c->>'longitude')::DOUBLE PRECISION AS lon
            FROM jsonb_array_elements(v_picos_coords) AS c
            WHERE c->>'pico_id' IS NOT NULL
              AND c->>'latitude' IS NOT NULL
              AND c->>'longitude' IS NOT NULL
        ),
        series_planas AS (
            SELECT
                g.fonte_id,
                g.grade_str,
                g.grade_num,
                CASE
                    WHEN (floor(co.lat / g.grade_num + 0.5) * g.grade_num) = 0 THEN 0::DOUBLE PRECISION
                    ELSE (floor(co.lat / g.grade_num + 0.5) * g.grade_num)
                END AS lat_cel,
                CASE
                    WHEN (floor(co.lon / g.grade_num + 0.5) * g.grade_num) = 0 THEN 0::DOUBLE PRECISION
                    ELSE (floor(co.lon / g.grade_num + 0.5) * g.grade_num)
                END AS lon_cel,
                s.value AS serie
            FROM jsonb_each(v_estado_picos) AS ep(pico_id, dados_pico)
            JOIN coords co ON co.pico_id = ep.pico_id
            JOIN LATERAL jsonb_each(COALESCE(ep.dados_pico->'series_por_fonte', '{}'::jsonb)) AS s(fonte_id, value) ON true
            JOIN grades g ON g.fonte_id = s.fonte_id
            WHERE jsonb_typeof(s.value) = 'object'
        ),
        dedup_backfill AS (
            SELECT DISTINCT ON (
                fonte_id,
                'g' || grade_str || ':' || to_char(lat_cel, 'FM990.000') || ',' || to_char(lon_cel, 'FM990.000')
            )
                fonte_id,
                'g' || grade_str || ':' || to_char(lat_cel, 'FM990.000') || ',' || to_char(lon_cel, 'FM990.000') AS celula_id,
                grade_num AS grade_graus,
                lat_cel AS latitude_celula,
                lon_cel AS longitude_celula,
                NULLIF(serie->>'rodada_modelo_utc', '') AS rodada_modelo_utc,
                serie AS serie_120h
            FROM series_planas
            ORDER BY
                fonte_id,
                'g' || grade_str || ':' || to_char(lat_cel, 'FM990.000') || ',' || to_char(lon_cel, 'FM990.000'),
                COALESCE(serie->>'coletado_em', '') DESC
        )
        INSERT INTO public.estado_celulas_clima (
            fonte_id,
            celula_id,
            grade_graus,
            latitude_celula,
            longitude_celula,
            altitude_modelo_m,
            rodada_modelo_utc,
            atualizado_em,
            serie_120h
        )
        SELECT
            fonte_id,
            celula_id,
            grade_graus,
            latitude_celula,
            longitude_celula,
            NULL,
            rodada_modelo_utc,
            now(),
            serie_120h
        FROM dedup_backfill
        ON CONFLICT (fonte_id, celula_id) DO NOTHING;
    END IF;

    -- Remove `series_por_fonte` de estado_picos e zera cache_met_norway_por_pico na mesma transação
    UPDATE public.estado_orquestrador_clima
    SET
        estado_picos = COALESCE(
            (
                SELECT jsonb_object_agg(
                    ep.key,
                    CASE
                        WHEN jsonb_typeof(ep.value) = 'object' THEN ep.value - 'series_por_fonte'
                        ELSE ep.value
                    END
                )
                FROM jsonb_each(v_estado_picos) AS ep(key, value)
            ),
            '{}'::jsonb
        ),
        cache_met_norway_por_pico = '{}'::jsonb,
        atualizado_em = now()
    WHERE chave = 'principal';
END
$$;
