-- ============================================================
-- SCRIPT SQL — MÓDULO "PROGRAMAÇÃO GERAL" (CRANE PRO)
-- Cole este script no SQL Editor do seu projeto no Supabase
-- ============================================================

CREATE TABLE IF NOT EXISTS public.general_schedules (
    id TEXT PRIMARY KEY,
    company_id TEXT,
    empresa TEXT NOT NULL,
    tipo_servico TEXT NOT NULL,
    tipo_servico_custom TEXT DEFAULT '',
    data_programada TEXT NOT NULL,
    tecnicos JSONB DEFAULT '[]'::jsonb,
    equipamento_id TEXT DEFAULT '',
    equipamento_nome TEXT DEFAULT '',
    local_execucao TEXT DEFAULT '',
    descricao TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'AGENDADO',
    tenant_code TEXT DEFAULT '001',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_general_schedules_data ON public.general_schedules(data_programada);
CREATE INDEX IF NOT EXISTS idx_general_schedules_empresa ON public.general_schedules(empresa);
CREATE INDEX IF NOT EXISTS idx_general_schedules_status ON public.general_schedules(status);
CREATE INDEX IF NOT EXISTS idx_general_schedules_tenant ON public.general_schedules(tenant_code);

ALTER TABLE public.general_schedules ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Permitir acesso total em general_schedules" ON public.general_schedules;
CREATE POLICY "Permitir acesso total em general_schedules" ON public.general_schedules
    FOR ALL USING (true) WITH CHECK (true);
