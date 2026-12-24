-- SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
-- SPDX-License-Identifier: MPL-2.0
-- ============================================================================
-- ARESTA CLIMB — CARÊNCIA DE EXCLUSÃO DE CONTA (7 DIAS), IDIOMA PREFERIDO E PURGA TOTAL (PEA-0036)
-- ============================================================================
-- Implementa:
--   1. Extensões pg_cron e pg_net habilitadas de forma explícita e schema privado `interno`
--      (fora da superfície PostgREST) para helpers RLS e disparo do cron diário.
--   2. Colunas `exclusao_agendada_em` e `idioma_preferido` em `public.perfis`, proibição
--      do sentinela '00000000000000', revogação de DELETE direto por `authenticated` e
--      trigger `proteger_campos_sensiveis_perfis` sem GUC.
--   3. Funções `SECURITY DEFINER STABLE` (`interno.autor_em_carencia` e
--      `interno.alerta_exclusivo_de_autor_em_carencia`) e endurecimento de RLS em
--      `public.perfis`, `public.cadenas` e `public.fila_interacoes`.
--   4. Corte limpo removendo `public.excluir_minha_conta()` e criando:
--      - `public.agendar_exclusao_minha_conta() RETURNS JSONB`
--      - `public.cancelar_exclusao_minha_conta() RETURNS VOID`
--      - `public.purgar_conta_agendada(p_user_id UUID) RETURNS BOOLEAN` (`service_role`)
--   5. Agendamento diário incondicional `pg_cron` (`15 4 * * *`) lendo `supabase_url` e
--      `service_role_key` do Supabase Vault (`vault.decrypted_secrets`).
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

-- ============================================================================
-- 1. SCHEMA PRIVADO `interno` (NÃO EXPOSTO PELO POSTGREST)
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS interno;

REVOKE ALL ON SCHEMA interno FROM PUBLIC;
GRANT USAGE ON SCHEMA interno TO anon, authenticated, service_role;

-- ============================================================================
-- 2. EVOLUÇÃO DE `public.perfis` (CARÊNCIA, IDIOMA E IMUTABILIDADE)
-- ============================================================================

ALTER TABLE public.perfis
    ADD COLUMN IF NOT EXISTS exclusao_agendada_em TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS idioma_preferido VARCHAR(10);

COMMENT ON COLUMN public.perfis.exclusao_agendada_em IS
    'Timestamp UTC previsto para exclusão definitiva da conta (+7 dias no agendamento; NULL quando conta ativa).';

COMMENT ON COLUMN public.perfis.idioma_preferido IS
    'Código BCP-47 curto do idioma preferido do escalador sincronizado entre os aplicativos (ex.: pt, pt-BR, en, ar).';

-- Pré-checagem Fail-Fast: nenhum perfil real pode ocupar o sentinela neutro de sistema
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM public.perfis
        WHERE autor_id_publico = '00000000000000'
    ) THEN
        RAISE EXCEPTION 'Conflito de integridade: existe linha em public.perfis utilizando o sentinela reservado 00000000000000.';
    END IF;
END
$$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'chk_perfis_autor_id_nao_sistema'
          AND conrelid = 'public.perfis'::regclass
    ) THEN
        ALTER TABLE public.perfis
            ADD CONSTRAINT chk_perfis_autor_id_nao_sistema
            CHECK (autor_id_publico <> '00000000000000');
    END IF;
END
$$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'chk_perfis_idioma_preferido_valido'
          AND conrelid = 'public.perfis'::regclass
    ) THEN
        ALTER TABLE public.perfis
            ADD CONSTRAINT chk_perfis_idioma_preferido_valido
            CHECK (
                idioma_preferido IS NULL
                OR idioma_preferido ~ '^[a-z]{2}(-[A-Za-z0-9]{2,8})?$'
            );
    END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_perfis_exclusao_agendada
    ON public.perfis(exclusao_agendada_em)
    WHERE exclusao_agendada_em IS NOT NULL;

-- Índice parcial para acelerar interno.alerta_exclusivo_de_autor_em_carencia e evitar varredura O(N*M) em fila_interacoes
CREATE INDEX IF NOT EXISTS idx_fila_alerta_seguranca_por_uid
    ON public.fila_interacoes(alerta_alvo_uid, autor_id_publico)
    WHERE tipo = 'ALERTA_SEGURANCA';

