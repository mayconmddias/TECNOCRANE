// Crane Pro - Interface do Módulo Programação Geral (3 Colunas + Mobile)

import { escapeHTML } from '../../utils.js';
import { getDBValue } from '../../data.js';
import { isCurrentUserAdmin } from '../auth/auth-permissions.js';
import {
    GENERAL_SCHEDULE_STATUS,
    GENERAL_SERVICE_TYPES,
    ORIGIN_PREVENTIVE,
    buildConsolidatedMonthSchedules,
    filterConsolidatedSchedules,
    groupSchedulesByDate,
    countSchedulesByCompany,
    formatDateBR,
    getTodayISODate,
    loadGeneralSchedules,
    saveGeneralScheduleRecord,
    deleteGeneralScheduleRecord
} from './general-scheduling-service.js';

const MONTH_NAMES_PT = [
    'JANEIRO', 'FEVEREIRO', 'MARÇO', 'ABRIL', 'MAIO', 'JUNHO',
    'JULHO', 'AGOSTO', 'SETEMBRO', 'OUTUBRO', 'NOVEMBRO', 'DEZEMBRO'
];

const COMPANY_BADGE_PALETTE = [
    { box: 'bg-indigo-50 border-indigo-200 text-indigo-900', icon: 'text-indigo-700' },
    { box: 'bg-purple-50 border-purple-200 text-purple-900', icon: 'text-purple-700' },
    { box: 'bg-cyan-50 border-cyan-200 text-cyan-900', icon: 'text-cyan-700' },
    { box: 'bg-pink-50 border-pink-200 text-pink-900', icon: 'text-pink-700' },
    { box: 'bg-blue-50 border-blue-200 text-blue-900', icon: 'text-blue-700' },
    { box: 'bg-violet-50 border-violet-200 text-violet-900', icon: 'text-violet-700' },
    { box: 'bg-fuchsia-50 border-fuchsia-200 text-fuchsia-900', icon: 'text-fuchsia-700' },
    { box: 'bg-slate-100 border-slate-300 text-slate-900', icon: 'text-slate-700' },
    { box: 'bg-stone-100 border-stone-300 text-stone-900', icon: 'text-stone-700' },
    { box: 'bg-zinc-100 border-zinc-300 text-zinc-900', icon: 'text-zinc-700' }
];

function getBaseCompanyColorIdx(companyName, companyColorIndexMap = null) {
    const clean = String(companyName || '').trim().toUpperCase();
    if (companyColorIndexMap && companyColorIndexMap.has(clean)) {
        return companyColorIndexMap.get(clean) % COMPANY_BADGE_PALETTE.length;
    }
    let hash = 0;
    for (let i = 0; i < clean.length; i++) {
        hash = (hash * 31 + clean.charCodeAt(i)) >>> 0;
    }
    return hash % COMPANY_BADGE_PALETTE.length;
}

const state = {
    year: new Date().getFullYear(),
    month: new Date().getMonth(),
    selectedCompanyName: null,
    mobileTab: 'general', // 'clients' | 'client' | 'general'
    editingScheduleId: null,
    collapsedDates: new Set(),
    lastRenderedDates: [],
    filters: {
        clientSearch: '',
        periodStart: '',
        periodEnd: '',
        serviceType: '',
        status: ''
    }
};

// Armazenamento em memória para a Etapa 2 (na Etapa 3 será conectado ao IndexedDB + Sync Engine + Supabase)
let manualSchedulesStore = [];

export function getManualSchedulesStore() {
    return manualSchedulesStore;
}

export function setManualSchedulesStore(list) {
    manualSchedulesStore = Array.isArray(list) ? list : [];
}

function getAppContext() {
    return {
        companies: (typeof window !== 'undefined' && Array.isArray(window.companiesList)) ? window.companiesList : (window.companies || []),
        assets: (typeof window !== 'undefined' && Array.isArray(window.allAssetsList)) ? window.allAssetsList : [],
        events: (typeof window !== 'undefined' && Array.isArray(window.eventsList)) ? window.eventsList : [],
        users: (typeof window !== 'undefined' && Array.isArray(window.usersList)) ? window.usersList : [],
        currentUser: (typeof window !== 'undefined' && typeof window.getCurrentUser === 'function') ? window.getCurrentUser() : null
    };
}

function getStatusBadgeHtml(status) {
    if (status === GENERAL_SCHEDULE_STATUS.CONCLUIDO) {
        return `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase bg-emerald-100 text-emerald-800 border border-emerald-200">CONCLUÍDO</span>`;
    }
    if (status === GENERAL_SCHEDULE_STATUS.CANCELADO) {
        return `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase bg-red-100 text-red-700 border border-red-200">CANCELADO</span>`;
    }
    return `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase bg-amber-100 text-amber-800 border border-amber-200">AGENDADO</span>`;
}

function getOriginBadgeHtml(isPreventive) {
    if (isPreventive) {
        return `<span class="px-2 py-0.5 rounded-md text-[10px] font-extrabold uppercase bg-sky-100 text-sky-800 border border-sky-200 inline-flex items-center gap-1 w-fit"><span class="material-symbols-outlined text-[11px]">event_repeat</span>INSP. PREVENTIVA</span>`;
    }
    return `<span class="px-2 py-0.5 rounded-md text-[10px] font-extrabold uppercase bg-[#fff8e0] text-[#b45309] border border-[#e6d5a8] inline-flex items-center gap-1 w-fit"><span class="material-symbols-outlined text-[11px]">edit_calendar</span>PRO. GERAL</span>`;
}

