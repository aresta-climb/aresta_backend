-- SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
-- SPDX-License-Identifier: MPL-2.0
--
-- PMA-0044: Proteção estrutural de administradores fundadores em `public.papeis_painel`.
-- Introduz a coluna `protegido`, trigger `BEFORE UPDATE OR DELETE` bloqueando remoção,
-- revogação, rebaixamento ou desativação da proteção (sem codificar e-mails pessoais
-- no repositório público) e atualiza `salvar_conta_painel` / `revogar_conta_painel`.

ALTER TABLE public.papeis_painel
    ADD COLUMN IF NOT EXISTS protegido BOOLEAN NOT NULL DEFAULT false;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'chk_papeis_painel_protegido_apenas_admin'
          AND conrelid = 'public.papeis_painel'::regclass
    ) THEN
        ALTER TABLE public.papeis_painel
            ADD CONSTRAINT chk_papeis_painel_protegido_apenas_admin
            CHECK (NOT protegido OR papel = 'admin');
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.proteger_admin_fundador_painel()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD.protegido = true THEN
            RAISE EXCEPTION 'ADMIN_PROTEGIDO' USING ERRCODE = 'P0001';
        END IF;
        RETURN OLD;
    END IF;

    IF TG_OP = 'UPDATE' AND OLD.protegido = true THEN
        -- Permite desvinculação automática em cascata se o registro em auth.users for excluído
        IF OLD.user_id IS NOT NULL AND NEW.user_id IS NULL THEN
            RETURN NEW;
        END IF;

        IF NEW.protegido IS DISTINCT FROM true
           OR NEW.papel IS DISTINCT FROM 'admin'
           OR NEW.ativo IS DISTINCT FROM true THEN
            RAISE EXCEPTION 'ADMIN_PROTEGIDO' USING ERRCODE = 'P0001';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_proteger_admin_fundador_painel ON public.papeis_painel;
CREATE TRIGGER trg_proteger_admin_fundador_painel
    BEFORE UPDATE OR DELETE ON public.papeis_painel
    FOR EACH ROW
    EXECUTE FUNCTION public.proteger_admin_fundador_painel();

REVOKE ALL ON FUNCTION public.proteger_admin_fundador_painel()
    FROM PUBLIC, anon, authenticated;

-- Atualiza `salvar_conta_painel` para validar `ADMIN_PROTEGIDO` antes da regra anti-lockout
-- e retornar o campo `protegido` no contrato `ContaPainel`.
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
        IF v_existente.protegido = true
           AND (p_papel <> 'admin' OR v_ativo = false) THEN
            RAISE EXCEPTION 'ADMIN_PROTEGIDO' USING ERRCODE = 'P0001';
        END IF;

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
        'protegido', v_conta.protegido,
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

-- Atualiza `revogar_conta_painel` para bloquear explicitamente contas com `protegido = true`.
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

    IF v_conta.protegido = true THEN
        RAISE EXCEPTION 'ADMIN_PROTEGIDO' USING ERRCODE = 'P0001';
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