-- Impede que `authenticated` apague diretamente a própria linha em `public.perfis` deixando contribuições órfãs
REVOKE DELETE ON public.perfis FROM authenticated;

-- Impede que papéis não privilegiados alterem `exclusao_agendada_em` ou `autor_id_publico` diretamente via PostgREST
CREATE OR REPLACE FUNCTION interno.proteger_campos_sensiveis_perfis()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
    IF current_user NOT IN ('service_role', 'postgres') THEN
        IF TG_OP = 'INSERT' AND NEW.exclusao_agendada_em IS NOT NULL THEN
            RAISE EXCEPTION 'Não é permitido definir exclusao_agendada_em diretamente; utilize agendar_exclusao_minha_conta().'
                USING ERRCODE = '42501';
        END IF;

        IF TG_OP = 'UPDATE' THEN
            IF NEW.exclusao_agendada_em IS DISTINCT FROM OLD.exclusao_agendada_em THEN
                RAISE EXCEPTION 'Não é permitido alterar exclusao_agendada_em diretamente; utilize as RPCs oficiais de exclusão.'
                    USING ERRCODE = '42501';
            END IF;
            IF NEW.autor_id_publico IS DISTINCT FROM OLD.autor_id_publico THEN
                RAISE EXCEPTION 'Não é permitido alterar autor_id_publico após a criação do perfil.'
                    USING ERRCODE = '42501';
            END IF;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_perfis_proteger_campos_sensiveis ON public.perfis;
CREATE TRIGGER trg_perfis_proteger_campos_sensiveis
    BEFORE INSERT OR UPDATE ON public.perfis
    FOR EACH ROW
    EXECUTE FUNCTION interno.proteger_campos_sensiveis_perfis();

-- ============================================================================
-- 3. FUNÇÕES AUXILIARES `SECURITY DEFINER STABLE` PARA RLS (SCHEMA `interno`)
-- ============================================================================

CREATE OR REPLACE FUNCTION interno.autor_em_carencia(p_autor_id VARCHAR(14))
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.perfis p
        WHERE p.autor_id_publico = p_autor_id
          AND p.exclusao_agendada_em IS NOT NULL
    );
$$;

