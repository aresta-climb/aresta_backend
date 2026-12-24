-- SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
-- SPDX-License-Identifier: MPL-2.0
-- ============================================================================
-- ARESTA CLIMB — COMUNIDADE ABERTA (ODbL 1.0) EM DINAMICO.ARESTACLIMB.COM
-- E ORQUESTRADOR DINÂMICO UNIFICADO (PEA-0037)
-- ============================================================================
-- Implementa em corte limpo:
--   1. Remoção ordenada de políticas, triggers, funções e índices legados de
--      `public.fila_interacoes` (incluindo dependências sobre `status`) antes do
--      `DROP COLUMN status`.
--   2. Renomeação para `public.interacoes_comunidade` com `pico_id VARCHAR(128)`
--      obrigatório (`id_slug` canônico `^[A-Za-z0-9_-]{1,128}$`) e imutável.
--   3. Revogação integral de acesso `anon` e restrição de `SELECT` autenticado
--      exclusivamente às próprias linhas do titular ativo e a confirmações sobre
--      alertas criados pelo titular (`Meus Alertas`), usando helpers `SECURITY DEFINER`
--      no schema privado `interno` sem recursão RLS.
--   4. Tabela privada `public.picos_comunidade_pendentes` (`service_role` apenas)
--      alimentada por triggers leves em `interacoes_comunidade`, `perfis` e pela
--      RPC `public.purgar_conta_agendada(UUID)`.
--   5. Substituição do `pg_cron` legado de `sincronizar-clima-picos` pelo job
--      `atualizar-dados-dinamicos-10m` (`3-59/10 * * * *`) via Supabase Vault.
-- ============================================================================

-- ============================================================================
-- 1. LIMPEZA DE DEPENDÊNCIAS LEGADAS DE `fila_interacoes` E `status`
-- ============================================================================

DROP POLICY IF EXISTS "fila_interacoes_leitura" ON public.fila_interacoes;
DROP POLICY IF EXISTS "fila_interacoes_leitura_publica" ON public.fila_interacoes;
DROP POLICY IF EXISTS "fila_interacoes_insercao" ON public.fila_interacoes;
DROP POLICY IF EXISTS "fila_interacoes_insercao_autenticada" ON public.fila_interacoes;
DROP POLICY IF EXISTS "fila_interacoes_atualizacao_proprio_autor" ON public.fila_interacoes;
DROP POLICY IF EXISTS "fila_interacoes_exclusao_proprio_autor" ON public.fila_interacoes;
DROP POLICY IF EXISTS "fila_interacoes_seguranca_anonima" ON public.fila_interacoes;

DROP TRIGGER IF EXISTS trg_fila_hidratar_avatar ON public.fila_interacoes;
DROP TRIGGER IF EXISTS trg_fila_validar_contribuicao_unica_alerta ON public.fila_interacoes;
DROP TRIGGER IF EXISTS trg_fila_proteger_campos_imutaveis ON public.fila_interacoes;

DROP FUNCTION IF EXISTS public.hidratar_avatar_fila_interacoes();
DROP FUNCTION IF EXISTS public.proteger_campos_imutaveis_fila_interacoes();

DROP INDEX IF EXISTS public.idx_fila_pendentes;
DROP INDEX IF EXISTS public.idx_fila_escalada_pendentes;
DROP INDEX IF EXISTS public.idx_fila_autor_pendentes;
DROP INDEX IF EXISTS public.idx_fila_confirmacao_positiva_unica_por_autor;
DROP INDEX IF EXISTS public.idx_fila_alerta_seguranca_por_uid;

ALTER TABLE public.fila_interacoes
    DROP CONSTRAINT IF EXISTS chk_fila_status;

-- ============================================================================
-- 2. CORTE LIMPO: `public.interacoes_comunidade` COM `pico_id` OBRIGATÓRIO
-- ============================================================================

ALTER TABLE public.fila_interacoes
    RENAME TO interacoes_comunidade;

ALTER TABLE public.interacoes_comunidade
    ADD COLUMN IF NOT EXISTS pico_id VARCHAR(128);

