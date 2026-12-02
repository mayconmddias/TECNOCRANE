import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../supabase.js', () => ({
    dbFetchAll: vi.fn().mockResolvedValue([]),
    dbUpsert: vi.fn().mockResolvedValue([]),
    dbDelete: vi.fn().mockResolvedValue([]),
    isSupabaseConfigured: false,
    getTenantCode: vi.fn().mockReturnValue('001')
}));

vi.mock('../../data.js', () => ({
    getDBValue: vi.fn().mockResolvedValue([]),
    setDBValue: vi.fn().mockResolvedValue(true)
}));

import {
    GENERAL_SCHEDULE_STATUS,
    GENERAL_SERVICE_TYPES,
    ORIGIN_GENERAL,
    ORIGIN_PREVENTIVE,
    normalizeGeneralStatus,
    formatDateBR,
    buildConsolidatedMonthSchedules,
    filterConsolidatedSchedules,
    groupSchedulesByDate,
    countSchedulesByCompany,
    mergeGeneralSchedulesLists,
    saveGeneralScheduleRecord,
    deleteGeneralScheduleRecord
} from './general-scheduling-service.js';

describe('Módulo Programação Geral (general-scheduling-service)', () => {
    it('deve manter os tipos de serviço em ordem alfabética A-Z', () => {
        const sorted = [...GENERAL_SERVICE_TYPES].sort((a, b) => a.localeCompare(b, 'pt-BR', { sensitivity: 'base' }));
        expect(GENERAL_SERVICE_TYPES).toEqual(sorted);
        expect(GENERAL_SERVICE_TYPES).toContain('OUTROS');
    });

    it('deve normalizar status para apenas AGENDADO, CONCLUÍDO e CANCELADO', () => {
        expect(normalizeGeneralStatus('PENDENTE')).toBe(GENERAL_SCHEDULE_STATUS.AGENDADO);
        expect(normalizeGeneralStatus('AGENDADO')).toBe(GENERAL_SCHEDULE_STATUS.AGENDADO);
        expect(normalizeGeneralStatus('CONCLUIDO')).toBe(GENERAL_SCHEDULE_STATUS.CONCLUIDO);
        expect(normalizeGeneralStatus('CONCLUÍDO')).toBe(GENERAL_SCHEDULE_STATUS.CONCLUIDO);
        expect(normalizeGeneralStatus('CANCELADO')).toBe(GENERAL_SCHEDULE_STATUS.CANCELADO);
    });

    it('deve consolidar programações manuais e preventivas do mês em ordem cronológica crescente sem duplicação', () => {
        const manualSchedules = [
            {
                id: 'gs_2',
                empresa: 'CLIENTE X',
                serviceType: 'TROCA DE PEÇAS',
                date: '2026-12-10',
                tecnicos: ['João', 'Carlos'],
                equipamentoId: '#EQP-0001',
                equipamentoNome: 'PONTE ROLANTE',
                local: 'GALPÃO A',
                status: 'AGENDADO'
            },
            {
                id: 'gs_1',
                empresa: 'CLIENTE X',
                serviceType: 'MONTAGEM',
                date: '2026-12-03',
                tecnicos: ['Maycon'],
                status: 'AGENDADO'
            },
            {
                id: 'gs_other_month',
                empresa: 'CLIENTE Z',
                serviceType: 'VISITA TÉCNICA',
                date: '2027-01-05',
                status: 'AGENDADO'
            }
        ];

        const preventiveEvents = [
            {
                id: '#EQP-0001-2026-12-17',
                empresa: 'CLIENTE X',
                equipamento: '#EQP-0001',
                date: '2026-12-17',
                status: 'PENDENTE',
                tecnico: 'Pedro | Lucas',
                local: 'SETOR 2'
            },
            {
                id: '#EQP-0002-2026-12-05',
                empresa: 'CLIENTE Y',
                equipamento: '#EQP-0002',
                date: '2026-12-05',
                status: 'CONCLUIDO',
                tecnico: 'Ana'
            }
        ];

        const assets = [
            { id: '#EQP-0001', nome: 'PONTE ROLANTE VIGA DUPLA', local: 'GALPÃO A' },
            { id: '#EQP-0002', nome: 'TALHA ELÉTRICA', local: 'OFICINA' }
        ];

        const consolidated = buildConsolidatedMonthSchedules({
            manualSchedules,
            preventiveEvents,
            allAssetsList: assets,
            year: 2026,
            month: 11 // Dezembro (0-indexed)
        });

        expect(consolidated.length).toBe(4);
        expect(consolidated.map(i => i.date)).toEqual([
            '2026-12-03',
            '2026-12-05',
            '2026-12-10',
            '2026-12-17'
        ]);
        expect(consolidated[0].origin).toBe(ORIGIN_GENERAL);
        expect(consolidated[1].origin).toBe(ORIGIN_PREVENTIVE);
        expect(consolidated[1].status).toBe(GENERAL_SCHEDULE_STATUS.CONCLUIDO);
        expect(consolidated[2].tecnicos).toEqual(['João', 'Carlos']);
        expect(consolidated[3].tecnicos).toEqual(['Pedro', 'Lucas']);
        expect(consolidated[3].equipamentoNome).toBe('PONTE ROLANTE VIGA DUPLA');
    });

    it('deve agrupar múltiplas programações na mesma data sem eliminar ou sobrescrever registros', () => {
        const items = [
            { id: '1', date: '2026-12-10', empresa: 'CLIENTE A', serviceType: 'MONTAGEM', status: 'AGENDADO' },
            { id: '2', date: '2026-12-10', empresa: 'CLIENTE B', serviceType: 'INSTALAÇÃO', status: 'AGENDADO' },
            { id: '3', date: '2026-12-12', empresa: 'CLIENTE C', serviceType: 'VISITA TÉCNICA', status: 'CONCLUÍDO' }
        ];

        const groups = groupSchedulesByDate(items);
        expect(groups.length).toBe(2);
        expect(groups[0].dateBR).toBe('10/12/2026');
        expect(groups[0].items.length).toBe(2);
        expect(groups[1].items.length).toBe(1);
    });

    it('deve aplicar os 4 filtros independentes da Coluna 3 (cliente, período, tipo e status)', () => {
        const items = [
            { id: '1', date: '2026-12-03', empresa: 'ACME LTDA', serviceType: 'MONTAGEM', baseServiceType: 'MONTAGEM', status: 'AGENDADO' },
            { id: '2', date: '2026-12-10', empresa: 'BETA IND', serviceType: 'TROCA DE PEÇAS', baseServiceType: 'TROCA DE PEÇAS', status: 'CONCLUÍDO' },
            { id: '3', date: '2026-12-20', empresa: 'ACME LTDA', serviceType: 'INSPEÇÃO PREVENTIVA', baseServiceType: 'INSPEÇÃO PREVENTIVA', status: 'CANCELADO' }
        ];

        expect(filterConsolidatedSchedules(items, { clientSearch: 'acme' }).length).toBe(2);
        expect(filterConsolidatedSchedules(items, { periodStart: '2026-12-05', periodEnd: '2026-12-15' }).length).toBe(1);
        expect(filterConsolidatedSchedules(items, { serviceType: 'MONTAGEM' }).length).toBe(1);
        expect(filterConsolidatedSchedules(items, { status: 'CANCELADO' }).length).toBe(1);
    });

    it('deve contabilizar corretamente a quantidade de programações por cliente no mês', () => {
        const items = [
            { empresa: 'CLIENTE X' },
            { empresa: 'CLIENTE X' },
            { empresa: 'CLIENTE Y' }
        ];
        const counts = countSchedulesByCompany(items);
        expect(counts.get('CLIENTE X')).toBe(2);
        expect(counts.get('CLIENTE Y')).toBe(1);
    });

    it('deve preservar registros criados offline durante o merge com a nuvem', () => {
        const remote = [
            { id: 'gs_1', empresa: 'A', status: 'AGENDADO', updatedAt: '2026-12-01T10:00:00Z' }
        ];
        const local = [
            { id: 'gs_1', empresa: 'A', status: 'CONCLUÍDO', sync_status: 'pending_sync', updatedAt: '2026-12-02T10:00:00Z' },
            { id: 'gs_offline', empresa: 'B', status: 'AGENDADO', sync_status: 'pending_sync', updatedAt: '2026-12-02T11:00:00Z' }
        ];

        const merged = mergeGeneralSchedulesLists(remote, local);
        expect(merged.length).toBe(2);
        expect(merged.find(m => m.id === 'gs_1').status).toBe('CONCLUÍDO');
        expect(merged.find(m => m.id === 'gs_offline')).toBeDefined();
    });

    it('deve salvar programação manual no IndexedDB mesmo offline', async () => {
        const { savedRecord, list } = await saveGeneralScheduleRecord({
            id: 'gs_test_1',
            empresa: 'SAS TRANSPORTE',
            serviceType: 'MONTAGEM',
            date: '2026-12-15',
            tecnicos: ['Maycon'],
            status: 'AGENDADO'
        }, []);

        expect(savedRecord.id).toBe('gs_test_1');
        expect(savedRecord.status).toBe('AGENDADO');
        expect(list.length).toBe(1);
        expect(formatDateBR(savedRecord.date)).toBe('15/12/2026');
    });

    it('deve excluir permanentemente uma programação manual mantendo as demais', async () => {
        const list = [
            { id: 'gs_1', empresa: 'A', date: '2026-12-10' },
            { id: 'gs_2', empresa: 'B', date: '2026-12-11' }
        ];
        const remaining = await deleteGeneralScheduleRecord('gs_1', list);
        expect(remaining.length).toBe(1);
        expect(remaining[0].id).toBe('gs_2');
    });
});