REVOKE ALL ON FUNCTION interno.autor_em_carencia(VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION interno.autor_em_carencia(VARCHAR) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION interno.alerta_exclusivo_de_autor_em_carencia(p_alerta_uid VARCHAR(14))
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT
        p_alerta_uid IS NOT NULL
        AND EXISTS (
            SELECT 1
            FROM public.fila_interacoes a
            JOIN public.perfis p ON p.autor_id_publico = a.autor_id_publico
            WHERE a.tipo = 'ALERTA_SEGURANCA'
              AND a.alerta_alvo_uid = p_alerta_uid
              AND p.exclusao_agendada_em IS NOT NULL
        )
        AND NOT EXISTS (
            SELECT 1
            FROM public.fila_interacoes a
            LEFT JOIN public.perfis p ON p.autor_id_publico = a.autor_id_publico
            WHERE a.tipo = 'ALERTA_SEGURANCA'
              AND a.alerta_alvo_uid = p_alerta_uid
              AND (p.user_id IS NULL OR p.exclusao_agendada_em IS NULL)
        );
$$;

REVOKE ALL ON FUNCTION interno.alerta_exclusivo_de_autor_em_carencia(VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION interno.alerta_exclusivo_de_autor_em_carencia(VARCHAR) TO anon, authenticated, service_role;

-- ============================================================================
-- 4. POLÍTICAS RLS ENDURECIDAS DURANTE A CARÊNCIA
-- ============================================================================

-- 4.1 public.perfis: leitura liberada para o titular (portão bloqueante); escrita bloqueada em carência
DROP POLICY IF EXISTS "perfis_proprio_usuario" ON public.perfis;
DROP POLICY IF EXISTS "perfis_leitura_proprio_usuario" ON public.perfis;
DROP POLICY IF EXISTS "perfis_insercao_proprio_usuario" ON public.perfis;
DROP POLICY IF EXISTS "perfis_atualizacao_proprio_usuario" ON public.perfis;

CREATE POLICY "perfis_leitura_proprio_usuario" ON public.perfis
    FOR SELECT
    TO authenticated
    USING (auth.uid() = user_id);

CREATE POLICY "perfis_insercao_proprio_usuario" ON public.perfis
    FOR INSERT
    TO authenticated
    WITH CHECK (
        auth.uid() = user_id
        AND exclusao_agendada_em IS NULL
    );

CREATE POLICY "perfis_atualizacao_proprio_usuario" ON public.perfis
    FOR UPDATE
    TO authenticated
    USING (
        auth.uid() = user_id
        AND exclusao_agendada_em IS NULL
    )
    WITH CHECK (
        auth.uid() = user_id
        AND exclusao_agendada_em IS NULL
    );

-- 4.2 public.cadenas: leitura e escrita bloqueadas enquanto conta em carência
DROP POLICY IF EXISTS "cadenas_proprio_usuario" ON public.cadenas;

CREATE POLICY "cadenas_proprio_usuario" ON public.cadenas
    FOR ALL
    TO authenticated
    USING (
        auth.uid() = user_id
        AND EXISTS (
            SELECT 1
            FROM public.perfis p
            WHERE p.user_id = auth.uid()
              AND p.exclusao_agendada_em IS NULL
        )
    )
    WITH CHECK (
        auth.uid() = user_id
        AND EXISTS (
            SELECT 1
            FROM public.perfis p
            WHERE p.user_id = auth.uid()
              AND p.exclusao_agendada_em IS NULL
        )
    );

-- 4.3 public.fila_interacoes: ocultação reversível imediata e bloqueio de escritas em carência
DROP POLICY IF EXISTS "fila_interacoes_leitura_publica" ON public.fila_interacoes;
DROP POLICY IF EXISTS "fila_interacoes_insercao_autenticada" ON public.fila_interacoes;
DROP POLICY IF EXISTS "fila_interacoes_atualizacao_proprio_autor" ON public.fila_interacoes;
DROP POLICY IF EXISTS "fila_interacoes_exclusao_proprio_autor" ON public.fila_interacoes;

CREATE POLICY "fila_interacoes_leitura_publica" ON public.fila_interacoes
    FOR SELECT
    TO anon, authenticated
    USING (
        (
            tipo = 'CONFIRMACAO_ALERTA'
            AND alerta_ativo = false
            AND NOT interno.alerta_exclusivo_de_autor_em_carencia(alerta_alvo_uid)
        )
        OR (
            NOT interno.autor_em_carencia(autor_id_publico)
            AND NOT (
                tipo = 'CONFIRMACAO_ALERTA'
                AND interno.alerta_exclusivo_de_autor_em_carencia(alerta_alvo_uid)
            )
        )
    );

CREATE POLICY "fila_interacoes_insercao_autenticada" ON public.fila_interacoes
    FOR INSERT
    TO authenticated
    WITH CHECK (
        status = 'PENDENTE'
        AND EXISTS (
            SELECT 1
            FROM public.perfis p
            WHERE p.user_id = auth.uid()
              AND p.autor_id_publico = fila_interacoes.autor_id_publico
              AND p.exclusao_agendada_em IS NULL
        )
    );

CREATE POLICY "fila_interacoes_atualizacao_proprio_autor" ON public.fila_interacoes
    FOR UPDATE
    TO authenticated
    USING (
        status = 'PENDENTE'
        AND tipo IN ('COMENTARIO', 'ALERTA_SEGURANCA')
        AND EXISTS (
            SELECT 1
            FROM public.perfis p
            WHERE p.user_id = auth.uid()
              AND p.autor_id_publico = fila_interacoes.autor_id_publico
              AND p.exclusao_agendada_em IS NULL
        )
    )
    WITH CHECK (
        status = 'PENDENTE'
        AND tipo IN ('COMENTARIO', 'ALERTA_SEGURANCA')
        AND EXISTS (
            SELECT 1
            FROM public.perfis p
            WHERE p.user_id = auth.uid()
              AND p.autor_id_publico = fila_interacoes.autor_id_publico
              AND p.exclusao_agendada_em IS NULL
        )
    );

CREATE POLICY "fila_interacoes_exclusao_proprio_autor" ON public.fila_interacoes
    FOR DELETE
    TO authenticated
    USING (
        status = 'PENDENTE'
        AND tipo IN ('COMENTARIO', 'ALERTA_SEGURANCA')
        AND EXISTS (
            SELECT 1
            FROM public.perfis p
            WHERE p.user_id = auth.uid()
              AND p.autor_id_publico = fila_interacoes.autor_id_publico
              AND p.exclusao_agendada_em IS NULL
        )
    );

-- ============================================================================
-- 5. CORTE LIMPO DE `excluir_minha_conta()` E NOVAS RPCs DA PEA-0036
-- ============================================================================

DROP FUNCTION IF EXISTS public.excluir_minha_conta();

CREATE OR REPLACE FUNCTION public.agendar_exclusao_minha_conta()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_exclusao_em TIMESTAMPTZ;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Sessão inválida: é necessário estar autenticado para agendar a exclusão da conta.'
            USING ERRCODE = '42501';
    END IF;

    UPDATE public.perfis
    SET exclusao_agendada_em = COALESCE(exclusao_agendada_em, now() + interval '7 days')
    WHERE user_id = v_uid
    RETURNING exclusao_agendada_em INTO v_exclusao_em;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Perfil não encontrado para o usuário autenticado.'
            USING ERRCODE = 'PT404';
    END IF;

    RETURN jsonb_build_object('exclusao_agendada_em', to_jsonb(v_exclusao_em));
END;
$$;

COMMENT ON FUNCTION public.agendar_exclusao_minha_conta() IS
    'Agenda a exclusão definitiva da conta autenticada para +7 dias (idempotente) retornando JSONB {"exclusao_agendada_em": "..."} conforme PEA-0036.';

REVOKE ALL ON FUNCTION public.agendar_exclusao_minha_conta() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agendar_exclusao_minha_conta() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.cancelar_exclusao_minha_conta()
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    v_uid UUID := auth.uid();
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Sessão inválida: é necessário estar autenticado para cancelar a exclusão da conta.'
            USING ERRCODE = '42501';
    END IF;

    UPDATE public.perfis
    SET exclusao_agendada_em = NULL
    WHERE user_id = v_uid;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Perfil não encontrado ou conta já excluída definitivamente.'
            USING ERRCODE = 'PT404';
    END IF;
END;
$$;

COMMENT ON FUNCTION public.cancelar_exclusao_minha_conta() IS
    'Cancela o agendamento de exclusão de conta do titular autenticado limpando exclusao_agendada_em (falha com PT404 / HTTP 404 se perfil ausente/já purgado).';

REVOKE ALL ON FUNCTION public.cancelar_exclusao_minha_conta() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancelar_exclusao_minha_conta() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.purgar_conta_agendada(p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    v_autor_id VARCHAR(14);
    v_exclusao_em TIMESTAMPTZ;
    v_alertas_exclusivos VARCHAR(14)[];
BEGIN
    IF p_user_id IS NULL THEN
        RAISE EXCEPTION 'p_user_id não pode ser nulo em purgar_conta_agendada().'
            USING ERRCODE = '22004';
    END IF;

    SELECT p.autor_id_publico, p.exclusao_agendada_em
    INTO v_autor_id, v_exclusao_em
    FROM public.perfis p
    WHERE p.user_id = p_user_id
    FOR UPDATE;

    IF NOT FOUND OR v_exclusao_em IS NULL OR v_exclusao_em > now() THEN
        RETURN FALSE;
    END IF;

    -- (a) Coleta alertas cujo alerta_alvo_uid pertence exclusivamente ao autor excluído
    SELECT COALESCE(array_agg(DISTINCT a.alerta_alvo_uid), ARRAY[]::VARCHAR(14)[])
    INTO v_alertas_exclusivos
    FROM public.fila_interacoes a
    WHERE a.autor_id_publico = v_autor_id
      AND a.tipo = 'ALERTA_SEGURANCA'
      AND a.alerta_alvo_uid IS NOT NULL
      AND NOT EXISTS (
          SELECT 1
          FROM public.fila_interacoes outro
          WHERE outro.tipo = 'ALERTA_SEGURANCA'
            AND outro.alerta_alvo_uid = a.alerta_alvo_uid
            AND outro.autor_id_publico <> v_autor_id
      );

    -- (b) Remove todas as confirmações (inclusive de terceiros) sobre alertas exclusivos do excluído
    IF cardinality(v_alertas_exclusivos) > 0 THEN
        DELETE FROM public.fila_interacoes
        WHERE tipo = 'CONFIRMACAO_ALERTA'
          AND alerta_alvo_uid = ANY(v_alertas_exclusivos);
    END IF;

    -- (c) Desvincula apenas eventos técnicos alerta_ativo = false em alertas de terceiros
    UPDATE public.fila_interacoes
    SET autor_id_publico = '00000000000000',
        autor_nome_publico = 'Sistema',
        autor_avatar_url = NULL
    WHERE autor_id_publico = v_autor_id
      AND tipo = 'CONFIRMACAO_ALERTA'
      AND alerta_ativo = false;

    -- (d) Remove 100% das demais interações do autor excluído (votos, comentários, alertas e +1s)
    DELETE FROM public.fila_interacoes
    WHERE autor_id_publico = v_autor_id;

    -- (e) Remove o usuário em auth.users disparando ON DELETE CASCADE em public.perfis e public.cadenas
    -- (mídia pública de perfil reside no Cloudflare R2 e já foi limpa previamente pelo Worker admin;
    --  o bucket legado `avatars` foi descontinuado na migration 20261209020000 e o Supabase Storage
    --  bloqueia DELETE direto em storage.objects via trigger protect_objects_delete).
    DELETE FROM auth.users
    WHERE id = p_user_id;

    RETURN TRUE;
END;
$$;

COMMENT ON FUNCTION public.purgar_conta_agendada(UUID) IS
    'Executa a purga transacional definitiva (service_role) de conta com carência vencida, preservando encerramentos de alertas alheios desvinculados (PEA-0036).';

REVOKE ALL ON FUNCTION public.purgar_conta_agendada(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purgar_conta_agendada(UUID) TO service_role;

-- ============================================================================
-- 6. AGENDAMENTO DIÁRIO INCONDICIONAL `pg_cron` VIA SUPABASE VAULT (`15 4 * * *`)
-- ============================================================================

CREATE OR REPLACE FUNCTION interno.disparar_processar_exclusoes_agendadas()
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, net, vault
AS $$
DECLARE
    v_supabase_url TEXT;
    v_service_role_key TEXT;
    v_request_id BIGINT;
BEGIN
    SELECT decrypted_secret
    INTO v_supabase_url
    FROM vault.decrypted_secrets
    WHERE name = 'supabase_url'
    LIMIT 1;

    IF v_supabase_url IS NULL OR btrim(v_supabase_url) = '' THEN
        RAISE EXCEPTION 'Segredo obrigatório supabase_url ausente no Supabase Vault.';
    END IF;

    SELECT decrypted_secret
    INTO v_service_role_key
    FROM vault.decrypted_secrets
    WHERE name = 'service_role_key'
    LIMIT 1;

    IF v_service_role_key IS NULL OR btrim(v_service_role_key) = '' THEN
        RAISE EXCEPTION 'Segredo obrigatório service_role_key ausente no Supabase Vault.';
    END IF;

    SELECT net.http_post(
        url := rtrim(btrim(v_supabase_url), '/') || '/functions/v1/processar-exclusoes-agendadas',
        headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'Authorization', 'Bearer ' || btrim(v_service_role_key)
        ),
        body := '{}'::jsonb,
        timeout_milliseconds := 120000
    ) INTO v_request_id;

    RETURN v_request_id;
END;
$$;

REVOKE ALL ON FUNCTION interno.disparar_processar_exclusoes_agendadas() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION interno.disparar_processar_exclusoes_agendadas() TO service_role;

DO $cron$
BEGIN
    PERFORM cron.unschedule(jobid)
    FROM cron.job
    WHERE jobname = 'processar-exclusoes-agendadas-diario';

    PERFORM cron.schedule(
        'processar-exclusoes-agendadas-diario',
        '15 4 * * *',
        'SELECT interno.disparar_processar_exclusoes_agendadas();'
    );
END
$cron$;
