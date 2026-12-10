-- SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
-- SPDX-License-Identifier: MPL-2.0
-- ============================================================================
-- ARESTA CLIMB — UNIFICAÇÃO DE public.perfis, CLUBE/ASSOCIAÇÃO E ONBOARDING EXPLÍCITO
-- ============================================================================
-- Implementa:
--   1. Adição idempotente da coluna opcional `clube_associacao VARCHAR(160)` em `public.perfis`.
--   2. Remoção do gatilho automático `trg_auth_users_criar_perfil`, da função
--      `public.criar_perfil_automatico_novo_usuario()` e do `DEFAULT 'Escalador Aresta'`
--      em `public.perfis.autor_nome_publico` (Princípios VIII e XI: zero defaults fictícios;
--      a ausência de linha em `public.perfis` sinaliza primeiro login pendente de onboarding).
--   3. Descontinuação das políticas do bucket legado `avatars` no Supabase Storage
--      (substituído pelo Cloudflare R2 `aresta-serving` sob `perfil/{autor_id_publico}/avatar.webp`),
--      atualizando `public.excluir_minha_conta()`.
-- ============================================================================

-- 1. Coluna opcional clube_associacao (máximo 160 caracteres, sem string vazia em branco)
ALTER TABLE public.perfis
    ADD COLUMN IF NOT EXISTS clube_associacao VARCHAR(160);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'chk_perfis_clube_associacao_valida'
          AND conrelid = 'public.perfis'::regclass
    ) THEN
        ALTER TABLE public.perfis
            ADD CONSTRAINT chk_perfis_clube_associacao_valida
            CHECK (
                clube_associacao IS NULL
                OR (
                    char_length(btrim(clube_associacao)) > 0
                    AND char_length(clube_associacao) <= 160
                )
            );
    END IF;
END
$$;

COMMENT ON COLUMN public.perfis.clube_associacao IS
    'Federação, associação de acesso ou clube de escalada opcional informado pelo titular (NULL quando não associado).';

-- 2. Remoção de criação automática com 'Escalador Aresta' (onboarding explícito obrigatório no 1º login)
DROP TRIGGER IF EXISTS trg_auth_users_criar_perfil ON auth.users;
DROP FUNCTION IF EXISTS public.criar_perfil_automatico_novo_usuario();

ALTER TABLE public.perfis
    ALTER COLUMN autor_nome_publico DROP DEFAULT;

COMMENT ON TABLE public.perfis IS
    'Identidade esportiva pública unificada do ecossistema Aresta (aresta_app, fixalog e aresta_db), vinculando auth.users ao NanoID 14c público, nome de exibição livre, avatar no R2 e clube/associação opcional.';

-- 3. Remoção das políticas do bucket legado `avatars` no Supabase Storage e atualização da RPC de exclusão
DROP POLICY IF EXISTS "avatars_leitura_publica" ON storage.objects;
DROP POLICY IF EXISTS "avatars_escrita_proprio_usuario" ON storage.objects;

CREATE OR REPLACE FUNCTION public.excluir_minha_conta()
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, storage
AS $$
DECLARE
    uid_autenticado UUID := auth.uid();
BEGIN
    IF uid_autenticado IS NULL THEN
        RAISE EXCEPTION 'Sessão inválida: é necessário estar autenticado para excluir a conta.'
            USING ERRCODE = '42501';
    END IF;

    -- Limpa eventuais objetos residuais do bucket legado `avatars`, caso ainda existam
    DELETE FROM storage.objects
    WHERE bucket_id = 'avatars'
      AND (storage.foldername(name))[1] = uid_autenticado::text;

    -- Exclui o usuário em auth.users disparando ON DELETE CASCADE em public.perfis e public.cadenas
    -- (a mídia pública em `serving.arestaclimb.com/perfil/{autor_id_publico}/*` é removida previamente no R2).
    DELETE FROM auth.users
    WHERE id = uid_autenticado;
END;
$$;

COMMENT ON FUNCTION public.excluir_minha_conta() IS
    'Exclui irreversivelmente a conta autenticada (auth.users, public.perfis e public.cadenas) após limpeza prévia da mídia do usuário no Cloudflare R2, conforme LGPD e Apple Guideline 5.1.1(v).';

REVOKE ALL ON FUNCTION public.excluir_minha_conta() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.excluir_minha_conta() TO authenticated, service_role;
