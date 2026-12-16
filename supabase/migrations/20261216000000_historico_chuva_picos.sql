-- SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
-- SPDX-License-Identifier: MPL-2.0
--
-- PEA-0015 (Etapa 1): histórico diário de chuva medida por pluviômetro e novos campos
-- observados no estado de clima (acumulado de 24 h e picos sob célula de radar).
-- Contrato: aresta_api/openapi/clima.yaml (versão 1.1.0).


-- ============================================================================
-- 1. HISTÓRICO DIÁRIO OBSERVADO POR PICO (UM REGISTRO POR PICO E DIA CIVIL)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.historico_chuva_picos (
    pico_id TEXT NOT NULL,
    data DATE NOT NULL,
    status TEXT NOT NULL,
    mm NUMERIC(6, 1),
    estacao_id INTEGER,
    estacao_nome TEXT,
    distancia_km NUMERIC(5, 1),
    leitura_em TIMESTAMPTZ,
    registrado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT pk_historico_chuva_picos PRIMARY KEY (pico_id, data),
    CONSTRAINT chk_historico_chuva_status_valido
        CHECK (status IN ('medido', 'sem_medicao', 'sem_pluviometro')),
    -- Dias não medidos nunca recebem 0 mm: `mm` só existe (e é obrigatório) quando medido
    CONSTRAINT chk_historico_chuva_mm_somente_medido
        CHECK (
            (status = 'medido' AND mm IS NOT NULL AND mm >= 0 AND leitura_em IS NOT NULL)
            OR (status <> 'medido' AND mm IS NULL)
        )
);

CREATE INDEX IF NOT EXISTS idx_historico_chuva_picos_data
    ON public.historico_chuva_picos (data);

ALTER TABLE public.historico_chuva_picos ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS leitura_publica_historico_chuva_picos ON public.historico_chuva_picos;
CREATE POLICY leitura_publica_historico_chuva_picos
    ON public.historico_chuva_picos
    FOR SELECT
    TO anon, authenticated
    USING (true);

REVOKE INSERT, UPDATE, DELETE ON public.historico_chuva_picos FROM anon, authenticated;
GRANT SELECT ON public.historico_chuva_picos TO anon, authenticated, service_role;

