-- SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
-- SPDX-License-Identifier: MPL-2.0
--
-- Blindagem de Segurança e Performance no PostgreSQL / Storage do Supabase:
-- 1. Fixa search_path explícito em limpar_auditoria_sessoes_antigas() e revoga EXECUTE de roles
--    públicas nas funções SECURITY DEFINER internas/triggers.
-- 2. Revoga privilégios residuais TRUNCATE/TRIGGER/REFERENCES de anon/authenticated em public.
-- 3. Remove listagem pública irrestrita de storage.objects em feedback_anexos (preservando acesso
--    direto a URLs públicas por UUID via bucket público) e aplica limites de tamanho/MIME nos buckets.
-- 4. Otimiza 11 políticas RLS (auth_rls_initplan) envolvendo auth.uid() / auth.jwt() em SELECT.
-- 5. Remove índice duplicado idx_sugestoes_branches_branch_name e cria índice na FK author_id.
-- 6. Realoca extensão pg_net do schema public para extensions.

-- 1. Hardening de funções SECURITY DEFINER e privilégios EXECUTE
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'limpar_auditoria_sessoes_antigas'
      AND pg_get_function_identity_arguments(p.oid) = ''
  ) THEN
    ALTER FUNCTION public.limpar_auditoria_sessoes_antigas() SET search_path = public;
    REVOKE ALL ON FUNCTION public.limpar_auditoria_sessoes_antigas() FROM PUBLIC, anon, authenticated;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'hidratar_avatar_interacoes_comunidade'
      AND pg_get_function_identity_arguments(p.oid) = ''
  ) THEN
    REVOKE ALL ON FUNCTION public.hidratar_avatar_interacoes_comunidade() FROM PUBLIC, anon, authenticated;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'validar_contribuicao_unica_alerta'
      AND pg_get_function_identity_arguments(p.oid) = ''
  ) THEN
    REVOKE ALL ON FUNCTION public.validar_contribuicao_unica_alerta() FROM PUBLIC, anon, authenticated;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'rls_auto_enable'
      AND pg_get_function_identity_arguments(p.oid) = ''
  ) THEN
    REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;
  END IF;
END
$$;

-- 2. Revogação de privilégios residuais perigosos em public
REVOKE TRUNCATE, TRIGGER, REFERENCES ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE TRUNCATE, TRIGGER, REFERENCES ON TABLES FROM anon, authenticated;

-- 3. Hardening do Supabase Storage (bloqueio de listagem pública + limites de tamanho e MIME)
DROP POLICY IF EXISTS "Leitura pública de anexos de feedback" ON storage.objects;

UPDATE storage.buckets
SET
  file_size_limit = 26214400,
  allowed_mime_types = ARRAY[
    'image/png',
    'image/webp',
    'image/jpeg',
    'application/octet-stream'
  ]
WHERE id = 'feedback_anexos';

UPDATE storage.buckets
SET
  file_size_limit = 2097152,
  allowed_mime_types = ARRAY[
    'image/webp',
    'image/png',
    'image/jpeg'
  ]
WHERE id = 'avatars';