function renderScheduleCard(item, { showClientProminent = false, isAdmin = false, companyStyle = null } = {}) {
    const isCanceled = item.status === GENERAL_SCHEDULE_STATUS.CANCELADO;
    const cardOpacity = isCanceled ? 'opacity-65' : '';
    const resolvedCompanyStyle = showClientProminent ? (companyStyle || COMPANY_BADGE_PALETTE[0]) : null;
    const equipText = item.equipamentoId
        ? `${escapeHTML(item.equipamentoId)}${item.equipamentoNome ? ` — ${escapeHTML(item.equipamentoNome)}` : ''}`
        : '';
    const tecnicosText = item.tecnicos && item.tecnicos.length > 0
        ? item.tecnicos.map(t => escapeHTML(t)).join(', ')
        : 'NÃO ATRIBUÍDO';

    const showMenuBtn = item.isPreventive || isAdmin;
    const menuBtnHtml = showMenuBtn ? `
        <button type="button"
            onclick="window.toggleGeneralScheduleCardMenu(event, '${escapeHTML(item.id)}', ${item.isPreventive ? 'true' : 'false'}, '${escapeHTML(item.status)}', '${escapeHTML(item.date)}')"
            class="w-7 h-7 rounded-lg hover:bg-[#fff8e0] text-[#6a6a6a] hover:text-[#1f1f1f] flex items-center justify-center transition-colors cursor-pointer shrink-0"
            title="Ações">
            <span class="material-symbols-outlined text-[18px]">more_vert</span>
        </button>` : '';

    const topHeaderHtml = showClientProminent
        ? `
        <div class="flex items-start justify-between gap-2">
            <div class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg border max-w-[70%] ${resolvedCompanyStyle.box}">
                <span class="material-symbols-outlined text-[14px] shrink-0 ${resolvedCompanyStyle.icon}">business</span>
                <span class="text-xs font-black uppercase truncate">${escapeHTML(item.empresa || 'CLIENTE NÃO INFORMADO')}</span>
            </div>
            <div class="flex items-center gap-1 shrink-0">
                ${getStatusBadgeHtml(item.status)}
                ${menuBtnHtml}
            </div>
        </div>
        <div class="flex items-center justify-between gap-2 flex-wrap">
            <div class="flex items-center gap-1.5 flex-wrap min-w-0">
                <span class="text-xs font-extrabold uppercase text-[#fa520f]">${escapeHTML(formatDateBR(item.date))}</span>
                ${!item.isPreventive ? `<span class="text-xs font-extrabold uppercase text-[#1f1f1f]">• ${escapeHTML(item.serviceType)}</span>` : ''}
            </div>
            <div class="shrink-0 ml-auto">
                ${getOriginBadgeHtml(item.isPreventive)}
            </div>
        </div>`
        : `
        <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-extrabold uppercase text-[#fa520f]">${escapeHTML(formatDateBR(item.date))}</span>
            <div class="flex items-center gap-1 shrink-0">
                ${getStatusBadgeHtml(item.status)}
                ${menuBtnHtml}
            </div>
        </div>
        <div class="flex items-center justify-between gap-2 flex-wrap">
            <span class="text-xs font-extrabold uppercase text-[#1f1f1f] min-w-0">${escapeHTML(item.serviceType)}</span>
            <div class="shrink-0 ml-auto">
                ${getOriginBadgeHtml(item.isPreventive)}
            </div>
        </div>`;

    const equipLocalRowHtml = (equipText || item.local) ? `
        <div class="flex items-center justify-between gap-2 flex-wrap">
            ${equipText ? `<div class="flex items-center gap-1.5 min-w-0"><span class="material-symbols-outlined text-[15px] text-[#fa520f] shrink-0">precision_manufacturing</span><span class="font-bold uppercase truncate">${equipText}</span></div>` : ''}
            ${item.local ? `<div class="flex items-center gap-1.5 ml-auto min-w-0"><span class="material-symbols-outlined text-[15px] text-[#6a6a6a] shrink-0">location_on</span><span class="uppercase truncate">${escapeHTML(item.local)}</span></div>` : ''}
        </div>` : '';

    return `
    <div class="bg-white border border-[#e6d5a8] rounded-2xl p-3 shadow-sm hover:shadow-md transition-all space-y-1.5 ${cardOpacity}">
        ${topHeaderHtml}

        ${item.description ? `<p class="text-xs text-[#4b5563] uppercase leading-snug">${escapeHTML(item.description)}</p>` : ''}

        <div class="grid grid-cols-1 gap-1 text-[11px] text-[#4b5563] pt-1 border-t border-[#f3ebd3]">
            ${equipLocalRowHtml}
            <div class="flex items-center gap-1.5"><span class="material-symbols-outlined text-[15px] text-[#6a6a6a]">engineering</span><span class="uppercase truncate">${tecnicosText}</span></div>
        </div>
    </div>`;
}

function renderColumn1Clients(companies, countsMap) {
    const sorted = [...(companies || [])]
        .map(c => (typeof c === 'string' ? { name: c } : c))
        .filter(c => c && c.name)
        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' }));

    if (sorted.length === 0) {
        return `<div class="bg-white border border-[#e6d5a8] rounded-2xl p-5 text-center text-xs font-bold uppercase text-[#6a6a6a]">Nenhuma empresa cadastrada.</div>`;
    }

    return sorted.map(c => {
        const isSelected = state.selectedCompanyName && c.name.toUpperCase() === state.selectedCompanyName.toUpperCase();
        const count = countsMap.get(c.name.trim().toUpperCase()) || 0;
        const logoHtml = c.logo
            ? `<img src="${c.logo}" alt="${escapeHTML(c.name)}" class="w-11 h-11 rounded-xl object-contain border border-[#e6d5a8] bg-white shrink-0 p-0.5">`
            : `<div class="w-11 h-11 rounded-xl bg-[#fff8e0] border border-[#e6d5a8] flex items-center justify-center text-[#fa520f] font-black text-sm shrink-0">${escapeHTML(c.name.slice(0, 2).toUpperCase())}</div>`;

        return `
        <button type="button" onclick="window.selectGeneralScheduleCompany('${escapeHTML(c.name.replace(/'/g, "\\'"))}')"
            class="w-full text-left rounded-2xl p-3 border transition-all cursor-pointer flex items-center gap-3 ${isSelected ? 'bg-[#fff8e0] border-[#fa520f] ring-2 ring-[#fa520f]/25 shadow-md' : 'bg-white border-[#e6d5a8] hover:bg-[#fffdf6] shadow-sm'}">
            ${logoHtml}
            <div class="min-w-0 flex-1">
                <p class="text-xs font-extrabold uppercase text-[#1f1f1f] truncate">${escapeHTML(c.name)}</p>
                ${c.cnpj ? `<p class="text-[10px] font-semibold text-[#6a6a6a] truncate">CNPJ: ${escapeHTML(c.cnpj)}</p>` : ''}
                ${c.cidade ? `<p class="text-[10px] font-semibold text-[#6a6a6a] uppercase truncate">${escapeHTML(c.cidade)}${c.estado ? ` - ${escapeHTML(c.estado)}` : ''}</p>` : ''}
            </div>
            <div class="shrink-0 flex flex-col items-end">
                <span class="px-2.5 py-1 rounded-full text-[11px] font-black ${count > 0 ? 'bg-[#fa520f] text-white' : 'bg-zinc-100 text-zinc-500'}">${count}</span>
                <span class="text-[9px] font-bold uppercase text-[#6a6a6a] mt-0.5">PROG.</span>
            </div>
        </button>`;
    }).join('');
}

