-- SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
-- SPDX-License-Identifier: MPL-2.0
--
-- PEA-0017: Persistência privada do orquestrador climático multimodelo e buffer diário
-- em UTC para fechamento imutável no Data Lake Cloudflare R2 (`aresta-clima-historico`).
-- Acesso estritamente restrito a `service_role` (RLS habilitado sem política pública).


-- ============================================================================
-- 1. ESTADO PRIVADO DO ORQUESTRADOR CLIMÁTICO (LINHA ÚNICA 'principal')
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.estado_orquestrador_clima (
    chave TEXT PRIMARY KEY,
    ultima_atualizacao_por_fonte JSONB NOT NULL DEFAULT '{}'::jsonb,
    ultimo_quadro_pardig_utc TIMESTAMPTZ,
    ultima_data_arquivada_utc TEXT,
    backoff_por_fonte JSONB NOT NULL DEFAULT '{}'::jsonb,
    saude_fontes JSONB NOT NULL DEFAULT '{}'::jsonb,
    cache_met_norway_por_pico JSONB NOT NULL DEFAULT '{}'::jsonb,
    cache_estado_tempo_real JSONB NOT NULL DEFAULT '{}'::jsonb,
    estado_picos JSONB NOT NULL DEFAULT '{}'::jsonb,
    atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_estado_orquestrador_chave_unica
        CHECK (chave = 'principal'),
    CONSTRAINT chk_estado_orquestrador_ultima_data_formato
        CHECK (ultima_data_arquivada_utc IS NULL OR ultima_data_arquivada_utc ~ '^\d{4}-\d{2}-\d{2}$'),
    CONSTRAINT chk_estado_orquestrador_ultima_atualizacao_obj
        CHECK (jsonb_typeof(ultima_atualizacao_por_fonte) = 'object'),
    CONSTRAINT chk_estado_orquestrador_backoff_obj
        CHECK (jsonb_typeof(backoff_por_fonte) = 'object'),
    CONSTRAINT chk_estado_orquestrador_saude_obj
        CHECK (jsonb_typeof(saude_fontes) = 'object'),
    CONSTRAINT chk_estado_orquestrador_cache_met_obj
        CHECK (jsonb_typeof(cache_met_norway_por_pico) = 'object'),
    CONSTRAINT chk_estado_orquestrador_cache_tempo_real_obj
        CHECK (jsonb_typeof(cache_estado_tempo_real) = 'object'),
    CONSTRAINT chk_estado_orquestrador_picos_obj
        CHECK (jsonb_typeof(estado_picos) = 'object')
);

ALTER TABLE public.estado_orquestrador_clima ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.estado_orquestrador_clima FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.estado_orquestrador_clima TO service_role;


-- ============================================================================
-- 2. BUFFER DIÁRIO DE OBSERVAÇÕES E PREVISÕES EM UTC (PRÉ-FLUSH R2)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.buffer_historico_clima_diario (
    data_utc TEXT PRIMARY KEY,
    picos_coordenadas JSONB NOT NULL DEFAULT '[]'::jsonb,
    rodadas JSONB NOT NULL DEFAULT '[]'::jsonb,
    ticks_tempo_real JSONB NOT NULL DEFAULT '[]'::jsonb,
    quadros_pardig JSONB NOT NULL DEFAULT '[]'::jsonb,
    alertas_inmet JSONB NOT NULL DEFAULT '[]'::jsonb,
    atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_buffer_clima_data_utc_formato
        CHECK (data_utc ~ '^\d{4}-\d{2}-\d{2}$'),
    CONSTRAINT chk_buffer_clima_coordenadas_array
        CHECK (jsonb_typeof(picos_coordenadas) = 'array'),
    CONSTRAINT chk_buffer_clima_rodadas_array
        CHECK (jsonb_typeof(rodadas) = 'array'),
    CONSTRAINT chk_buffer_clima_ticks_array
        CHECK (jsonb_typeof(ticks_tempo_real) = 'array'),
    CONSTRAINT chk_buffer_clima_pardig_array
        CHECK (jsonb_typeof(quadros_pardig) = 'array'),
    CONSTRAINT chk_buffer_clima_alertas_array
        CHECK (jsonb_typeof(alertas_inmet) = 'array')
);