-- Camada comunitária ainda não lançada em produção (PEA-0037 §7): remove linhas
-- legadas de desenvolvimento sem `pico_id` antes de aplicar NOT NULL + CHECK.
DELETE FROM public.interacoes_comunidade
WHERE pico_id IS NULL OR btrim(pico_id) = '';

ALTER TABLE public.interacoes_comunidade
    ALTER COLUMN pico_id SET NOT NULL;

ALTER TABLE public.interacoes_comunidade
    DROP CONSTRAINT IF EXISTS chk_interacoes_pico_id;

ALTER TABLE public.interacoes_comunidade
    ADD CONSTRAINT chk_interacoes_pico_id
    CHECK (pico_id ~ '^[A-Za-z0-9_-]{1,128}$');

ALTER TABLE public.interacoes_comunidade
    DROP COLUMN IF EXISTS status;

COMMENT ON TABLE public.interacoes_comunidade IS
    'Fonte viva de votos de grau, comentários de beta e alertas de segurança publicados em dinamico.arestaclimb.com sob ODbL 1.0 (PEA-0037).';

COMMENT ON COLUMN public.interacoes_comunidade.pico_id IS
    'Identificador canônico id_slug do pico (ResumoCroqui.id, ^[A-Za-z0-9_-]{1,128}$), idêntico a ComunidadePico.pico_id.';

-- Índices limpos sem referência à coluna obsoleta `status`
CREATE INDEX IF NOT EXISTS idx_interacoes_comunidade_pico_id
    ON public.interacoes_comunidade(pico_id, criado_em ASC, id ASC);

CREATE INDEX IF NOT EXISTS idx_interacoes_comunidade_escalada_criado
    ON public.interacoes_comunidade(escalada_uid, criado_em ASC);

CREATE INDEX IF NOT EXISTS idx_interacoes_comunidade_autor_id
    ON public.interacoes_comunidade(autor_id_publico, criado_em DESC);

CREATE INDEX IF NOT EXISTS idx_interacoes_alerta_seguranca_por_uid
    ON public.interacoes_comunidade(alerta_alvo_uid, autor_id_publico)
    WHERE tipo = 'ALERTA_SEGURANCA';

CREATE INDEX IF NOT EXISTS idx_interacoes_alerta_alvo
    ON public.interacoes_comunidade(alerta_alvo_uid)
    WHERE alerta_alvo_uid IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_interacoes_confirmacao_positiva_unica_por_autor
    ON public.interacoes_comunidade(alerta_alvo_uid, autor_id_publico)
    WHERE tipo = 'CONFIRMACAO_ALERTA'
      AND alerta_ativo = true;

-- ============================================================================
-- 3. FUNÇÕES AUXILIARES `interno.*` E TRIGGERS EM `public.interacoes_comunidade`
-- ============================================================================

-- Endurece permissões de `interno.autor_em_carencia` (remove acesso de `anon`)
REVOKE ALL ON FUNCTION interno.autor_em_carencia(VARCHAR) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION interno.autor_em_carencia(VARCHAR) TO authenticated, service_role;

-- Recria helper de alertas em carência apontando para `public.interacoes_comunidade`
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
            FROM public.interacoes_comunidade a
            JOIN public.perfis p ON p.autor_id_publico = a.autor_id_publico
            WHERE a.tipo = 'ALERTA_SEGURANCA'
              AND a.alerta_alvo_uid = p_alerta_uid
              AND p.exclusao_agendada_em IS NOT NULL
        )
        AND NOT EXISTS (
            SELECT 1
            FROM public.interacoes_comunidade a
            LEFT JOIN public.perfis p ON p.autor_id_publico = a.autor_id_publico
            WHERE a.tipo = 'ALERTA_SEGURANCA'
              AND a.alerta_alvo_uid = p_alerta_uid
              AND (p.user_id IS NULL OR p.exclusao_agendada_em IS NULL)
        );
$$;

REVOKE ALL ON FUNCTION interno.alerta_exclusivo_de_autor_em_carencia(VARCHAR) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION interno.alerta_exclusivo_de_autor_em_carencia(VARCHAR) TO authenticated, service_role;