function renderColumn2ClientSchedules(consolidatedMonthItems, isAdmin) {
    if (!state.selectedCompanyName) {
        return `
        <div class="bg-white/80 border border-dashed border-[#e6d5a8] rounded-2xl p-8 text-center flex flex-col items-center justify-center gap-2 text-[#6a6a6a]">
            <span class="material-symbols-outlined text-[34px] text-[#fa520f]/70">touch_app</span>
            <p class="text-xs font-bold uppercase">Selecione uma empresa na primeira coluna para visualizar suas programações do mês.</p>
        </div>`;
    }

    const clientItems = consolidatedMonthItems.filter(
        item => item.empresa.toUpperCase() === state.selectedCompanyName.toUpperCase()
    );

    if (clientItems.length === 0) {
        return `
        <div class="bg-white/80 border border-dashed border-[#e6d5a8] rounded-2xl p-8 text-center flex flex-col items-center justify-center gap-2 text-[#6a6a6a]">
            <span class="material-symbols-outlined text-[32px] text-[#6a6a6a]/60">event_busy</span>
            <p class="text-xs font-bold uppercase">Nenhuma programação para ${escapeHTML(state.selectedCompanyName)} em ${MONTH_NAMES_PT[state.month]} / ${state.year}.</p>
        </div>`;
    }

    return clientItems.map(item => renderScheduleCard(item, { showClientProminent: false, isAdmin })).join('');
}

function renderColumn3Consolidated(consolidatedMonthItems, isAdmin, companyColorIndexMap = null) {
    const filtered = filterConsolidatedSchedules(consolidatedMonthItems, state.filters);
    const groups = groupSchedulesByDate(filtered);
    const todayISO = getTodayISODate();
    state.lastRenderedDates = groups.map(g => g.date);

    if (groups.length === 0) {
        return `
        <div class="bg-white/80 border border-dashed border-[#e6d5a8] rounded-2xl p-8 text-center flex flex-col items-center justify-center gap-2 text-[#6a6a6a]">
            <span class="material-symbols-outlined text-[32px] text-[#6a6a6a]/60">calendar_today</span>
            <p class="text-xs font-bold uppercase">Nenhuma programação encontrada para este mês / filtro.</p>
        </div>`;
    }

    let lastCompanyKey = null;
    let lastColorIdx = -1;

    return groups.map(group => {
        const isToday = group.date === todayISO;
        const isCollapsed = state.collapsedDates.has(group.date);
        const headerClass = isToday
            ? 'bg-[#fa520f] text-white border-[#fa520f]'
            : 'bg-[#fff8e0] text-[#1f1f1f] border-[#e6d5a8] hover:border-[#fa520f]';

        // Garante anti-colisão visual entre empresas diferentes no mesmo dia e em cards consecutivos
        const dayCompanyColorMap = new Map();
        const usedColorsInDay = new Set();

        const cardsHtml = group.items.map(item => {
            const compKey = String(item.empresa || '').trim().toUpperCase();
            let colorIdx;
            if (dayCompanyColorMap.has(compKey)) {
                colorIdx = dayCompanyColorMap.get(compKey);
            } else {
                const baseIdx = getBaseCompanyColorIdx(compKey, companyColorIndexMap);
                colorIdx = baseIdx;
                for (let step = 0; step < COMPANY_BADGE_PALETTE.length; step++) {
                    const candidate = (baseIdx + step) % COMPANY_BADGE_PALETTE.length;
                    const collidesWithPrev = compKey !== lastCompanyKey && candidate === lastColorIdx;
                    if (!usedColorsInDay.has(candidate) && !collidesWithPrev) {
                        colorIdx = candidate;
                        break;
                    }
                }
                if (compKey !== lastCompanyKey && colorIdx === lastColorIdx) {
                    colorIdx = (lastColorIdx + 1) % COMPANY_BADGE_PALETTE.length;
                }
                dayCompanyColorMap.set(compKey, colorIdx);
                usedColorsInDay.add(colorIdx);
            }
            lastCompanyKey = compKey;
            lastColorIdx = colorIdx;

            return renderScheduleCard(item, {
                showClientProminent: true,
                isAdmin,
                companyStyle: COMPANY_BADGE_PALETTE[colorIdx]
            });
        }).join('');

        return `
        <div class="space-y-2">
            <button type="button" onclick="window.toggleGeneralScheduleDateCollapse('${escapeHTML(group.date)}')"
                class="w-full sticky top-0 z-10 px-3 py-1.5 rounded-xl border text-[11px] font-black uppercase flex items-center justify-between shadow-sm cursor-pointer transition-colors ${headerClass}">
                <span class="flex items-center gap-1.5">
                    <span class="material-symbols-outlined text-[16px]">${isCollapsed ? 'chevron_right' : 'expand_more'}</span>
                    <span>${escapeHTML(group.dateBR)}${isToday ? ' — HOJE' : ''}</span>
                </span>
                <span>${group.items.length} ${group.items.length === 1 ? 'SERVIÇO' : 'SERVIÇOS'}</span>
            </button>
            <div class="space-y-2.5 pl-1 ${isCollapsed ? 'hidden' : ''}">
                ${cardsHtml}
            </div>
        </div>`;
    }).join('');
}