ALTER TABLE public.buffer_historico_clima_diario ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.buffer_historico_clima_diario FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.buffer_historico_clima_diario TO service_role;


-- ============================================================================
-- 3. RPCS TRANSACIONAIS RESTRITAS A `service_role`
-- ============================================================================

CREATE OR REPLACE FUNCTION public.salvar_estado_orquestrador_clima(
    p_ultima_atualizacao_por_fonte JSONB,
    p_ultimo_quadro_pardig_utc TIMESTAMPTZ,
    p_ultima_data_arquivada_utc TEXT,
    p_backoff_por_fonte JSONB,
    p_saude_fontes JSONB,
    p_cache_met_norway_por_pico JSONB,
    p_cache_estado_tempo_real JSONB,
    p_estado_picos JSONB
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF p_ultima_atualizacao_por_fonte IS NULL OR jsonb_typeof(p_ultima_atualizacao_por_fonte) <> 'object' THEN
        RAISE EXCEPTION 'p_ultima_atualizacao_por_fonte inválido: esperado objeto JSONB';
    END IF;
    IF p_backoff_por_fonte IS NULL OR jsonb_typeof(p_backoff_por_fonte) <> 'object' THEN
        RAISE EXCEPTION 'p_backoff_por_fonte inválido: esperado objeto JSONB';
    END IF;
    IF p_saude_fontes IS NULL OR jsonb_typeof(p_saude_fontes) <> 'object' THEN
        RAISE EXCEPTION 'p_saude_fontes inválido: esperado objeto JSONB';
    END IF;
    IF p_cache_met_norway_por_pico IS NULL OR jsonb_typeof(p_cache_met_norway_por_pico) <> 'object' THEN
        RAISE EXCEPTION 'p_cache_met_norway_por_pico inválido: esperado objeto JSONB';
    END IF;
    IF p_cache_estado_tempo_real IS NULL OR jsonb_typeof(p_cache_estado_tempo_real) <> 'object' THEN
        RAISE EXCEPTION 'p_cache_estado_tempo_real inválido: esperado objeto JSONB';
    END IF;
    IF p_estado_picos IS NULL OR jsonb_typeof(p_estado_picos) <> 'object' THEN
        RAISE EXCEPTION 'p_estado_picos inválido: esperado objeto JSONB';
    END IF;

    INSERT INTO public.estado_orquestrador_clima (
        chave,
        ultima_atualizacao_por_fonte,
        ultimo_quadro_pardig_utc,
        ultima_data_arquivada_utc,
        backoff_por_fonte,
        saude_fontes,
        cache_met_norway_por_pico,
        cache_estado_tempo_real,
        estado_picos,
        atualizado_em
    )
    VALUES (
        'principal',
        p_ultima_atualizacao_por_fonte,
        p_ultimo_quadro_pardig_utc,
        p_ultima_data_arquivada_utc,
        p_backoff_por_fonte,
        p_saude_fontes,
        p_cache_met_norway_por_pico,
        p_cache_estado_tempo_real,
        p_estado_picos,
        now()
    )
    ON CONFLICT (chave) DO UPDATE SET
        ultima_atualizacao_por_fonte = EXCLUDED.ultima_atualizacao_por_fonte,
        ultimo_quadro_pardig_utc = EXCLUDED.ultimo_quadro_pardig_utc,
        ultima_data_arquivada_utc = CASE
            WHEN public.estado_orquestrador_clima.ultima_data_arquivada_utc IS NULL THEN EXCLUDED.ultima_data_arquivada_utc
            WHEN EXCLUDED.ultima_data_arquivada_utc IS NULL THEN public.estado_orquestrador_clima.ultima_data_arquivada_utc
            ELSE GREATEST(public.estado_orquestrador_clima.ultima_data_arquivada_utc, EXCLUDED.ultima_data_arquivada_utc)
        END,
        backoff_por_fonte = EXCLUDED.backoff_por_fonte,
        saude_fontes = EXCLUDED.saude_fontes,
        cache_met_norway_por_pico = EXCLUDED.cache_met_norway_por_pico,
        cache_estado_tempo_real = EXCLUDED.cache_estado_tempo_real,
        estado_picos = EXCLUDED.estado_picos,
        atualizado_em = now();
END;
$$;

CREATE OR REPLACE FUNCTION public.acumular_buffer_historico_clima_diario(
    p_data_utc TEXT,
    p_picos_coordenadas JSONB DEFAULT '[]'::jsonb,
    p_rodadas JSONB DEFAULT '[]'::jsonb,
    p_ticks_tempo_real JSONB DEFAULT '[]'::jsonb,
    p_quadros_pardig JSONB DEFAULT '[]'::jsonb,
    p_alertas_inmet JSONB DEFAULT '[]'::jsonb
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_ultima_arquivada TEXT;
    v_existente public.buffer_historico_clima_diario%ROWTYPE;
    v_coordenadas JSONB;
    v_rodadas JSONB;
    v_ticks JSONB;
    v_pardig JSONB;
    v_alertas JSONB;
BEGIN
    IF p_data_utc IS NULL OR p_data_utc !~ '^\d{4}-\d{2}-\d{2}$' THEN
        RAISE EXCEPTION 'p_data_utc inválido: esperado YYYY-MM-DD';
    END IF;
    IF jsonb_typeof(p_picos_coordenadas) <> 'array'
       OR jsonb_typeof(p_rodadas) <> 'array'
       OR jsonb_typeof(p_ticks_tempo_real) <> 'array'
       OR jsonb_typeof(p_quadros_pardig) <> 'array'
       OR jsonb_typeof(p_alertas_inmet) <> 'array' THEN
        RAISE EXCEPTION 'Parâmetros de buffer inválidos: todos devem ser arrays JSONB';
    END IF;

    -- Imutabilidade: nunca recria nem altera uma data UTC já arquivada no R2 privado.
    SELECT ultima_data_arquivada_utc INTO v_ultima_arquivada
    FROM public.estado_orquestrador_clima
    WHERE chave = 'principal';

    IF v_ultima_arquivada IS NOT NULL AND p_data_utc <= v_ultima_arquivada THEN
        RETURN;
    END IF;

    SELECT * INTO v_existente
    FROM public.buffer_historico_clima_diario
    WHERE data_utc = p_data_utc
    FOR UPDATE;

    IF NOT FOUND THEN
        INSERT INTO public.buffer_historico_clima_diario (
            data_utc,
            picos_coordenadas,
            rodadas,
            ticks_tempo_real,
            quadros_pardig,
            alertas_inmet,
            atualizado_em
        )
        VALUES (
            p_data_utc,
            p_picos_coordenadas,
            p_rodadas,
            p_ticks_tempo_real,
            p_quadros_pardig,
            p_alertas_inmet,
            now()
        );
        RETURN;
    END IF;

    v_coordenadas := CASE
        WHEN jsonb_array_length(p_picos_coordenadas) > 0 THEN p_picos_coordenadas
        ELSE v_existente.picos_coordenadas
    END;

    -- Deduplica rodadas por (fonte_id, rodada_modelo_utc) quando presente, ou (fonte_id, coletado_em).
    SELECT COALESCE(jsonb_agg(item ORDER BY ord), '[]'::jsonb) INTO v_rodadas
    FROM (
        SELECT DISTINCT ON (chave_dedup) item, ord
        FROM (
            SELECT
                elem AS item,
                COALESCE(elem->>'fonte_id', '') || '|' || COALESCE(
                    NULLIF(
                        (SELECT MAX(valor->>'rodada_modelo_utc')
                         FROM jsonb_each(COALESCE(elem->'previsoes_por_pico', '{}'::jsonb)) AS t(k, valor)
                         WHERE COALESCE(valor->>'rodada_modelo_utc', '') <> ''),
                        ''
                    ),
                    COALESCE(elem->>'coletado_em', '')
                ) AS chave_dedup,
                idx AS ord
            FROM jsonb_array_elements(v_existente.rodadas || p_rodadas) WITH ORDINALITY AS u(elem, idx)
        ) base
        ORDER BY chave_dedup, ord DESC
    ) dedup;

    -- Deduplica ticks de tempo real por coletado_em.
    SELECT COALESCE(jsonb_agg(item ORDER BY ord), '[]'::jsonb) INTO v_ticks
    FROM (
        SELECT DISTINCT ON (COALESCE(elem->>'coletado_em', idx::text)) elem AS item, idx AS ord
        FROM jsonb_array_elements(v_existente.ticks_tempo_real || p_ticks_tempo_real) WITH ORDINALITY AS u(elem, idx)
        ORDER BY COALESCE(elem->>'coletado_em', idx::text), idx DESC
    ) dedup;

    -- Deduplica quadros PARDIG por quadro_utc.
    SELECT COALESCE(jsonb_agg(item ORDER BY COALESCE(item->>'quadro_utc', '')), '[]'::jsonb) INTO v_pardig
    FROM (
        SELECT DISTINCT ON (COALESCE(elem->>'quadro_utc', idx::text)) elem AS item
        FROM jsonb_array_elements(v_existente.quadros_pardig || p_quadros_pardig) WITH ORDINALITY AS u(elem, idx)
        ORDER BY COALESCE(elem->>'quadro_utc', idx::text), idx DESC
    ) dedup;

    -- Deduplica alertas INMET por id_aviso (mantendo a entrada mais recente em caso de retificação).
    SELECT COALESCE(jsonb_agg(item ORDER BY COALESCE(item->>'id_aviso', '')), '[]'::jsonb) INTO v_alertas
    FROM (
        SELECT DISTINCT ON (COALESCE(elem->>'id_aviso', idx::text)) elem AS item
        FROM jsonb_array_elements(v_existente.alertas_inmet || p_alertas_inmet) WITH ORDINALITY AS u(elem, idx)
        ORDER BY COALESCE(elem->>'id_aviso', idx::text), idx DESC
    ) dedup;

    UPDATE public.buffer_historico_clima_diario
    SET
        picos_coordenadas = v_coordenadas,
        rodadas = v_rodadas,
        ticks_tempo_real = v_ticks,
        quadros_pardig = v_pardig,
        alertas_inmet = v_alertas,
        atualizado_em = now()
    WHERE data_utc = p_data_utc;
END;
$$;

CREATE OR REPLACE FUNCTION public.remover_buffer_historico_clima_diario(
    p_datas_utc TEXT[]
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF p_datas_utc IS NULL OR array_length(p_datas_utc, 1) IS NULL THEN
        RETURN;
    END IF;

    DELETE FROM public.buffer_historico_clima_diario
    WHERE data_utc = ANY(p_datas_utc);
END;
$$;

REVOKE ALL ON FUNCTION public.salvar_estado_orquestrador_clima(JSONB, TIMESTAMPTZ, TEXT, JSONB, JSONB, JSONB, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.acumular_buffer_historico_clima_diario(TEXT, JSONB, JSONB, JSONB, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.remover_buffer_historico_clima_diario(TEXT[]) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.salvar_estado_orquestrador_clima(JSONB, TIMESTAMPTZ, TEXT, JSONB, JSONB, JSONB, JSONB, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.acumular_buffer_historico_clima_diario(TEXT, JSONB, JSONB, JSONB, JSONB, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.remover_buffer_historico_clima_diario(TEXT[]) TO service_role;
