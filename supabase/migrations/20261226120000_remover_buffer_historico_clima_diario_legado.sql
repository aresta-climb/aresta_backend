-- SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
-- SPDX-License-Identifier: MPL-2.0
--
-- PEA-0040 (Encerramento pós-migração v1 -> v2): Remove fisicamente a tabela
-- legada `public.buffer_historico_clima_diario` e suas RPCs transacionais
-- (`acumular_buffer_historico_clima_diario` e `remover_buffer_historico_clima_diario`)
-- após conclusão da migração one-off `v1 -> v2` e backup integral no Google Drive.

DROP FUNCTION IF EXISTS public.acumular_buffer_historico_clima_diario(
    TEXT,
    JSONB,
    JSONB,
    JSONB,
    JSONB,
    JSONB
);

DROP FUNCTION IF EXISTS public.remover_buffer_historico_clima_diario(
    TEXT[]
);

DROP TABLE IF EXISTS public.buffer_historico_clima_diario;
