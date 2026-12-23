-- SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
-- SPDX-License-Identifier: MPL-2.0
--
-- PEA-0035: Otimiza `acumular_buffer_historico_clima_diario` evitando detoast e
-- re-agregação de colunas JSONB quando o delta recebido no tick está vazio,
-- preservando ponteiros TOAST diretamente na tabela para eliminar churn no Postgres.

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

    -- Trava a linha sem detoast de %ROWTYPE; no primeiro tick do dia realiza INSERT direto.
    PERFORM 1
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

    -- Re-agrega cada coluna JSONB exclusivamente quando há novos itens no delta do tick.
    IF jsonb_array_length(p_rodadas) > 0 THEN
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
                FROM public.buffer_historico_clima_diario b,
                     LATERAL jsonb_array_elements(b.rodadas || p_rodadas) WITH ORDINALITY AS u(elem, idx)
                WHERE b.data_utc = p_data_utc
            ) base
            ORDER BY chave_dedup, ord DESC
        ) dedup;
    END IF;

    IF jsonb_array_length(p_ticks_tempo_real) > 0 THEN
        SELECT COALESCE(jsonb_agg(item ORDER BY ord), '[]'::jsonb) INTO v_ticks
        FROM (
            SELECT DISTINCT ON (COALESCE(elem->>'coletado_em', idx::text)) elem AS item, idx AS ord
            FROM public.buffer_historico_clima_diario b,
                 LATERAL jsonb_array_elements(b.ticks_tempo_real || p_ticks_tempo_real) WITH ORDINALITY AS u(elem, idx)
            WHERE b.data_utc = p_data_utc
            ORDER BY COALESCE(elem->>'coletado_em', idx::text), idx DESC
        ) dedup;
    END IF;

    IF jsonb_array_length(p_quadros_pardig) > 0 THEN
        SELECT COALESCE(jsonb_agg(item ORDER BY COALESCE(item->>'quadro_utc', '')), '[]'::jsonb) INTO v_pardig
        FROM (
            SELECT DISTINCT ON (COALESCE(elem->>'quadro_utc', idx::text)) elem AS item
            FROM public.buffer_historico_clima_diario b,
                 LATERAL jsonb_array_elements(b.quadros_pardig || p_quadros_pardig) WITH ORDINALITY AS u(elem, idx)
            WHERE b.data_utc = p_data_utc
            ORDER BY COALESCE(elem->>'quadro_utc', idx::text), idx DESC
        ) dedup;
    END IF;

    IF jsonb_array_length(p_alertas_inmet) > 0 THEN
        SELECT COALESCE(jsonb_agg(item ORDER BY COALESCE(item->>'id_aviso', '')), '[]'::jsonb) INTO v_alertas
        FROM (
            SELECT DISTINCT ON (COALESCE(elem->>'id_aviso', idx::text)) elem AS item
            FROM public.buffer_historico_clima_diario b,
                 LATERAL jsonb_array_elements(b.alertas_inmet || p_alertas_inmet) WITH ORDINALITY AS u(elem, idx)
            WHERE b.data_utc = p_data_utc
            ORDER BY COALESCE(elem->>'id_aviso', idx::text), idx DESC
        ) dedup;
    END IF;

    -- Referencia diretamente a coluna da tabela nos ramos vazios para reaproveitar o ponteiro TOAST.
    UPDATE public.buffer_historico_clima_diario
    SET
        picos_coordenadas = CASE
            WHEN jsonb_array_length(p_picos_coordenadas) > 0 THEN p_picos_coordenadas
            ELSE public.buffer_historico_clima_diario.picos_coordenadas
        END,
        rodadas = CASE
            WHEN jsonb_array_length(p_rodadas) > 0 THEN v_rodadas
            ELSE public.buffer_historico_clima_diario.rodadas
        END,
        ticks_tempo_real = CASE
            WHEN jsonb_array_length(p_ticks_tempo_real) > 0 THEN v_ticks
            ELSE public.buffer_historico_clima_diario.ticks_tempo_real
        END,
        quadros_pardig = CASE
            WHEN jsonb_array_length(p_quadros_pardig) > 0 THEN v_pardig
            ELSE public.buffer_historico_clima_diario.quadros_pardig
        END,
        alertas_inmet = CASE
            WHEN jsonb_array_length(p_alertas_inmet) > 0 THEN v_alertas
            ELSE public.buffer_historico_clima_diario.alertas_inmet
        END,
        atualizado_em = now()
    WHERE data_utc = p_data_utc;
END;
$$;
