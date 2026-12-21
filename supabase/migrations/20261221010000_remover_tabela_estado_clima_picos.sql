-- SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
-- SPDX-License-Identifier: MPL-2.0
--
-- Fase 2 da PEA-0017 / Etapa 2 da PEA-0015:
-- Remoção definitiva da tabela legada `public.estado_clima_picos` e de todas as
-- sobrecargas históricas da RPC `public.rotacionar_estado_clima_picos` após migração
-- integral do aplicativo para `dinamico.arestaclimb.com/v1/indice.binarypb`.
-- As tabelas auxiliares da PEA-0015 (`historico_chuva_picos`, `snapshots_altimetria_picos`,
-- `snapshots_malha_viaria_picos`) permanecem intactas.

DROP FUNCTION IF EXISTS public.rotacionar_estado_clima_picos(TIMESTAMPTZ, JSONB, JSONB);
DROP FUNCTION IF EXISTS public.rotacionar_estado_clima_picos(TIMESTAMPTZ, JSONB, JSONB, JSONB);
DROP FUNCTION IF EXISTS public.rotacionar_estado_clima_picos(TIMESTAMPTZ, JSONB, JSONB, JSONB, JSONB);
DROP FUNCTION IF EXISTS public.rotacionar_estado_clima_picos(TIMESTAMPTZ, JSONB, JSONB, JSONB, JSONB, JSONB, JSONB);

DROP TABLE IF EXISTS public.estado_clima_picos;