-- Inserção idempotente: o primeiro registro de cada (pico_id, data) prevalece, e registros
-- com mais de 90 dias são podados na mesma transação.
CREATE OR REPLACE FUNCTION public.registrar_historico_chuva_picos(
    p_registros JSONB
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF p_registros IS NULL OR jsonb_typeof(p_registros) <> 'array' THEN
        RAISE EXCEPTION 'p_registros inválido: esperado array JSONB';
    END IF;

    INSERT INTO public.historico_chuva_picos (
        pico_id,
        data,
        status,
        mm,
        estacao_id,
        estacao_nome,
        distancia_km,
        leitura_em,
        registrado_em
    )
    SELECT
        r.pico_id,
        r.data,
        r.status,
        r.mm,
        r.estacao_id,
        r.estacao_nome,
        r.distancia_km,
        r.leitura_em,
        r.registrado_em
    FROM jsonb_to_recordset(p_registros) AS r(
        pico_id TEXT,
        data DATE,
        status TEXT,
        mm NUMERIC,
        estacao_id INTEGER,
        estacao_nome TEXT,
        distancia_km NUMERIC,
        leitura_em TIMESTAMPTZ,
        registrado_em TIMESTAMPTZ
    )
    ON CONFLICT (pico_id, data) DO NOTHING;

    DELETE FROM public.historico_chuva_picos
    WHERE data < (now() AT TIME ZONE 'America/Sao_Paulo')::date - 90;
END;
$$;

REVOKE ALL ON FUNCTION public.registrar_historico_chuva_picos(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.registrar_historico_chuva_picos(JSONB) TO service_role;


-- ============================================================================
-- 2. NOVOS CAMPOS OBSERVADOS NO ESTADO DE CLIMA
-- ============================================================================

ALTER TABLE public.estado_clima_picos
    ADD COLUMN IF NOT EXISTS chuva_24h_por_pico JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.estado_clima_picos
    ADD COLUMN IF NOT EXISTS picos_sob_radar JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.estado_clima_picos
    DROP CONSTRAINT IF EXISTS chk_estado_clima_chuva_24h_objeto;
ALTER TABLE public.estado_clima_picos
    ADD CONSTRAINT chk_estado_clima_chuva_24h_objeto
        CHECK (jsonb_typeof(chuva_24h_por_pico) = 'object');

ALTER TABLE public.estado_clima_picos
    DROP CONSTRAINT IF EXISTS chk_estado_clima_picos_sob_radar_array;
ALTER TABLE public.estado_clima_picos
    ADD CONSTRAINT chk_estado_clima_picos_sob_radar_array
        CHECK (jsonb_typeof(picos_sob_radar) = 'array');


-- ============================================================================
-- 3. ROTAÇÃO ATÔMICA COM OS NOVOS CAMPOS
-- Os novos parâmetros possuem valor padrão para que a versão anterior da Edge Function
-- (que ainda não os envia) continue funcionando entre a migration e a nova implantação.
-- ============================================================================

DROP FUNCTION IF EXISTS public.rotacionar_estado_clima_picos(TIMESTAMPTZ, JSONB, JSONB, JSONB, JSONB);

CREATE OR REPLACE FUNCTION public.rotacionar_estado_clima_picos(
    p_gerado_em TIMESTAMPTZ,
    p_bolhas_chuva JSONB,
    p_chuva_por_pico JSONB,
    p_bolhas_incendio JSONB DEFAULT '[]'::jsonb,
    p_saude_fontes JSONB DEFAULT '{}'::jsonb,
    p_chuva_24h_por_pico JSONB DEFAULT '{}'::jsonb,
    p_picos_sob_radar JSONB DEFAULT '[]'::jsonb
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF p_bolhas_chuva IS NULL OR jsonb_typeof(p_bolhas_chuva) <> 'array' THEN
        RAISE EXCEPTION 'bolhas_chuva inválido: esperado array JSONB';
    END IF;

    IF p_bolhas_incendio IS NULL OR jsonb_typeof(p_bolhas_incendio) <> 'array' THEN
        RAISE EXCEPTION 'bolhas_incendio inválido: esperado array JSONB';
    END IF;

    IF p_chuva_por_pico IS NULL OR jsonb_typeof(p_chuva_por_pico) <> 'object' THEN
        RAISE EXCEPTION 'chuva_por_pico inválido: esperado objeto JSONB';
    END IF;

    IF p_saude_fontes IS NULL OR jsonb_typeof(p_saude_fontes) <> 'object' THEN
        RAISE EXCEPTION 'saude_fontes inválido: esperado objeto JSONB';
    END IF;

    IF p_chuva_24h_por_pico IS NULL OR jsonb_typeof(p_chuva_24h_por_pico) <> 'object' THEN
        RAISE EXCEPTION 'chuva_24h_por_pico inválido: esperado objeto JSONB';
    END IF;

    IF p_picos_sob_radar IS NULL OR jsonb_typeof(p_picos_sob_radar) <> 'array' THEN
        RAISE EXCEPTION 'picos_sob_radar inválido: esperado array JSONB';
    END IF;

    -- 1. Atualiza a cópia única de segurança com o 'atual' vigente (descartando a cópia antiga)
    INSERT INTO public.estado_clima_picos (
        slot,
        gerado_em,
        bolhas_chuva,
        bolhas_incendio,
        chuva_por_pico,
        saude_fontes,
        chuva_24h_por_pico,
        picos_sob_radar,
        atualizado_em
    )
    SELECT
        'copia_seguranca',
        gerado_em,
        bolhas_chuva,
        bolhas_incendio,
        chuva_por_pico,
        saude_fontes,
        chuva_24h_por_pico,
        picos_sob_radar,
        now()
    FROM public.estado_clima_picos
    WHERE slot = 'atual'
    ON CONFLICT (slot) DO UPDATE SET
        gerado_em = EXCLUDED.gerado_em,
        bolhas_chuva = EXCLUDED.bolhas_chuva,
        bolhas_incendio = EXCLUDED.bolhas_incendio,
        chuva_por_pico = EXCLUDED.chuva_por_pico,
        saude_fontes = EXCLUDED.saude_fontes,
        chuva_24h_por_pico = EXCLUDED.chuva_24h_por_pico,
        picos_sob_radar = EXCLUDED.picos_sob_radar,
        atualizado_em = now();

    -- 2. Grava os dados recém-validados em 'atual'
    INSERT INTO public.estado_clima_picos (
        slot,
        gerado_em,
        bolhas_chuva,
        bolhas_incendio,
        chuva_por_pico,
        saude_fontes,
        chuva_24h_por_pico,
        picos_sob_radar,
        atualizado_em
    )
    VALUES (
        'atual',
        p_gerado_em,
        p_bolhas_chuva,
        p_bolhas_incendio,
        p_chuva_por_pico,
        p_saude_fontes,
        p_chuva_24h_por_pico,
        p_picos_sob_radar,
        now()
    )
    ON CONFLICT (slot) DO UPDATE SET
        gerado_em = EXCLUDED.gerado_em,
        bolhas_chuva = EXCLUDED.bolhas_chuva,
        bolhas_incendio = EXCLUDED.bolhas_incendio,
        chuva_por_pico = EXCLUDED.chuva_por_pico,
        saude_fontes = EXCLUDED.saude_fontes,
        chuva_24h_por_pico = EXCLUDED.chuva_24h_por_pico,
        picos_sob_radar = EXCLUDED.picos_sob_radar,
        atualizado_em = now();

    -- Se ainda não existia 'copia_seguranca' (primeira execução histórica), espelha 'atual'
    INSERT INTO public.estado_clima_picos (
        slot,
        gerado_em,
        bolhas_chuva,
        bolhas_incendio,
        chuva_por_pico,
        saude_fontes,
        chuva_24h_por_pico,
        picos_sob_radar,
        atualizado_em
    )
    VALUES (
        'copia_seguranca',
        p_gerado_em,
        p_bolhas_chuva,
        p_bolhas_incendio,
        p_chuva_por_pico,
        p_saude_fontes,
        p_chuva_24h_por_pico,
        p_picos_sob_radar,
        now()
    )
    ON CONFLICT (slot) DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION public.rotacionar_estado_clima_picos(TIMESTAMPTZ, JSONB, JSONB, JSONB, JSONB, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rotacionar_estado_clima_picos(TIMESTAMPTZ, JSONB, JSONB, JSONB, JSONB, JSONB, JSONB) TO service_role;
