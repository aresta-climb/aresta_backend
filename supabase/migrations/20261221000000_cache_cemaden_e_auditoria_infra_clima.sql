-- SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
-- SPDX-License-Identifier: MPL-2.0
--
-- Cache privado de 24 h do cadastro de estações CEMADEN (derivado por hash_picos cobrindo
-- automaticamente todas as 27 UFs brasileiras) e auditoria leve de saúde de infraestrutura
-- Supabase (`net._http_response` para falhas 5xx/546/timed_out e `pg_database_size`).
-- Acesso estritamente restrito a `service_role` (RLS habilitado sem política pública).


-- ============================================================================
-- 1. CACHE PRIVADO DO CADASTRO CEMADEN (LINHA ÚNICA 'principal')
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.cache_cadastro_cemaden (
    chave TEXT PRIMARY KEY,
    atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
    hash_picos TEXT NOT NULL,
    ufs_alvo TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    estacoes JSONB NOT NULL DEFAULT '[]'::jsonb,
    CONSTRAINT chk_cache_cemaden_chave_unica
        CHECK (chave = 'principal'),
    CONSTRAINT chk_cache_cemaden_hash_nao_vazio
        CHECK (length(trim(hash_picos)) > 0),
    CONSTRAINT chk_cache_cemaden_estacoes_array
        CHECK (jsonb_typeof(estacoes) = 'array')
);

ALTER TABLE public.cache_cadastro_cemaden ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cache_cadastro_cemaden FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cache_cadastro_cemaden TO service_role;


-- ============================================================================
-- 2. RPCS TRANSACIONAIS E DE AUDITORIA RESTRITAS A `service_role`
-- ============================================================================

CREATE OR REPLACE FUNCTION public.salvar_cache_cadastro_cemaden(
    p_atualizado_em TIMESTAMPTZ,
    p_hash_picos TEXT,
    p_ufs_alvo TEXT[],
    p_estacoes JSONB
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF p_atualizado_em IS NULL THEN
        RAISE EXCEPTION 'p_atualizado_em inválido: obrigatório';
    END IF;
    IF p_hash_picos IS NULL OR length(trim(p_hash_picos)) = 0 THEN
        RAISE EXCEPTION 'p_hash_picos inválido: obrigatório';
    END IF;
    IF p_ufs_alvo IS NULL THEN
        RAISE EXCEPTION 'p_ufs_alvo inválido: obrigatório';
    END IF;
    IF p_estacoes IS NULL OR jsonb_typeof(p_estacoes) <> 'array' THEN
        RAISE EXCEPTION 'p_estacoes inválido: esperado array JSONB';
    END IF;

    INSERT INTO public.cache_cadastro_cemaden (
        chave,
        atualizado_em,
        hash_picos,
        ufs_alvo,
        estacoes
    )
    VALUES (
        'principal',
        p_atualizado_em,
        p_hash_picos,
        p_ufs_alvo,
        p_estacoes
    )
    ON CONFLICT (chave) DO UPDATE SET
        atualizado_em = EXCLUDED.atualizado_em,
        hash_picos = EXCLUDED.hash_picos,
        ufs_alvo = EXCLUDED.ufs_alvo,
        estacoes = EXCLUDED.estacoes;
END;
$$;

CREATE OR REPLACE FUNCTION public.auditar_saude_infra_clima(
    p_ultimo_id_auditado BIGINT DEFAULT 0
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_tamanho_banco_bytes BIGINT;
    v_cursor BIGINT := GREATEST(0, COALESCE(p_ultimo_id_auditado, 0));
    v_maior_id BIGINT := v_cursor;
    v_falhas JSONB := '[]'::jsonb;
BEGIN
    SELECT pg_database_size(current_database()) INTO v_tamanho_banco_bytes;

    IF to_regclass('net._http_response') IS NOT NULL THEN
        SELECT COALESCE(MAX(id), v_cursor) INTO v_maior_id
        FROM net._http_response
        WHERE id > v_cursor;

        SELECT COALESCE(
            jsonb_agg(
                jsonb_build_object(
                    'id', r.id,
                    'status_code', r.status_code,
                    'timed_out', COALESCE(r.timed_out, false),
                    'error_msg', COALESCE(r.error_msg, ''),
                    'content', left(COALESCE(r.content, ''), 200),
                    'created', r.created
                )
                ORDER BY r.id ASC
            ),
            '[]'::jsonb
        ) INTO v_falhas
        FROM (
            SELECT id, status_code, timed_out, error_msg, content, created
            FROM net._http_response
            WHERE id > v_cursor
              AND (status_code >= 500 OR timed_out = true)
            ORDER BY id ASC
            LIMIT 10
        ) r;
    END IF;

    RETURN jsonb_build_object(
        'tamanho_banco_bytes', v_tamanho_banco_bytes,
        'maior_id_http_response', v_maior_id,
        'falhas_http', v_falhas
    );
END;
$$;

REVOKE ALL ON FUNCTION public.salvar_cache_cadastro_cemaden(TIMESTAMPTZ, TEXT, TEXT[], JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auditar_saude_infra_clima(BIGINT) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.salvar_cache_cadastro_cemaden(TIMESTAMPTZ, TEXT, TEXT[], JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.auditar_saude_infra_clima(BIGINT) TO service_role;