-- Helper `SECURITY DEFINER` sem recursão RLS para liberar confirmações em alertas do próprio titular ("Meus Alertas")
CREATE OR REPLACE FUNCTION interno.alerta_criado_pelo_usuario(
    p_alerta_uid VARCHAR(14),
    p_user_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT
        p_alerta_uid IS NOT NULL
        AND p_user_id IS NOT NULL
        AND EXISTS (
            SELECT 1
            FROM public.interacoes_comunidade a
            JOIN public.perfis p ON p.autor_id_publico = a.autor_id_publico
            WHERE a.tipo = 'ALERTA_SEGURANCA'
              AND a.alerta_alvo_uid = p_alerta_uid
              AND p.user_id = p_user_id
              AND p.exclusao_agendada_em IS NULL
        );
$$;

REVOKE ALL ON FUNCTION interno.alerta_criado_pelo_usuario(VARCHAR, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION interno.alerta_criado_pelo_usuario(VARCHAR, UUID) TO authenticated, service_role;

-- Hidratação automática da foto pública do autor na inserção
CREATE OR REPLACE FUNCTION public.hidratar_avatar_interacoes_comunidade()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF NEW.autor_avatar_url IS NULL OR char_length(btrim(NEW.autor_avatar_url)) = 0 THEN
        SELECT p.avatar_url
        INTO NEW.autor_avatar_url
        FROM public.perfis p
        WHERE p.autor_id_publico = NEW.autor_id_publico
        LIMIT 1;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_interacoes_hidratar_avatar ON public.interacoes_comunidade;
CREATE TRIGGER trg_interacoes_hidratar_avatar
    BEFORE INSERT ON public.interacoes_comunidade
    FOR EACH ROW
    EXECUTE FUNCTION public.hidratar_avatar_interacoes_comunidade();

-- Validação semântica de unicidade de alertas e +1 (SECURITY DEFINER para enxergar encerramentos sob RLS restritiva)
CREATE OR REPLACE FUNCTION public.validar_contribuicao_unica_alerta()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF NEW.tipo = 'CONFIRMACAO_ALERTA'
       AND NEW.alerta_ativo = true THEN
        IF EXISTS (
            SELECT 1
            FROM public.interacoes_comunidade a
            WHERE a.tipo = 'ALERTA_SEGURANCA'
              AND a.alerta_alvo_uid = NEW.alerta_alvo_uid
              AND a.autor_id_publico = NEW.autor_id_publico
        ) THEN
            RAISE EXCEPTION 'O autor que criou o alerta já contabiliza sua confirmação inicial.'
                USING ERRCODE = '23505';
        END IF;
    ELSIF NEW.tipo = 'ALERTA_SEGURANCA' THEN
        IF EXISTS (
            SELECT 1
            FROM public.interacoes_comunidade a
            WHERE a.id <> NEW.id
              AND a.tipo = 'ALERTA_SEGURANCA'
              AND a.escalada_uid = NEW.escalada_uid
              AND a.categoria_alerta = NEW.categoria_alerta
              AND a.autor_id_publico = NEW.autor_id_publico
              AND NOT EXISTS (
                  SELECT 1
                  FROM public.interacoes_comunidade r
                  WHERE r.tipo = 'CONFIRMACAO_ALERTA'
                    AND r.alerta_alvo_uid = a.alerta_alvo_uid
                    AND r.alerta_ativo = false
                    AND r.criado_em >= a.criado_em
              )
        ) THEN
            RAISE EXCEPTION 'Este perfil já possui um alerta ativo nesta categoria para esta via.'
                USING ERRCODE = '23505';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_interacoes_validar_contribuicao_unica_alerta ON public.interacoes_comunidade;
CREATE TRIGGER trg_interacoes_validar_contribuicao_unica_alerta
    BEFORE INSERT OR UPDATE OF categoria_alerta ON public.interacoes_comunidade
    FOR EACH ROW
    EXECUTE FUNCTION public.validar_contribuicao_unica_alerta();

-- Imutabilidade de colunas de identidade/estrutura (incluindo `pico_id`, sem `status`)
CREATE OR REPLACE FUNCTION public.proteger_campos_imutaveis_interacoes()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
    IF current_user NOT IN ('service_role', 'postgres') THEN
        IF NEW.id <> OLD.id
           OR NEW.autor_id_publico <> OLD.autor_id_publico
           OR NEW.pico_id <> OLD.pico_id
           OR NEW.escalada_uid <> OLD.escalada_uid
           OR NEW.tipo <> OLD.tipo
           OR COALESCE(NEW.alerta_alvo_uid, '') <> COALESCE(OLD.alerta_alvo_uid, '')
           OR NEW.criado_em <> OLD.criado_em THEN
            RAISE EXCEPTION 'Não é permitido alterar metadados imutáveis da interação.'
                USING ERRCODE = '42501';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_interacoes_proteger_campos_imutaveis ON public.interacoes_comunidade;
CREATE TRIGGER trg_interacoes_proteger_campos_imutaveis
    BEFORE UPDATE ON public.interacoes_comunidade
    FOR EACH ROW
    EXECUTE FUNCTION public.proteger_campos_imutaveis_interacoes();

-- ============================================================================
-- 4. FECHAMENTO DE `anon` E RLS ESTRITA ("MEUS ALERTAS") EM `interacoes_comunidade`
-- ============================================================================

REVOKE ALL ON public.interacoes_comunidade FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.interacoes_comunidade TO authenticated;
GRANT ALL ON public.interacoes_comunidade TO service_role;

ALTER TABLE public.interacoes_comunidade ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "interacoes_comunidade_leitura_proprio_autor" ON public.interacoes_comunidade;
DROP POLICY IF EXISTS "interacoes_comunidade_insercao_autenticada" ON public.interacoes_comunidade;
DROP POLICY IF EXISTS "interacoes_comunidade_atualizacao_proprio_autor" ON public.interacoes_comunidade;
DROP POLICY IF EXISTS "interacoes_comunidade_exclusao_proprio_autor" ON public.interacoes_comunidade;

-- SELECT restrito ao titular autenticado ativo:
-- (a) próprias linhas do titular (ocultando +1 sobre alerta exclusivo de autor em carência);
-- (b) confirmações/encerramentos de terceiros sobre alertas criados pelo titular ("Meus Alertas").
CREATE POLICY "interacoes_comunidade_leitura_proprio_autor" ON public.interacoes_comunidade
    FOR SELECT
    TO authenticated
    USING (
        (
            EXISTS (
                SELECT 1
                FROM public.perfis p
                WHERE p.user_id = auth.uid()
                  AND p.autor_id_publico = interacoes_comunidade.autor_id_publico
                  AND p.exclusao_agendada_em IS NULL
            )
            AND NOT (
                tipo = 'CONFIRMACAO_ALERTA'
                AND alerta_ativo = true
                AND interno.alerta_exclusivo_de_autor_em_carencia(alerta_alvo_uid)
            )
        )
        OR (
            tipo = 'CONFIRMACAO_ALERTA'
            AND interno.alerta_criado_pelo_usuario(alerta_alvo_uid, auth.uid())
            AND (
                alerta_ativo = false
                OR NOT interno.autor_em_carencia(autor_id_publico)
            )
        )
    );

CREATE POLICY "interacoes_comunidade_insercao_autenticada" ON public.interacoes_comunidade
    FOR INSERT
    TO authenticated
    WITH CHECK (
        EXISTS (
            SELECT 1
            FROM public.perfis p
            WHERE p.user_id = auth.uid()
              AND p.autor_id_publico = interacoes_comunidade.autor_id_publico
              AND p.exclusao_agendada_em IS NULL
        )
    );

CREATE POLICY "interacoes_comunidade_atualizacao_proprio_autor" ON public.interacoes_comunidade
    FOR UPDATE
    TO authenticated
    USING (
        tipo IN ('COMENTARIO', 'ALERTA_SEGURANCA')
        AND EXISTS (
            SELECT 1
            FROM public.perfis p
            WHERE p.user_id = auth.uid()
              AND p.autor_id_publico = interacoes_comunidade.autor_id_publico
              AND p.exclusao_agendada_em IS NULL
        )
    )
    WITH CHECK (
        tipo IN ('COMENTARIO', 'ALERTA_SEGURANCA')
        AND EXISTS (
            SELECT 1
            FROM public.perfis p
            WHERE p.user_id = auth.uid()
              AND p.autor_id_publico = interacoes_comunidade.autor_id_publico
              AND p.exclusao_agendada_em IS NULL
        )
    );

CREATE POLICY "interacoes_comunidade_exclusao_proprio_autor" ON public.interacoes_comunidade
    FOR DELETE
    TO authenticated
    USING (
        tipo IN ('COMENTARIO', 'ALERTA_SEGURANCA')
        AND EXISTS (
            SELECT 1
            FROM public.perfis p
            WHERE p.user_id = auth.uid()
              AND p.autor_id_publico = interacoes_comunidade.autor_id_publico
              AND p.exclusao_agendada_em IS NULL
        )
    );

-- ============================================================================
-- 5. TABELA PRIVADA `public.picos_comunidade_pendentes` E TRIGGERS DE MARCAÇÃO
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.picos_comunidade_pendentes (
    pico_id VARCHAR(128) PRIMARY KEY
        CONSTRAINT chk_picos_comunidade_pendentes_pico_id CHECK (pico_id ~ '^[A-Za-z0-9_-]{1,128}$'),
    marcado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.picos_comunidade_pendentes IS
    'Fila leve de picos alterados aguardando republicação em dinamico.arestaclimb.com/v1/picos/{pico_id}/comunidade.{binarypb,yaml} (service_role).';

CREATE INDEX IF NOT EXISTS idx_picos_comunidade_pendentes_marcado_em
    ON public.picos_comunidade_pendentes(marcado_em ASC);

ALTER TABLE public.picos_comunidade_pendentes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.picos_comunidade_pendentes FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.picos_comunidade_pendentes TO service_role;

CREATE OR REPLACE FUNCTION interno.marcar_pico_comunidade_pendente_interacao()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        INSERT INTO public.picos_comunidade_pendentes (pico_id, marcado_em)
        VALUES (OLD.pico_id, now())
        ON CONFLICT (pico_id) DO UPDATE SET marcado_em = now();
        RETURN OLD;
    END IF;

    INSERT INTO public.picos_comunidade_pendentes (pico_id, marcado_em)
    VALUES (NEW.pico_id, now())
    ON CONFLICT (pico_id) DO UPDATE SET marcado_em = now();

    IF TG_OP = 'UPDATE' AND OLD.pico_id IS DISTINCT FROM NEW.pico_id THEN
        INSERT INTO public.picos_comunidade_pendentes (pico_id, marcado_em)
        VALUES (OLD.pico_id, now())
        ON CONFLICT (pico_id) DO UPDATE SET marcado_em = now();
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION interno.marcar_pico_comunidade_pendente_interacao() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_interacoes_marcar_pico_pendente ON public.interacoes_comunidade;
CREATE TRIGGER trg_interacoes_marcar_pico_pendente
    AFTER INSERT OR UPDATE OR DELETE ON public.interacoes_comunidade
    FOR EACH ROW
    EXECUTE FUNCTION interno.marcar_pico_comunidade_pendente_interacao();

CREATE OR REPLACE FUNCTION interno.marcar_picos_comunidade_pendentes_perfil()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF NEW.autor_nome_publico IS DISTINCT FROM OLD.autor_nome_publico
       OR NEW.avatar_url IS DISTINCT FROM OLD.avatar_url
       OR NEW.exclusao_agendada_em IS DISTINCT FROM OLD.exclusao_agendada_em THEN
        INSERT INTO public.picos_comunidade_pendentes (pico_id, marcado_em)
        SELECT DISTINCT i.pico_id, now()
        FROM public.interacoes_comunidade i
        WHERE i.autor_id_publico = NEW.autor_id_publico
        ON CONFLICT (pico_id) DO UPDATE SET marcado_em = now();
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION interno.marcar_picos_comunidade_pendentes_perfil() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_perfis_marcar_picos_comunidade_pendentes ON public.perfis;
CREATE TRIGGER trg_perfis_marcar_picos_comunidade_pendentes
    AFTER UPDATE OF autor_nome_publico, avatar_url, exclusao_agendada_em ON public.perfis
    FOR EACH ROW
    EXECUTE FUNCTION interno.marcar_picos_comunidade_pendentes_perfil();

-- Backfill inicial idempotente para picos já populados
INSERT INTO public.picos_comunidade_pendentes (pico_id, marcado_em)
SELECT DISTINCT pico_id, now()
FROM public.interacoes_comunidade
ON CONFLICT (pico_id) DO UPDATE SET marcado_em = now();

-- ============================================================================
-- 6. ATUALIZAÇÃO DE `public.purgar_conta_agendada(UUID)` PARA `interacoes_comunidade`
-- ============================================================================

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
    FROM public.interacoes_comunidade a
    WHERE a.autor_id_publico = v_autor_id
      AND a.tipo = 'ALERTA_SEGURANCA'
      AND a.alerta_alvo_uid IS NOT NULL
      AND NOT EXISTS (
          SELECT 1
          FROM public.interacoes_comunidade outro
          WHERE outro.tipo = 'ALERTA_SEGURANCA'
            AND outro.alerta_alvo_uid = a.alerta_alvo_uid
            AND outro.autor_id_publico <> v_autor_id
      );

    -- (a.1) Marca todos os picos afetados em picos_comunidade_pendentes ANTES da remoção/desvinculação
    INSERT INTO public.picos_comunidade_pendentes (pico_id, marcado_em)
    SELECT DISTINCT i.pico_id, now()
    FROM public.interacoes_comunidade i
    WHERE i.autor_id_publico = v_autor_id
       OR (
           cardinality(v_alertas_exclusivos) > 0
           AND i.alerta_alvo_uid = ANY(v_alertas_exclusivos)
       )
    ON CONFLICT (pico_id) DO UPDATE SET marcado_em = now();

    -- (b) Remove todas as confirmações (inclusive de terceiros) sobre alertas exclusivos do excluído
    IF cardinality(v_alertas_exclusivos) > 0 THEN
        DELETE FROM public.interacoes_comunidade
        WHERE tipo = 'CONFIRMACAO_ALERTA'
          AND alerta_alvo_uid = ANY(v_alertas_exclusivos);
    END IF;

    -- (c) Desvincula apenas eventos técnicos alerta_ativo = false em alertas de terceiros
    UPDATE public.interacoes_comunidade
    SET autor_id_publico = '00000000000000',
        autor_nome_publico = 'Sistema',
        autor_avatar_url = NULL
    WHERE autor_id_publico = v_autor_id
      AND tipo = 'CONFIRMACAO_ALERTA'
      AND alerta_ativo = false;

    -- (d) Remove 100% das demais interações do autor excluído (votos, comentários, alertas e +1s)
    DELETE FROM public.interacoes_comunidade
    WHERE autor_id_publico = v_autor_id;

    -- (e) Remove o usuário em auth.users disparando ON DELETE CASCADE em public.perfis e public.cadenas
    DELETE FROM auth.users
    WHERE id = p_user_id;

    RETURN TRUE;
END;
$$;

COMMENT ON FUNCTION public.purgar_conta_agendada(UUID) IS
    'Executa a purga transacional definitiva (service_role) de conta com carência vencida, marcando picos em picos_comunidade_pendentes e preservando encerramentos de alertas alheios desvinculados (PEA-0036 + PEA-0037).';

REVOKE ALL ON FUNCTION public.purgar_conta_agendada(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purgar_conta_agendada(UUID) TO service_role;

-- ============================================================================
-- 7. SUBSTITUIÇÃO DO `pg_cron` PARA `atualizar-dados-dinamicos` (`3-59/10 * * * *`)
-- ============================================================================

CREATE OR REPLACE FUNCTION interno.disparar_atualizar_dados_dinamicos()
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
        url := rtrim(btrim(v_supabase_url), '/') || '/functions/v1/atualizar-dados-dinamicos',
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

REVOKE ALL ON FUNCTION interno.disparar_atualizar_dados_dinamicos() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION interno.disparar_atualizar_dados_dinamicos() TO service_role;

DO $cron$
BEGIN
    PERFORM cron.unschedule(jobid)
    FROM cron.job
    WHERE jobname IN (
        'sincronizar-clima-altimetria-picos-30m',
        'sincronizar-clima-altimetria-picos-10m',
        'atualizar-dados-dinamicos-10m'
    )
       OR command LIKE '%sincronizar-clima-picos%';

    PERFORM cron.schedule(
        'atualizar-dados-dinamicos-10m',
        '3-59/10 * * * *',
        'SELECT interno.disparar_atualizar_dados_dinamicos();'
    );
END
$cron$;
