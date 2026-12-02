// Crane Pro - Serviço do Módulo Programação Geral

import { dbFetchAll, dbUpsert, dbDelete, isSupabaseConfigured, getTenantCode } from '../../supabase.js';
import { getDBValue, setDBValue } from '../../data.js';

export const GENERAL_SCHEDULE_STATUS = {
    AGENDADO: 'AGENDADO',
    CONCLUIDO: 'CONCLUÍDO',
    CANCELADO: 'CANCELADO'
};

export const GENERAL_SERVICE_TYPES = [
    'DESMONTAGEM',
    'INSTALAÇÃO',
    'MONTAGEM',
    'OUTROS',
    'TROCA DE PEÇAS',
    'VISITA TÉCNICA'
];

export const ORIGIN_GENERAL = 'PROGRAMAÇÃO GERAL';
export const ORIGIN_PREVENTIVE = 'INSPEÇÃO PREVENTIVA';

/**
 * Normaliza status de programações manuais e preventivas para os 3 status oficiais:
 * AGENDADO, CONCLUÍDO, CANCELADO.
 */
export function normalizeGeneralStatus(rawStatus) {
    const s = String(rawStatus || '').trim().toUpperCase();
    if (!s || s === 'PENDENTE' || s === 'EM ABERTO' || s === 'AGENDADO' || s === 'AGENDADA') {
        return GENERAL_SCHEDULE_STATUS.AGENDADO;
    }
    if (s === 'CONCLUIDO' || s === 'CONCLUÍDO' || s === 'FINALIZADO' || s === 'FINALIZADA' || s === 'CONCLUIDA') {
        return GENERAL_SCHEDULE_STATUS.CONCLUIDO;
    }
    if (s === 'CANCELADO' || s === 'CANCELADA') {
        return GENERAL_SCHEDULE_STATUS.CANCELADO;
    }
    return GENERAL_SCHEDULE_STATUS.AGENDADO;
}

/**
 * Formata data YYYY-MM-DD para DD/MM/AAAA
 */