export function renderGeneralSchedulingView() {
    const root = document.getElementById('general-scheduling-view');
    if (!root) return;

    const { companies, assets, events, currentUser } = getAppContext();
    const isAdmin = isCurrentUserAdmin(currentUser);

    const monthLabel = `${MONTH_NAMES_PT[state.month]} / ${state.year}`;
    const consolidatedMonth = buildConsolidatedMonthSchedules({
        manualSchedules: manualSchedulesStore,
        preventiveEvents: events,
        allAssetsList: assets,
        year: state.year,
        month: state.month
    });
    const countsMap = countSchedulesByCompany(consolidatedMonth);

    const companyColorIndexMap = new Map();
    [...(companies || [])]
        .map(c => (typeof c === 'string' ? c : (c?.name || '')))
        .map(n => n.trim().toUpperCase())
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b, 'pt-BR', { sensitivity: 'base' }))
        .forEach((name, idx) => {
            if (!companyColorIndexMap.has(name)) companyColorIndexMap.set(name, idx);
        });

    const hasActiveFilters = Boolean(
        state.filters.clientSearch ||
        state.filters.periodStart ||
        state.filters.periodEnd ||
        state.filters.serviceType ||
        state.filters.status
    );

    const col1Html = renderColumn1Clients(companies, countsMap);
    const col2Html = renderColumn2ClientSchedules(consolidatedMonth, isAdmin);
    const col3Html = renderColumn3Consolidated(consolidatedMonth, isAdmin, companyColorIndexMap);

    const filtersBarHtml = `
        <div class="bg-white border border-[#e6d5a8] rounded-2xl p-2.5 shadow-sm space-y-2 shrink-0">
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                <input type="text" id="gs-filter-client" value="${escapeHTML(state.filters.clientSearch)}"
                    oninput="window.updateGeneralScheduleFilter('clientSearch', this.value)"
                    placeholder="PESQUISAR CLIENTE..."
                    class="w-full bg-surface-container-low border border-outline py-1.5 px-2.5 text-[11px] font-bold uppercase text-on-surface rounded-xl outline-none focus:ring-2 focus:ring-primary">
                <select id="gs-filter-service" onchange="window.updateGeneralScheduleFilter('serviceType', this.value)"
                    class="w-full bg-surface-container-low border border-outline py-1.5 px-2 text-[11px] font-bold uppercase text-on-surface rounded-xl outline-none focus:ring-2 focus:ring-primary">
                    <option value="">TIPO DE SERVIÇO (TODOS)</option>
                    <option value="INSPEÇÃO PREVENTIVA" ${state.filters.serviceType === 'INSPEÇÃO PREVENTIVA' ? 'selected' : ''}>INSPEÇÃO PREVENTIVA</option>
                    ${GENERAL_SERVICE_TYPES.map(t => `<option value="${t}" ${state.filters.serviceType === t ? 'selected' : ''}>${t}</option>`).join('')}
                </select>
                <select id="gs-filter-status" onchange="window.updateGeneralScheduleFilter('status', this.value)"
                    class="w-full bg-surface-container-low border border-outline py-1.5 px-2 text-[11px] font-bold uppercase text-on-surface rounded-xl outline-none focus:ring-2 focus:ring-primary">
                    <option value="">STATUS (TODOS)</option>
                    <option value="AGENDADO" ${state.filters.status === 'AGENDADO' ? 'selected' : ''}>AGENDADO</option>
                    <option value="CONCLUÍDO" ${state.filters.status === 'CONCLUÍDO' ? 'selected' : ''}>CONCLUÍDO</option>
                    <option value="CANCELADO" ${state.filters.status === 'CANCELADO' ? 'selected' : ''}>CANCELADO</option>
                </select>
                <div class="flex items-center gap-1">
                    <input type="date" id="gs-filter-start" value="${escapeHTML(state.filters.periodStart)}"
                        onchange="window.updateGeneralScheduleFilter('periodStart', this.value)"
                        title="Data inicial do período"
                        class="w-1/2 bg-surface-container-low border border-outline py-1.5 px-1.5 text-[10px] font-bold text-on-surface rounded-xl outline-none">
                    <input type="date" id="gs-filter-end" value="${escapeHTML(state.filters.periodEnd)}"
                        onchange="window.updateGeneralScheduleFilter('periodEnd', this.value)"
                        title="Data final do período"
                        class="w-1/2 bg-surface-container-low border border-outline py-1.5 px-1.5 text-[10px] font-bold text-on-surface rounded-xl outline-none">
                </div>
            </div>
            ${hasActiveFilters ? `
            <div class="flex justify-end">
                <button type="button" onclick="window.clearGeneralScheduleFilters()" class="text-[10px] font-extrabold uppercase text-[#fa520f] hover:underline flex items-center gap-1 cursor-pointer">
                    <span class="material-symbols-outlined text-[14px]">filter_alt_off</span>Limpar Filtros
                </button>
            </div>` : ''}
        </div>
    `;

    // Sincroniza controles na barra superior desktop (<header>)
    const headerMonthEl = document.getElementById('gs-header-month-display');
    if (headerMonthEl) headerMonthEl.textContent = monthLabel;
    const headerNewBtn = document.getElementById('gs-header-new-btn');
    if (headerNewBtn) headerNewBtn.classList.toggle('hidden', !isAdmin);

    root.innerHTML = `
        <!-- CABEÇALHO MENSAL + BOTÃO NOVA PROGRAMAÇÃO (EXCLUSIVO MOBILE / APK) -->
        <div class="w-full bg-[#fff8e0] text-[#1f1f1f] py-2.5 px-4 flex md:hidden flex-wrap items-center justify-between gap-2 shadow-sm border-b border-[#e6d5a8] shrink-0 select-none">
            <div class="flex items-center gap-2">
                <button type="button" onclick="window.changeGeneralScheduleMonth(-1)" class="w-8 h-8 rounded-xl bg-white border border-[#e6d5a8] flex items-center justify-center hover:border-[#fa520f] transition-colors cursor-pointer" title="Mês Anterior">
                    <span class="material-symbols-outlined text-[20px]">chevron_left</span>
                </button>
                <span id="gs-month-display" class="font-extrabold text-xs tracking-wider uppercase min-w-[125px] text-center">${monthLabel}</span>
                <button type="button" onclick="window.changeGeneralScheduleMonth(1)" class="w-8 h-8 rounded-xl bg-white border border-[#e6d5a8] flex items-center justify-center hover:border-[#fa520f] transition-colors cursor-pointer" title="Próximo Mês">
                    <span class="material-symbols-outlined text-[20px]">chevron_right</span>
                </button>
            </div>

            ${isAdmin ? `
            <button type="button" onclick="window.openGeneralScheduleModal()" class="bg-[#fa520f] hover:brightness-110 text-white font-extrabold py-1.5 px-3 rounded-xl flex items-center gap-1 text-[11px] uppercase shadow-sm transition-all cursor-pointer">
                <span class="material-symbols-outlined text-[16px]">add_circle</span>
                <span>NOVA</span>
            </button>` : `<div class="text-[10px] font-bold uppercase text-[#6a6a6a]">VISUALIZAÇÃO</div>`}
        </div>

        <!-- NAVEGAÇÃO MOBILE POR ABAS -->
        <div class="flex md:hidden gap-1.5 px-3 pt-2 shrink-0">
            <button type="button" onclick="window.setGeneralScheduleMobileTab('clients')" class="flex-1 py-2 rounded-xl text-[11px] font-extrabold uppercase border transition-all ${state.mobileTab === 'clients' ? 'bg-[#fa520f] text-white border-[#fa520f]' : 'bg-white text-[#1f1f1f] border-[#e6d5a8]'}">Clientes</button>
            <button type="button" onclick="window.setGeneralScheduleMobileTab('client')" class="flex-1 py-2 rounded-xl text-[11px] font-extrabold uppercase border transition-all ${state.mobileTab === 'client' ? 'bg-[#fa520f] text-white border-[#fa520f]' : 'bg-white text-[#1f1f1f] border-[#e6d5a8]'}">Do Cliente</button>
            <button type="button" onclick="window.setGeneralScheduleMobileTab('general')" class="flex-1 py-2 rounded-xl text-[11px] font-extrabold uppercase border transition-all ${state.mobileTab === 'general' ? 'bg-[#fa520f] text-white border-[#fa520f]' : 'bg-white text-[#1f1f1f] border-[#e6d5a8]'}">Geral (${consolidatedMonth.length})</button>
        </div>

        <!-- MOBILE CONTEÚDO -->
        <div class="flex md:hidden flex-col flex-1 min-h-0 p-3 gap-3 overflow-y-auto">
            ${state.mobileTab === 'clients' ? col1Html : ''}
            ${state.mobileTab === 'client' ? col2Html : ''}
            ${state.mobileTab === 'general' ? `
                ${filtersBarHtml}
                <div class="flex items-center justify-end gap-2">
                    <button type="button" onclick="window.collapseAllGeneralScheduleDates()" class="px-2.5 py-1 rounded-lg border border-[#e6d5a8] bg-white text-[10px] font-bold uppercase text-[#1f1f1f] flex items-center gap-1 cursor-pointer">
                        <span class="material-symbols-outlined text-[14px]">unfold_less</span>Retrair Tudo
                    </button>
                    <button type="button" onclick="window.expandAllGeneralScheduleDates()" class="px-2.5 py-1 rounded-lg border border-[#e6d5a8] bg-white text-[10px] font-bold uppercase text-[#1f1f1f] flex items-center gap-1 cursor-pointer">
                        <span class="material-symbols-outlined text-[14px]">unfold_more</span>Expandir Tudo
                    </button>
                </div>
                <div class="space-y-3">${col3Html}</div>
            ` : ''}
        </div>

        <!-- DESKTOP: 3 COLUNAS COM ROLAGEM INDEPENDENTE -->
        <div class="hidden md:grid grid-cols-12 gap-4 mt-2 h-full flex-1 min-h-0">
            <!-- COLUNA 1: CLIENTES -->
            <section class="col-span-3 flex flex-col min-h-0 h-full">
                <div class="px-1 pb-1.5 flex items-center justify-between shrink-0">
                    <h3 class="text-xs font-black uppercase tracking-wider text-[#1f1f1f]">1. CLIENTES</h3>
                    <span class="text-[10px] font-bold uppercase text-[#6a6a6a]">A–Z</span>
                </div>
                <div class="overflow-y-auto flex-1 flex flex-col gap-2.5 pr-1">
                    ${col1Html}
                </div>
            </section>

            <!-- COLUNA 2: PROGRAMAÇÃO DO CLIENTE SELECIONADO -->
            <section class="col-span-4 flex flex-col min-h-0 h-full">
                <div class="px-1 pb-1.5 flex items-center justify-between shrink-0">
                    <h3 class="text-xs font-black uppercase tracking-wider text-[#1f1f1f] truncate">2. ${state.selectedCompanyName ? escapeHTML(state.selectedCompanyName) : 'PROGRAMAÇÃO DO CLIENTE'}</h3>
                </div>
                <div class="overflow-y-auto flex-1 flex flex-col gap-3 pr-1">
                    ${col2Html}
                </div>
            </section>

            <!-- COLUNA 3: PROGRAMAÇÃO GERAL CONSOLIDADA -->
            <section class="col-span-5 flex flex-col min-h-0 h-full gap-2">
                <div class="px-1 flex items-center justify-between gap-2 shrink-0 flex-wrap">
                    <div class="flex items-center gap-2">
                        <h3 class="text-xs font-black uppercase tracking-wider text-[#1f1f1f]">3. PROGRAMAÇÃO GERAL CONSOLIDADA</h3>
                        <span class="text-[10px] font-extrabold uppercase text-[#fa520f]">${consolidatedMonth.length} NO MÊS</span>
                    </div>
                    <div class="flex items-center gap-1.5">
                        <button type="button" onclick="window.collapseAllGeneralScheduleDates()" class="px-2 py-0.5 rounded-lg border border-[#e6d5a8] bg-white hover:bg-[#fff8e0] text-[10px] font-bold uppercase text-[#1f1f1f] flex items-center gap-1 cursor-pointer transition-colors" title="Retrair todas as datas">
                            <span class="material-symbols-outlined text-[14px]">unfold_less</span>Retrair Tudo
                        </button>
                        <button type="button" onclick="window.expandAllGeneralScheduleDates()" class="px-2 py-0.5 rounded-lg border border-[#e6d5a8] bg-white hover:bg-[#fff8e0] text-[10px] font-bold uppercase text-[#1f1f1f] flex items-center gap-1 cursor-pointer transition-colors" title="Expandir todas as datas">
                            <span class="material-symbols-outlined text-[14px]">unfold_more</span>Expandir Tudo
                        </button>
                    </div>
                </div>
                ${filtersBarHtml}
                <div class="overflow-y-auto flex-1 flex flex-col gap-3 pr-1">
                    ${col3Html}
                </div>
            </section>
        </div>
    `;
}

