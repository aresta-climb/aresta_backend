-- SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
-- SPDX-License-Identifier: MPL-2.0
--
-- PEA-0044 (Fatia 1): Tabelas de controle de acesso RBAC auditável do Painel Aresta
-- (`papeis_painel`, `autores_croquis_painel`, `auditoria_painel_acesso`), trigger
-- anti-account-takeover pós-exclusão de conta, índice único parcial para re-convites
-- sem colisão e RPCs transacionais restritas a `service_role`.

CREATE TABLE IF NOT EXISTS public.papeis_painel (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email_normalizado TEXT NOT NULL UNIQUE
        CHECK (
            email_normalizado = lower(btrim(email_normalizado))
            AND position('@' in email_normalizado) > 1
            AND position('@' in email_normalizado) < char_length(email_normalizado)
        ),
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    ja_vinculado BOOLEAN NOT NULL DEFAULT false,
    papel TEXT NOT NULL CHECK (papel IN ('admin', 'dev', 'autor_croqui')),
    ativo BOOLEAN NOT NULL DEFAULT true,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
    criado_por UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
    atualizado_por UUID REFERENCES auth.users(id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_papeis_painel_user_id_ativo
    ON public.papeis_painel (user_id)
    WHERE ativo = true AND user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_papeis_painel_papel_ativo
    ON public.papeis_painel (papel)
    WHERE ativo = true;

CREATE TABLE IF NOT EXISTS public.autores_croquis_painel (
    conta_id UUID NOT NULL REFERENCES public.papeis_painel(id) ON DELETE CASCADE,
    croqui_id TEXT NOT NULL CHECK (char_length(btrim(croqui_id)) > 0),
    concedido_em TIMESTAMPTZ NOT NULL DEFAULT now(),
    concedido_por UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    PRIMARY KEY (conta_id, croqui_id)
);

CREATE INDEX IF NOT EXISTS idx_autores_croquis_painel_croqui_id
    ON public.autores_croquis_painel (croqui_id);

CREATE TABLE IF NOT EXISTS public.auditoria_painel_acesso (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ocorrido_em TIMESTAMPTZ NOT NULL DEFAULT now(),
    ator_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    alvo_conta_id UUID REFERENCES public.papeis_painel(id) ON DELETE SET NULL,
    alvo_email TEXT NOT NULL,
    acao TEXT NOT NULL CHECK (acao IN (
        'CONTA_CRIADA',
        'PAPEL_ALTERADO',
        'VINCULOS_CROQUIS_ATUALIZADOS',
        'ACESSO_REVOGADO',
        'USER_ID_VINCULADO_PRIMEIRO_LOGIN'
    )),
    detalhes JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_auditoria_painel_acesso_ocorrido_em
    ON public.auditoria_painel_acesso (ocorrido_em DESC);

CREATE INDEX IF NOT EXISTS idx_auditoria_painel_acesso_alvo_conta_id
    ON public.auditoria_painel_acesso (alvo_conta_id);

-- RLS estrito sem políticas públicas: acesso exclusivo via `service_role` do Worker `painel-api`.
ALTER TABLE public.papeis_painel ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.autores_croquis_painel ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auditoria_painel_acesso ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.papeis_painel FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.autores_croquis_painel FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.auditoria_painel_acesso FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE public.papeis_painel TO service_role;
GRANT ALL ON TABLE public.autores_croquis_painel TO service_role;
GRANT ALL ON TABLE public.auditoria_painel_acesso TO service_role;

-- Trigger anti-account-takeover: se `auth.users` for excluído (`ON DELETE SET NULL`),
-- desativa imediatamente a conta e preserva `ja_vinculado = true` para impedir auto-amarração
-- caso o endereço de e-mail seja reciclado futuramente sem re-provisionamento explícito por `admin`.
CREATE OR REPLACE FUNCTION public.desativar_papel_painel_em_desvinculacao_usuario()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND OLD.user_id IS NOT NULL AND NEW.user_id IS NULL THEN
        NEW.ativo := false;
        NEW.ja_vinculado := true;
        NEW.atualizado_em := now();
    ELSIF NEW.user_id IS NOT NULL THEN
        NEW.ja_vinculado := true;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_desativar_papel_painel_em_desvinculacao_usuario ON public.papeis_painel;
CREATE TRIGGER trg_desativar_papel_painel_em_desvinculacao_usuario
    BEFORE INSERT OR UPDATE ON public.papeis_painel
    FOR EACH ROW
    EXECUTE FUNCTION public.desativar_papel_painel_em_desvinculacao_usuario();

REVOKE ALL ON FUNCTION public.desativar_papel_painel_em_desvinculacao_usuario()
    FROM PUBLIC, anon, authenticated;

-- RPC 1: Resolve sessão RBAC no painel (bloqueia contas em carência de exclusão e vincula
-- pré-cadastro apenas no primeiro login confirmado com `ja_vinculado = false`).
CREATE OR REPLACE FUNCTION public.resolver_sessao_painel(
    p_user_id UUID,
    p_email TEXT,
    p_email_confirmado BOOLEAN
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_conta public.papeis_painel%ROWTYPE;
    v_email_norm TEXT := lower(btrim(COALESCE(p_email, '')));
    v_em_carencia BOOLEAN := false;
    v_croquis TEXT[] := ARRAY[]::TEXT[];
BEGIN
    IF p_user_id IS NULL THEN
        RETURN jsonb_build_object(
            'encontrado', false,
            'autorizado', false,
            'conta_id', NULL,
            'email_normalizado', NULL,
            'papel', NULL,
            'croquis_permitidos', '[]'::jsonb
        );
    END IF;

    IF to_regclass('public.perfis') IS NOT NULL THEN
        SELECT EXISTS (
            SELECT 1
            FROM public.perfis p
            WHERE p.user_id = p_user_id
              AND p.exclusao_agendada_em IS NOT NULL
        ) INTO v_em_carencia;

        IF v_em_carencia THEN
            RETURN jsonb_build_object(
                'encontrado', false,
                'autorizado', false,
                'conta_id', NULL,
                'email_normalizado', NULL,
                'papel', NULL,
                'croquis_permitidos', '[]'::jsonb
            );
        END IF;
    END IF;

    -- 1. Busca direta por conta ativa já vinculada ao `user_id`
    SELECT *
    INTO v_conta
    FROM public.papeis_painel
    WHERE user_id = p_user_id
      AND ativo = true
    FOR UPDATE;

    -- 2. Se não houver vínculo ativo, tenta amarrar pré-cadastro virgem apenas com e-mail confirmado
    IF NOT FOUND AND COALESCE(p_email_confirmado, false) = true AND v_email_norm <> '' THEN
        SELECT *
        INTO v_conta
        FROM public.papeis_painel
        WHERE email_normalizado = v_email_norm
          AND ativo = true
          AND user_id IS NULL
          AND ja_vinculado = false
        FOR UPDATE;

        IF FOUND THEN
            UPDATE public.papeis_painel
            SET
                user_id = p_user_id,
                ja_vinculado = true,
                atualizado_em = now()
            WHERE id = v_conta.id
            RETURNING * INTO v_conta;

            INSERT INTO public.auditoria_painel_acesso (
                ator_user_id,
                alvo_conta_id,
                alvo_email,
                acao,
                detalhes
            ) VALUES (
                p_user_id,
                v_conta.id,
                v_conta.email_normalizado,
                'USER_ID_VINCULADO_PRIMEIRO_LOGIN',
                jsonb_build_object('papel', v_conta.papel)
            );
        END IF;
    END IF;

    IF v_conta.id IS NULL THEN
        RETURN jsonb_build_object(
            'encontrado', false,
            'autorizado', false,
            'conta_id', NULL,
            'email_normalizado', NULL,
            'papel', NULL,
            'croquis_permitidos', '[]'::jsonb
        );
    END IF;

    SELECT COALESCE(array_agg(ac.croqui_id ORDER BY ac.croqui_id ASC), ARRAY[]::TEXT[])
    INTO v_croquis
    FROM public.autores_croquis_painel ac
    WHERE ac.conta_id = v_conta.id;

    RETURN jsonb_build_object(
        'encontrado', true,
        'autorizado', true,
        'conta_id', v_conta.id,
        'email_normalizado', v_conta.email_normalizado,
        'papel', v_conta.papel,
        'croquis_permitidos', to_jsonb(v_croquis)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.resolver_sessao_painel(UUID, TEXT, BOOLEAN)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolver_sessao_painel(UUID, TEXT, BOOLEAN)
    TO service_role;

-- RPC 2: Cria ou atualiza conta/pré-cadastro RBAC sob advisory lock anti-lockout.
CREATE OR REPLACE FUNCTION public.salvar_conta_painel(
    p_ator_user_id UUID,
    p_email TEXT,
    p_papel TEXT,
    p_croquis_permitidos TEXT[],
    p_ativo BOOLEAN DEFAULT true
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_email TEXT := lower(btrim(COALESCE(p_email, '')));
    v_ativo BOOLEAN := COALESCE(p_ativo, true);
    v_croquis TEXT[] := ARRAY[]::TEXT[];
    v_existente public.papeis_painel%ROWTYPE;
    v_conta public.papeis_painel%ROWTYPE;
    v_admins_vinculados_restantes INTEGER := 0;
    v_acao TEXT;
BEGIN
    IF v_email = ''
       OR position('@' in v_email) <= 1
       OR position('@' in v_email) >= char_length(v_email) THEN
        RAISE EXCEPTION 'EMAIL_INVALIDO' USING ERRCODE = '22023';
    END IF;

    IF p_papel IS NULL OR p_papel NOT IN ('admin', 'dev', 'autor_croqui') THEN
        RAISE EXCEPTION 'PAPEL_INVALIDO' USING ERRCODE = '22023';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('painel_rbac_admin_guard'));

    IF p_papel = 'autor_croqui' AND v_ativo = true THEN
        SELECT COALESCE(array_agg(DISTINCT limpo ORDER BY limpo ASC), ARRAY[]::TEXT[])
        INTO v_croquis
        FROM (
            SELECT btrim(c) AS limpo
            FROM unnest(COALESCE(p_croquis_permitidos, ARRAY[]::TEXT[])) AS c
        ) sub
        WHERE char_length(limpo) > 0;
    END IF;

    SELECT *
    INTO v_existente
    FROM public.papeis_painel
    WHERE email_normalizado = v_email
    FOR UPDATE;

    IF FOUND THEN
        IF v_existente.papel = 'admin'
           AND v_existente.ativo = true
           AND v_existente.user_id IS NOT NULL
           AND (p_papel <> 'admin' OR v_ativo = false) THEN
            SELECT COUNT(*)
            INTO v_admins_vinculados_restantes
            FROM public.papeis_painel
            WHERE papel = 'admin'
              AND ativo = true
              AND user_id IS NOT NULL
              AND id <> v_existente.id;

            IF v_admins_vinculados_restantes < 1 THEN
                RAISE EXCEPTION 'ULTIMO_ADMIN_ATIVO' USING ERRCODE = 'P0001';
            END IF;
        END IF;

        IF v_ativo = false AND v_existente.ativo = true THEN
            v_acao := 'ACESSO_REVOGADO';
        ELSIF v_existente.papel <> p_papel OR v_existente.ativo <> v_ativo THEN
            v_acao := 'PAPEL_ALTERADO';
        ELSE
            v_acao := 'VINCULOS_CROQUIS_ATUALIZADOS';
        END IF;

        -- Se a conta estava inativa com `user_id` já atribuído a outra linha ativa do mesmo
        -- usuário (ex.: troca de e-mail seguida de reativação do e-mail antigo), falha explicitamente
        -- com `USUARIO_JA_POSSUI_CONTA_ATIVA` (HTTP 409) em vez de violar `idx_papeis_painel_user_id_ativo`;
        -- e ao re-provisionar linha sem `user_id` (pós-exclusão), reseta `ja_vinculado = false`.
        IF v_ativo = true AND v_existente.user_id IS NOT NULL THEN
            IF EXISTS (
                SELECT 1
                FROM public.papeis_painel
                WHERE user_id = v_existente.user_id
                  AND ativo = true
                  AND id <> v_existente.id
            ) THEN
                RAISE EXCEPTION 'USUARIO_JA_POSSUI_CONTA_ATIVA' USING ERRCODE = 'P0001';
            END IF;
        END IF;

        UPDATE public.papeis_painel
        SET
            papel = p_papel,
            ativo = v_ativo,
            ja_vinculado = CASE
                WHEN user_id IS NULL AND v_ativo = true THEN false
                ELSE ja_vinculado
            END,
            atualizado_em = now(),
            atualizado_por = p_ator_user_id
        WHERE id = v_existente.id
        RETURNING * INTO v_conta;
    ELSE
        v_acao := 'CONTA_CRIADA';
        INSERT INTO public.papeis_painel (
            email_normalizado,
            papel,
            ativo,
            criado_por,
            atualizado_por
        ) VALUES (
            v_email,
            p_papel,
            v_ativo,
            p_ator_user_id,
            p_ator_user_id
        )
        RETURNING * INTO v_conta;
    END IF;

    DELETE FROM public.autores_croquis_painel
    WHERE conta_id = v_conta.id;

    IF v_conta.ativo = true AND v_conta.papel = 'autor_croqui' AND cardinality(v_croquis) > 0 THEN
        INSERT INTO public.autores_croquis_painel (conta_id, croqui_id, concedido_por)
        SELECT v_conta.id, c, p_ator_user_id
        FROM unnest(v_croquis) AS c;
    END IF;

    INSERT INTO public.auditoria_painel_acesso (
        ator_user_id,
        alvo_conta_id,
        alvo_email,
        acao,
        detalhes
    ) VALUES (
        p_ator_user_id,
        v_conta.id,
        v_conta.email_normalizado,
        v_acao,
        jsonb_build_object(
            'papel', v_conta.papel,
            'ativo', v_conta.ativo,
            'croquis_permitidos', to_jsonb(v_croquis)
        )
    );

    RETURN jsonb_build_object(
        'id', v_conta.id,
        'email_normalizado', v_conta.email_normalizado,
        'user_id', v_conta.user_id,
        'papel', v_conta.papel,
        'ativo', v_conta.ativo,
        'croquis_permitidos', to_jsonb(v_croquis),
        'criado_em', v_conta.criado_em,
        'atualizado_em', v_conta.atualizado_em
    );
END;
$$;

REVOKE ALL ON FUNCTION public.salvar_conta_painel(UUID, TEXT, TEXT, TEXT[], BOOLEAN)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.salvar_conta_painel(UUID, TEXT, TEXT, TEXT[], BOOLEAN)
    TO service_role;

-- RPC 3: Revoga imediatamente o acesso de uma conta protegendo o último `admin` ativo vinculado.
CREATE OR REPLACE FUNCTION public.revogar_conta_painel(
    p_ator_user_id UUID,
    p_conta_id UUID
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_conta public.papeis_painel%ROWTYPE;
    v_admins_vinculados_restantes INTEGER := 0;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('painel_rbac_admin_guard'));

    SELECT *
    INTO v_conta
    FROM public.papeis_painel
    WHERE id = p_conta_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'CONTA_NAO_ENCONTRADA' USING ERRCODE = 'P0002';
    END IF;

    IF v_conta.papel = 'admin' AND v_conta.ativo = true AND v_conta.user_id IS NOT NULL THEN
        SELECT COUNT(*)
        INTO v_admins_vinculados_restantes
        FROM public.papeis_painel
        WHERE papel = 'admin'
          AND ativo = true
          AND user_id IS NOT NULL
          AND id <> v_conta.id;

        IF v_admins_vinculados_restantes < 1 THEN
            RAISE EXCEPTION 'ULTIMO_ADMIN_ATIVO' USING ERRCODE = 'P0001';
        END IF;
    END IF;

    UPDATE public.papeis_painel
    SET
        ativo = false,
        atualizado_em = now(),
        atualizado_por = p_ator_user_id
    WHERE id = v_conta.id
    RETURNING * INTO v_conta;

    DELETE FROM public.autores_croquis_painel
    WHERE conta_id = v_conta.id;

    INSERT INTO public.auditoria_painel_acesso (
        ator_user_id,
        alvo_conta_id,
        alvo_email,
        acao,
        detalhes
    ) VALUES (
        p_ator_user_id,
        v_conta.id,
        v_conta.email_normalizado,
        'ACESSO_REVOGADO',
        jsonb_build_object('papel_anterior', v_conta.papel)
    );

    RETURN jsonb_build_object(
        'conta_id', v_conta.id,
        'revogada', true,
        'atualizado_em', v_conta.atualizado_em
    );
END;
$$;

REVOKE ALL ON FUNCTION public.revogar_conta_painel(UUID, UUID)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revogar_conta_painel(UUID, UUID)
    TO service_role;

-- RPC 4: Snapshot stateless das 10 falhas mais recentes (`DESC`) do Supabase para o Painel Aresta
-- (preserva `auditar_saude_infra_clima` intocada para o cursor incremental do orquestrador climático).
CREATE OR REPLACE FUNCTION public.obter_snapshot_saude_banco_painel()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_tamanho_banco_bytes BIGINT;
    v_maior_id BIGINT := NULL;
    v_maior_runid_cron BIGINT := NULL;
    v_falhas_http JSONB := '[]'::jsonb;
    v_falhas_cron JSONB := '[]'::jsonb;
BEGIN
    SELECT pg_database_size(current_database()) INTO v_tamanho_banco_bytes;

    IF to_regclass('net._http_response') IS NOT NULL THEN
        SELECT MAX(id) INTO v_maior_id FROM net._http_response;

        SELECT COALESCE(
            jsonb_agg(
                jsonb_build_object(
                    'id', r.id,
                    'status_code', r.status_code,
                    'timed_out', COALESCE(r.timed_out, false),
                    'error_msg', r.error_msg,
                    'content', left(r.content, 200),
                    'created', r.created
                )
                ORDER BY r.id DESC
            ),
            '[]'::jsonb
        ) INTO v_falhas_http
        FROM (
            SELECT id, status_code, timed_out, error_msg, content, created
            FROM net._http_response
            WHERE status_code >= 400 OR timed_out = true
            ORDER BY id DESC
            LIMIT 10
        ) r;
    END IF;

    IF to_regclass('cron.job_run_details') IS NOT NULL THEN
        SELECT MAX(runid) INTO v_maior_runid_cron FROM cron.job_run_details;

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
                ORDER BY c.runid DESC
            ),
            '[]'::jsonb
        ) INTO v_falhas_cron
        FROM (
            SELECT
                d.runid,
                d.jobid,
                COALESCE(j.jobname, 'job-' || d.jobid::text) AS jobname,
                COALESCE(d.status, 'failed') AS status,
                left(d.return_message, 300) AS return_message,
                d.start_time
            FROM cron.job_run_details d
            LEFT JOIN cron.job j ON j.jobid = d.jobid
            WHERE lower(COALESCE(d.status, '')) = 'failed'
            ORDER BY d.runid DESC
            LIMIT 10
        ) c;
    END IF;

    RETURN jsonb_build_object(
        'tamanho_banco_bytes', v_tamanho_banco_bytes,
        'maior_id_http_response', v_maior_id,
        'maior_runid_cron', v_maior_runid_cron,
        'falhas_http', v_falhas_http,
        'falhas_cron', v_falhas_cron,
        'coletado_em', now()
    );
END;
$$;

COMMENT ON FUNCTION public.obter_snapshot_saude_banco_painel() IS
    'Snapshot privado (service_role) do tamanho do banco e das 10 falhas mais recentes (DESC) em net._http_response e cron.job_run_details para o Painel Aresta (PEA-0044).';

REVOKE ALL ON FUNCTION public.obter_snapshot_saude_banco_painel()
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.obter_snapshot_saude_banco_painel()
    TO service_role;