-- 4. Otimização auth_rls_initplan em 11 políticas RLS (avaliação única por consulta via InitPlan)
DO $$
BEGIN
  IF to_regclass('public.auditoria_sessoes_previa') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Usuarios podem visualizar suas proprias sessoes de previa"
      ON public.auditoria_sessoes_previa;
    CREATE POLICY "Usuarios podem visualizar suas proprias sessoes de previa"
      ON public.auditoria_sessoes_previa
      FOR SELECT
      TO authenticated
      USING (
        (usuario_email = ((SELECT auth.jwt()) ->> 'email'::text))
        OR (usuario_id = (SELECT auth.uid()))
      );
  END IF;

  IF to_regclass('public.cadenas') IS NOT NULL THEN
    DROP POLICY IF EXISTS "cadenas_proprio_usuario" ON public.cadenas;
    CREATE POLICY "cadenas_proprio_usuario"
      ON public.cadenas
      FOR ALL
      TO authenticated
      USING (
        ((SELECT auth.uid()) = user_id)
        AND EXISTS (
          SELECT 1
          FROM public.perfis p
          WHERE p.user_id = (SELECT auth.uid())
            AND p.exclusao_agendada_em IS NULL
        )
      )
      WITH CHECK (
        ((SELECT auth.uid()) = user_id)
        AND EXISTS (
          SELECT 1
          FROM public.perfis p
          WHERE p.user_id = (SELECT auth.uid())
            AND p.exclusao_agendada_em IS NULL
        )
      );
  END IF;

  IF to_regclass('public.feedback_diagnosticos') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Membros da equipe Aresta podem consultar diagnosticos"
      ON public.feedback_diagnosticos;
    CREATE POLICY "Membros da equipe Aresta podem consultar diagnosticos"
      ON public.feedback_diagnosticos
      FOR SELECT
      TO authenticated
      USING (
        (((SELECT auth.jwt()) ->> 'role'::text) = 'service_role'::text)
        OR ((((SELECT auth.jwt()) -> 'app_metadata'::text) ->> 'equipe_aresta'::text)::boolean = true)
        OR (((SELECT auth.jwt()) ->> 'email'::text) LIKE '%@aresta.climb'::text)
      );
  END IF;

  IF to_regclass('public.interacoes_comunidade') IS NOT NULL THEN
    DROP POLICY IF EXISTS "interacoes_comunidade_atualizacao_proprio_autor"
      ON public.interacoes_comunidade;
    CREATE POLICY "interacoes_comunidade_atualizacao_proprio_autor"
      ON public.interacoes_comunidade
      FOR UPDATE
      TO authenticated
      USING (
        (tipo = ANY (ARRAY['COMENTARIO'::text, 'ALERTA_SEGURANCA'::text]))
        AND EXISTS (
          SELECT 1
          FROM public.perfis p
          WHERE p.user_id = (SELECT auth.uid())
            AND p.autor_id_publico::text = interacoes_comunidade.autor_id_publico::text
            AND p.exclusao_agendada_em IS NULL
        )
      )
      WITH CHECK (
        (tipo = ANY (ARRAY['COMENTARIO'::text, 'ALERTA_SEGURANCA'::text]))
        AND EXISTS (
          SELECT 1
          FROM public.perfis p
          WHERE p.user_id = (SELECT auth.uid())
            AND p.autor_id_publico::text = interacoes_comunidade.autor_id_publico::text
            AND p.exclusao_agendada_em IS NULL
        )
      );

    DROP POLICY IF EXISTS "interacoes_comunidade_exclusao_proprio_autor"
      ON public.interacoes_comunidade;
    CREATE POLICY "interacoes_comunidade_exclusao_proprio_autor"
      ON public.interacoes_comunidade
      FOR DELETE
      TO authenticated
      USING (
        (tipo = ANY (ARRAY['COMENTARIO'::text, 'ALERTA_SEGURANCA'::text]))
        AND EXISTS (
          SELECT 1
          FROM public.perfis p
          WHERE p.user_id = (SELECT auth.uid())
            AND p.autor_id_publico::text = interacoes_comunidade.autor_id_publico::text
            AND p.exclusao_agendada_em IS NULL
        )
      );

    DROP POLICY IF EXISTS "interacoes_comunidade_insercao_autenticada"
      ON public.interacoes_comunidade;
    CREATE POLICY "interacoes_comunidade_insercao_autenticada"
      ON public.interacoes_comunidade
      FOR INSERT
      TO authenticated
      WITH CHECK (
        EXISTS (
          SELECT 1
          FROM public.perfis p
          WHERE p.user_id = (SELECT auth.uid())
            AND p.autor_id_publico::text = interacoes_comunidade.autor_id_publico::text
            AND p.exclusao_agendada_em IS NULL
        )
      );

    DROP POLICY IF EXISTS "interacoes_comunidade_leitura_proprio_autor"
      ON public.interacoes_comunidade;
    CREATE POLICY "interacoes_comunidade_leitura_proprio_autor"
      ON public.interacoes_comunidade
      FOR SELECT
      TO authenticated
      USING (
        (
          EXISTS (
            SELECT 1
            FROM public.perfis p
            WHERE p.user_id = (SELECT auth.uid())
              AND p.autor_id_publico::text = interacoes_comunidade.autor_id_publico::text
              AND p.exclusao_agendada_em IS NULL
          )
          AND NOT (
            tipo = 'CONFIRMACAO_ALERTA'::text
            AND alerta_ativo = true
            AND interno.alerta_exclusivo_de_autor_em_carencia(alerta_alvo_uid)
          )
        )
        OR (
          tipo = 'CONFIRMACAO_ALERTA'::text
          AND interno.alerta_criado_pelo_usuario(alerta_alvo_uid, (SELECT auth.uid()))
          AND (alerta_ativo = false OR NOT interno.autor_em_carencia(autor_id_publico))
        )
      );
  END IF;

  IF to_regclass('public.perfis') IS NOT NULL THEN
    DROP POLICY IF EXISTS "perfis_atualizacao_proprio_usuario" ON public.perfis;
    CREATE POLICY "perfis_atualizacao_proprio_usuario"
      ON public.perfis
      FOR UPDATE
      TO authenticated
      USING (
        ((SELECT auth.uid()) = user_id)
        AND (exclusao_agendada_em IS NULL)
      )
      WITH CHECK (
        ((SELECT auth.uid()) = user_id)
        AND (exclusao_agendada_em IS NULL)
      );

    DROP POLICY IF EXISTS "perfis_insercao_proprio_usuario" ON public.perfis;
    CREATE POLICY "perfis_insercao_proprio_usuario"
      ON public.perfis
      FOR INSERT
      TO authenticated
      WITH CHECK (
        ((SELECT auth.uid()) = user_id)
        AND (exclusao_agendada_em IS NULL)
      );

    DROP POLICY IF EXISTS "perfis_leitura_proprio_usuario" ON public.perfis;
    CREATE POLICY "perfis_leitura_proprio_usuario"
      ON public.perfis
      FOR SELECT
      TO authenticated
      USING ((SELECT auth.uid()) = user_id);
  END IF;

  IF to_regclass('public.sugestoes_branches') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Usuarios podem visualizar suas proprias sugestoes"
      ON public.sugestoes_branches;
    CREATE POLICY "Usuarios podem visualizar suas proprias sugestoes"
      ON public.sugestoes_branches
      FOR SELECT
      TO authenticated
      USING (
        (author_email = ((SELECT auth.jwt()) ->> 'email'::text))
        OR (author_id = (SELECT auth.uid()))
      );
  END IF;
END
$$;

-- 5. Higiene de índices em public.sugestoes_branches
DROP INDEX IF EXISTS public.idx_sugestoes_branches_branch_name;

DO $$
BEGIN
  IF to_regclass('public.sugestoes_branches') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_sugestoes_branches_author_id
      ON public.sugestoes_branches (author_id);
  END IF;
END
$$;

-- 6. Realocação de pg_net para fora do schema public (extrelocatable = false exige recriação)
CREATE SCHEMA IF NOT EXISTS extensions;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_extension e
    JOIN pg_namespace n ON n.oid = e.extnamespace
    WHERE e.extname = 'pg_net'
      AND n.nspname = 'public'
  ) THEN
    DROP EXTENSION pg_net;
    CREATE EXTENSION pg_net WITH SCHEMA extensions;
  END IF;
END
$$;