async function populateModalForm(scheduleToEdit = null) {
    const { companies, users } = getAppContext();
    let resolvedUsers = Array.isArray(users) ? users : [];
    if (resolvedUsers.length === 0) {
        try {
            const dbUsers = await getDBValue('crane_users', []);
            if (Array.isArray(dbUsers) && dbUsers.length > 0) {
                resolvedUsers = dbUsers;
                if (typeof window !== 'undefined') window.usersList = dbUsers;
            }
        } catch (_) {}
    }
    const companySearchEl = document.getElementById('gs-modal-company-search');
    const companySelectEl = document.getElementById('gs-modal-company');
    const serviceSelectEl = document.getElementById('gs-modal-service-type');
    const customServiceWrapper = document.getElementById('gs-modal-custom-service-wrapper');
    const customServiceInput = document.getElementById('gs-modal-custom-service');
    const dateInput = document.getElementById('gs-modal-date');
    const techsContainer = document.getElementById('gs-modal-technicians');
    const localInput = document.getElementById('gs-modal-local');
    const descInput = document.getElementById('gs-modal-description');
    const titleEl = document.getElementById('gs-modal-title');

    state.editingScheduleId = scheduleToEdit ? scheduleToEdit.id : null;
    if (titleEl) titleEl.textContent = scheduleToEdit ? 'EDITAR PROGRAMAÇÃO' : 'NOVA PROGRAMAÇÃO GERAL';

    const sortedCompanies = [...(companies || [])]
        .map(c => (typeof c === 'string' ? { name: c } : c))
        .filter(c => c && c.name)
        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' }));

    if (companySearchEl) companySearchEl.value = '';
    if (companySelectEl) {
        const defaultComp = scheduleToEdit?.empresa || state.selectedCompanyName || '';
        companySelectEl.innerHTML = `<option value="">SELECIONAR CLIENTE...</option>` + sortedCompanies.map(c => {
            const sel = defaultComp && c.name.toUpperCase() === defaultComp.toUpperCase() ? 'selected' : '';
            return `<option value="${escapeHTML(c.name)}" ${sel}>${escapeHTML(c.name.toUpperCase())}</option>`;
        }).join('');
    }

    if (serviceSelectEl) {
        const baseType = scheduleToEdit?.baseServiceType || scheduleToEdit?.serviceType || '';
        serviceSelectEl.innerHTML = `<option value="">SELECIONAR SERVIÇO...</option>` + GENERAL_SERVICE_TYPES.map(t => {
            const sel = baseType === t ? 'selected' : '';
            return `<option value="${t}" ${sel}>${t}</option>`;
        }).join('');
    }
    if (customServiceWrapper && customServiceInput) {
        const isOutros = (scheduleToEdit?.baseServiceType === 'OUTROS');
        customServiceWrapper.classList.toggle('hidden', !isOutros);
        customServiceInput.value = scheduleToEdit?.customServiceType || '';
    }

    if (dateInput) {
        dateInput.value = scheduleToEdit?.date || getTodayISODate();
    }

    document.getElementById('gs-modal-tech-dropdown')?.classList.add('hidden');

    if (techsContainer) {
        const selectedTechs = new Set((scheduleToEdit?.tecnicos || []).map(t => t.toUpperCase()));
        const internalUsers = [...resolvedUsers]
            .filter(u => u && u.name)
            .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' }));

        if (internalUsers.length === 0) {
            techsContainer.innerHTML = `<p class="text-xs text-[#6a6a6a] uppercase p-2">Nenhum técnico cadastrado no Cadastro Interno.</p>`;
        } else {
            techsContainer.innerHTML = internalUsers.map(u => {
                const checked = selectedTechs.has(u.name.trim().toUpperCase()) ? 'checked' : '';
                return `
                <label class="flex items-center gap-2.5 px-3 py-2 rounded-lg hover:bg-[#fff8e0] cursor-pointer text-xs font-bold uppercase text-[#1f1f1f] select-none transition-colors">
                    <input type="checkbox" onchange="window.updateGeneralTechDropdownLabel()" class="gs-tech-checkbox w-4 h-4 rounded border-outline text-[#fa520f] focus:ring-[#fa520f] cursor-pointer shrink-0" value="${escapeHTML(u.name.trim())}" ${checked}>
                    <span class="truncate">${escapeHTML(u.name.toUpperCase())}</span>
                </label>`;
            }).join('');
        }
    }

    window.updateGeneralTechDropdownLabel?.();

    window.updateGeneralModalAssets(scheduleToEdit?.equipamentoId || '');
    if (localInput) localInput.value = scheduleToEdit?.local || '';
    if (descInput) descInput.value = scheduleToEdit?.description || '';
}

