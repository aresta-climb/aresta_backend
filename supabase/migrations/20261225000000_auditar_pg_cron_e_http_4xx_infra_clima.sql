-- SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
-- SPDX-License-Identifier: MPL-2.0
--
-- Estende a auditoria privada `public.auditar_saude_infra_clima` (corte limpo,
-- sem sobrecarga no PostgREST) para detectar também:
--   1. Respostas HTTP 4xx (ex.: 401/403/404 por segredo divergente no Vault)
--      além de 5xx/546/timed_out em `net._http_response`.
--   2. Execuções com `status = 'failed'` em `cron.job_run_details` para todos os
--      jobs `pg_cron`, com suporte a bootstrap seguro de cursor (`NULL`) e sem
--      expor a coluna `command`.

DROP FUNCTION IF EXISTS public.auditar_saude_infra_clima(BIGINT);

CREATE OR REPLACE FUNCTION public.auditar_saude_infra_clima(
    p_ultimo_id_auditado BIGINT DEFAULT 0,
    p_ultimo_runid_cron BIGINT DEFAULT NULL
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
    v_cursor_cron BIGINT := CASE
        WHEN p_ultimo_runid_cron IS NULL THEN NULL
        ELSE GREATEST(0, p_ultimo_runid_cron)
    END;
    v_maior_runid_cron BIGINT := COALESCE(v_cursor_cron, 0);
    v_falhas_cron JSONB := '[]'::jsonb;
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
              AND (status_code >= 400 OR timed_out = true)
            ORDER BY id ASC
            LIMIT 10
        ) r;
    END IF;

    IF to_regclass('cron.job_run_details') IS NOT NULL THEN
        SELECT GREATEST(COALESCE(v_cursor_cron, 0), COALESCE(MAX(runid), 0))
        INTO v_maior_runid_cron
        FROM cron.job_run_details;

        IF v_cursor_cron IS NOT NULL THEN
            SELECT COALESCE(
                jsonb_agg(
                    jsonb_build_object(
                        'runid', c.runid,
                        'jobid', c.jobid,
                        'jobname', c.jobname,
                        'status', c.status,
                        'return_message', c.return_message,
                        'start_time', c.start_time
                    )
                    ORDER BY c.runid ASC
                ),
                '[]'::jsonb
            ) INTO v_falhas_cron
            FROM (
                SELECT
                    d.runid,
                    d.jobid,
                    COALESCE(j.jobname, 'job-' || d.jobid::text) AS jobname,
                    COALESCE(d.status, 'failed') AS status,
                    left(COALESCE(d.return_message, ''), 300) AS return_message,
                    d.start_time
                FROM cron.job_run_details d
                LEFT JOIN cron.job j ON j.jobid = d.jobid
                WHERE d.runid > v_cursor_cron
                  AND lower(COALESCE(d.status, '')) = 'failed'
                ORDER BY d.runid ASC
                LIMIT 10
            ) c;
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'tamanho_banco_bytes', v_tamanho_banco_bytes,
        'maior_id_http_response', v_maior_id,
        'falhas_http', v_falhas,
        'maior_runid_cron', v_maior_runid_cron,
        'falhas_cron', v_falhas_cron
    );
END;
$$;

COMMENT ON FUNCTION public.auditar_saude_infra_clima(BIGINT, BIGINT) IS
    'Auditoria privada (service_role) de tamanho do banco, falhas HTTP >= 400/timeout em net._http_response e falhas SQL em cron.job_run_details.';

REVOKE ALL ON FUNCTION public.auditar_saude_infra_clima(BIGINT, BIGINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auditar_saude_infra_clima(BIGINT, BIGINT) TO service_role;