export function formatDateBR(dateStr) {
    if (!dateStr || typeof dateStr !== 'string') return '';
    const clean = dateStr.trim().slice(0, 10);
    const parts = clean.split('-');
    if (parts.length !== 3) return dateStr;
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

/**
 * Retorna a data local atual no formato YYYY-MM-DD
 */
export function getTodayISODate(now = new Date()) {
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

/**
 * Converte um evento do módulo de Inspeção Preventiva (crane_events / scheduled_inspections)
 * para o formato unificado da Programação Geral sem duplicar nem alterar o registro original.
 */
export function mapPreventiveEventToGeneralItem(ev, allAssetsList = []) {
    if (!ev || !ev.date) return null;
    const equipId = String(ev.equipamento || '').trim();
    const empresaName = String(ev.empresa || '').trim();

    const matchedAsset = (allAssetsList || []).find(a =>
        a && String(a.id || '').trim().toUpperCase() === equipId.toUpperCase()
    );

    const equipNome = matchedAsset
        ? (matchedAsset.nome || matchedAsset.tipo || ev.tipo || '').trim()
        : String(ev.tipo || '').trim();

    const localExec = String(ev.local || matchedAsset?.local || '').trim();
    const rawTec = ev.tecnico || (Array.isArray(ev.tecnicos) ? ev.tecnicos.join(' | ') : '');
    const tecnicos = String(rawTec || '')
        .split(/\s*[|,;]\s*/)
        .map(t => t.trim())
        .filter(Boolean);

    return {
        id: `prev_${ev.id || `${equipId}_${ev.date}`}`,
        sourceId: ev.id || null,
        origin: ORIGIN_PREVENTIVE,
        isPreventive: true,
        empresa: empresaName,
        companyId: matchedAsset?.companyId || null,
        date: String(ev.date).trim().slice(0, 10),
        serviceType: 'INSPEÇÃO PREVENTIVA',
        description: ev.justificativa ? String(ev.justificativa).trim() : 'INSPEÇÃO PREVENTIVA PROGRAMADA',
        equipamentoId: equipId,
        equipamentoNome: equipNome,
        local: localExec,
        tecnicos,
        status: normalizeGeneralStatus(ev.status),
        rawEvent: ev
    };
}

/**
 * Normaliza uma programação manual criada na Programação Geral.
 */
export function normalizeManualGeneralItem(item) {
    if (!item || !item.date) return null;
    const serviceType = item.serviceType === 'OUTROS' && item.customServiceType
        ? String(item.customServiceType).trim().toUpperCase()
        : String(item.serviceType || 'OUTROS').trim().toUpperCase();

    return {
        id: String(item.id),
        sourceId: String(item.id),
        origin: ORIGIN_GENERAL,
        isPreventive: false,
        empresa: String(item.empresa || '').trim(),
        companyId: item.companyId || null,
        date: String(item.date).trim().slice(0, 10),
        serviceType,
        baseServiceType: String(item.serviceType || '').trim().toUpperCase(),
        customServiceType: String(item.customServiceType || '').trim().toUpperCase(),
        description: String(item.description || '').trim(),
        equipamentoId: String(item.equipamentoId || '').trim(),
        equipamentoNome: String(item.equipamentoNome || '').trim(),
        local: String(item.local || '').trim(),
        tecnicos: Array.isArray(item.tecnicos) ? item.tecnicos.map(t => String(t).trim()).filter(Boolean) : [],
        status: normalizeGeneralStatus(item.status),
        createdAt: item.createdAt || null,
        updatedAt: item.updatedAt || null
    };
}

/**
 * Consolida programações manuais e preventivas de um mês/ano específico (month: 0-11),
 * ordenadas cronologicamente por data crescente (mais próximas primeiro).
 */
export function buildConsolidatedMonthSchedules({
    manualSchedules = [],
    preventiveEvents = [],
    allAssetsList = [],
    year,
    month
}) {
    const targetPrefix = `${year}-${String(month + 1).padStart(2, '0')}`;

    const manualItems = (manualSchedules || [])
        .map(normalizeManualGeneralItem)
        .filter(item => item && item.date.startsWith(targetPrefix));

    const preventiveItems = (preventiveEvents || [])
        .map(ev => mapPreventiveEventToGeneralItem(ev, allAssetsList))
        .filter(item => item && item.date.startsWith(targetPrefix));

    const combined = [...manualItems, ...preventiveItems];
    combined.sort((a, b) => {
        const dateCmp = a.date.localeCompare(b.date);
        if (dateCmp !== 0) return dateCmp;
        const empCmp = a.empresa.localeCompare(b.empresa, 'pt-BR', { sensitivity: 'base' });
        if (empCmp !== 0) return empCmp;
        return a.serviceType.localeCompare(b.serviceType, 'pt-BR', { sensitivity: 'base' });
    });

    return combined;
}

/**
 * Aplica os 4 filtros independentes da Coluna 3:
 * - clientSearch (nome do cliente)
 * - periodStart / periodEnd (YYYY-MM-DD)
 * - serviceType (tipo de serviço)
 * - status (AGENDADO, CONCLUÍDO, CANCELADO)
 */
export function filterConsolidatedSchedules(items = [], filters = {}) {
    const clientQ = String(filters.clientSearch || '').trim().toLowerCase();
    const start = String(filters.periodStart || '').trim();
    const end = String(filters.periodEnd || '').trim();
    const svc = String(filters.serviceType || '').trim().toUpperCase();
    const st = String(filters.status || '').trim().toUpperCase();

    return (items || []).filter(item => {
        if (clientQ && !item.empresa.toLowerCase().includes(clientQ)) {
            return false;
        }
        if (start && item.date < start) {
            return false;
        }
        if (end && item.date > end) {
            return false;
        }
        if (svc) {
            const matchType = item.serviceType === svc || item.baseServiceType === svc;
            if (!matchType) return false;
        }
        if (st && item.status !== st) {
            return false;
        }
        return true;
    });
}

/**
 * Agrupa programações ordenadas por data (YYYY-MM-DD), preservando todas as ocorrências do mesmo dia.
 */
export function groupSchedulesByDate(items = []) {
    const groups = [];
    const byDate = new Map();

    (items || []).forEach(item => {
        if (!byDate.has(item.date)) {
            const group = { date: item.date, dateBR: formatDateBR(item.date), items: [] };
            byDate.set(item.date, group);
            groups.push(group);
        }
        byDate.get(item.date).items.push(item);
    });

    return groups;
}

/**
 * Retorna contagem de programações por nome normalizado de empresa no mês.
 */
export function countSchedulesByCompany(items = []) {
    const counts = new Map();
    (items || []).forEach(item => {
        const key = String(item.empresa || '').trim().toUpperCase();
        if (!key) return;
        counts.set(key, (counts.get(key) || 0) + 1);
    });
    return counts;
}

/**
 * Converte registro do banco Supabase (snake_case) para o formato da aplicação.
 */
export function mapDbRowToGeneralSchedule(row) {
    if (!row || !row.id) return null;
    let tecnicos = [];
    if (Array.isArray(row.tecnicos)) {
        tecnicos = row.tecnicos;
    } else if (typeof row.tecnicos === 'string' && row.tecnicos.trim()) {
        try {
            const parsed = JSON.parse(row.tecnicos);
            if (Array.isArray(parsed)) tecnicos = parsed;
        } catch (_) {
            tecnicos = row.tecnicos.split(/\s*[|,;]\s*/).filter(Boolean);
        }
    }

    return {
        id: String(row.id),
        companyId: row.company_id || null,
        empresa: row.empresa || '',
        serviceType: row.tipo_servico || 'OUTROS',
        baseServiceType: row.tipo_servico || 'OUTROS',
        customServiceType: row.tipo_servico_custom || '',
        date: row.data_programada || '',
        tecnicos,
        equipamentoId: row.equipamento_id || '',
        equipamentoNome: row.equipamento_nome || '',
        local: row.local_execucao || '',
        description: row.descricao || '',
        status: normalizeGeneralStatus(row.status),
        tenant_code: row.tenant_code || '001',
        createdAt: row.created_at || null,
        updatedAt: row.updated_at || null,
        sync_status: 'synced'
    };
}

/**
 * Converte registro da aplicação para o formato da tabela general_schedules no Supabase.
 */
export function mapGeneralScheduleToDbRow(record, tenantCode = null) {
    const tenant = tenantCode || record.tenant_code || (typeof getTenantCode === 'function' ? getTenantCode() : '001') || '001';
    const now = new Date().toISOString();
    return {
        id: String(record.id),
        company_id: record.companyId || null,
        empresa: record.empresa || '',
        tipo_servico: record.baseServiceType || record.serviceType || 'OUTROS',
        tipo_servico_custom: record.customServiceType || '',
        data_programada: record.date || '',
        tecnicos: Array.isArray(record.tecnicos) ? record.tecnicos : [],
        equipamento_id: record.equipamentoId || '',
        equipamento_nome: record.equipamentoNome || '',
        local_execucao: record.local || '',
        descricao: record.description || '',
        status: normalizeGeneralStatus(record.status),
        tenant_code: tenant,
        created_at: record.createdAt || now,
        updated_at: record.updatedAt || now
    };
}

/**
 * Mescla lista remota (Supabase) com lista local (IndexedDB) preservando registros offline ou mais recentes.
 */
export function mergeGeneralSchedulesLists(remoteList = [], localList = []) {
    const byId = new Map();
    (remoteList || []).forEach(item => {
        if (item && item.id) byId.set(String(item.id), item);
    });
    (localList || []).forEach(localItem => {
        if (!localItem || !localItem.id) return;
        const id = String(localItem.id);
        const remoteItem = byId.get(id);
        if (!remoteItem) {
            // Registro criado offline ainda não enviado à nuvem
            byId.set(id, localItem);
        } else if (localItem.sync_status === 'pending_sync') {
            const localUpd = localItem.updatedAt || '';
            const remoteUpd = remoteItem.updatedAt || '';
            if (localUpd >= remoteUpd) {
                byId.set(id, localItem);
            }
        }
    });
    return Array.from(byId.values());
}

/**
 * Carrega programações gerais seguindo o fluxo INDEXEDDB -> SYNC ENGINE -> SUPABASE.
 */
export async function loadGeneralSchedules() {
    const local = await getDBValue('crane_general_schedules', []);
    let list = Array.isArray(local) ? local : [];

    if (isSupabaseConfigured) {
        try {
            const tenant = (typeof getTenantCode === 'function' ? getTenantCode() : '001') || '001';
            const dbRows = await dbFetchAll('general_schedules');
            if (Array.isArray(dbRows)) {
                const remoteList = dbRows
                    .filter(r => !r.tenant_code || String(r.tenant_code) === String(tenant))
                    .map(mapDbRowToGeneralSchedule)
                    .filter(Boolean);

                // Tenta enviar pendências criadas offline
                const pendingOffline = list.filter(l => l && l.sync_status === 'pending_sync');
                if (pendingOffline.length > 0) {
                    try {
                        await dbUpsert('general_schedules', pendingOffline.map(p => mapGeneralScheduleToDbRow(p, tenant)));
                        pendingOffline.forEach(p => { p.sync_status = 'synced'; });
                    } catch (syncErr) {
                        console.warn('CRANE GENERAL SCHEDULES: Pendências offline mantidas para próxima sincronização:', syncErr);
                    }
                }

                list = mergeGeneralSchedulesLists(remoteList, list);
                await setDBValue('crane_general_schedules', list);
            }
        } catch (e) {
            console.warn('CRANE GENERAL SCHEDULES: Erro ao sincronizar com Supabase, operando offline:', e);
        }
    }

    return list;
}

/**
 * Salva ou atualiza uma programação manual no IndexedDB e sincroniza com Supabase.
 */
export async function saveGeneralScheduleRecord(record, currentList = []) {
    if (!record || !record.id) {
        throw new Error('Registro de programação inválido.');
    }

    const now = new Date().toISOString();
    const recordToSave = {
        ...record,
        status: normalizeGeneralStatus(record.status),
        updatedAt: now,
        createdAt: record.createdAt || now,
        sync_status: isSupabaseConfigured ? 'pending_sync' : 'pending_sync'
    };

    const nextList = Array.isArray(currentList) ? [...currentList] : [];
    const idx = nextList.findIndex(item => item && String(item.id) === String(recordToSave.id));
    if (idx >= 0) {
        nextList[idx] = recordToSave;
    } else {
        nextList.push(recordToSave);
    }

    // 1. Persiste imediatamente no IndexedDB (offline-first)
    await setDBValue('crane_general_schedules', nextList);

    // 2. Sincroniza com Supabase quando disponível
    if (isSupabaseConfigured) {
        try {
            const dbRow = mapGeneralScheduleToDbRow(recordToSave);
            await dbUpsert('general_schedules', [dbRow]);
            recordToSave.sync_status = 'synced';
            await setDBValue('crane_general_schedules', nextList);
        } catch (e) {
            console.warn('CRANE GENERAL SCHEDULES: Salvo localmente no IndexedDB (falha de rede ao sincronizar):', e);
        }
    }

    return { savedRecord: recordToSave, list: nextList };
}

export async function deleteGeneralScheduleFromCloud(scheduleId) {
    if (!isSupabaseConfigured || !scheduleId) return;
    try {
        await dbDelete('general_schedules', 'id', String(scheduleId));
    } catch (e) {
        console.warn('CRANE GENERAL SCHEDULES: Erro ao excluir na nuvem:', e);
    }
}

/**
 * Exclui permanentemente uma programação manual do IndexedDB e da nuvem (Supabase).
 */
export async function deleteGeneralScheduleRecord(scheduleId, currentList = []) {
    if (!scheduleId) return Array.isArray(currentList) ? [...currentList] : [];
    const targetId = String(scheduleId);
    const nextList = (Array.isArray(currentList) ? currentList : []).filter(
        item => item && String(item.id) !== targetId
    );
    await setDBValue('crane_general_schedules', nextList);
    await deleteGeneralScheduleFromCloud(targetId);
    return nextList;
}