export function initGeneralSchedulingBindings() {
    if (typeof window === 'undefined') return;

    window.renderGeneralSchedulingView = renderGeneralSchedulingView;

    window.toggleGeneralTechDropdown = (event) => {
        if (event) {
            event.stopPropagation();
        }
        document.getElementById('gs-modal-tech-dropdown')?.classList.toggle('hidden');
    };

    window.updateGeneralTechDropdownLabel = () => {
        const labelEl = document.getElementById('gs-modal-tech-label');
        if (!labelEl) return;
        const selected = Array.from(document.querySelectorAll('.gs-tech-checkbox:checked'))
            .map(el => (el.value || '').trim().toUpperCase())
            .filter(Boolean);
        labelEl.textContent = selected.length > 0 ? selected.join(', ') : 'SELECIONAR TÉCNICOS...';
    };

    document.addEventListener('click', (e) => {
        const wrapper = document.getElementById('gs-modal-tech-wrapper');
        const dropdown = document.getElementById('gs-modal-tech-dropdown');
        if (wrapper && dropdown && !dropdown.classList.contains('hidden') && !wrapper.contains(e.target)) {
            dropdown.classList.add('hidden');
        }
        if (!e.target.closest('#gs-card-floating-menu') && !e.target.closest('button[onclick*="toggleGeneralScheduleCardMenu"]')) {
            document.getElementById('gs-card-floating-menu')?.remove();
        }
    });

    window.toggleGeneralScheduleCardMenu = (event, itemId, isPreventive, status, dateStr) => {
        if (event) {
            event.stopPropagation();
            event.preventDefault();
        }
        const existing = document.getElementById('gs-card-floating-menu');
        const sameTarget = existing && existing.dataset.itemId === String(itemId);
        existing?.remove();
        if (sameTarget) return;

        const btn = event?.currentTarget || event?.target?.closest('button');
        const rect = btn?.getBoundingClientRect();

        const menu = document.createElement('div');
        menu.id = 'gs-card-floating-menu';
        menu.dataset.itemId = String(itemId);
        menu.className = 'fixed z-[1000] bg-white border border-zinc-200 shadow-2xl rounded-2xl w-48 py-1.5 px-1.5 flex flex-col gap-0.5 select-none';

        if (isPreventive) {
            menu.innerHTML = `
                <button type="button" onclick="document.getElementById('gs-card-floating-menu')?.remove(); window.openPreventiveFromGeneral('${escapeHTML(dateStr)}')"
                    class="w-full text-left px-3 py-2 text-xs font-extrabold uppercase hover:bg-sky-50 text-sky-800 rounded-xl transition-colors flex items-center gap-2.5 cursor-pointer">
                    <span class="material-symbols-outlined text-[18px] text-sky-700">open_in_new</span> ABRIR NA PROGRAMAÇÃO
                </button>
            `;
        } else {
            menu.innerHTML = `
                <button type="button" onclick="document.getElementById('gs-card-floating-menu')?.remove(); window.openGeneralScheduleModal('${escapeHTML(itemId)}')"
                    class="w-full text-left px-3 py-2 text-xs font-extrabold uppercase hover:bg-[#fff8e0] text-[#1f1f1f] rounded-xl transition-colors flex items-center gap-2.5 cursor-pointer">
                    <span class="material-symbols-outlined text-[18px] text-[#fa520f]">edit</span> EDITAR
                </button>
                ${status !== GENERAL_SCHEDULE_STATUS.CONCLUIDO ? `
                <button type="button" onclick="document.getElementById('gs-card-floating-menu')?.remove(); window.updateGeneralScheduleStatus('${escapeHTML(itemId)}', 'CONCLUÍDO')"
                    class="w-full text-left px-3 py-2 text-xs font-extrabold uppercase hover:bg-emerald-50 text-emerald-700 rounded-xl transition-colors flex items-center gap-2.5 cursor-pointer">
                    <span class="material-symbols-outlined text-[18px] text-emerald-600">check_circle</span> CONCLUÍDO
                </button>` : ''}
                ${status !== GENERAL_SCHEDULE_STATUS.CANCELADO ? `
                <button type="button" onclick="document.getElementById('gs-card-floating-menu')?.remove(); window.updateGeneralScheduleStatus('${escapeHTML(itemId)}', 'CANCELADO')"
                    class="w-full text-left px-3 py-2 text-xs font-extrabold uppercase hover:bg-amber-50 text-amber-800 rounded-xl transition-colors flex items-center gap-2.5 cursor-pointer">
                    <span class="material-symbols-outlined text-[18px] text-amber-600">cancel</span> CANCELAR
                </button>` : ''}
                <div class="h-px bg-zinc-100 my-0.5"></div>
                <button type="button" onclick="document.getElementById('gs-card-floating-menu')?.remove(); window.deleteGeneralSchedule('${escapeHTML(itemId)}')"
                    class="w-full text-left px-3 py-2 text-xs font-extrabold uppercase hover:bg-red-50 text-red-600 rounded-xl transition-colors flex items-center gap-2.5 cursor-pointer">
                    <span class="material-symbols-outlined text-[18px] text-red-600">delete</span> EXCLUIR
                </button>
            `;
        }

        document.body.appendChild(menu);

        if (rect) {
            const menuWidth = 192;
            const menuHeight = menu.offsetHeight || 160;
            const left = Math.max(8, Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 8));
            const top = (rect.bottom + 4 + menuHeight > window.innerHeight)
                ? Math.max(8, rect.top - menuHeight - 4)
                : rect.bottom + 4;
            menu.style.left = `${left}px`;
            menu.style.top = `${top}px`;
        }
    };

    window.reloadGeneralSchedulesAndRender = async () => {
        try {
            const loaded = await loadGeneralSchedules();
            manualSchedulesStore = loaded;
        } catch (e) {
            console.warn('CRANE GENERAL SCHEDULES: Erro ao carregar programações:', e);
        }
        renderGeneralSchedulingView();
    };

    // Carrega dados locais/nuvem na inicialização e escuta sincronizações em segundo plano
    window.reloadGeneralSchedulesAndRender();
    window.addEventListener('crane:cloud-synced', () => {
        const viewEl = document.getElementById('general-scheduling-view');
        if (viewEl && !viewEl.classList.contains('hidden')) {
            window.reloadGeneralSchedulesAndRender();
        }
    });

    window.changeGeneralScheduleMonth = (delta) => {
        const d = new Date(state.year, state.month + delta, 1);
        state.year = d.getFullYear();
        state.month = d.getMonth();
        renderGeneralSchedulingView();
    };

    window.selectGeneralScheduleCompany = (companyName) => {
        state.selectedCompanyName = companyName;
        if (window.innerWidth < 768) {
            state.mobileTab = 'client';
        }
        renderGeneralSchedulingView();
    };

    window.setGeneralScheduleMobileTab = (tab) => {
        state.mobileTab = tab;
        renderGeneralSchedulingView();
    };

    window.updateGeneralScheduleFilter = (key, value) => {
        state.filters[key] = value;
        renderGeneralSchedulingView();
    };

    window.clearGeneralScheduleFilters = () => {
        state.filters = { clientSearch: '', periodStart: '', periodEnd: '', serviceType: '', status: '' };
        renderGeneralSchedulingView();
    };

    window.toggleGeneralScheduleDateCollapse = (dateStr) => {
        if (!dateStr) return;
        if (state.collapsedDates.has(dateStr)) {
            state.collapsedDates.delete(dateStr);
        } else {
            state.collapsedDates.add(dateStr);
        }
        renderGeneralSchedulingView();
    };

    window.collapseAllGeneralScheduleDates = () => {
        (state.lastRenderedDates || []).forEach(d => state.collapsedDates.add(d));
        renderGeneralSchedulingView();
    };

    window.expandAllGeneralScheduleDates = () => {
        state.collapsedDates.clear();
        renderGeneralSchedulingView();
    };

    window.openGeneralScheduleModal = async (scheduleId = null) => {
        const { currentUser } = getAppContext();
        if (!isCurrentUserAdmin(currentUser)) {
            window.showAlert?.('APENAS ADMINISTRADORES PODEM CADASTRAR OU EDITAR PROGRAMAÇÕES.', 'warning');
            return;
        }
        const existing = scheduleId ? manualSchedulesStore.find(s => String(s.id) === String(scheduleId)) : null;
        await populateModalForm(existing || null);
        document.getElementById('modal-general-schedule')?.classList.remove('hidden');
    };

    window.closeGeneralScheduleModal = () => {
        document.getElementById('modal-general-schedule')?.classList.add('hidden');
        state.editingScheduleId = null;
    };

    window.filterGeneralModalCompanies = (query) => {
        const { companies } = getAppContext();
        const selectEl = document.getElementById('gs-modal-company');
        if (!selectEl) return;
        const q = String(query || '').trim().toLowerCase();
        const filtered = (companies || [])
            .map(c => (typeof c === 'string' ? { name: c } : c))
            .filter(c => c && c.name && (!q || c.name.toLowerCase().includes(q)))
            .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' }));

        selectEl.innerHTML = `<option value="">SELECIONAR CLIENTE...</option>` + filtered.map(c =>
            `<option value="${escapeHTML(c.name)}">${escapeHTML(c.name.toUpperCase())}</option>`
        ).join('');
    };

    window.handleGeneralServiceTypeChange = (val) => {
        const wrapper = document.getElementById('gs-modal-custom-service-wrapper');
        if (wrapper) wrapper.classList.toggle('hidden', val !== 'OUTROS');
    };

    window.updateGeneralModalAssets = (selectedEquipId = '') => {
        const { assets } = getAppContext();
        const companyName = document.getElementById('gs-modal-company')?.value || '';
        const equipSelect = document.getElementById('gs-modal-equipment');
        if (!equipSelect) return;

        const filtered = (assets || [])
            .filter(a => a && a.empresa && companyName && a.empresa.toLowerCase() === companyName.toLowerCase())
            .sort((a, b) => String(a.id || '').localeCompare(String(b.id || ''), 'pt-BR', { numeric: true }));

        equipSelect.innerHTML = `<option value="">NENHUM / SERVIÇO GERAL</option>` + filtered.map(a => {
            const sel = selectedEquipId && String(a.id) === String(selectedEquipId) ? 'selected' : '';
            return `<option value="${escapeHTML(a.id)}" data-local="${escapeHTML(a.local || '')}" data-nome="${escapeHTML(a.nome || a.tipo || '')}" ${sel}>${escapeHTML(a.id)} — ${escapeHTML((a.nome || a.tipo || '').toUpperCase())}</option>`;
        }).join('');
    };

    window.applyEquipmentLocationToGeneralModal = () => {
        const equipSelect = document.getElementById('gs-modal-equipment');
        const localInput = document.getElementById('gs-modal-local');
        if (!equipSelect || !localInput) return;
        const opt = equipSelect.options[equipSelect.selectedIndex];
        const assetLocal = opt?.getAttribute('data-local') || '';
        if (assetLocal && !localInput.value.trim()) {
            localInput.value = assetLocal.toUpperCase();
        }
    };

    window.saveGeneralScheduleForm = async () => {
        const empresa = document.getElementById('gs-modal-company')?.value?.trim() || '';
        const serviceType = document.getElementById('gs-modal-service-type')?.value?.trim() || '';
        const customServiceType = document.getElementById('gs-modal-custom-service')?.value?.trim() || '';
        const date = document.getElementById('gs-modal-date')?.value?.trim() || '';
        const equipSelect = document.getElementById('gs-modal-equipment');
        const equipamentoId = equipSelect?.value?.trim() || '';
        const equipamentoNome = equipSelect?.options[equipSelect.selectedIndex]?.getAttribute('data-nome') || '';
        const local = document.getElementById('gs-modal-local')?.value?.trim().toUpperCase() || '';
        const description = document.getElementById('gs-modal-description')?.value?.trim().toUpperCase() || '';
        const tecnicos = Array.from(document.querySelectorAll('.gs-tech-checkbox:checked')).map(el => el.value);

        if (!empresa) return window.showAlert?.('SELECIONE O CLIENTE.', 'warning');
        if (!serviceType) return window.showAlert?.('SELECIONE O TIPO DE SERVIÇO.', 'warning');
        if (serviceType === 'OUTROS' && !customServiceType) return window.showAlert?.('INFORME O TIPO DE SERVIÇO PERSONALIZADO.', 'warning');
        if (!date) return window.showAlert?.('INFORME A DATA DA PROGRAMAÇÃO.', 'warning');

        const { companies } = getAppContext();
        const matchedCompany = (companies || [])
            .map(c => (typeof c === 'string' ? { name: c } : c))
            .find(c => c && c.name && c.name.trim().toUpperCase() === empresa.toUpperCase());

        const now = new Date().toISOString();
        const existing = state.editingScheduleId
            ? manualSchedulesStore.find(s => String(s.id) === String(state.editingScheduleId))
            : null;

        const recordPayload = {
            id: existing ? existing.id : `gs_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            companyId: matchedCompany?.id || existing?.companyId || null,
            empresa,
            serviceType,
            baseServiceType: serviceType,
            customServiceType: serviceType === 'OUTROS' ? customServiceType.toUpperCase() : '',
            date,
            equipamentoId,
            equipamentoNome,
            local,
            description,
            tecnicos,
            status: existing ? existing.status : GENERAL_SCHEDULE_STATUS.AGENDADO,
            createdAt: existing?.createdAt || now,
            updatedAt: now
        };

        try {
            const { list } = await saveGeneralScheduleRecord(recordPayload, manualSchedulesStore);
            manualSchedulesStore = list;
            window.closeGeneralScheduleModal();
            renderGeneralSchedulingView();
            window.showAlert?.('PROGRAMAÇÃO SALVA COM SUCESSO!', 'success');
        } catch (err) {
            window.showAlert?.(`ERRO AO SALVAR PROGRAMAÇÃO: ${err.message || err}`, 'error');
        }
    };

    window.updateGeneralScheduleStatus = async (scheduleId, newStatus) => {
        const existing = manualSchedulesStore.find(s => String(s.id) === String(scheduleId));
        if (!existing) return;
        const updatedRecord = {
            ...existing,
            status: newStatus,
            updatedAt: new Date().toISOString()
        };
        try {
            const { list } = await saveGeneralScheduleRecord(updatedRecord, manualSchedulesStore);
            manualSchedulesStore = list;
            renderGeneralSchedulingView();
            window.showAlert?.(`PROGRAMAÇÃO MARCADA COMO ${newStatus}.`, 'success');
        } catch (err) {
            window.showAlert?.(`ERRO AO ATUALIZAR STATUS: ${err.message || err}`, 'error');
        }
    };

    window.deleteGeneralSchedule = (scheduleId) => {
        const { currentUser } = getAppContext();
        if (!isCurrentUserAdmin(currentUser)) {
            window.showAlert?.('APENAS ADMINISTRADORES PODEM EXCLUIR PROGRAMAÇÕES.', 'warning');
            return;
        }
        const existing = manualSchedulesStore.find(s => String(s.id) === String(scheduleId));
        if (!existing) return;

        const doDelete = async () => {
            try {
                manualSchedulesStore = await deleteGeneralScheduleRecord(scheduleId, manualSchedulesStore);
                renderGeneralSchedulingView();
                window.showAlert?.('PROGRAMAÇÃO EXCLUÍDA COM SUCESSO!', 'success');
            } catch (err) {
                window.showAlert?.(`ERRO AO EXCLUIR PROGRAMAÇÃO: ${err.message || err}`, 'error');
            }
        };

        if (typeof window.showAlert === 'function') {
            window.showAlert(
                `DESEJA EXCLUIR PERMANENTEMENTE A PROGRAMAÇÃO DE "${(existing.empresa || '').toUpperCase()}" (${formatDateBR(existing.date)})?`,
                'warning',
                doDelete
            );
        } else {
            doDelete();
        }
    };

    window.openPreventiveFromGeneral = (dateStr) => {
        if (dateStr && typeof window.currentCalendarDate !== 'undefined') {
            const parts = String(dateStr).split('-');
            if (parts.length === 3) {
                window.currentCalendarDate = new Date(Number(parts[0]), Number(parts[1]) - 1, 1);
            }
        }
        window.switchView?.('dashboard');
    };
}
