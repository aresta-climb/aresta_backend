-- SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
-- SPDX-License-Identifier: MPL-2.0
-- ============================================================================
-- ARESTA CLIMB — MIGRAÇÃO IDEMPOTENTE DE AVATAR_URL PARA PERFIL.ARESTACLIMB.COM
-- (PMA-0057)
-- ============================================================================
-- Reescreve em corte limpo todas as URLs de foto de perfil hospedadas no caminho
-- legado `https://serving.arestaclimb.com/perfil/...` para o domínio dedicado
-- `https://perfil.arestaclimb.com/...` em `public.perfis.avatar_url` e nas cópias
-- hidratadas em `public.interacoes_comunidade.autor_avatar_url`, enfileirando
-- todos os `pico_id` afetados em `public.picos_comunidade_pendentes` para
-- republicação automática no ciclo seguinte do orquestrador dinâmico.
-- ============================================================================

WITH perfis_migrados AS (
    UPDATE public.perfis
    SET avatar_url = regexp_replace(
        avatar_url,
        '^https://serving\.arestaclimb\.com/perfil/',
        'https://perfil.arestaclimb.com/'
    )
    WHERE avatar_url LIKE 'https://serving.arestaclimb.com/perfil/%'
    RETURNING autor_id_publico
),
interacoes_migradas AS (
    UPDATE public.interacoes_comunidade
    SET autor_avatar_url = regexp_replace(
        autor_avatar_url,
        '^https://serving\.arestaclimb\.com/perfil/',
        'https://perfil.arestaclimb.com/'
    )
    WHERE autor_avatar_url LIKE 'https://serving.arestaclimb.com/perfil/%'
    RETURNING pico_id
)
INSERT INTO public.picos_comunidade_pendentes (pico_id, marcado_em)
SELECT DISTINCT p.pico_id, now()
FROM (
    SELECT i.pico_id
    FROM public.interacoes_comunidade i
    JOIN perfis_migrados pm ON pm.autor_id_publico = i.autor_id_publico
    UNION
    SELECT im.pico_id
    FROM interacoes_migradas im
) p
ON CONFLICT (pico_id) DO UPDATE SET marcado_em = now();
