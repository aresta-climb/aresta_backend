-- SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
-- SPDX-License-Identifier: MPL-2.0
--
-- Hotfix ARESTA-BACKEND-J: evita SQLSTATE 57014 (`statement timeout`) ao acumular
-- rodadas de horizonte máximo (PEA-0035) no `buffer_historico_clima_diario`:
-- 1. Amplia `statement_timeout` da RPC para `28s` (alinhado aos `30s` do cliente HTTP).
-- 2. Mantém coluna leve `chaves_rodadas TEXT[]` para caminho rápido de concatenação direta
--    (`rodadas || p_rodadas`) quando a rodada recebida ainda não existe, evitando descompactar
--    e re-varrer `jsonb_each(previsoes_por_pico)` de todas as rodadas anteriores do dia.
-- 3. No caminho de deduplicação (1ª execução após migração ou retentativa), extrai apenas a
--    primeira `rodada_modelo_utc` não vazia (`LIMIT 1`) em vez de varrer todos os picos via `MAX`.

ALTER TABLE public.buffer_historico_clima_diario
    ADD COLUMN IF NOT EXISTS chaves_rodadas TEXT[];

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
SET statement_timeout = '28s'
AS $$
DECLARE
    v_ultima_arquivada TEXT;
    v_chaves_existentes TEXT[];
    v_novas_chaves TEXT[];
    v_chaves_finais TEXT[];
    v_novas_sem_duplicata_interna BOOLEAN := false;
    v_append_direto_rodadas BOOLEAN := false;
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

    -- Extrai chaves apenas do delta `p_rodadas` recebido no tick (payload pequeno).
    IF jsonb_array_length(p_rodadas) > 0 THEN
        SELECT array_agg(chave ORDER BY idx) INTO v_novas_chaves
        FROM (
            SELECT
                COALESCE(elem->>'fonte_id', '') || '|' || COALESCE(
                    NULLIF(
                        (SELECT valor->>'rodada_modelo_utc'
                         FROM jsonb_each(COALESCE(elem->'previsoes_por_pico', '{}'::jsonb)) AS t(k, valor)
                         WHERE COALESCE(valor->>'rodada_modelo_utc', '') <> ''
                         LIMIT 1),
                        ''
                    ),
                    COALESCE(elem->>'coletado_em', '')
                ) AS chave,
                idx
            FROM jsonb_array_elements(p_rodadas) WITH ORDINALITY AS u(elem, idx)
        ) novas;

        SELECT count(DISTINCT c) = COALESCE(cardinality(v_novas_chaves), 0)
        INTO v_novas_sem_duplicata_interna
        FROM unnest(v_novas_chaves) AS c;
    END IF;

    -- Trava a linha lendo apenas o índice leve `chaves_rodadas` (sem detoast de `rodadas`).
    SELECT chaves_rodadas INTO v_chaves_existentes
    FROM public.buffer_historico_clima_diario
    WHERE data_utc = p_data_utc
    FOR UPDATE;

    IF NOT FOUND THEN
        IF jsonb_array_length(p_rodadas) > 0 AND NOT v_novas_sem_duplicata_interna THEN
            SELECT
                COALESCE(jsonb_agg(item ORDER BY ord), '[]'::jsonb),
                COALESCE(array_agg(chave_dedup ORDER BY ord), ARRAY[]::TEXT[])
            INTO v_rodadas, v_chaves_finais
            FROM (
                SELECT DISTINCT ON (chave_dedup) item, chave_dedup, ord
                FROM (
                    SELECT
                        elem AS item,
                        COALESCE(elem->>'fonte_id', '') || '|' || COALESCE(
                            NULLIF(
                                (SELECT valor->>'rodada_modelo_utc'
                                 FROM jsonb_each(COALESCE(elem->'previsoes_por_pico', '{}'::jsonb)) AS t(k, valor)
                                 WHERE COALESCE(valor->>'rodada_modelo_utc', '') <> ''
                                 LIMIT 1),
                                ''
                            ),
                            COALESCE(elem->>'coletado_em', '')
                        ) AS chave_dedup,
                        idx AS ord
                    FROM jsonb_array_elements(p_rodadas) WITH ORDINALITY AS u(elem, idx)
                ) base
                ORDER BY chave_dedup, ord DESC
            ) dedup;
        ELSE
            v_rodadas := p_rodadas;
            v_chaves_finais := COALESCE(v_novas_chaves, ARRAY[]::TEXT[]);
        END IF;

        INSERT INTO public.buffer_historico_clima_diario (
            data_utc,
            picos_coordenadas,
            rodadas,
            chaves_rodadas,
            ticks_tempo_real,
            quadros_pardig,
            alertas_inmet,
            atualizado_em
        )
        VALUES (
            p_data_utc,
            p_picos_coordenadas,
            v_rodadas,
            v_chaves_finais,
            p_ticks_tempo_real,
            p_quadros_pardig,
            p_alertas_inmet,
            now()
        );
        RETURN;
    END IF;

    -- Re-agrega `rodadas` somente quando necessário; caso contrário concatena direto (caminho rápido).
    IF jsonb_array_length(p_rodadas) > 0 THEN
        IF v_chaves_existentes IS NOT NULL
           AND v_novas_sem_duplicata_interna
           AND NOT (v_chaves_existentes && v_novas_chaves) THEN
            v_append_direto_rodadas := true;
            v_chaves_finais := v_chaves_existentes || v_novas_chaves;
        ELSE
            SELECT
                COALESCE(jsonb_agg(item ORDER BY ord), '[]'::jsonb),
                COALESCE(array_agg(chave_dedup ORDER BY ord), ARRAY[]::TEXT[])
            INTO v_rodadas, v_chaves_finais
            FROM (
                SELECT DISTINCT ON (chave_dedup) item, chave_dedup, ord
                FROM (
                    SELECT
                        elem AS item,
                        COALESCE(elem->>'fonte_id', '') || '|' || COALESCE(
                            NULLIF(
                                (SELECT valor->>'rodada_modelo_utc'
                                 FROM jsonb_each(COALESCE(elem->'previsoes_por_pico', '{}'::jsonb)) AS t(k, valor)
                                 WHERE COALESCE(valor->>'rodada_modelo_utc', '') <> ''
                                 LIMIT 1),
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
            SELECT DISTINCT ON (COALESCE(elem->>'quadro_utc', idx::text)) elem AS item, idx AS ord
            FROM public.buffer_historico_clima_diario b,
                 LATERAL jsonb_array_elements(b.quadros_pardig || p_quadros_pardig) WITH ORDINALITY AS u(elem, idx)
            WHERE b.data_utc = p_data_utc
            ORDER BY COALESCE(elem->>'quadro_utc', idx::text), idx DESC
        ) dedup;
    END IF;

    IF jsonb_array_length(p_alertas_inmet) > 0 THEN
        SELECT COALESCE(jsonb_agg(item ORDER BY COALESCE(item->>'id_aviso', '')), '[]'::jsonb) INTO v_alertas
        FROM (
            SELECT DISTINCT ON (COALESCE(elem->>'id_aviso', idx::text)) elem AS item, idx AS ord
            FROM public.buffer_historico_clima_diario b,
                 LATERAL jsonb_array_elements(b.alertas_inmet || p_alertas_inmet) WITH ORDINALITY AS u(elem, idx)
            WHERE b.data_utc = p_data_utc
            ORDER BY COALESCE(elem->>'id_aviso', idx::text), idx DESC
        ) dedup;
    END IF;

    -- Preserva ponteiros TOAST nos ramos vazios e concatena diretamente no caminho rápido.
    UPDATE public.buffer_historico_clima_diario
    SET
        picos_coordenadas = CASE
            WHEN jsonb_array_length(p_picos_coordenadas) > 0 THEN p_picos_coordenadas
            ELSE public.buffer_historico_clima_diario.picos_coordenadas
        END,
        rodadas = CASE
            WHEN jsonb_array_length(p_rodadas) = 0 THEN public.buffer_historico_clima_diario.rodadas
            WHEN v_append_direto_rodadas THEN public.buffer_historico_clima_diario.rodadas || p_rodadas
            ELSE v_rodadas
        END,
        chaves_rodadas = CASE
            WHEN jsonb_array_length(p_rodadas) > 0 THEN v_chaves_finais
            ELSE public.buffer_historico_clima_diario.chaves_rodadas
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

REVOKE ALL ON FUNCTION public.acumular_buffer_historico_clima_diario(TEXT, JSONB, JSONB, JSONB, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.acumular_buffer_historico_clima_diario(TEXT, JSONB, JSONB, JSONB, JSONB, JSONB) TO service_role;
