import { companies, allAssetsList, getStoredData, setStoredData, usersList, setUsersList, setAllAssetsList, setCompanies, loadAllDataFromDB, getDBValue, setDBValue, deleteDBValue, getTenantKey, updateArrayInPlace, deleteUserFromCloud, deleteCompanyFromCloud, deleteCompanyAssetsFromCloud, deleteCompanyAllDataFromCloud, deleteInternalCompanyFromCloud, deleteAssetFromCloud, deleteOrderFromCloud, deleteReportFromCloud, deleteEventFromCloud, openOrders, setOpenOrders, finalizedReports, setFinalizedReports, syncAllFromSupabase, syncKeyToSupabase, eventsList, setEventsList, migrateOrderMediaToReport } from './data.js';
import { monthsMap, monthNames, parseAssetDate, formatDateToDisplay, hashPassword, formatShortName } from './utils.js';
import { renderCompanies as renderCompaniesUI, renderAssetsTable, getDefaultAssetImage, getDefaultCompanyLogo } from './ui-render.js';
import { renderObservationBlock, renderNode, renderCustomChecklistItemRow, renderResponsibleCard } from './checklist-render.js';
import { mountChecklistForm, getFormRoot, collectFormData } from './checklist-ui.js';
import { createInspectionDocument, validateBeforeSend, validateTechniciansSelected, mergeLegacyReport, shouldReconcileTemplateSchema } from './checklist-state.js';
import { acquireLock, releaseLock, getCurrentUser, setCurrentUser } from './locks.js';
import { getTenantCode, isSupabaseConfigured, getActiveSupabase, dbUpsert } from './supabase.js';
import { CHECKLIST_SCHEMA } from './checklist-schema.js';
import { showPrintLoadingOverlay, hidePrintLoadingOverlay, collectAllReportImageUrls, preloadImageUrls, printReportPDF, getChecklistPrintHTML } from './modules/reports/reports-pdf.js';
import { filterReports, formatReportNumber, normalizeComp as normCompReports, normalizeAssetId as normAssetReports, getReportTechniciansDisplay, getNextAvailableReportId } from './modules/reports/reports-service.js';
import { renderTemplatesView, populateAssetTemplateDropdown, openCorretivaItemsPicker, autoResizeTextarea } from './modules/templates/templates-ui.js';
import { getTemplates, getTemplateById, getTemplateByName, convertTemplateToChecklistSchema, loadTemplates, getAssetTemplates, getUserAssetTemplates, getAssetTemplateById, getAssetTemplateByTypeOrName, loadAssetTemplates, SYSTEM_INSPECTION_TEMPLATE_ID, SYSTEM_ASSET_TEMPLATE_ID } from './modules/templates/templates-module.js';
import { reserveNextAssetId, prepareAssetPayload, parseAssetSequenceNumber, getAssetTechnicalFields } from './modules/assets/assets-service.js';
import { generateNextOrderId, saveDraftOrder, deleteDraftOrder, saveFastLocalDraft, getFastLocalDraft, clearFastLocalDraft } from './modules/orders/orders-service.js';
import { initNativeFeatures } from './native.js';
import { calculateRecurringDate, buildScheduledEventId, filterEventsOnSingleDelete, filterEventsOnGroupDelete, getEventCloudIdsToDelete, generateScheduledEvents, formatCompanyAddress, formatDateCardDisplay } from './modules/scheduling/scheduling-service.js';
import { initGeneralSchedulingBindings, renderGeneralSchedulingView } from './modules/general-scheduling/general-scheduling-ui.js';
import {
    isCurrentUserAdmin,
    isCurrentUserTechnician,
    getReportEditDeadline,
    isReportWithinEditPeriod,
    canEditReport,
    canDeleteReport,
    canExtendReportEditPeriod,
    canAssignReport,
    canManageOpenOrder,
    canReassignOpenOrder,
    canManageScheduling,
    canManageCompaniesAndAssets,
    canAccessTemplates,
    canAccessUsers
} from './modules/auth/auth-permissions.js';

window.isCurrentUserAdmin = isCurrentUserAdmin;
window.isCurrentUserTechnician = isCurrentUserTechnician;
window.canEditReport = canEditReport;
window.canDeleteReport = canDeleteReport;
window.canAssignReport = canAssignReport;
window.canManageOpenOrder = canManageOpenOrder;

window.calculateRecurringDate = calculateRecurringDate;
window.formatCompanyAddress = formatCompanyAddress;
window.formatDateCardDisplay = formatDateCardDisplay;
window.getAssetTechnicalFields = getAssetTechnicalFields;

window.hidePrintLoadingOverlay = hidePrintLoadingOverlay;
window.getChecklistPrintHTML = getChecklistPrintHTML;
window.allAssetsList = allAssetsList;
window.companies = companies;
window.eventsList = eventsList;
window.getCurrentUser = getCurrentUser;
initGeneralSchedulingBindings();

console.log('CRANE PRO: Iniciando carregamento do módulo app.js...');
initNativeFeatures();

// --- GLOBAL FUNCTIONS (EXPOSED TO WINDOW) ---
// --- GLOBAL STATE ---

const today = new Date();
today.setHours(0, 0, 0, 0);
let assets = getStoredData('crane_assets', []);
let events = eventsList;

function runMigrationsAndSync() {
    // Sincronização inicial de propriedades técnicas entre listas locais

    // Migração dos ativos no localStorage para corresponder às especificações da nova lista técnica
    assets = assets.map(a => {
        const matchingTechnicalAsset = allAssetsList.find(ta => ta.id === a.id);
        if (matchingTechnicalAsset) {
            return {
                ...a,
                empresa: matchingTechnicalAsset.empresa,
                tipo: matchingTechnicalAsset.tipo,
                local: matchingTechnicalAsset.local
            };
        }
        return a;
    });

    setStoredData('crane_assets', assets, false);

    // Atualiza eventos garantindo que tipo e local sejam enriquecidos a partir do cadastro tecnico allAssetsList
    if (events && events.length > 0) {
        const enrichedEvents = events.map(e => {
            const ta = allAssetsList.find(a => a.id === e.equipamento || a.id === e.id);
            return {
                ...e,
                tipo: (e.tipo && e.tipo !== 'N/A') ? e.tipo : (ta ? (ta.tipo || ta.nome || 'N/A') : 'N/A'),
                local: (e.local && e.local !== 'SETOR OPERACIONAL') ? e.local : (ta ? (ta.local || 'SETOR OPERACIONAL') : 'SETOR OPERACIONAL')
            };
        });
        updateArrayInPlace(events, enrichedEvents);
        updateArrayInPlace(eventsList, enrichedEvents);
        setStoredData('crane_events', events, false);
    }

    // Migração das ordens de serviço e relatórios no localStorage para usar os novos tipos
    updateArrayInPlace(openOrders, openOrders.map(order => {
        const matchingTechnicalAsset = allAssetsList.find(ta => ta.id === order.equipamentoId || ta.id === order.equipamento);
        if (matchingTechnicalAsset) {
            return {
                ...order,
                empresa: matchingTechnicalAsset.empresa,
                equipamentoNome: matchingTechnicalAsset.nome,
                equipamento: matchingTechnicalAsset.nome,
                tipo: matchingTechnicalAsset.tipo,
                assetInfo: `${matchingTechnicalAsset.nome} — ${matchingTechnicalAsset.empresa}`
            };
        }
        return order;
    }));
    setStoredData('crane_open_orders', openOrders, false);

    updateArrayInPlace(finalizedReports, finalizedReports.map(report => {
        const matchingTechnicalAsset = allAssetsList.find(ta => ta.id === report.equipamentoId || ta.id === report.equipamento);
        if (matchingTechnicalAsset) {
            return {
                ...report,
                empresa: matchingTechnicalAsset.empresa,
                equipamentoNome: matchingTechnicalAsset.nome,
                equipamento: matchingTechnicalAsset.nome,
                tipo: matchingTechnicalAsset.tipo,
                assetInfo: `${matchingTechnicalAsset.nome} — ${matchingTechnicalAsset.empresa}`
            };
        }
        return report;
    }));
    setStoredData('crane_reports', finalizedReports, false);

}

// Executa as migrações iniciais síncronas usando o cache do localStorage
runMigrationsAndSync();

function formatDateFromDate(d) {
    const day = String(d.getDate()).padStart(2, '0');
    const months = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];
    return `${day}/${months[d.getMonth()]}/${d.getFullYear()}`;
}
let selectedCompany = companies.length > 0 ? (typeof companies[0] === 'string' ? companies[0] : companies[0].name) : "";
let isGlobalFilterActive = true;
let currentView = 'dashboard';
let editingOrderId = null;
let reportToDelete = null;
let filterMonthOffset = 0;
let currentViewDate = new Date();

let currentChecklistContext = null;

// --- HELPERS ---

function getCompanyColor(empresa) {
    const colors = [
        { color: 'border-blue-600 bg-blue-50/50', textColor: 'text-blue-900' },
        { color: 'border-emerald-600 bg-emerald-50/50', textColor: 'text-emerald-900' },
        { color: 'border-amber-600 bg-amber-50/50', textColor: 'text-amber-900' },
        { color: 'border-purple-600 bg-purple-50/50', textColor: 'text-purple-900' },
        { color: 'border-cyan-600 bg-cyan-50/50', textColor: 'text-cyan-900' },
        { color: 'border-indigo-600 bg-indigo-50/50', textColor: 'text-indigo-900' },
        { color: 'border-orange-600 bg-orange-50/50', textColor: 'text-orange-900' },
        { color: 'border-teal-600 bg-teal-50/50', textColor: 'text-teal-900' },
        { color: 'border-fuchsia-600 bg-fuchsia-50/50', textColor: 'text-fuchsia-900' },
        { color: 'border-sky-600 bg-sky-50/50', textColor: 'text-sky-900' }
    ];
    let hash = 0;
    const str = String(empresa || '').toUpperCase();
    for (let i = 0; i < str.length; i++) {
        hash = str.charCodeAt(i) + ((hash << 5) - hash);
    }
    const index = Math.abs(hash) % colors.length;
    return colors[index];
}

function formatDate(days) {
    const d = new Date();
    d.setDate(new Date().getDate() + days);
    const day = String(d.getDate()).padStart(2, '0');
    const months = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];
    return `${day}/${months[d.getMonth()]}/${d.getFullYear()}`;
}

function saveAssets() {
    setStoredData('crane_assets', assets);
}

// --- UI RENDERERS ---

function renderCompanies() {
    renderCompaniesUI('companies-tbody', companies, selectedCompany, (company) => {
        selectedCompany = company;
        isGlobalFilterActive = false;
        const btn = document.getElementById('filter-toggle-btn');
        if (btn) {
            btn.classList.remove('text-error');
            btn.classList.add('text-zinc-400');
        }
        renderCompanies();
        renderAssets();
    });
}
window.renderCompanies = renderCompanies;


// --- TOGGLE VISIBILIDADE DO CALENDÁRIO OPERACIONAL ---
window.toggleCalendarVisibility = function(isVisible) {
    const calendarSection = document.getElementById('calendar-card-section');
    const assetsContainer = document.getElementById('assets-desktop-container') || document.getElementById('operational-assets-card-section');
    const tableContainer = document.getElementById('assets-desktop-table-container');
    const checkbox = document.getElementById('toggle-calendar-checkbox');

    if (checkbox && checkbox.checked !== isVisible) {
        checkbox.checked = isVisible;
    }

    if (calendarSection) {
        if (isVisible) {
            calendarSection.classList.remove('hidden');
        } else {
            calendarSection.classList.add('hidden');
        }
    }

    const containers = [assetsContainer, tableContainer].filter(Boolean);
    containers.forEach(c => {
        if (isVisible) {
            c.classList.remove('max-h-[calc(100vh-100px)]');
            c.classList.add('max-h-[calc(100vh-340px)]');
        } else {
            c.classList.remove('max-h-[calc(100vh-340px)]');
            c.classList.add('max-h-[calc(100vh-100px)]');
        }
    });

    try {
        localStorage.setItem('crane_show_operational_calendar', isVisible ? 'true' : 'false');
    } catch (e) {}

    if (typeof window.renderAssets === 'function') {
        window.renderAssets();
    }
};

// --- TOGGLE VISIBILIDADE DO MODO LISTA / CARDS DA PROGRAMAÇÃO ---
window.togglePlanningViewMode = function(isList) {
    const cardsContainer = document.getElementById('assets-desktop-container');
    const tableContainer = document.getElementById('assets-desktop-table-container');
    const checkbox = document.getElementById('toggle-list-view-checkbox');

    if (checkbox && checkbox.checked !== isList) {
        checkbox.checked = isList;
    }

    if (cardsContainer && tableContainer) {
        if (isList) {
            cardsContainer.classList.add('hidden');
            tableContainer.classList.remove('hidden');
            tableContainer.classList.add('flex');
        } else {
            cardsContainer.classList.remove('hidden');
            tableContainer.classList.add('hidden');
            tableContainer.classList.remove('flex');
        }
    }

    try {
        localStorage.setItem('crane_planning_view_mode', isList ? 'list' : 'cards');
    } catch (e) {}
};

window.initPlanningViewMode = function() {
    try {
        const saved = localStorage.getItem('crane_planning_view_mode');
        const isList = saved === 'list';
        window.togglePlanningViewMode(isList);
    } catch (e) {
        window.togglePlanningViewMode(false);
    }
};

window.initCalendarVisibility = function() {
    try {
        const saved = localStorage.getItem('crane_show_operational_calendar');
        const isVisible = saved === null ? true : saved === 'true';
        window.toggleCalendarVisibility(isVisible);
    } catch (e) {
        window.toggleCalendarVisibility(true);
    }
    window.initPlanningViewMode();
};

// Listener para ajuste dinâmico do layout vertical dos cards ao redimensionar tela
let resizeAssetsTimeout = null;
window.addEventListener('resize', () => {
    clearTimeout(resizeAssetsTimeout);
    resizeAssetsTimeout = setTimeout(() => {
        const desktopContainer = document.getElementById('assets-desktop-container');
        if (desktopContainer && !desktopContainer.classList.contains('hidden') && typeof window.renderAssets === 'function') {
            window.renderAssets();
        }
    }, 150);
});

// --- VIEW NAVIGATION ---

window.toggleMobileMoreMenu = function(show) {
    const sheet = document.getElementById('mobile-more-sheet');
    if (!sheet) return;
    if (show) {
        sheet.classList.remove('hidden');
    } else {
        sheet.classList.add('hidden');
    }
};

window.toggleLoginPasswordVisibility = function(inputId, btn) {
    const input = document.getElementById(inputId);
    if (!input) return;
    const icon = btn ? btn.querySelector('.material-symbols-outlined') : null;
    if (input.type === 'password') {
        input.type = 'text';
        if (icon) icon.innerText = 'visibility_off';
    } else {
        input.type = 'password';
        if (icon) icon.innerText = 'visibility';
    }
};

window.updateMobileUserInfo = function(user) {
    if (!user) return;
    const name = (user.name || 'Usuário').toUpperCase();
    const role = (user.permission || 'Técnico').toUpperCase();
    const initials = name.split(' ').map(w => w[0]).filter(Boolean).slice(0, 2).join('') || 'CP';

    let avatarImg = user.avatar || user.foto || '';
    if (!avatarImg && typeof usersList !== 'undefined' && Array.isArray(usersList)) {
        const matched = usersList.find(u => (u && u.id && user.id && String(u.id) === String(user.id)) || (u && u.email && user.email && String(u.email).toLowerCase() === String(user.email).toLowerCase()));
        if (matched && (matched.avatar || matched.foto)) {
            avatarImg = matched.avatar || matched.foto;
        }
    }

    const avatarContainer = document.getElementById('mobile-user-avatar');
    if (avatarContainer) {
        if (avatarImg) {
            avatarContainer.innerHTML = `<img src="${avatarImg}" class="w-full h-full object-cover" alt="${name}">`;
        } else {
            avatarContainer.innerHTML = `<span id="mobile-avatar-initials">${initials}</span>`;
        }
    }

    const sheetAvatar = document.getElementById('mobile-sheet-avatar');
    const sheetInitials = document.getElementById('mobile-sheet-avatar-initials');
    if (sheetAvatar) {
        if (avatarImg) {
            sheetAvatar.innerHTML = `<img src="${avatarImg}" class="w-full h-full object-cover" alt="${name}">`;
        } else {
            sheetAvatar.innerHTML = `<span id="mobile-sheet-avatar-initials">${initials}</span>`;
        }
    } else if (sheetInitials) {
        sheetInitials.innerText = initials;
    }

    const sheetName = document.getElementById('mobile-sheet-user-name');
    if (sheetName) sheetName.innerText = name;

    const sheetRole = document.getElementById('mobile-sheet-user-role');
    if (sheetRole) sheetRole.innerText = role;
};

export function applyUserRolePermissions(user) {
    const curUser = user || getCurrentUser();
    const isAdmin = isCurrentUserAdmin(curUser);

    // 1. Sidebar Desktop: Formulários e Cadastro Interno
    const navTemplates = document.getElementById('nav-templates');
    const navUsers = document.getElementById('nav-users');
    if (navTemplates) {
        if (!isAdmin) {
            navTemplates.classList.add('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
            navTemplates.setAttribute('aria-disabled', 'true');
        } else {
            navTemplates.classList.remove('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
            navTemplates.removeAttribute('aria-disabled');
        }
    }
    if (navUsers) {
        if (!isAdmin) {
            navUsers.classList.add('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
            navUsers.setAttribute('aria-disabled', 'true');
        } else {
            navUsers.classList.remove('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
            navUsers.removeAttribute('aria-disabled');
        }
    }

    // 2. Mobile Bottom Sheet ("Mais"): Formulários e Cadastro Interno
    const mobileTemplates = document.getElementById('mobile-nav-templates');
    const mobileUsers = document.getElementById('mobile-nav-users');
    if (mobileTemplates) {
        if (!isAdmin) {
            mobileTemplates.classList.add('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
            mobileTemplates.setAttribute('disabled', 'true');
        } else {
            mobileTemplates.classList.remove('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
            mobileTemplates.removeAttribute('disabled');
        }
    }
    if (mobileUsers) {
        if (!isAdmin) {
            mobileUsers.classList.add('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
            mobileUsers.setAttribute('disabled', 'true');
        } else {
            mobileUsers.classList.remove('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
            mobileUsers.removeAttribute('disabled');
        }
    }

    // 3. Programação / Dashboard Action Menu & Mobile Novo
    const btnNovoMobile = document.getElementById('btn-novo-agendamento-mobile');
    if (btnNovoMobile) {
        if (!isAdmin) {
            btnNovoMobile.classList.add('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
            btnNovoMobile.setAttribute('disabled', 'true');
        } else {
            btnNovoMobile.classList.remove('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
            btnNovoMobile.removeAttribute('disabled');
        }
    }
    const dashMenuProgBtn = document.getElementById('dashboard-menu-programacao-btn');
    if (dashMenuProgBtn) {
        if (!isAdmin) {
            dashMenuProgBtn.classList.add('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
            dashMenuProgBtn.setAttribute('disabled', 'true');
        } else {
            dashMenuProgBtn.classList.remove('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
            dashMenuProgBtn.removeAttribute('disabled');
        }
    }

    // 4. Header buttons for "Novo Cadastro" in Empresas/Ativos
    const headerAtivosBtn = document.querySelector('#header-assets-controls button');
    if (headerAtivosBtn) {
        if (!isAdmin) {
            headerAtivosBtn.classList.add('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
            headerAtivosBtn.setAttribute('disabled', 'true');
        } else {
            headerAtivosBtn.classList.remove('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
            headerAtivosBtn.removeAttribute('disabled');
        }
    }

    // 5. Header button for "Novo Usuário" in Cadastro Interno
    const headerUsersBtn = document.querySelector('#header-users-controls button');
    if (headerUsersBtn) {
        if (!isAdmin) {
            headerUsersBtn.classList.add('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
            headerUsersBtn.setAttribute('disabled', 'true');
        } else {
            headerUsersBtn.classList.remove('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
            headerUsersBtn.removeAttribute('disabled');
        }
    }
}
window.applyUserRolePermissions = applyUserRolePermissions;

window.switchView = function(view) {
    const curUser = getCurrentUser();
    if (isCurrentUserTechnician(curUser)) {
        if (view === 'templates') {
            window.showAlert('ACESSO RESTRITO: FORMULÁRIOS DISPONÍVEIS APENAS PARA ADMINISTRADORES.', 'warning');
            return;
        }
        if (view === 'users') {
            window.showAlert('ACESSO RESTRITO: CADASTRO INTERNO DISPONÍVEL APENAS PARA ADMINISTRADORES.', 'warning');
            return;
        }
    }

    // Inspeção abre popup, não troca de view
    if (view === 'inspections') {
        window.openInspecaoModal();
        return;
    }
    if (view === 'calendar') view = 'dashboard';
    if (view === 'general-scheduling') {
        view = 'dashboard';
        window.currentSchedulingTab = 'general';
    }

    currentView = view;
    const views = {
        dashboard: document.getElementById('dashboard-view'),
        'general-scheduling': document.getElementById('general-scheduling-view'),
        assets: document.getElementById('assets-view'),
        users: document.getElementById('users-view'),
        'open-orders': document.getElementById('open-orders-view'),
        reports: document.getElementById('reports-view'),
        templates: document.getElementById('templates-view')
    };
    
    const navs = {
        dashboard: document.getElementById('nav-dashboard'),
        'general-scheduling': document.getElementById('nav-general-scheduling'),
        assets: document.getElementById('nav-assets'),
        inspections: document.getElementById('nav-inspections'),
        templates: document.getElementById('nav-templates'),
        users: document.getElementById('nav-users'),
        reports: document.getElementById('nav-reports'),
        'open-orders': document.getElementById('nav-open-orders')
    };

    const mobileNavs = {
        dashboard: document.getElementById('mobile-nav-dashboard'),
        reports: document.getElementById('mobile-nav-reports'),
        inspections: document.getElementById('mobile-nav-inspections'),
        'open-orders': document.getElementById('mobile-nav-open-orders')
    };

    Object.values(views).forEach(v => v?.classList.add('hidden'));
    Object.values(navs).forEach(n => n?.classList.remove('nav-item-active'));
    Object.values(mobileNavs).forEach(m => {
        if (!m) return;
        m.classList.remove('mobile-nav-active');
        m.classList.add('text-slate-400');
    });

    if (views[view]) views[view].classList.remove('hidden');
    if (navs[view]) navs[view].classList.add('nav-item-active');
    if (mobileNavs[view]) {
        mobileNavs[view].classList.add('mobile-nav-active');
        mobileNavs[view].classList.remove('text-slate-400');
    }

    const headerDashLeft = document.getElementById('header-scheduling-controls');
    const headerDashRight = document.getElementById('header-dashboard-controls-right');
    const headerReportsTitles = document.getElementById('header-reports-titles');
    if (headerDashLeft) {
        if (view === 'dashboard') {
            headerDashLeft.classList.remove('md:hidden');
            headerDashLeft.classList.add('md:flex');
        } else {
            headerDashLeft.classList.remove('md:flex');
            headerDashLeft.classList.add('md:hidden');
        }
    }
    if (headerDashRight) {
        if (view === 'dashboard') {
            headerDashRight.classList.remove('md:hidden');
            headerDashRight.classList.add('md:flex');
        } else {
            headerDashRight.classList.remove('md:flex');
            headerDashRight.classList.add('md:hidden');
        }
    }
    const headerAssetsControls = document.getElementById('header-assets-controls');
    const headerUsersControls = document.getElementById('header-users-controls');
    if (headerReportsTitles) {
        if (view === 'reports') {
            headerReportsTitles.classList.remove('md:hidden');
            headerReportsTitles.classList.add('md:flex');
        } else {
            headerReportsTitles.classList.remove('md:flex');
            headerReportsTitles.classList.add('md:hidden');
        }
    }
    if (headerAssetsControls) {
        if (view === 'assets') {
            headerAssetsControls.classList.remove('md:hidden');
            headerAssetsControls.classList.add('md:flex');
        } else {
            headerAssetsControls.classList.remove('md:flex');
            headerAssetsControls.classList.add('md:hidden');
        }
    }
    const headerTemplatesControls = document.getElementById('header-templates-controls');
    if (headerUsersControls) {
        if (view === 'users') {
            headerUsersControls.classList.remove('md:hidden');
            headerUsersControls.classList.add('md:flex');
        } else {
            headerUsersControls.classList.remove('md:flex');
            headerUsersControls.classList.add('md:hidden');
        }
    }
    const headerOrdersControls = document.getElementById('header-orders-controls');
    if (headerTemplatesControls) {
        if (view === 'templates') {
            headerTemplatesControls.classList.remove('md:hidden');
            headerTemplatesControls.classList.add('md:flex');
        } else {
            headerTemplatesControls.classList.remove('md:flex');
            headerTemplatesControls.classList.add('md:hidden');
        }
    }
    if (headerOrdersControls) {
        if (view === 'open-orders') {
            headerOrdersControls.classList.remove('md:hidden');
            headerOrdersControls.classList.add('md:flex');
        } else {
            headerOrdersControls.classList.remove('md:flex');
            headerOrdersControls.classList.add('md:hidden');
        }
    }
    if (view === 'dashboard') {
        window.switchSchedulingTab(window.currentSchedulingTab || 'general');
    }
    else if (view === 'users') renderUsers();
    else if (view === 'open-orders') renderOpenOrders();
    else if (view === 'reports') renderReportsView();
    else if (view === 'assets') renderAtivosView();
    else if (view === 'templates') renderTemplatesView();

    try {
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    } catch (_) {}

    applyUserRolePermissions(curUser);

    // Sincroniza dados com o Supabase em segundo plano ao alternar de menu
    if (isSupabaseConfigured) {
        syncAllFromSupabase().then(async () => {
            const dbAssets = await getDBValue('crane_assets', assets);
            updateArrayInPlace(assets, dbAssets);

            const dbEvents = await getDBValue('crane_events', eventsList);
            updateArrayInPlace(events, dbEvents);
            updateArrayInPlace(eventsList, dbEvents);

            const dbOpenOrders = await getDBValue('crane_open_orders', openOrders);
            updateArrayInPlace(openOrders, dbOpenOrders);

            const dbFinalizedReports = await getDBValue('crane_reports', finalizedReports);
            updateArrayInPlace(finalizedReports, dbFinalizedReports);

            if (currentView === 'dashboard') {
                if ((window.currentSchedulingTab || 'general') === 'general') {
                    window.companies = companies;
                    window.eventsList = eventsList;
                    window.allAssetsList = allAssetsList;
                    window.usersList = usersList;
                    if (typeof window.reloadGeneralSchedulesAndRender === 'function') {
                        window.reloadGeneralSchedulesAndRender();
                    } else {
                        renderGeneralSchedulingView();
                    }
                } else {
                    renderAssets();
                    window.renderCalendar();
                }
            }
            else if (currentView === 'users') renderUsers();
            else if (currentView === 'open-orders') renderOpenOrders();
            else if (currentView === 'reports') renderReportsView();
            else if (currentView === 'assets') renderAtivosView();
        }).catch(err => console.warn('Erro ao resincronizar ao alternar de menu:', err));
    }
};

window.currentSchedulingTab = window.currentSchedulingTab || 'general';

window.switchSchedulingTab = function(tab) {
    const targetTab = tab === 'inspection' ? 'inspection' : 'general';
    window.currentSchedulingTab = targetTab;

    const tabGeneral = document.getElementById('header-tab-scheduling-general');
    const tabInspection = document.getElementById('header-tab-scheduling-inspection');
    const navGeneral = document.getElementById('header-scheduling-general-nav');
    const navInspection = document.getElementById('header-scheduling-inspection-nav');
    const gsNewBtn = document.getElementById('gs-header-new-btn');
    const dashMenuBtn = document.getElementById('dashboard-action-menu-btn');
    const dashboardView = document.getElementById('dashboard-view');
    const generalView = document.getElementById('general-scheduling-view');

    const activeClasses = ['border-primary', 'text-primary'];
    const inactiveClasses = ['border-transparent', 'text-[#6a6a6a]', 'hover:text-[#1f1f1f]'];

    if (tabGeneral && tabInspection) {
        if (targetTab === 'general') {
            tabGeneral.classList.add(...activeClasses);
            tabGeneral.classList.remove(...inactiveClasses);
            tabInspection.classList.remove(...activeClasses);
            tabInspection.classList.add(...inactiveClasses);
        } else {
            tabInspection.classList.add(...activeClasses);
            tabInspection.classList.remove(...inactiveClasses);
            tabGeneral.classList.remove(...activeClasses);
            tabGeneral.classList.add(...inactiveClasses);
        }
    }

    if (navGeneral && navInspection) {
        if (targetTab === 'general') {
            navGeneral.classList.remove('hidden');
            navGeneral.classList.add('flex');
            navInspection.classList.add('hidden');
            navInspection.classList.remove('flex');
        } else {
            navInspection.classList.remove('hidden');
            navInspection.classList.add('flex');
            navGeneral.classList.add('hidden');
            navGeneral.classList.remove('flex');
        }
    }

    if (gsNewBtn && dashMenuBtn) {
        if (targetTab === 'general') {
            gsNewBtn.classList.remove('hidden');
            gsNewBtn.classList.add('flex');
            dashMenuBtn.classList.add('hidden');
            dashMenuBtn.classList.remove('flex');
        } else {
            dashMenuBtn.classList.remove('hidden');
            dashMenuBtn.classList.add('flex');
            gsNewBtn.classList.add('hidden');
            gsNewBtn.classList.remove('flex');
        }
    }

    if (targetTab === 'general') {
        dashboardView?.classList.add('hidden');
        generalView?.classList.remove('hidden');
        window.companies = companies;
        window.eventsList = eventsList;
        window.allAssetsList = allAssetsList;
        window.usersList = usersList;
        renderGeneralSchedulingView();
    } else {
        generalView?.classList.add('hidden');
        dashboardView?.classList.remove('hidden');
        renderAssets();
        renderCalendar();
        window.initCalendarVisibility();
    }
};

// Resincroniza a tela automaticamente toda vez que o usuário voltar para esta aba do navegador
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && isSupabaseConfigured) {
        if (typeof window.reloadAppDataAndUI === 'function') {
            window.reloadAppDataAndUI().catch(err => console.warn('Erro ao atualizar tela no foco da aba:', err));
        }
    }
});

// Re-renderiza as visões ativas com os dados frescos do Supabase assim que a sincronização em segundo plano é concluída
window.addEventListener('crane:cloud-synced', () => {
    runMigrationsAndSync();
    if (currentView === 'dashboard') {
        if (typeof renderAssets === 'function') renderAssets();
        if (typeof window.renderCalendar === 'function') window.renderCalendar();
    } else if (currentView === 'assets') {
        if (typeof renderAtivosView === 'function') renderAtivosView();
    } else if (currentView === 'reports') {
        if (typeof renderReportsView === 'function') renderReportsView();
    } else if (currentView === 'open-orders') {
        if (typeof renderOpenOrders === 'function') renderOpenOrders();
    } else if (currentView === 'users') {
        if (typeof renderUsers === 'function') renderUsers();
    }
});

window.toggleSidebar = function() {
    const sidebar = document.getElementById('sidebar');
    const overlay = document.getElementById('sidebar-overlay');
    sidebar.classList.toggle('hidden');
    sidebar.classList.toggle('flex');
    overlay.classList.toggle('hidden');
};

window.openInspecaoModalWithTemplate = function(template) {
    window.selectedInspectionTemplate = template;
    window.openInspecaoModal();
};

window.openInspecaoModal = function() {
    const modal = document.getElementById('inspecao-modal');
    const panel = document.getElementById('inspecao-panel');
    const overlay = document.getElementById('inspecao-overlay');
    const empresaSelect = document.getElementById('inspecao-empresa');

    // Popula empresas de forma robusta suportando tanto objetos quanto strings
    if (empresaSelect) {
        const list = companies || [];
        empresaSelect.innerHTML = list.map(c => {
            const name = typeof c === 'string' ? c : (c?.name || "");
            return `<option value="${name}">${name.toUpperCase()}</option>`;
        }).join('');
    }
    window.updateInspecaoEquipments();

    // Sincroniza formulário vinculado ao ativo selecionado
    if (typeof window.syncInspectionModelWithSelectedAsset === 'function') {
        window.syncInspectionModelWithSelectedAsset();
    }
    loadTemplates().then(() => {
        if (typeof window.syncInspectionModelWithSelectedAsset === 'function') {
            window.syncInspectionModelWithSelectedAsset();
        }
    });

    const tipoVal = document.getElementById('inspecao-tipo')?.value || 'PREVENTIVA';
    window.onInspecaoTipoChange(tipoVal);

    modal.classList.remove('hidden');
    setTimeout(() => {
        if (overlay) {
            overlay.classList.remove('opacity-0');
            overlay.classList.add('opacity-100');
        }
        if (panel) {
            panel.classList.remove('opacity-0', 'scale-95');
            panel.classList.add('opacity-100', 'scale-100');
        }
    }, 10);
};

window.onInspecaoTipoChange = function(tipo) {
    const preenchimentoSelect = document.getElementById('inspecao-preenchimento');
    if (!preenchimentoSelect) return;
    if (tipo === 'CORRETIVA') {
        preenchimentoSelect.value = 'ZERO';
        preenchimentoSelect.disabled = true;
        preenchimentoSelect.classList.add('opacity-50', 'cursor-not-allowed', 'bg-surface-container');
    } else {
        preenchimentoSelect.disabled = false;
        preenchimentoSelect.classList.remove('opacity-50', 'cursor-not-allowed', 'bg-surface-container');
    }
};

window.closeInspecaoModal = function() {
    const modal = document.getElementById('inspecao-modal');
    const panel = document.getElementById('inspecao-panel');
    const overlay = document.getElementById('inspecao-overlay');
    panel.classList.remove('opacity-100', 'scale-100');
    panel.classList.add('opacity-0', 'scale-95');
    overlay.classList.remove('opacity-100');
    overlay.classList.add('opacity-0');
    setTimeout(() => modal.classList.add('hidden'), 300);
};

let pendingImportContext = null;
let pendingImportSchema = null;
let pendingImportLastReport = null;

window.openImportLastInspectionModal = function(context, schema, lastReport) {
    pendingImportContext = context;
    pendingImportSchema = schema;
    pendingImportLastReport = lastReport;

    const modal = document.getElementById('import-last-inspection-modal');
    const panel = document.getElementById('import-last-inspection-panel');
    const overlay = document.getElementById('import-last-inspection-overlay');

    const chkChecklist = document.getElementById('import-chk-checklist');
    const chkObs = document.getElementById('import-chk-obs');
    const chkFotos = document.getElementById('import-chk-fotos');
    if (chkChecklist) chkChecklist.checked = true;
    if (chkObs) chkObs.checked = true;
    if (chkFotos) chkFotos.checked = true;

    modal?.classList.remove('hidden');
    setTimeout(() => {
        overlay?.classList.remove('opacity-0');
        overlay?.classList.add('opacity-100');
        panel?.classList.remove('opacity-0', 'scale-95');
        panel?.classList.add('opacity-100', 'scale-100');
    }, 10);
};

window.closeImportLastInspectionModal = function() {
    const modal = document.getElementById('import-last-inspection-modal');
    const panel = document.getElementById('import-last-inspection-panel');
    const overlay = document.getElementById('import-last-inspection-overlay');
    panel?.classList.remove('opacity-100', 'scale-100');
    panel?.classList.add('opacity-0', 'scale-95');
    overlay?.classList.remove('opacity-100');
    overlay?.classList.add('opacity-0');
    setTimeout(() => modal?.classList.add('hidden'), 300);
};

window.confirmImportLastInspection = function() {
    if (!pendingImportContext || !pendingImportLastReport) {
        window.closeImportLastInspectionModal();
        return;
    }

    const importChecklist = document.getElementById('import-chk-checklist')?.checked ?? false;
    const importObs = document.getElementById('import-chk-obs')?.checked ?? false;
    const importFotos = document.getElementById('import-chk-fotos')?.checked ?? false;

    const lastReport = pendingImportLastReport;
    const savedDoc = JSON.parse(JSON.stringify(lastReport));
    savedDoc.id = null;
    savedDoc.status = 'DRAFT';
    savedDoc.createdAt = new Date().toISOString();
    savedDoc.updatedAt = new Date().toISOString();
    savedDoc.generalImages = importFotos ? (Array.isArray(lastReport.generalImages) ? [...lastReport.generalImages] : []) : [];
    savedDoc.generalObservation = importObs ? (lastReport.generalObservation || '') : '';

    if (savedDoc.responses) {
        Object.keys(savedDoc.responses).forEach(key => {
            const lastResp = lastReport.responses?.[key] || {};
            const resp = savedDoc.responses[key] || {};

            // 1. Status do checklist
            resp.status = importChecklist ? (lastResp.status ?? null) : null;

            // 2. Observações
            if (importObs) {
                resp.observation = lastResp.observation || '';
                resp.additionalObservations = Array.isArray(lastResp.additionalObservations)
                    ? lastResp.additionalObservations.map(obs => ({
                        observation: obs.observation || '',
                        images: importFotos ? (Array.isArray(obs.images) ? [...obs.images] : []) : []
                    }))
                    : [];
            } else {
                resp.observation = '';
                resp.additionalObservations = [];
            }

            // 3. Fotos
            if (importFotos) {
                resp.images = Array.isArray(lastResp.images) ? [...lastResp.images] : [];
            } else {
                resp.images = [];
            }
        });
    }

    const context = pendingImportContext;
    const schema = pendingImportSchema;

    window.closeImportLastInspectionModal();
    window.launchInspectionWithSchema(context, schema, savedDoc);
};

window.updateInspecaoEquipments = function() {
    const company = document.getElementById('inspecao-empresa')?.value;
    const equipSelect = document.getElementById('inspecao-equipamento');
    if (!equipSelect) return;
    const list = allAssetsList || [];
    const filtered = list
        .filter(a => a && a.empresa && company && a.empresa.toLowerCase() === company.toLowerCase())
        .sort((a, b) => (a.id || '').localeCompare(b.id || '', 'pt-BR', { numeric: true, sensitivity: 'base' }));
    if (filtered.length > 0) {
        equipSelect.innerHTML = filtered.map(a =>
            `<option value="${a.id}">${a.id} - ${(a.nome || a.id).toUpperCase()}</option>`
        ).join('');
    } else {
        equipSelect.innerHTML = '<option value="">NENHUM ATIVO ENCONTRADO</option>';
    }
    if (typeof window.syncInspectionModelWithSelectedAsset === 'function') {
        window.syncInspectionModelWithSelectedAsset();
    }
};

window.syncInspectionModelWithSelectedAsset = function() {
    const equipSelect = document.getElementById('inspecao-equipamento');
    const modeloInput = document.getElementById('inspecao-modelo');
    const modeloNomeInput = document.getElementById('inspecao-modelo-nome');
    if (!equipSelect || !modeloInput) return;

    const equipId = equipSelect.value;
    if (!equipId) {
        modeloInput.value = '';
        if (modeloNomeInput) modeloNomeInput.value = '';
        return;
    }

    const list = allAssetsList || [];
    const asset = list.find(a => a && String(a.id) === String(equipId));
    if (!asset) {
        modeloInput.value = '';
        if (modeloNomeInput) modeloNomeInput.value = '';
        return;
    }

    const templates = (getTemplates() || []).filter(t => 
        String(t.id) !== SYSTEM_INSPECTION_TEMPLATE_ID && !t.isSystemDefault
    );
    if (!templates.length) {
        modeloInput.value = '';
        if (modeloNomeInput) modeloNomeInput.value = 'NENHUM MODELO DISPONÍVEL';
        return;
    }

    // 1. Tentar vínculo direto por ID do template se o ativo possuir
    if (asset.template_id || asset.templateId || asset.inspection_template_id) {
        const targetId = String(asset.template_id || asset.templateId || asset.inspection_template_id);
        const matchById = templates.find(t => String(t.id) === targetId);
        if (matchById) {
            modeloInput.value = matchById.id;
            if (modeloNomeInput) modeloNomeInput.value = (matchById.nome || '').toUpperCase();
            return;
        }
    }

    // 2. Tentar vínculo por nomes e tipos candidatos
    const candidateNames = [
        asset.template_name,
        asset.templateName,
        asset.tipo,
        asset.nome,
        asset.tipoEquipamento
    ].filter(Boolean).map(s => String(s).trim().toUpperCase());

    let matched = null;
    for (const cand of candidateNames) {
        matched = templates.find(t => t.nome && t.nome.trim().toUpperCase() === cand);
        if (matched) break;
    }

    if (!matched) {
        for (const cand of candidateNames) {
            matched = templates.find(t =>
                t.nome && (cand.includes(t.nome.trim().toUpperCase()) || t.nome.trim().toUpperCase().includes(cand))
            );
            if (matched) break;
        }
    }

    if (matched) {
        modeloInput.value = matched.id;
        if (modeloNomeInput) modeloNomeInput.value = (matched.nome || '').toUpperCase();
    } else {
        modeloInput.value = '';
        if (modeloNomeInput) modeloNomeInput.value = 'NENHUM FORMULÁRIO VINCULADO';
    }
};

window.startChecklist = function() {
    const empresa = document.getElementById('inspecao-empresa')?.value;
    const equipamentoId = document.getElementById('inspecao-equipamento')?.value;
    const tipo = document.getElementById('inspecao-tipo')?.value || 'PREVENTIVA';
    let modeloId = document.getElementById('inspecao-modelo')?.value;
    if (!modeloId && typeof window.syncInspectionModelWithSelectedAsset === 'function') {
        window.syncInspectionModelWithSelectedAsset();
        modeloId = document.getElementById('inspecao-modelo')?.value;
    }
    const preenchimento = document.getElementById('inspecao-preenchimento')?.value;

    if (!empresa || !equipamentoId) {
        return window.showAlert('SELECIONE EMPRESA E ATIVO PARA INICIAR.', 'warning');
    }

    let customSchema = null;
    let templateId = null;
    let templateName = null;
    if (modeloId && modeloId !== 'DEFAULT') {
        templateId = modeloId;
        const tpl = getTemplateById(modeloId);
        if (tpl) {
            templateName = tpl.nome;
            customSchema = convertTemplateToChecklistSchema(tpl);
            if (!customSchema || customSchema.length === 0) {
                return window.showAlert('O MODELO VINCULADO NÃO POSSUI ITENS DE VERIFICAÇÃO CADASTRADOS. EDITE O MODELO.', 'warning');
            }
        }
    }
    if (!customSchema || customSchema.length === 0) {
        customSchema = CHECKLIST_SCHEMA;
        templateName = 'PONTE ROLANTE VIGA DUPLA';
    }

    const asset = allAssetsList.find(a => a.id === equipamentoId);
    const equipamentoNome = asset ? (asset.nome || asset.id) : equipamentoId;

    const context = {
        tipo,
        empresa,
        equipamentoId,
        equipamentoNome,
        assetInfo: `${equipamentoNome} — ${empresa}`,
        templateId,
        templateName,
        preenchimento
    };

    if (tipo === 'CORRETIVA') {
        window.closeInspecaoModal();
        openCorretivaItemsPicker(context, customSchema, templateName);
        return;
    }

    if (tipo === 'PREVENTIVA' && preenchimento === 'ULTIMA') {
        const matchingReports = (finalizedReports || []).filter(r => {
            const isEquipMatch = (r.equipamentoId === equipamentoId || r.equipamento === equipamentoId);
            const repType = String(r.type || r.tipo || 'PREVENTIVA').trim().toUpperCase();
            return isEquipMatch && repType === 'PREVENTIVA';
        });
        if (matchingReports.length > 0) {
            matchingReports.sort((a, b) => {
                const matchA = String(a.id || '').match(/\d+/);
                const matchB = String(b.id || '').match(/\d+/);
                const numA = matchA ? parseInt(matchA[0], 10) : 0;
                const numB = matchB ? parseInt(matchB[0], 10) : 0;
                if (numA !== numB) return numB - numA;
                const dateA = new Date(a.createdAt || a.updatedAt || parseAssetDate(a.date));
                const dateB = new Date(b.createdAt || b.updatedAt || parseAssetDate(b.date));
                return dateB - dateA;
            });
            const lastReport = matchingReports[0];
            window.closeInspecaoModal();
            window.openImportLastInspectionModal(context, customSchema, lastReport);
            return;
        } else {
            window.showAlert('NENHUMA INSPEÇÃO PREVENTIVA ANTERIOR ENCONTRADA PARA ESTE ATIVO. INICIANDO DO ZERO.', 'warning');
        }
    }

    window.closeInspecaoModal();
    window.launchInspectionWithSchema(context, customSchema, null);
};

window.launchInspectionWithSchema = function(context, schemaToUse, preloadedSavedDoc = null) {
    const { tipo, empresa, equipamentoId, equipamentoNome, templateId, templateName } = context;
    const schemaSnapshot = JSON.parse(JSON.stringify(schemaToUse || CHECKLIST_SCHEMA));

    openChecklistForm({
        tipo,
        empresa,
        equipamentoId,
        equipamentoNome,
        assetInfo: `${equipamentoNome} — ${empresa}`,
        schema: schemaSnapshot,
        schema_snapshot: schemaSnapshot,
        templateId: templateId,
        templateName: templateName
    }, preloadedSavedDoc);
};

let activeCustomSections = [];
let activeCustomItems = [];
let targetSectionIdForChecklistModal = null;
let isSavingOrSendingChecklist = false;
let currentChecklistLockKey = null;

/**
 * Reconcilia dinamicamente o documento em edição com a versão viva mais recente
 * do Modelo de Formulário cadastrado no sistema (Supabase/IndexedDB).
 * Permite que qualquer quantidade de novas seções/itens adicionados ao modelo apareçam
 * imediatamente para preenchimento, preservando 100% das respostas já salvas anteriormente.
 */
function resolveAndReconcileTemplateForInspection(doc, context) {
    if (!shouldReconcileTemplateSchema(doc, context)) return;

    const candId = doc.templateId || context?.templateId || doc.responses?.__meta?.templateId;
    const candName = doc.templateName || context?.templateName || doc.responses?.__meta?.templateName;

    let liveTemplate = null;

    // 1. Busca por templateId
    if (candId && candId !== 'DEFAULT') {
        liveTemplate = getTemplateById(candId);
    }

    // 2. Busca por templateName
    if (!liveTemplate && candName) {
        liveTemplate = getTemplateByName(candName);
    }

    // 3. Busca por Ativo vinculado
    const equipId = doc.equipamentoId || doc.equipamento || context?.equipamentoId;
    if (!liveTemplate && equipId && Array.isArray(allAssetsList)) {
        const asset = allAssetsList.find(a => a && (String(a.id).trim() === String(equipId).trim()));
        if (asset) {
            const assetTplId = asset.template_id || asset.templateId || asset.inspection_template_id;
            if (assetTplId) {
                liveTemplate = getTemplateById(assetTplId);
            }
            if (!liveTemplate) {
                const assetTplName = asset.template_name || asset.templateName || asset.tipo;
                if (assetTplName) {
                    liveTemplate = getTemplateByName(assetTplName);
                }
            }
        }
    }

    if (liveTemplate) {
        const liveSchema = convertTemplateToChecklistSchema(liveTemplate);
        if (Array.isArray(liveSchema) && liveSchema.length > 0) {
            doc.schema = liveSchema;
            doc.schema_snapshot = liveSchema;
            doc.templateId = liveTemplate.id;
            doc.templateName = liveTemplate.nome;

            if (context) {
                context.schema = liveSchema;
                context.schema_snapshot = liveSchema;
                context.templateId = liveTemplate.id;
                context.templateName = liveTemplate.nome;
            }
        }
    }
}

async function openChecklistForm(context, savedDoc = null) {
    currentChecklistContext = context;
    editingOrderId = savedDoc?.id || null;

    const docId = savedDoc?.id || context?.id;
    if (docId) {
        const lockKey = String(docId).startsWith('ORD-') ? `order:${docId}` : `report:${docId}`;
        const lockRes = await acquireLock(lockKey);
        if (!lockRes.success) {
            window.showAlert(`🔒 REGISTRO EM MODO EDIÇÃO POR "${lockRes.lockedBy.toUpperCase()}". AGUARDE A CONCLUSÃO.`, 'warning');
            return;
        }
        if (currentChecklistLockKey && currentChecklistLockKey !== lockKey) {
            releaseLock(currentChecklistLockKey);
        }
        currentChecklistLockKey = lockKey;
    }

    // Resetar o estado de controle de cliques múltiplos
    isSavingOrSendingChecklist = false;

    const modal = document.getElementById('checklist-modal');
    const panel = document.getElementById('checklist-panel');
    const overlay = document.getElementById('checklist-overlay');
    const saveBtn = document.getElementById('checklist-save-btn');
    const titleEl = document.getElementById('checklist-type-title');
    const infoEl = document.getElementById('checklist-asset-info');
    const formRoot = document.getElementById('checklist-form-root');

    let doc = savedDoc
        ? mergeLegacyReport(savedDoc)
        : createInspectionDocument(context);

    // Se houver um rascunho rápido local na sessão (ex: após F5), restaura os dados preenchidos
    if (doc.id) {
        const fastDraft = getFastLocalDraft(doc.id);
        if (fastDraft && fastDraft.responses && Object.keys(fastDraft.responses).length > 0) {
            doc.responses = { ...doc.responses, ...fastDraft.responses };
            if (fastDraft.generalObservation !== undefined) doc.generalObservation = fastDraft.generalObservation;
            if (fastDraft.generalImages && Array.isArray(fastDraft.generalImages)) doc.generalImages = fastDraft.generalImages;
            if (fastDraft.customSections && Array.isArray(fastDraft.customSections)) doc.customSections = fastDraft.customSections;
            if (fastDraft.customItems && Array.isArray(fastDraft.customItems)) doc.customItems = fastDraft.customItems;
            if (fastDraft.responsaveis && Array.isArray(fastDraft.responsaveis)) doc.responsaveis = fastDraft.responsaveis;
        }
    }

    // Reconciliação Dinâmica Universal: se o documento ou contexto possui um modelo vinculado,
    // sincroniza a estrutura do formulário com a versão viva mais recente do modelo,
    // adicionando dinamicamente novas seções/itens mantendo 100% das respostas intactas.
    resolveAndReconcileTemplateForInspection(doc, context);

    currentChecklistContext = {
        ...context,
        schema: doc.schema_snapshot || doc.schema,
        schema_snapshot: doc.schema_snapshot || doc.schema,
        templateId: doc.templateId,
        templateName: doc.templateName
    };

    activeCustomSections = doc.customSections || [];
    activeCustomItems = doc.customItems || [];
    window.activeCustomItems = activeCustomItems;

    if (titleEl) titleEl.textContent = doc.type || context.tipo;
    if (infoEl) infoEl.textContent = doc.assetInfo || context.assetInfo;

    // Reabilitar o botão de Salvar Rascunho
    if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.classList.remove('opacity-50', 'pointer-events-none');
        const isEditingReport = editingOrderId && String(editingOrderId).toUpperCase().startsWith('REL');
        if (isEditingReport) {
            saveBtn.classList.add('hidden');
        } else {
            saveBtn.classList.remove('hidden');
        }
    }

    window.usersList = usersList;
    if (formRoot) mountChecklistForm(formRoot, doc);
    window.updateChecklistSendButtonState?.();

    modal.classList.remove('hidden');
    setTimeout(() => {
        overlay?.classList.remove('opacity-0');
        overlay?.classList.add('opacity-100');
        panel?.classList.remove('opacity-0', 'translate-x-4');
        panel?.classList.add('opacity-100', 'translate-x-0');
    }, 10);
}

// --- MODALS ---

function populateTechnicianDropdowns(select1Id, select2Id, currentVal1 = '', currentVal2 = '') {
    const s1 = document.getElementById(select1Id);
    const s2 = document.getElementById(select2Id);
    if (!s1 || !s2) return;

    const optionsHTML = `<option value="">SELECIONE...</option>` + 
        (usersList || []).map(u => {
            const shortName = formatShortName(u.name || '');
            return `<option value="${u.name}">${shortName.toUpperCase()}</option>`;
        }).join('');

    s1.innerHTML = optionsHTML;
    s2.innerHTML = optionsHTML;

    if (currentVal1) s1.value = currentVal1;
    if (currentVal2) s2.value = currentVal2;
}

window.openProgModal = function(dateStr) {
    const curUser = getCurrentUser();
    if (!canManageScheduling(curUser)) {
        window.showAlert('ACESSO RESTRITO: APENAS ADMINISTRADORES PODEM CRIAR AGENDAMENTOS NA PROGRAMAÇÃO.', 'warning');
        return;
    }
    const modal = document.getElementById('prog-modal');
    const panel = document.getElementById('prog-panel');
    const companySelect = document.getElementById('prog-empresa');
    if (companySelect) {
        const list = companies || [];
        companySelect.innerHTML = list.map(c => {
            const name = typeof c === 'string' ? c : (c?.name || "");
            return `<option value="${name}">${name.toUpperCase()}</option>`;
        }).join('');
    }
    window.updateProgEquipments();
    populateTechnicianDropdowns('prog-tecnico-1', 'prog-tecnico-2');
    const dateInput = document.getElementById('prog-date');
    if (dateInput) {
        if (dateStr) dateInput.value = dateStr;
        else dateInput.valueAsDate = new Date();
    }
    
    modal.classList.remove('hidden');
    setTimeout(() => {
        panel.classList.remove('opacity-0', 'scale-95');
        panel.classList.add('opacity-100', 'scale-100');
    }, 10);
};

window.closeProgModal = function() {
    const modal = document.getElementById('prog-modal');
    const panel = document.getElementById('prog-panel');
    panel.classList.add('scale-95', 'opacity-0');
    setTimeout(() => modal.classList.add('hidden'), 300);
};

window.updateProgEquipments = function() {
    const company = document.getElementById('prog-empresa').value;
    const equipSelect = document.getElementById('prog-equipamento');
    const filtered = allAssetsList
        .filter(a => a.empresa && company && a.empresa.toLowerCase() === company.toLowerCase())
        .sort((a, b) => (a.id || '').localeCompare(b.id || '', 'pt-BR', { numeric: true, sensitivity: 'base' }));
    equipSelect.innerHTML = filtered.map(a => `<option value="${a.id}">${a.id} - ${a.nome}</option>`).join('');
};

window.saveProgEvent = function() {
    const empresa = document.getElementById('prog-empresa').value;
    const equipamento = document.getElementById('prog-equipamento').value;
    const date = document.getElementById('prog-date').value;
    const recorrencia = parseInt(document.getElementById('prog-recorrencia').value);
    const tec1 = document.getElementById('prog-tecnico-1')?.value || '';
    const tec2 = document.getElementById('prog-tecnico-2')?.value || '';

    if (!empresa || !equipamento || !date) return window.showAlert('POR FAVOR, PREENCHA TODOS OS CAMPOS.', 'warning');

    const selectedTecs = [];
    if (tec1) selectedTecs.push(formatShortName(tec1));
    if (tec2 && tec2 !== tec1) selectedTecs.push(formatShortName(tec2));
    const tecnicoStr = selectedTecs.join(' | ');

    const groupId = Date.now();
    const companyColor = getCompanyColor(empresa);

    const matchingAsset = allAssetsList.find(a => a.id === equipamento);
    const assetTipo = matchingAsset ? (matchingAsset.tipo || matchingAsset.nome || 'N/A') : 'N/A';
    const assetLocal = matchingAsset ? (matchingAsset.local || 'SETOR OPERACIONAL') : 'SETOR OPERACIONAL';

    for (let i = 0; i < recorrencia; i++) {
        const dateStr = calculateRecurringDate(date, i);
        
        // Garante ID único baseado no equipamento e na data da programação para evitar que novos agendamentos sobrescrevam anteriores
        const eventId = `${equipamento}-${dateStr}`;

        const eventData = {
            id: eventId,
            groupId: recorrencia > 1 ? groupId : null,
            empresa, equipamento,
            tipo: assetTipo,
            local: assetLocal,
            foto: matchingAsset?.foto || matchingAsset?.photo || matchingAsset?.imagemUrl || '',
            date: dateStr,
            tecnico: tecnicoStr,
            tecnicos: selectedTecs,
            color: companyColor.color, textColor: companyColor.textColor, status: 'PENDENTE'
        };

        const existingIdx = events.findIndex(e => e.id === eventId);
        if (existingIdx !== -1) {
            events[existingIdx] = eventData;
        } else {
            events.push(eventData);
        }
    }
    updateArrayInPlace(eventsList, events);
    setStoredData('crane_events', events, true);
    window.closeProgModal();
    renderCalendar();
    renderAssets();
};

let currentEventLockKey = null;

window.openEditModal = async function(eventOrId, id) {
    const eventId = (typeof eventOrId === 'object' && eventOrId !== null) ? id : eventOrId;
    if (typeof eventOrId === 'object' && eventOrId !== null && eventOrId.stopPropagation) eventOrId.stopPropagation();

    let event = events.find(e => String(e.id) === String(eventId));
    if (!event) return;

    const lockKey = `event:${event.id}`;
    const lockRes = await acquireLock(lockKey);
    if (!lockRes.success) {
        window.showAlert(`🔒 REGISTRO EM MODO EDIÇÃO POR "${lockRes.lockedBy.toUpperCase()}". AGUARDE A CONCLUSÃO.`, 'warning');
        return;
    }
    if (currentEventLockKey && currentEventLockKey !== lockKey) {
        releaseLock(currentEventLockKey);
    }
    currentEventLockKey = lockKey;

    // Identifica o equipamento limpo (ex: #EQP-0001) e busca dados de cadastro
    let rawEquip = event.equipamento;
    if (!rawEquip && event.id) {
        rawEquip = event.id.includes('-20') ? event.id.substring(0, event.id.lastIndexOf('-20')) : event.id;
    }
    
    const assetObj = allAssetsList.find(a => a && (
        String(a.id).trim().toUpperCase() === String(rawEquip).trim().toUpperCase() ||
        String(a.id).trim().toUpperCase() === String(event.id).trim().toUpperCase() ||
        String(a.id).trim().toUpperCase() === String(event.equipamento).trim().toUpperCase()
    ));

    const cleanEquipId = (assetObj && assetObj.id) ? assetObj.id : (rawEquip || event.id);
    const empresaName = (event && event.empresa) || (assetObj && assetObj.empresa) || "N/A";
    const tipoName = (event && event.tipo) || (assetObj && (assetObj.tipo || assetObj.nome)) || "N/A";
    const localName = (assetObj && assetObj.local) || (event && event.local) || "---";

    // Busca os dados da empresa cadastrada para obter o endereço completo
    const normComp = (empresaName || '').trim().toLowerCase();
    const companyObj = (companies || []).find(c => {
        if (!c) return false;
        if (typeof c === 'string') return c.trim().toLowerCase() === normComp;
        const cName = (c.name || '').trim().toLowerCase();
        const cId = (c.id || '').trim().toLowerCase();
        return cName === normComp || cId === normComp;
    });
    const enderecoFormatted = formatCompanyAddress(companyObj);

    const els = {
        id: document.getElementById('edit-asset-id'),
        date: document.getElementById('edit-asset-date'),
        status: document.getElementById('edit-asset-status'),
        just: document.getElementById('edit-asset-justificativa'),
        idVal: document.getElementById('edit-asset-id-val'),
        empresaVal: document.getElementById('edit-asset-empresa-val'),
        tipoVal: document.getElementById('edit-asset-tipo-val'),
        localVal: document.getElementById('edit-asset-local-val'),
        enderecoVal: document.getElementById('edit-asset-endereco-val')
    };

    if (els.id) els.id.innerText = `${cleanEquipId} | ${empresaName}`;
    if (els.date) els.date.value = event.date;
    if (els.status) els.status.value = event.status || 'PENDENTE';
    if (els.just) els.just.value = event.justificativa || '';
    if (els.idVal) els.idVal.innerText = cleanEquipId;
    if (els.empresaVal) els.empresaVal.innerText = empresaName;
    if (els.tipoVal) els.tipoVal.innerText = tipoName;
    if (els.localVal) els.localVal.innerText = localName;
    if (els.enderecoVal) els.enderecoVal.innerText = enderecoFormatted;

    let curTec1 = '';
    let curTec2 = '';
    if (event && event.tecnicos && Array.isArray(event.tecnicos)) {
        curTec1 = event.tecnicos[0] || '';
        curTec2 = event.tecnicos[1] || '';
    } else if (event && event.tecnico) {
        const parts = event.tecnico.split(/\s*\|\s*/);
        curTec1 = parts[0] || '';
        curTec2 = parts[1] || '';
    }
    const findUser = (name) => {
        if (!name) return '';
        const found = (usersList || []).find(u => u.name.toLowerCase() === name.toLowerCase() || formatShortName(u.name).toLowerCase() === name.toLowerCase());
        return found ? found.name : name;
    };
    populateTechnicianDropdowns('edit-asset-tecnico-1', 'edit-asset-tecnico-2', findUser(curTec1), findUser(curTec2));

    const curUser = getCurrentUser();
    const isTech = isCurrentUserTechnician(curUser);

    const dateInput = document.getElementById('edit-asset-date');
    const tec1Select = document.getElementById('edit-asset-tecnico-1');
    const tec2Select = document.getElementById('edit-asset-tecnico-2');
    const btnNaoRealizado = document.getElementById('btn-nao-realizado');
    const btnDelete = document.getElementById('btn-edit-asset-delete');
    const btnSave = document.getElementById('btn-edit-asset-save');

    if (dateInput) dateInput.disabled = isTech;
    if (tec1Select) tec1Select.disabled = isTech;
    if (tec2Select) tec2Select.disabled = isTech;

    [btnNaoRealizado, btnDelete, btnSave].forEach(btn => {
        if (!btn) return;
        if (isTech) {
            btn.classList.add('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
            btn.setAttribute('disabled', 'true');
        } else {
            btn.classList.remove('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
            btn.removeAttribute('disabled');
        }
    });

    window.updateNaoRealizadoButtonState();

    window.currentEditingEventId = event.id;
    const modal = document.getElementById('edit-asset-modal');
    const panel = document.getElementById('edit-asset-panel');
    if (modal && panel) {
        modal.classList.remove('hidden');
        setTimeout(() => {
            panel.classList.remove('opacity-0', 'scale-95');
            panel.classList.add('opacity-100', 'scale-100');
        }, 10);
    }
};

window.closeEditAssetModal = function() {
    if (currentEventLockKey) {
        releaseLock(currentEventLockKey);
        currentEventLockKey = null;
    }
    const modal = document.getElementById('edit-asset-modal');
    const panel = document.getElementById('edit-asset-panel');
    panel.classList.add('opacity-0', 'scale-95');
    setTimeout(() => modal.classList.add('hidden'), 300);
};

window.markAsNaoRealizado = function() {
    if (!canManageScheduling(getCurrentUser())) {
        window.showAlert('ACESSO RESTRITO: APENAS ADMINISTRADORES PODEM ALTERAR O STATUS DO AGENDAMENTO.', 'warning');
        return;
    }
    const statusInput = document.getElementById('edit-asset-status');
    const wrapper = document.getElementById('justification-wrapper');
    const btn = document.getElementById('btn-nao-realizado');
    const dateInput = document.getElementById('edit-asset-date');
    
    if (dateInput) {
        const selectedDateStr = dateInput.value;
        if (selectedDateStr) {
            const selectedDate = new Date(selectedDateStr + 'T00:00:00');
            const todayVal = new Date();
            todayVal.setHours(0, 0, 0, 0);
            if (selectedDate > todayVal) {
                return; // Date in future, cannot mark as not realized
            }
        }
    }

    if (statusInput.value === 'NAO_REALIZADO') {
        statusInput.value = 'PENDENTE';
        wrapper.classList.add('hidden');
        btn.className = "w-full bg-zinc-100 text-zinc-900 font-bold p-4 uppercase hover:bg-zinc-200 transition-colors border border-zinc-200 rounded-xl";
        btn.innerText = 'Marcar como NÃO REALIZADO';
    } else {
        statusInput.value = 'NAO_REALIZADO';
        wrapper.classList.remove('hidden');
        btn.className = "w-full bg-red-600 text-white font-bold p-4 uppercase border border-red-700 transition-colors hover:brightness-110 rounded-xl";
        btn.innerText = 'STATUS: NÃO REALIZADO (CLIQUE PARA CANCELAR)';
    }
};

window.updateNaoRealizadoButtonState = function() {
    const btn = document.getElementById('btn-nao-realizado');
    const dateInput = document.getElementById('edit-asset-date');
    if (!btn || !dateInput) return;

    const selectedDateStr = dateInput.value;
    if (!selectedDateStr) return;

    const selectedDate = new Date(selectedDateStr + 'T00:00:00');
    const todayVal = new Date();
    todayVal.setHours(0, 0, 0, 0);

    const isFuture = selectedDate > todayVal;
    const statusInput = document.getElementById('edit-asset-status');
    const isNaoRealizado = statusInput && statusInput.value === 'NAO_REALIZADO';

    if (isFuture) {
        if (statusInput) statusInput.value = 'PENDENTE';
        const wrapper = document.getElementById('justification-wrapper');
        if (wrapper) wrapper.classList.add('hidden');
        btn.disabled = true;
        btn.className = "w-full bg-zinc-100 text-zinc-400 font-bold p-4 uppercase border border-zinc-200 cursor-not-allowed opacity-50 rounded-xl";
        btn.innerText = 'Marcar como NÃO REALIZADO';
    } else {
        btn.disabled = false;
        if (isNaoRealizado) {
            btn.className = "w-full bg-red-600 text-white font-bold p-4 uppercase border border-red-700 transition-colors hover:brightness-110 rounded-xl";
            btn.innerText = 'STATUS: NÃO REALIZADO (CLIQUE PARA CANCELAR)';
            const wrapper = document.getElementById('justification-wrapper');
            if (wrapper) wrapper.classList.remove('hidden');
        } else {
            btn.className = "w-full bg-zinc-100 text-zinc-900 font-bold p-4 uppercase hover:bg-zinc-200 transition-colors border border-zinc-200 rounded-xl";
            btn.innerText = 'Marcar como NÃO REALIZADO';
            const wrapper = document.getElementById('justification-wrapper');
            if (wrapper) wrapper.classList.add('hidden');
        }
    }
};

window.updateEventFromIndustrial = function() {
    if (!canManageScheduling(getCurrentUser())) {
        window.showAlert('ACESSO RESTRITO: APENAS ADMINISTRADORES PODEM ALTERAR AGENDAMENTOS NA PROGRAMAÇÃO.', 'warning');
        return;
    }
    const id = window.currentEditingEventId;
    if (!id) return;

    const dateInput = document.getElementById('edit-asset-date')?.value;
    if (!dateInput) {
        return window.showAlert('SELECIONE UMA DATA VÁLIDA.', 'warning');
    }
    const status = document.getElementById('edit-asset-status')?.value || 'PENDENTE';
    const justificativa = document.getElementById('edit-asset-justificativa')?.value || '';
    
    let eventIdx = events.findIndex(e => String(e.id) === String(id));
    const currentEv = eventIdx !== -1 ? events[eventIdx] : null;
    
    let targetEquip = (currentEv ? currentEv.equipamento : null) || (id.includes('-20') ? id.substring(0, id.lastIndexOf('-20')) : id);
    const assetObj = allAssetsList.find(a => a && (
        String(a.id).trim().toUpperCase() === String(targetEquip).trim().toUpperCase() ||
        String(a.id).trim().toUpperCase() === String(id).trim().toUpperCase()
    ));
    if (assetObj && assetObj.id) {
        targetEquip = assetObj.id;
    }

    const empresa = (currentEv && currentEv.empresa) || (assetObj && assetObj.empresa) || "N/A";
    const tipo = (currentEv && currentEv.tipo) || (assetObj && (assetObj.tipo || assetObj.nome)) || "N/A";
    const local = (assetObj && assetObj.local) || (currentEv && currentEv.local) || "";
    const companyColor = getCompanyColor(empresa);
    const finalId = `${targetEquip}-${dateInput}`;
    
    if (String(id) !== String(finalId)) {
        deleteEventFromCloud(id).catch(e => console.error("Erro ao deletar evento antigo:", e));
    }

    const tec1 = document.getElementById('edit-asset-tecnico-1')?.value || '';
    const tec2 = document.getElementById('edit-asset-tecnico-2')?.value || '';
    const selectedTecs = [];
    if (tec1) selectedTecs.push(formatShortName(tec1));
    if (tec2 && tec2 !== tec1) selectedTecs.push(formatShortName(tec2));
    const tecnicoStr = selectedTecs.join(' | ');

    const eventData = {
        ...(currentEv || {}),
        id: finalId,
        date: dateInput,
        status: status,
        justificativa: justificativa,
        empresa: empresa,
        equipamento: targetEquip,
        tipo: tipo,
        local: local,
        tecnico: tecnicoStr,
        tecnicos: selectedTecs,
        color: status === 'NAO_REALIZADO' ? 'border-red-500 bg-red-50' : companyColor.color,
        textColor: status === 'NAO_REALIZADO' ? 'text-red-700' : companyColor.textColor
    };

    if (eventIdx !== -1) {
        events[eventIdx] = eventData;
    } else {
        events.push(eventData);
    }
    
    updateArrayInPlace(eventsList, events);
    setStoredData('crane_events', events, true);
    window.closeEditAssetModal();
    renderCalendar();
    if (typeof renderAssets === 'function') renderAssets();
    if (typeof renderOpenOrders === 'function') renderOpenOrders();
    window.showAlert('AGENDAMENTO ATUALIZADO COM SUCESSO!', 'success');
};

window.confirmDeleteModal = function() {
    if (!canManageScheduling(getCurrentUser())) {
        window.showAlert('ACESSO RESTRITO: APENAS ADMINISTRADORES PODEM EXCLUIR AGENDAMENTOS NA PROGRAMAÇÃO.', 'warning');
        return;
    }
    const id = window.currentEditingEventId;
    const event = events.find(e => e.id == id);
    if (!event) return;

    const modal = document.getElementById('modal-delete-prog');
    const msg = document.getElementById('delete-prog-message');
    const groupBtn = document.getElementById('btn-delete-group');

    if (event.groupId) {
        msg.innerText = "ESTA PROGRAMAÇÃO POSSUI RECORRÊNCIA. COMO DESEJA EXCLUIR?";
        groupBtn.classList.remove('hidden');
    } else {
        msg.innerText = "DESEJA EXCLUIR ESTA PROGRAMAÇÃO DEFINITIVAMENTE?";
        groupBtn.classList.add('hidden');
    }

    modal.classList.remove('hidden');
};

window.deleteSingleEvent = async function() {
    const id = window.currentEditingEventId;
    if (!id) return;
    events = filterEventsOnSingleDelete(events, id);
    updateArrayInPlace(eventsList, events);
    setStoredData('crane_events', events, false);
    await deleteEventFromCloud(id);
    
    document.getElementById('modal-delete-prog')?.classList.add('hidden');
    window.closeEditAssetModal();
    renderCalendar();
    renderAssets();
    window.showAlert('PROGRAMAÇÃO EXCLUÍDA COM SUCESSO.', 'success');
};

window.deleteRecurringEvents = async function() {
    const id = window.currentEditingEventId;
    if (!id) return;
    const event = events.find(e => String(e.id) === String(id));
    const idsToDelete = getEventCloudIdsToDelete(events, id, true);
    
    if (event && event.groupId) {
        events = filterEventsOnGroupDelete(events, event.groupId);
    } else {
        events = filterEventsOnSingleDelete(events, id);
    }
    
    updateArrayInPlace(eventsList, events);
    setStoredData('crane_events', events, false);
    
    for (const evId of idsToDelete) {
        await deleteEventFromCloud(evId);
    }
    
    document.getElementById('modal-delete-prog')?.classList.add('hidden');
    window.closeEditAssetModal();
    renderCalendar();
    renderAssets();
    window.showAlert('RECORRÊNCIA EXCLUÍDA COM SUCESSO.', 'success');
};

// --- CALENDAR LOGIC ---

window.renderCalendar = function() {
    const grid = document.getElementById('calendar-grid');
    if (!grid) return;
    grid.innerHTML = '';

    const targetDate = new Date();
    targetDate.setMonth(targetDate.getMonth() + filterMonthOffset);
    currentViewDate = targetDate;

    const year = targetDate.getFullYear();
    const month = targetDate.getMonth();

    const monthDisplay = document.getElementById('current-month-display');
    if (monthDisplay) {
        monthDisplay.innerText = `${monthNames[month]}/${year}`.toUpperCase();
    }

    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const daysInPrev = new Date(year, month, 0).getDate();

    for (let i = firstDay; i > 0; i--) {
        grid.innerHTML += `<div class="calendar-cell bg-slate-50/50 flex flex-col justify-between"><span class="text-[10px] font-medium text-slate-300">${daysInPrev - i + 1}</span></div>`;
    }
    for (let day = 1; day <= daysInMonth; day++) {
        const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const isToday = new Date().toDateString() === new Date(year, month, day).toDateString();
        grid.innerHTML += `
            <div class="calendar-cell cursor-pointer hover:bg-slate-50 transition-colors flex flex-col justify-start ${isToday ? 'bg-white border border-[#fa520f] ring-1 ring-[#fa520f]/30 z-10' : ''}" 
                 data-date="${dateStr}" 
                 onclick="window.openProgModal('${dateStr}')">
                <span class="${isToday ? 'inline-flex items-center justify-center w-5 h-5 rounded-full bg-[#fa520f] text-white font-bold text-[10px]' : 'text-[10px] lg:text-[11px] font-semibold text-slate-700'} leading-none">${String(day).padStart(2, '0')}</span>
                <div class="mt-1 space-y-0.5 event-container overflow-hidden"></div>
            </div>`;
    }
    const total = grid.children.length;
    for (let i = 1; i <= (42 - total); i++) {
        grid.innerHTML += `<div class="calendar-cell bg-slate-50/50 flex flex-col justify-between"><span class="text-[10px] font-medium text-slate-300">${String(i).padStart(2, '0')}</span></div>`;
    }
    renderEventsOnGrid();
};

function renderEventsOnGrid() {
    events.forEach(event => {
        const cell = document.querySelector(`[data-date="${event.date}"]`);
        if (cell) {
            const container = cell.querySelector('.event-container');
            const eventEl = document.createElement('div');
            const isNaoRealizado = event.status === 'NAO_REALIZADO';
            const colorClass = isNaoRealizado ? 'border-red-500 bg-red-50 text-red-700' : (event.color ? `${event.color} ${event.textColor}` : 'border-[#fa520f] bg-[#fff5eb] text-[#c2410c]');
            
            eventEl.className = `flex items-center justify-between group border-l-2 ${colorClass} pl-1.5 py-0.5 pr-1 hover:brightness-95 transition-all cursor-pointer rounded-md mt-0.5 text-[8px] lg:text-[9px]`;
            eventEl.onclick = (e) => { e.stopPropagation(); window.openEditModal(event.id); };
            eventEl.innerHTML = `
                <div class="flex flex-col flex-1 overflow-hidden">
                    <span class="text-[8px] lg:text-[9px] font-bold uppercase truncate block leading-tight">${event.empresa} - ${event.equipamento}</span>
                    ${isNaoRealizado ? '<span class="text-[7px] font-black text-red-600 uppercase tracking-tighter">NÃO REALIZADO</span>' : ''}
                </div>
                <span class="material-symbols-outlined text-[10px] text-slate-400 group-hover:text-slate-700 transition-colors shrink-0 ml-0.5">edit</span>
            `;
            container.appendChild(eventEl);
        }
    });
}

window.changeMonth = function(delta) {
    window.changeFilterMonth(delta);
};

// --- CHECKLIST / INSPECTION ---

window.openChecklistModal = async function(id = null) {
    if (!id) {
        openChecklistForm(currentChecklistContext || {
            tipo: 'PREVENTIVA',
            empresa: '',
            equipamentoId: '',
            equipamentoNome: '',
            assetInfo: '---',
        });
        return;
    }

    const curUser = getCurrentUser();
    const orderToCheck = openOrders.find(o => String(o.id) === String(id));
    if (orderToCheck && !canManageOpenOrder(orderToCheck, curUser)) {
        window.showAlert('ACESSO RESTRITO: ESTA ORDEM DE SERVIÇO PERTENCE A OUTRO TÉCNICO.', 'warning');
        return;
    }

    let order = openOrders.find(o => String(o.id) === String(id));
    if (!order || !order.responses || Object.keys(order.responses || {}).length === 0) {
        const localOrders = await getDBValue('crane_open_orders', []);
        const foundLocal = localOrders.find(o => String(o.id) === String(id));
        if (foundLocal) {
            order = order ? { ...order, ...foundLocal } : foundLocal;
            const idx = openOrders.findIndex(o => String(o.id) === String(id));
            if (idx !== -1) openOrders[idx] = order;
        }
    }
    if (order) {
        const resolvedSchema = order.schema_snapshot || order.schema || null;
        const tplId = order.templateId || order.responses?.__meta?.templateId || null;
        const tplName = order.templateName || order.responses?.__meta?.templateName || null;
        openChecklistForm({
            tipo: order.type || 'PREVENTIVA',
            empresa: order.empresa || '',
            equipamentoId: order.equipamentoId || '',
            equipamentoNome: order.equipamentoNome || '',
            assetInfo: order.assetInfo || '',
            schema: resolvedSchema,
            schema_snapshot: resolvedSchema,
            templateId: tplId,
            templateName: tplName
        }, order);
        return;
    }

    let report = finalizedReports.find(r => String(r.id) === String(id));
    if (!report || !report.responses || Object.keys(report.responses || {}).length === 0) {
        const localReports = await getDBValue('crane_reports', []);
        const foundLocal = localReports.find(r => String(r.id) === String(id));
        if (foundLocal) {
            report = report ? { ...report, ...foundLocal } : foundLocal;
            const idx = finalizedReports.findIndex(r => String(r.id) === String(id));
            if (idx !== -1) finalizedReports[idx] = report;
        }
    }
    if (report) {
        const resolvedSchema = report.schema_snapshot || report.schema || null;
        const tplId = report.templateId || report.responses?.__meta?.templateId || null;
        const tplName = report.templateName || report.responses?.__meta?.templateName || null;
        openChecklistForm({
            tipo: report.type || 'PREVENTIVA',
            empresa: report.empresa || '',
            equipamentoId: report.equipamentoId || report.equipamento || '',
            equipamentoNome: report.equipamentoNome || report.equipamento || '',
            assetInfo: report.assetInfo || '',
            schema: resolvedSchema,
            schema_snapshot: resolvedSchema,
            templateId: tplId,
            templateName: tplName
        }, report);
    }
};

window.closeChecklistModal = function() {
    if (currentChecklistLockKey) {
        releaseLock(currentChecklistLockKey);
        currentChecklistLockKey = null;
    }
    const modal = document.getElementById('checklist-modal');
    const panel = document.getElementById('checklist-panel');
    const overlay = document.getElementById('checklist-overlay');
    const formRoot = document.getElementById('checklist-form-root');

    editingOrderId = null;
    currentChecklistContext = null;
    activeCustomSections = [];
    activeCustomItems = [];
    window.activeCustomItems = [];
    isSavingOrSendingChecklist = false;
    if (formRoot) formRoot.innerHTML = '';

    panel?.classList.add('opacity-0', 'translate-x-4');
    panel?.classList.remove('opacity-100', 'translate-x-0');
    overlay?.classList.remove('opacity-100');
    overlay?.classList.add('opacity-0');
    setTimeout(() => modal?.classList.add('hidden'), 75);
};

window.savePartialInspection = async function() {
    if (isSavingOrSendingChecklist) return;
    const formRoot = getFormRoot() || document.getElementById('checklist-form-root');
    if (!formRoot || !currentChecklistContext) return;

    if (editingOrderId && String(editingOrderId).toUpperCase().startsWith('REL')) {
        return window.showAlert('RELATÓRIO FINALIZADO DEVE SER ENVIADO PELO BOTÃO "ENVIAR".', 'warning');
    }

    isSavingOrSendingChecklist = true;
    const btn = document.getElementById('checklist-save-btn');
    if (btn) {
        btn.disabled = true;
        btn.classList.add('opacity-50', 'pointer-events-none');
    }

    const formData = collectFormData(formRoot);
    const existing = (editingOrderId && String(editingOrderId).startsWith('ORD-'))
        ? openOrders.find(o => String(o.id) === String(editingOrderId))
        : null;
    const resolvedSchema = currentChecklistContext?.schema_snapshot || currentChecklistContext?.schema || existing?.schema_snapshot || existing?.schema || null;

    const docId = (editingOrderId && String(editingOrderId).startsWith('ORD-'))
        ? editingOrderId
        : generateNextOrderId(openOrders);
    editingOrderId = docId;

    const loggedUser = getCurrentUser();
    const currentUserName = loggedUser?.name || document.getElementById('user-name-display')?.innerText || "MAYCON DIAS";

    const doc = createInspectionDocument(currentChecklistContext, {
        ...(existing || {}),
        ...formData,
        schema: resolvedSchema,
        schema_snapshot: resolvedSchema,
        templateId: currentChecklistContext?.templateId || existing?.templateId || null,
        templateName: currentChecklistContext?.templateName || existing?.templateName || null,
        customSections: activeCustomSections,
        customItems: activeCustomItems,
        status: 'DRAFT',
        id: docId,
        tecnico: existing?.tecnico || currentUserName,
        assignedTo: existing?.assignedTo || existing?.assigned_to || currentUserName,
        createdBy: existing?.createdBy || existing?.created_by || currentUserName,
    });

    try {
        await saveDraftOrder(doc, openOrders);
        syncKeyToSupabase('crane_open_orders', openOrders).catch(e => console.warn('Supabase sync background notice:', e));
    } catch (e) {
        console.error("Erro ao salvar rascunho:", e);
        isSavingOrSendingChecklist = false;
        if (btn) {
            btn.disabled = false;
            btn.classList.remove('opacity-50', 'pointer-events-none');
        }
        return window.showAlert('ERRO AO SALVAR RASCUNHO.', 'warning');
    }

    window.showAlert('INSPEÇÃO SALVA EM "OS EM ABERTO"', 'success');
    window.closeChecklistModal();
    renderOpenOrders();
};

window.updateChecklistSendButtonState = function() {
    const formRoot = getFormRoot() || document.getElementById('checklist-form-root');
    const sendBtn = document.getElementById('checklist-send-btn') || document.querySelector('button[onclick="window.generateWorkOrder()"]');
    if (!sendBtn) return;

    if (!formRoot) {
        sendBtn.disabled = true;
        sendBtn.classList.add('opacity-50', 'cursor-not-allowed');
        sendBtn.classList.remove('hover:brightness-110');
        sendBtn.title = "Selecione ao menos 1 técnico responsável para enviar a inspeção.";
        return;
    }

    const hasTechnician = validateTechniciansSelected(formRoot);
    if (hasTechnician) {
        sendBtn.disabled = false;
        sendBtn.classList.remove('opacity-50', 'cursor-not-allowed', 'pointer-events-none');
        sendBtn.classList.add('hover:brightness-110');
        sendBtn.title = "";
    } else {
        sendBtn.disabled = true;
        sendBtn.classList.add('opacity-50', 'cursor-not-allowed');
        sendBtn.classList.remove('hover:brightness-110');
        sendBtn.title = "Selecione ao menos 1 técnico responsável para enviar a inspeção.";
    }
};

window.generateWorkOrder = async function() {
    if (isSavingOrSendingChecklist) return;
    const formRoot = getFormRoot() || document.getElementById('checklist-form-root');
    if (!formRoot || !currentChecklistContext) return;

    const hasTechnician = validateTechniciansSelected(formRoot);
    if (!hasTechnician) {
        window.updateChecklistSendButtonState?.();
        return window.showAlert('SELECIONE AO MENOS O TÉCNICO PRINCIPAL PARA FINALIZAR A INSPEÇÃO.', 'warning');
    }

    const validationErrors = validateBeforeSend(formRoot);
    if (validationErrors.length > 0) {
        return window.showAlert('PREENCHA A OBSERVAÇÃO NOS ITENS MARCADOS COMO NOK.', 'warning');
    }

    isSavingOrSendingChecklist = true;
    const btn = document.getElementById('checklist-send-btn') || document.querySelector('button[onclick="window.generateWorkOrder()"]');
    if (btn) {
        btn.disabled = true;
        btn.classList.add('opacity-50', 'pointer-events-none');
    }

    const formData = collectFormData(formRoot);
    const isEditingRel = editingOrderId && (String(editingOrderId).trim().toUpperCase().startsWith('REL'));
    const reportId = isEditingRel ? editingOrderId : await getNextAvailableReportId(finalizedReports, getActiveSupabase);

    const loggedUser = getCurrentUser();
    const userName = loggedUser?.name || document.getElementById('user-name-display')?.innerText || "MAYCON DIAS";
    const existing = isEditingRel
        ? finalizedReports.find(r => String(r.id) === String(editingOrderId))
        : (editingOrderId ? openOrders.find(o => String(o.id) === String(editingOrderId)) : null);

    const resolvedSchema = currentChecklistContext?.schema_snapshot || currentChecklistContext?.schema || existing?.schema_snapshot || existing?.schema || null;

    const techDisplayName = getReportTechniciansDisplay({ responsaveis: formData.responsaveis }, usersList) || userName;

    const newReport = createInspectionDocument(currentChecklistContext, {
        ...(existing || {}),
        ...formData,
        schema: resolvedSchema,
        schema_snapshot: resolvedSchema,
        templateId: currentChecklistContext?.templateId || existing?.templateId || null,
        templateName: currentChecklistContext?.templateName || existing?.templateName || null,
        customSections: activeCustomSections,
        customItems: activeCustomItems,
        status: 'FINALIZED',
        id: reportId,
        type: currentChecklistContext.tipo,
        empresa: currentChecklistContext.empresa,
        equipamentoId: currentChecklistContext.equipamentoId,
        equipamentoNome: currentChecklistContext.equipamentoNome,
        assetInfo: currentChecklistContext.assetInfo,
        equipamento: currentChecklistContext.equipamentoNome,
        tecnico: techDisplayName,
    });

    const tempReports = [...finalizedReports];
    let newOpenOrders = [...openOrders];

    if (editingOrderId && String(editingOrderId).startsWith('ORD-')) {
        newOpenOrders = newOpenOrders.filter(o => o.id !== editingOrderId);
        clearFastLocalDraft(editingOrderId);
        try {
            await migrateOrderMediaToReport(editingOrderId, reportId, newReport);
        } catch (errMigrate) {
            console.warn("Aviso na migração de mídias de ordem para laudo:", errMigrate);
        }
        deleteOrderFromCloud(editingOrderId, false).catch(err => console.error("Erro ao deletar ordem concluída do Supabase:", err));
    }

    if (isEditingRel) {
        const idx = tempReports.findIndex(r => r.id === editingOrderId);
        if (idx !== -1) tempReports[idx] = newReport;
        else tempReports.push(newReport);
    } else {
        tempReports.push(newReport);
    }

    try {
        setStoredData('crane_reports', tempReports);
        if (editingOrderId && String(editingOrderId).startsWith('ORD-')) {
            setStoredData('crane_open_orders', newOpenOrders);
            updateArrayInPlace(openOrders, newOpenOrders);
        }
        updateArrayInPlace(finalizedReports, tempReports);
    } catch (e) {
        console.error("Erro ao salvar relatório:", e);
        isSavingOrSendingChecklist = false;
        if (btn) {
            btn.disabled = false;
            btn.classList.remove('opacity-50', 'pointer-events-none');
        }
        return window.showAlert('ERRO AO SALVAR O RELATÓRIO.', 'warning');
    }

    isSavingOrSendingChecklist = false;
    window.closeChecklistModal();
    renderOpenOrders();
    renderReportsView();
    window.showAlert('RELATÓRIO ENVIADO COM SUCESSO.', 'success');
};

// --- USERS ---

function renderUsers(searchTerm = '') {
    const tbody = document.getElementById('users-tbody');
    const mobileContainer = document.getElementById('users-mobile-container');
    const desktopContainer = document.getElementById('users-desktop-container');

    if (tbody) tbody.innerHTML = '';
    if (mobileContainer) mobileContainer.innerHTML = '';
    if (desktopContainer) desktopContainer.innerHTML = '';

    const filtered = searchTerm ? usersList.filter(u => u.name.toLowerCase().includes(searchTerm)) : [...usersList];
    filtered.sort((a, b) => a.name.localeCompare(b.name));

    if (filtered.length === 0) {
        if (tbody) tbody.innerHTML = `<tr><td colspan="4" class="p-8 text-center text-on-surface-variant uppercase font-bold text-label-md">NENHUM USUÁRIO ENCONTRADO</td></tr>`;
        const emptyHtml = `
            <div class="col-span-full bg-white rounded-2xl p-6 text-center border border-zinc-200 shadow-sm text-zinc-600">
                <span class="material-symbols-outlined text-4xl text-zinc-400 mb-2">person_off</span>
                <p class="font-bold text-sm text-zinc-900 uppercase">Nenhum usuário cadastrado</p>
            </div>
        `;
        if (mobileContainer) mobileContainer.innerHTML = emptyHtml;
        if (desktopContainer) desktopContainer.innerHTML = emptyHtml;
        return;
    }

    filtered.forEach(user => {
        const displayName = formatShortName(user.name);
        const permRaw = (user.permission || 'TECNICO').toUpperCase();
        const isAdmin = permRaw === 'ADMINISTRADOR' || permRaw === 'ADMIN';
        const permLabel = isAdmin ? 'Administrador' : 'Técnico';
        const permBadgeClass = isAdmin ? 'bg-amber-100 text-amber-800 border-amber-300' : 'bg-zinc-100 text-zinc-700 border-zinc-300';
        const initials = user.name.split(' ').map(w => w[0]).filter(Boolean).slice(0, 2).join('') || 'U';

        // Desktop Table (retrocompatibilidade)
        if (tbody) {
            const tr = document.createElement('tr');
            tr.className = "hover:bg-zinc-50 transition-colors group";
            tr.innerHTML = `
                <td class="p-4 text-table-data font-bold uppercase">${displayName}</td>
                <td class="p-4 text-table-data text-zinc-500 lowercase">${user.email}</td>
                <td class="p-4 text-table-data">
                    <span class="px-2.5 py-1 ${permBadgeClass} text-[10px] font-bold border rounded">${permLabel}</span>
                </td>
                <td class="p-4 text-right">
                    <button onclick="window.openEditUserModal('${user.id}')" class="text-zinc-400 hover:text-black p-1 transition-colors">
                        <span class="material-symbols-outlined text-lg">edit</span>
                    </button>
                </td>`;
            tbody.appendChild(tr);
        }

        // Mobile Card
        if (mobileContainer) {
            const card = document.createElement('div');
            card.className = "bg-white text-zinc-900 rounded-2xl p-4 shadow-md border border-zinc-200/90 flex items-center justify-between gap-3";
            card.innerHTML = `
                <div class="flex items-center gap-3.5 min-w-0">
                    <div class="w-12 h-12 rounded-full bg-primary text-white flex items-center justify-center font-extrabold text-sm border-2 border-primary/20 flex-shrink-0 overflow-hidden">
                        ${user.avatar || user.foto ? `<img src="${user.avatar || user.foto}" class="w-full h-full object-cover" />` : initials}
                    </div>
                    <div class="min-w-0">
                        <div class="font-extrabold text-zinc-950 text-sm uppercase leading-tight truncate">${user.name}</div>
                        <div class="text-zinc-500 text-xs font-mono lowercase truncate mt-0.5">${user.email}</div>
                        <div class="mt-1">
                            <span class="px-2 py-0.5 ${permBadgeClass} text-[10px] font-bold border rounded">${permLabel}</span>
                        </div>
                    </div>
                </div>
                <button onclick="window.openEditUserModal('${user.id}')" class="p-2.5 bg-zinc-100 hover:bg-zinc-200 text-zinc-800 rounded-xl border border-zinc-200 transition-all flex-shrink-0 cursor-pointer" title="Editar Usuário">
                    <span class="material-symbols-outlined text-[20px]">edit</span>
                </button>
            `;
            mobileContainer.appendChild(card);
        }

        // Desktop Card
        if (desktopContainer) {
            const card = document.createElement('div');
            card.className = "bg-white text-zinc-900 rounded-2xl p-4 shadow-sm border border-zinc-200/90 flex flex-col justify-between gap-3 hover:shadow-md transition-shadow";
            card.innerHTML = `
                <div class="flex items-center gap-3.5 min-w-0">
                    <div class="w-12 h-12 rounded-full bg-primary text-white flex items-center justify-center font-extrabold text-sm border-2 border-primary/20 flex-shrink-0 overflow-hidden">
                        ${user.avatar || user.foto ? `<img src="${user.avatar || user.foto}" class="w-full h-full object-cover" />` : initials}
                    </div>
                    <div class="min-w-0 flex-1">
                        <div class="font-extrabold text-zinc-950 text-sm uppercase leading-tight truncate">${user.name}</div>
                        <div class="text-zinc-500 text-xs font-mono lowercase truncate mt-0.5">${user.email}</div>
                        <div class="mt-1">
                            <span class="px-2 py-0.5 ${permBadgeClass} text-[10px] font-bold border rounded">${permLabel}</span>
                        </div>
                    </div>
                </div>
                <div class="pt-2 border-t border-zinc-100 flex items-center justify-end">
                    <button onclick="window.openEditUserModal('${user.id}')" class="py-1.5 px-3 bg-zinc-100 hover:bg-zinc-200 text-zinc-800 rounded-xl border border-zinc-200 transition-all flex items-center gap-1.5 text-xs font-bold cursor-pointer" title="Editar Usuário">
                        <span class="material-symbols-outlined text-[16px]">edit</span>
                        <span>Editar</span>
                    </button>
                </div>
            `;
            desktopContainer.appendChild(card);
        }
    });
}

window.openUserModal = function() {
    const curUser = getCurrentUser();
    if (!canAccessUsers(curUser)) {
        window.showAlert('ACESSO RESTRITO: APENAS ADMINISTRADORES PODEM GERENCIAR USUÁRIOS.', 'warning');
        return;
    }
    const modal = document.getElementById('user-modal');
    const panel = modal.querySelector('.relative');
    
    const typeContainer = document.getElementById('user-registration-type-container');
    if (typeContainer) typeContainer.classList.remove('hidden');
    
    const typeSelect = document.getElementById('user-registration-type');
    if (typeSelect) typeSelect.value = 'USUARIO';
    
    document.getElementById('user-modal-title').innerText = 'CADASTRO DE USUÁRIO';
    document.getElementById('user-modal-subtitle').innerText = 'CONFIGURAÇÕES DE ACESSO';
    document.getElementById('user-id-input').value = '';
    document.getElementById('user-name-input').value = '';
    document.getElementById('user-cargo-input').value = '';
    document.getElementById('user-email-input').value = '';
    document.getElementById('user-password-input').value = '';
    document.getElementById('user-permission-select').value = 'TECNICO';
    
    // Foto do Usuário
    window.currentUserPhotoBase64 = null;
    const userPhotoPreview = document.getElementById('user-photo-preview-container');
    if (userPhotoPreview) userPhotoPreview.innerHTML = '<span class="material-symbols-outlined text-on-surface-variant text-[28px]">person</span>';
    document.getElementById('remove-user-photo-btn')?.classList.add('hidden');
    const userPhotoInput = document.getElementById('user-photo-input');
    if (userPhotoInput) userPhotoInput.value = '';

    // Tenta carregar a empresa interna do storage
    const internalCompany = getStoredData('crane_internal_company', null);

    const removeLogoBtn = document.getElementById('remove-interno-logo-btn');
    if (internalCompany) {
        document.getElementById('interno-empresa-name').value = internalCompany.name || '';
        document.getElementById('interno-empresa-cnpj').value = internalCompany.cnpj || '';
        document.getElementById('interno-empresa-endereco').value = internalCompany.endereco || '';
        document.getElementById('interno-empresa-numero').value = internalCompany.numero || '';
        document.getElementById('interno-empresa-bairro').value = internalCompany.bairro || '';
        document.getElementById('interno-empresa-cep').value = internalCompany.cep || '';
        document.getElementById('interno-empresa-cidade').value = internalCompany.cidade || '';
        document.getElementById('interno-empresa-estado').value = internalCompany.estado || '';
        
        const previewContainer = document.getElementById('interno-logo-preview-container');
        if (previewContainer) {
            if (internalCompany.logo) {
                previewContainer.innerHTML = `<img src="${internalCompany.logo}" class="w-full h-full object-cover" />`;
                if (removeLogoBtn) removeLogoBtn.classList.remove('hidden');
            } else {
                previewContainer.innerHTML = '<span class="material-symbols-outlined text-on-surface-variant">add_a_photo</span>';
                if (removeLogoBtn) removeLogoBtn.classList.add('hidden');
            }
        }
        window.currentInternoLogoBase64 = internalCompany.logo || null;
    } else {
        // Limpa campos de cadastro interno se não houver cadastro prévio
        ['interno-empresa-name', 'interno-empresa-cnpj', 'interno-empresa-endereco', 'interno-empresa-numero', 'interno-empresa-bairro', 'interno-empresa-cep', 'interno-empresa-cidade', 'interno-empresa-estado'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.value = '';
        });
        const previewContainer = document.getElementById('interno-logo-preview-container');
        if (previewContainer) {
            previewContainer.innerHTML = '<span class="material-symbols-outlined text-on-surface-variant">add_a_photo</span>';
        }
        if (removeLogoBtn) removeLogoBtn.classList.add('hidden');
        window.currentInternoLogoBase64 = null;
    }
    
    const fileInput = document.getElementById('interno-empresa-logo');
    if (fileInput) fileInput.value = '';
    
    document.getElementById('btn-user-delete').style.display = 'none'; // Hide delete when creating
    
    window.currentUserSignatureBase64 = null;
    const sigPreview = document.getElementById('user-signature-preview-container');
    if (sigPreview) sigPreview.innerHTML = '<span class="text-xs text-on-surface-variant uppercase font-bold text-center px-2">Sem Assinatura</span>';
    document.getElementById('remove-user-signature-btn')?.classList.add('hidden');

    window.handleUserRegistrationTypeChange();
    
    modal.classList.remove('hidden');
    setTimeout(() => {
        panel.classList.remove('opacity-0', 'scale-95');
        panel.classList.add('opacity-100', 'scale-100');
    }, 10);
};

let currentUserLockKey = null;

window.openEditUserModal = async function(id) {
    const user = usersList.find(u => String(u.id) === String(id));
    if (!user) return;

    const lockKey = `user:${id}`;
    const lockRes = await acquireLock(lockKey);
    if (!lockRes.success) {
        window.showAlert(`🔒 REGISTRO EM MODO EDIÇÃO POR "${lockRes.lockedBy.toUpperCase()}". AGUARDE A CONCLUSÃO.`, 'warning');
        return;
    }
    if (currentUserLockKey && currentUserLockKey !== lockKey) {
        releaseLock(currentUserLockKey);
    }
    currentUserLockKey = lockKey;
    
    const modal = document.getElementById('user-modal');
    const panel = modal.querySelector('.relative');
    
    const typeContainer = document.getElementById('user-registration-type-container');
    if (typeContainer) typeContainer.classList.add('hidden');
    
    const typeSelect = document.getElementById('user-registration-type');
    if (typeSelect) typeSelect.value = 'USUARIO';
    
    document.getElementById('user-modal-title').innerText = 'EDITAR USUÁRIO';
    document.getElementById('user-modal-subtitle').innerText = 'CONFIGURAÇÕES DE ACESSO';
    document.getElementById('user-id-input').value = user.id;
    document.getElementById('user-name-input').value = (user.name || '').toUpperCase();
    const isUserAdmin = (user.permission === 'ADMINISTRADOR' || user.permission === 'ADMIN');
    document.getElementById('user-cargo-input').value = (user.cargo || (isUserAdmin ? 'GERENTE' : 'INSPETOR TÉCNICO')).toUpperCase();
    document.getElementById('user-email-input').value = (user.email || '').toLowerCase();
    document.getElementById('user-password-input').value = user.password || '';
    document.getElementById('user-permission-select').value = isUserAdmin ? 'ADMINISTRADOR' : (user.permission || 'TECNICO');
    
    // Foto do Usuário
    window.currentUserPhotoBase64 = user.avatar || user.foto || null;
    const userPhotoPreview = document.getElementById('user-photo-preview-container');
    const removePhotoBtn = document.getElementById('remove-user-photo-btn');
    if (user.avatar || user.foto) {
        if (userPhotoPreview) userPhotoPreview.innerHTML = `<img src="${user.avatar || user.foto}" class="w-full h-full object-cover" />`;
        removePhotoBtn?.classList.remove('hidden');
    } else {
        if (userPhotoPreview) userPhotoPreview.innerHTML = '<span class="material-symbols-outlined text-on-surface-variant text-[28px]">person</span>';
        removePhotoBtn?.classList.add('hidden');
    }

    document.getElementById('btn-user-delete').style.display = 'block'; // Show delete when editing
    
    window.currentUserSignatureBase64 = user.signature || null;
    const sigPreview = document.getElementById('user-signature-preview-container');
    const removeSigBtn = document.getElementById('remove-user-signature-btn');
    if (user.signature) {
        if (sigPreview) sigPreview.innerHTML = `<img src="${user.signature}" class="w-full h-full object-contain p-1" />`;
        removeSigBtn?.classList.remove('hidden');
    } else {
        if (sigPreview) sigPreview.innerHTML = '<span class="text-xs text-on-surface-variant uppercase font-bold text-center px-2">Sem Assinatura</span>';
        removeSigBtn?.classList.add('hidden');
    }

    window.handleUserRegistrationTypeChange();
    
    modal.classList.remove('hidden');
    setTimeout(() => {
        panel.classList.remove('opacity-0', 'scale-95');
        panel.classList.add('opacity-100', 'scale-100');
    }, 10);
};

window.handleUserPhotoUpload = function(event) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function(e) {
        const base64 = e.target.result;
        window.currentUserPhotoBase64 = base64;
        const previewContainer = document.getElementById('user-photo-preview-container');
        if (previewContainer) {
            previewContainer.innerHTML = `<img src="${base64}" class="w-full h-full object-cover" />`;
        }
        const removeBtn = document.getElementById('remove-user-photo-btn');
        if (removeBtn) removeBtn.classList.remove('hidden');
    };
    reader.readAsDataURL(file);
};

window.removeUserPhoto = function() {
    window.currentUserPhotoBase64 = "";
    const previewContainer = document.getElementById('user-photo-preview-container');
    if (previewContainer) {
        previewContainer.innerHTML = '<span class="material-symbols-outlined text-on-surface-variant text-[28px]">person</span>';
    }
    const fileInput = document.getElementById('user-photo-input');
    if (fileInput) fileInput.value = '';
    const removeBtn = document.getElementById('remove-user-photo-btn');
    if (removeBtn) removeBtn.classList.add('hidden');
};

window.handleUserRegistrationTypeChange = function() {
    const typeSelect = document.getElementById('user-registration-type');
    const type = typeSelect ? typeSelect.value : 'USUARIO';
    
    const fieldsUsuario = document.getElementById('fields-usuario-container');
    const fieldsInterno = document.getElementById('fields-cadastro-interno-container');
    const footerUsuario = document.getElementById('user-footer-buttons');
    const btnDelete = document.getElementById('btn-user-delete');
    
    const modal = document.getElementById('user-modal');
    const panel = modal ? modal.querySelector('.relative') : null;
    
    const isEdit = document.getElementById('user-id-input')?.value !== '';

    if (type === 'USUARIO') {
        if (fieldsUsuario) fieldsUsuario.classList.remove('hidden');
        if (fieldsInterno) fieldsInterno.classList.add('hidden');
        if (footerUsuario) footerUsuario.classList.remove('hidden');
        if (btnDelete) btnDelete.style.display = isEdit ? 'block' : 'none';
        
        if (panel) {
            panel.classList.remove('max-w-3xl');
            panel.classList.add('max-w-md');
        }
        
        const titleEl = document.getElementById('user-modal-title');
        const subTitleEl = document.getElementById('user-modal-subtitle');
        if (titleEl) titleEl.innerText = isEdit ? 'EDITAR USUÁRIO' : 'CADASTRO DE USUÁRIO';
        if (subTitleEl) subTitleEl.innerText = 'CONFIGURAÇÕES DE ACESSO';
    } else {
        if (fieldsUsuario) fieldsUsuario.classList.add('hidden');
        if (fieldsInterno) fieldsInterno.classList.remove('hidden');
        if (footerUsuario) footerUsuario.classList.remove('hidden');
        if (btnDelete) btnDelete.style.display = 'none';
        
        if (panel) {
            panel.classList.remove('max-w-md');
            panel.classList.add('max-w-3xl');
        }
        
        const titleEl = document.getElementById('user-modal-title');
        const subTitleEl = document.getElementById('user-modal-subtitle');
        if (titleEl) titleEl.innerText = 'CENTRAL DE CADASTRO';
        if (subTitleEl) subTitleEl.innerText = 'SISTEMA INTEGRADO DE GESTÃO';
    }
};

window.handleInternoLogoPreview = function(event) {
    const file = event.target.files[0];
    if (!file) return;
    
    const reader = new FileReader();
    reader.onload = function(e) {
        const base64 = e.target.result;
        window.currentInternoLogoBase64 = base64;
        
        const previewContainer = document.getElementById('interno-logo-preview-container');
        if (previewContainer) {
            previewContainer.innerHTML = `<img src="${base64}" class="w-full h-full object-cover" />`;
        }
        const removeLogoBtn = document.getElementById('remove-interno-logo-btn');
        if (removeLogoBtn) removeLogoBtn.classList.remove('hidden');
    };
    reader.readAsDataURL(file);
};

window.removeInternoLogo = function() {
    window.currentInternoLogoBase64 = "";
    const previewContainer = document.getElementById('interno-logo-preview-container');
    if (previewContainer) {
        previewContainer.innerHTML = '<span class="material-symbols-outlined text-on-surface-variant">add_a_photo</span>';
    }
    const fileInput = document.getElementById('interno-empresa-logo');
    if (fileInput) fileInput.value = '';
    const removeLogoBtn = document.getElementById('remove-interno-logo-btn');
    if (removeLogoBtn) removeLogoBtn.classList.add('hidden');
};

window.saveCadastroInterno = function() {
    const name = document.getElementById('interno-empresa-name').value.trim();
    const cnpj = document.getElementById('interno-empresa-cnpj').value.trim();
    const endereco = document.getElementById('interno-empresa-endereco').value.trim();
    const numero = document.getElementById('interno-empresa-numero').value.trim();
    const bairro = document.getElementById('interno-empresa-bairro').value.trim();
    const cep = document.getElementById('interno-empresa-cep').value.trim();
    const cidade = document.getElementById('interno-empresa-cidade').value.trim();
    const estado = document.getElementById('interno-empresa-estado').value.trim();
    const logo = window.currentInternoLogoBase64 !== null ? window.currentInternoLogoBase64 : "";

    if (!name) {
        return window.showAlert('O NOME DA EMPRESA É OBRIGATÓRIO.', 'warning');
    }

    // Tenta carregar a empresa interna antiga para identificar se o nome mudou ou se é a mesma
    const internalCompany = getStoredData('crane_internal_company', null);
    let oldName = (internalCompany && internalCompany.name) ? internalCompany.name : "";

    // Verifica se existe outra empresa com este nome, exceto se for a mesma empresa que estamos editando
    const exists = (companies || []).some(c => {
        const cName = typeof c === 'string' ? c : c.name;
        if (oldName && cName.toLowerCase() === oldName.toLowerCase()) {
            return false; // É a mesma empresa
        }
        return cName.toLowerCase() === name.toLowerCase();
    });
    
    if (exists) {
        return window.showAlert('UMA EMPRESA COM ESTE NOME JÁ ESTÁ CADASTRADA.', 'warning');
    }

    const newCompany = {
        name: name.toUpperCase(),
        cnpj,
        endereco: endereco.toUpperCase(),
        numero: numero.toUpperCase(),
        bairro: bairro.toUpperCase(),
        cep,
        cidade: cidade.toUpperCase(),
        estado: estado.toUpperCase(),
        logo,
        tenant_code: getTenantCode() || '001'
    };

    // Salva a empresa interna no localStorage/IndexedDB
    setStoredData('crane_internal_company', newCompany);

    // Remove a empresa do cadastro geral de empresas (caso tenha sido adicionada anteriormente)
    let updatedCompanies = (companies || []).filter(c => {
        const cName = typeof c === 'string' ? c : c.name;
        const isOld = oldName && cName.toLowerCase() === oldName.toLowerCase();
        const isNew = cName.toLowerCase() === name.toLowerCase();
        return !isOld && !isNew;
    });
    setCompanies(updatedCompanies);
    
    // Sincroniza referências
    if (oldName && oldName.toLowerCase() !== newCompany.name.toLowerCase()) {
        const updatedAssetsList = allAssetsList.map(a => a.empresa.toLowerCase() === oldName.toLowerCase() ? { ...a, empresa: newCompany.name } : a);
        setAllAssetsList(updatedAssetsList);
        
        if (typeof assets !== 'undefined') {
            assets = assets.map(a => a.empresa.toLowerCase() === oldName.toLowerCase() ? { ...a, empresa: newCompany.name } : a);
            setStoredData('crane_assets', assets);
        }
        if (typeof events !== 'undefined') {
            events = events.map(e => e.empresa.toLowerCase() === oldName.toLowerCase() ? { ...e, empresa: newCompany.name } : e);
            setStoredData('crane_events', events, false);
        }
        if (typeof finalizedReports !== 'undefined') {
            updateArrayInPlace(finalizedReports, finalizedReports.map(r => r.empresa.toLowerCase() === oldName.toLowerCase() ? { ...r, empresa: newCompany.name } : r));
            setStoredData('crane_reports', finalizedReports);
        }
    }

    window.showAlert('CADASTRO INTERNO SALVO COM SUCESSO!', 'success');
    window.closeUserModal();

    if (typeof renderCompanies === 'function') renderCompanies();
    if (typeof renderAssets === 'function') renderAssets();
    
    if (typeof currentView !== 'undefined') {
        if (currentView === 'assets' && typeof renderAtivosView === 'function') renderAtivosView();
        if (currentView === 'reports' && typeof renderReportsView === 'function') renderReportsView();
    }
};

window.saveUserOrCompany = function() {
    const typeSelect = document.getElementById('user-registration-type');
    const type = typeSelect ? typeSelect.value : 'USUARIO';
    
    if (type === 'USUARIO') {
        window.saveUserFromForm();
    } else {
        window.saveCadastroInterno();
    }
};

window.saveUser = function() {
    return window.saveUserFromForm();
};

window.closeUserModal = function() {
    if (currentUserLockKey) {
        releaseLock(currentUserLockKey);
        currentUserLockKey = null;
    }
    const modal = document.getElementById('user-modal');
    if (!modal) return;
    const panel = modal.querySelector('.relative');
    if (panel) {
        panel.classList.remove('opacity-100', 'scale-100');
        panel.classList.add('opacity-0', 'scale-95');
    }
    setTimeout(() => {
        modal.classList.add('hidden');
    }, 200);
};

window.saveUserFromForm = async function() {
    const idVal = document.getElementById('user-id-input').value;
    const name = document.getElementById('user-name-input').value.trim();
    const cargo = document.getElementById('user-cargo-input').value.trim();
    const email = document.getElementById('user-email-input').value.trim();
    const password = document.getElementById('user-password-input').value.trim();
    const permission = document.getElementById('user-permission-select').value;
    
    if (!name || !email || !password) {
        return window.showAlert('PREENCHA TODOS OS CAMPOS.', 'warning');
    }
    
    const hashedPassword = await hashPassword(password);

    const emailLower = email.toLowerCase();

    // 1. Validação de duplicidade de e-mail na memória local
    const localEmailConflict = usersList.some(u => (!idVal || String(u.id) !== String(idVal)) && (u.email || '').toLowerCase() === emailLower);
    if (localEmailConflict) {
        return window.showAlert('ESTE E-MAIL JÁ ESTÁ CADASTRADO POR OUTRO USUÁRIO.', 'warning');
    }

    // 2. Consulta remota no Supabase para validar unicidade de e-mail e obter IDs globais em tempo real
    let cloudUsers = [];
    if (isSupabaseConfigured) {
        try {
            const client = getActiveSupabase();
            if (client) {
                const { data } = await client.from('users').select('id, email');
                if (Array.isArray(data)) cloudUsers = data;
            }
        } catch (e) {
            console.warn('CRANE PRO: Erro ao consultar usuários remotos:', e);
        }
    }

    const cloudEmailConflict = cloudUsers.some(u => (!idVal || String(u.id) !== String(idVal)) && (u.email || '').toLowerCase() === emailLower);
    if (cloudEmailConflict) {
        return window.showAlert('ESTE E-MAIL JÁ ESTÁ CADASTRADO POR OUTRO USUÁRIO.', 'warning');
    }

    let updatedList = [];
    let savedUser = null;
    if (idVal) {
        updatedList = usersList.map(u => {
            if (String(u.id) === String(idVal)) {
                savedUser = {
                    ...u,
                    name: name.toUpperCase(),
                    cargo: cargo.toUpperCase(),
                    email: emailLower,
                    password: hashedPassword,
                    permission: permission,
                    avatar: window.currentUserPhotoBase64 !== null ? window.currentUserPhotoBase64 : (u.avatar || u.foto || ""),
                    signature: window.currentUserSignatureBase64 !== null ? window.currentUserSignatureBase64 : (u.signature || ""),
                    tenant_code: u.tenant_code || getTenantCode() || '001'
                };
                return savedUser;
            }
            return u;
        });
    } else {
        const maxLocalId = usersList.length > 0 ? Math.max(...usersList.map(u => Number(u.id) || 0)) : 0;
        const maxCloudId = cloudUsers.length > 0 ? Math.max(...cloudUsers.map(u => Number(u.id) || 0)) : 0;
        const nextId = Math.max(maxLocalId, maxCloudId) + 1;

        savedUser = {
            id: nextId,
            name: name.toUpperCase(),
            cargo: cargo.toUpperCase(),
            email: emailLower,
            password: hashedPassword,
            permission: permission,
            avatar: window.currentUserPhotoBase64 || "",
            signature: window.currentUserSignatureBase64 || "",
            tenant_code: getTenantCode() || '001'
        };
        updatedList = [...usersList, savedUser];
    }
    
    setUsersList(updatedList);

    // Se o usuário editado for o usuário logado atualmente, atualiza a sessão ativa
    const loggedUser = getCurrentUser();
    if (savedUser && loggedUser && (String(loggedUser.id) === String(savedUser.id) || (loggedUser.email && loggedUser.email.toLowerCase() === savedUser.email.toLowerCase()))) {
        setCurrentUser(savedUser);
        const roleEl = document.getElementById('user-role-display');
        const nameEl = document.getElementById('user-name-display');
        if (roleEl) roleEl.innerText = savedUser.permission || 'TECNICO';
        if (nameEl) nameEl.innerText = savedUser.name || 'USUÁRIO';
        if (typeof window.updateMobileUserInfo === 'function') {
            window.updateMobileUserInfo(savedUser);
        }
    }

    window.closeUserModal();
    renderUsers();
    window.showAlert('USUÁRIO SALVO COM SUCESSO.', 'success');
};

window.deleteUserFromForm = function() {
    const curUser = getCurrentUser();
    if (!canAccessUsers(curUser)) {
        window.showAlert('ACESSO RESTRITO: APENAS ADMINISTRADORES PODEM EXCLUIR USUÁRIOS.', 'warning');
        return;
    }
    const regType = document.getElementById('user-registration-type')?.value;

    if (regType === 'CADASTRO_INTERNO') {
        window.showAlert('DESEJA EXCLUIR O CADASTRO DA EMPRESA INTERNA DEFINITIVAMENTE?', 'warning', async () => {
            const tenantKey = getTenantKey('crane_internal_company');
            try {
                localStorage.removeItem(tenantKey);
                localStorage.removeItem('crane_internal_company');
            } catch (e) {}
            await deleteDBValue(tenantKey);
            await deleteDBValue('crane_internal_company');

            if (typeof deleteInternalCompanyFromCloud === 'function') {
                await deleteInternalCompanyFromCloud();
            }

            const fields = [
                'interno-empresa-name', 'interno-empresa-cnpj', 'interno-empresa-endereco',
                'interno-empresa-numero', 'interno-empresa-bairro', 'interno-empresa-cep',
                'interno-empresa-cidade', 'interno-empresa-estado'
            ];
            fields.forEach(fId => {
                const el = document.getElementById(fId);
                if (el) el.value = '';
            });

            if (typeof window.removeInternoLogo === 'function') {
                window.removeInternoLogo();
            }

            window.closeUserModal();
            window.showAlert('CADASTRO DA EMPRESA INTERNA EXCLUÍDO COM SUCESSO.', 'success');
        });
        return;
    }

    const idVal = document.getElementById('user-id-input').value;
    if (!idVal) return;
    
    window.showAlert('DESEJA EXCLUIR ESTE USUÁRIO DEFINITIVAMENTE?', 'warning', () => {
        const updatedList = usersList.filter(u => String(u.id) !== String(idVal));
        setUsersList(updatedList);
        deleteUserFromCloud(idVal);
        window.closeUserModal();
        renderUsers();
        window.showAlert('USUÁRIO EXCLUÍDO COM SUCESSO.', 'success');
    });
};

// --- REPORTS UI ---

function renderOpenOrders() {
    const tbody = document.getElementById('open-orders-tbody');
    const mobileContainer = document.getElementById('open-orders-mobile-container');
    const desktopContainer = document.getElementById('open-orders-desktop-container');

    if (tbody) tbody.innerHTML = '';
    if (mobileContainer) mobileContainer.innerHTML = '';
    if (desktopContainer) desktopContainer.innerHTML = '';

    if (openOrders.length === 0) {
        if (tbody) tbody.innerHTML = `<tr><td colspan="5" class="p-8 text-center text-on-surface-variant uppercase font-bold text-label-md">NENHUMA ORDEM EM ABERTO</td></tr>`;
        const emptyHtml = `
            <div class="col-span-full bg-white rounded-2xl p-8 text-center border border-zinc-200 shadow-sm text-zinc-600">
                <span class="material-symbols-outlined text-4xl text-zinc-400 mb-2">assignment_turned_in</span>
                <p class="font-bold text-sm text-zinc-900 uppercase">Nenhuma ordem em aberto</p>
                <p class="text-xs text-zinc-500 mt-1">Todas as ordens de serviço foram finalizadas.</p>
            </div>
        `;
        if (mobileContainer) mobileContainer.innerHTML = emptyHtml;
        if (desktopContainer) desktopContainer.innerHTML = emptyHtml;
        return;
    }

    const curUser = getCurrentUser();
    const isAdmin = isCurrentUserAdmin(curUser);

    openOrders.forEach(order => {
        const parts = (order.assetInfo || '').split('—').map(s => s.trim());
        const equip = order.equipamentoNome || parts[0] || '---';
        const emp = order.empresa || parts[1] || '---';
        const assignedTech = order.assignedTo || order.assigned_to || order.tecnico || order.tecnico1 || order.createdBy || 'NÃO ATRIBUÍDO';
        const canManage = canManageOpenOrder(order, curUser);

        const techOptions = (usersList || []).map(u => {
            const isSel = (u.name || '').trim().toUpperCase() === assignedTech.trim().toUpperCase();
            return `<option value="${u.name}" ${isSel ? 'selected' : ''}>${formatShortName(u.name || '').toUpperCase()}</option>`;
        }).join('');

        const responsibleBlock = isAdmin ? `
            <div class="flex items-center gap-1.5 pt-1 text-[11px] text-zinc-700 font-bold">
                <span>👤 Responsável:</span>
                <select onchange="window.reassignOpenOrder('${order.id}', this.value)" class="bg-zinc-50 border border-zinc-300 rounded-lg px-2 py-1 text-[11px] font-bold text-zinc-900 cursor-pointer focus:ring-1 focus:ring-primary outline-none">
                    ${techOptions}
                </select>
            </div>
        ` : `
            <div class="pt-1 text-[11px] text-zinc-700 font-semibold truncate">
                👤 Responsável: <span class="font-extrabold text-zinc-900 uppercase">${assignedTech}</span>
            </div>
        `;

        // Desktop Table (retrocompatibilidade)
        if (tbody) {
            const tr = document.createElement('tr');
            tr.className = "hover:bg-zinc-50 transition-colors group";
            tr.innerHTML = `
                <td class="p-4 font-bold text-table-data uppercase text-zinc-900">${order.id}</td>
                <td class="p-4 text-table-data uppercase text-zinc-500">${emp}</td>
                <td class="p-4 text-table-data uppercase font-bold text-zinc-900">${equip}</td>
                <td class="p-4"><span class="px-2 py-1 bg-amber-100 text-amber-700 text-[9px] font-black uppercase border border-amber-200">EM ABERTO</span></td>
                <td class="p-4 text-right">
                    <div class="flex items-center justify-end gap-1">
                        <button onclick="window.openChecklistModal('${order.id}')" ${canManage ? '' : 'disabled'} class="text-zinc-400 hover:text-black p-1 transition-colors ${canManage ? '' : 'opacity-40 cursor-not-allowed pointer-events-none'}" title="Editar Ordem">
                            <span class="material-symbols-outlined text-lg">edit_note</span>
                        </button>
                        <button onclick="window.deleteOpenOrder('${order.id}')" ${canManage ? '' : 'disabled'} class="text-zinc-400 hover:text-error p-1 transition-colors ${canManage ? '' : 'opacity-40 cursor-not-allowed pointer-events-none'}" title="Excluir Ordem">
                            <span class="material-symbols-outlined text-lg">delete</span>
                        </button>
                    </div>
                </td>`;
            tbody.appendChild(tr);
        }

        // Mobile Card
        if (mobileContainer) {
            const card = document.createElement('div');
            card.className = "bg-white text-zinc-900 rounded-2xl p-4 shadow-md border border-zinc-200/90 flex flex-col gap-3";
            card.innerHTML = `
                <div class="flex items-center justify-between border-b border-zinc-100 pb-2">
                    <span class="font-mono font-extrabold text-sm text-amber-600">${order.id}</span>
                    <span class="px-2.5 py-0.5 bg-amber-100 text-amber-800 text-[10px] font-black uppercase rounded border border-amber-300">EM ABERTO</span>
                </div>
                <div class="text-[12px] space-y-1 text-zinc-700 font-semibold">
                    <div>🏢 Empresa: <span class="text-zinc-900 font-bold uppercase">${emp}</span></div>
                    <div>⚙️ Equipamento: <span class="text-zinc-900 font-bold uppercase">${equip}</span></div>
                    ${responsibleBlock}
                </div>
                <div class="grid grid-cols-2 gap-2 pt-1 border-t border-zinc-100">
                    <button onclick="window.openChecklistModal('${order.id}')" ${canManage ? '' : 'disabled'} class="bg-primary hover:brightness-105 text-on-primary font-bold py-2.5 px-3 rounded-xl flex items-center justify-center gap-1.5 text-xs shadow-sm transition-all cursor-pointer ${canManage ? '' : 'opacity-40 cursor-not-allowed pointer-events-none'}">
                        <span class="material-symbols-outlined text-[18px]">edit_note</span>
                        Retomar
                    </button>
                    <button onclick="window.deleteOpenOrder('${order.id}')" ${canManage ? '' : 'disabled'} class="bg-red-50 hover:bg-red-100 text-red-600 font-bold py-2.5 px-3 rounded-xl flex items-center justify-center gap-1.5 text-xs border border-red-200 transition-all cursor-pointer ${canManage ? '' : 'opacity-40 cursor-not-allowed pointer-events-none'}">
                        <span class="material-symbols-outlined text-[18px]">delete</span>
                        Excluir
                    </button>
                </div>
            `;
            mobileContainer.appendChild(card);
        }

        // Desktop Card
        if (desktopContainer) {
            const card = document.createElement('div');
            card.className = "bg-white text-zinc-900 rounded-2xl p-4 shadow-sm border border-zinc-200/90 flex flex-col justify-between gap-3 hover:shadow-md transition-shadow";
            card.innerHTML = `
                <div class="flex items-center justify-between border-b border-zinc-100 pb-2">
                    <span class="font-mono font-extrabold text-sm text-amber-600">${order.id}</span>
                    <span class="px-2.5 py-0.5 bg-amber-100 text-amber-800 text-[10px] font-black uppercase rounded border border-amber-300">EM ABERTO</span>
                </div>
                <div class="text-[12px] space-y-1 text-zinc-700 font-semibold">
                    <div>🏢 Empresa: <span class="text-zinc-900 font-bold uppercase">${emp}</span></div>
                    <div>⚙️ Equipamento: <span class="text-zinc-900 font-bold uppercase">${equip}</span></div>
                    ${responsibleBlock}
                </div>
                <div class="grid grid-cols-2 gap-2 pt-2 border-t border-zinc-100">
                    <button onclick="window.openChecklistModal('${order.id}')" ${canManage ? '' : 'disabled'} class="bg-primary hover:brightness-105 text-on-primary font-bold py-2 px-3 rounded-xl flex items-center justify-center gap-1.5 text-xs shadow-sm transition-all cursor-pointer ${canManage ? '' : 'opacity-40 cursor-not-allowed pointer-events-none'}">
                        <span class="material-symbols-outlined text-[18px]">edit_note</span>
                        Retomar
                    </button>
                    <button onclick="window.deleteOpenOrder('${order.id}')" ${canManage ? '' : 'disabled'} class="bg-red-50 hover:bg-red-100 text-red-600 font-bold py-2 px-3 rounded-xl flex items-center justify-center gap-1.5 text-xs border border-red-200 transition-all cursor-pointer ${canManage ? '' : 'opacity-40 cursor-not-allowed pointer-events-none'}">
                        <span class="material-symbols-outlined text-[18px]">delete</span>
                        Excluir
                    </button>
                </div>
            `;
            desktopContainer.appendChild(card);
        }
    });
}
window.renderOpenOrders = renderOpenOrders;

window.reassignOpenOrder = async function(orderId, newTechName) {
    const curUser = getCurrentUser();
    if (!isCurrentUserAdmin(curUser)) {
        window.showAlert('ACESSO RESTRITO: APENAS ADMINISTRADORES PODEM REATRIBUIR ORDENS DE SERVIÇO.', 'warning');
        return;
    }
    const order = openOrders.find(o => String(o.id) === String(orderId));
    if (!order) return;
    const nowIso = new Date().toISOString();
    order.assignedTo = newTechName;
    order.assigned_to = newTechName;
    order.assigned_at = nowIso;
    order.tecnico = newTechName;
    order.responses = order.responses || {};
    order.responses.__meta = {
        ...(order.responses.__meta || {}),
        assignedTo: newTechName,
        assigned_to: newTechName,
        assigned_at: nowIso
    };

    // Gravação atômica imediata no Supabase (garantia de persistência na nuvem em tempo real)
    if (isSupabaseConfigured) {
        try {
            await dbUpsert('open_orders', [{
                id: String(order.id),
                status: order.status || 'EM ABERTO',
                type: order.type || 'PREVENTIVA',
                empresa: order.empresa || '',
                equipamentoId: order.equipamentoId || order.equipamento || '',
                equipamentoNome: order.equipamentoNome || order.equipamento || '',
                assetInfo: order.assetInfo || '',
                date: order.date || '',
                responsaveis: order.responsaveis || [],
                responses: order.responses,
                generalObservation: order.generalObservation || '',
                generalImages: order.generalImages || [],
                customSections: order.customSections || [],
                customItems: order.customItems || [],
                tecnico: newTechName,
                revisions: order.revisions || {}
            }]);
        } catch (err) {
            console.error('SUPABASE: Erro ao reatribuir ordem diretamente:', err);
            window.showAlert('ERRO AO SALVAR REATRIBUIÇÃO NA NUVEM. VERIFIQUE SUA CONEXÃO.', 'warning');
            return;
        }
    }

    await setDBValue('crane_open_orders', openOrders);
    setStoredData('crane_open_orders', openOrders, false);
    renderOpenOrders();
    window.showAlert(`ORDEM ATRIBUÍDA A "${newTechName.toUpperCase()}".`, 'success');
};

window.deleteOpenOrder = async function(orderId) {
    if (!orderId) return;
    const curUser = getCurrentUser();
    const order = openOrders.find(o => String(o.id) === String(orderId));
    if (order && !canManageOpenOrder(order, curUser)) {
        window.showAlert('ACESSO RESTRITO: VOCÊ NÃO PODE EXCLUIR ORDEM DE SERVIÇO DE OUTRO TÉCNICO.', 'warning');
        return;
    }
    await deleteDraftOrder(orderId, openOrders);
    renderOpenOrders();
    window.showAlert('ORDEM DE SERVIÇO EXCLUÍDA.', 'success');
};

let reportsSelectedCompany = selectedCompany;
let reportsSelectedAssetId = null;
window.mobileReportsViewLevel = 'companies';

window.backToReportsCompanies = function() {
    window.mobileReportsViewLevel = 'companies';
    reportsSelectedAssetId = null;
    renderReportsView();
};

window.backToReportsAssets = function() {
    window.mobileReportsViewLevel = 'assets';
    reportsSelectedAssetId = null;
    renderReportsView();
};

function formatTechnicianName(fullName) {
    if (!fullName) return "N/A";
    return formatShortName(fullName);
}

function renderReportsView() {
    const comTbody = document.getElementById('reports-companies-tbody');
    const assTbody = document.getElementById('reports-assets-tbody');
    const repTbody = document.getElementById('reports-tbody');

    const desktopComContainer = document.getElementById('reports-desktop-companies-container');
    const desktopAssContainer = document.getElementById('reports-desktop-assets-container');
    const desktopRepContainer = document.getElementById('reports-desktop-reports-container');

    const mobileContainer = document.getElementById('reports-view-mobile-container');
    const mobileCompaniesHeader = document.getElementById('reports-mobile-companies-header');
    const mobileCompaniesList = document.getElementById('reports-mobile-companies-list');
    const mobileAssetsHeader = document.getElementById('reports-mobile-assets-header');
    const mobileAssetsList = document.getElementById('reports-mobile-assets-list');
    const mobileReportsHeader = document.getElementById('reports-mobile-reports-header');
    const mobileReportsList = document.getElementById('reports-mobile-reports-list');
    const mobileSelectedCompTitle = document.getElementById('reports-mobile-selected-company-title');
    const mobileSelectedAssetTitle = document.getElementById('reports-mobile-selected-asset-title');

    const currentList = companies || [];
    
    // Se não houver empresas cadastradas no sistema
    if (currentList.length === 0) {
        if (comTbody) comTbody.innerHTML = `<tr><td class="p-8 text-center text-on-surface-variant uppercase font-bold text-label-md">NENHUMA EMPRESA CADASTRADA</td></tr>`;
        if (assTbody) assTbody.innerHTML = `<tr><td colspan="3" class="p-8 text-center text-on-surface-variant uppercase font-bold text-label-md">NENHUM ATIVO TÉCNICO ENCONTRADO</td></tr>`;
        if (repTbody) repTbody.innerHTML = `<tr><td colspan="5" class="p-8 text-center text-on-surface-variant uppercase font-bold text-label-md">NENHUM RELATÓRIO ENCONTRADO</td></tr>`;
        if (desktopComContainer) desktopComContainer.innerHTML = `<div class="bg-white rounded-xl p-6 text-center border border-[#e6d5a8] shadow-sm text-zinc-600"><p class="font-bold text-sm text-zinc-900 uppercase">NENHUMA EMPRESA CADASTRADA</p></div>`;
        if (desktopAssContainer) desktopAssContainer.innerHTML = `<div class="bg-white rounded-xl p-6 text-center border border-[#e6d5a8] shadow-sm text-zinc-600"><p class="font-bold text-sm text-zinc-900 uppercase">NENHUM ATIVO TÉCNICO ENCONTRADO</p></div>`;
        if (desktopRepContainer) desktopRepContainer.innerHTML = `<div class="bg-white rounded-xl p-6 text-center border border-[#e6d5a8] shadow-sm text-zinc-600"><p class="font-bold text-sm text-zinc-900 uppercase">NENHUM RELATÓRIO ENCONTRADO</p></div>`;
        if (mobileCompaniesList) {
            mobileCompaniesList.innerHTML = `
                <div class="bg-white rounded-2xl p-6 text-center border border-zinc-200 shadow-md text-zinc-600">
                    <span class="material-symbols-outlined text-4xl text-zinc-400 mb-2">folder_off</span>
                    <p class="font-bold text-sm text-zinc-900 uppercase">Nenhum relatório encontrado</p>
                </div>
            `;
        }
        reportsSelectedCompany = "";
        reportsSelectedAssetId = null;
        return;
    }

    // Se houver empresas, verifica se a empresa atualmente selecionada é válida
    const validCompany = currentList.find(c => {
        const name = typeof c === 'string' ? c : (c?.name || "");
        return normCompReports(name) === normCompReports(reportsSelectedCompany);
    });
    if (!validCompany || !reportsSelectedCompany) {
        const firstComp = currentList[0];
        reportsSelectedCompany = typeof firstComp === 'string' ? firstComp : (firstComp?.name || "");
        reportsSelectedAssetId = null;
    }

    // 1. Render Coluna 1 (Empresas - Desktop Cards)
    if (desktopComContainer) {
        desktopComContainer.innerHTML = '';
        currentList.forEach(company => {
            const compName = typeof company === 'string' ? company : (company.name || '');
            const compCnpj = (typeof company === 'object' && company.cnpj) ? company.cnpj : '';
            const logoUrl = (typeof company === 'object' && company.logo) ? company.logo : getDefaultCompanyLogo();
            const totalCompReports = filterReports(finalizedReports, compName, null, allAssetsList).length;
            const isSelected = normCompReports(compName) === normCompReports(reportsSelectedCompany);

            const card = document.createElement('div');
            card.className = `bg-white text-[#1f1f1f] rounded-2xl p-3 min-h-[82px] border ${isSelected ? 'bg-[#fff8e0] border-[#fa520f] ring-2 ring-[#fa520f]/25 shadow-md' : 'border-[#e6d5a8] hover:bg-[#fffdf6] shadow-sm'} flex items-center justify-between gap-3 cursor-pointer transition-all active:scale-[0.99] select-none`;
            card.onclick = () => {
                reportsSelectedCompany = compName;
                reportsSelectedAssetId = null;
                renderReportsView();
            };

            const leftCol = document.createElement('div');
            leftCol.className = "flex items-center gap-3 min-w-0 flex-1";

            const logoBox = document.createElement('div');
            logoBox.className = "w-12 h-12 rounded-xl bg-white border border-[#e6d5a8] shrink-0 flex items-center justify-center overflow-hidden p-0.5";
            const imgEl = document.createElement('img');
            imgEl.alt = compName;
            imgEl.className = "w-full h-full object-contain";
            imgEl.src = logoUrl;
            imgEl.onerror = function() {
                this.onerror = null;
                this.src = getDefaultCompanyLogo();
            };
            logoBox.appendChild(imgEl);

            const infoBox = document.createElement('div');
            infoBox.className = "flex-1 min-w-0 text-left leading-tight space-y-0.5";
            infoBox.innerHTML = `
                <div class="font-extrabold text-[#1f1f1f] text-xs truncate uppercase">${compName}</div>
                <div class="text-[10px] font-semibold text-[#6a6a6a] truncate">CNPJ: ${compCnpj || '---'}</div>
            `;

            leftCol.appendChild(logoBox);
            leftCol.appendChild(infoBox);

            const countBadge = document.createElement('div');
            countBadge.className = "shrink-0 flex flex-col items-end";
            countBadge.innerHTML = `
                <span class="px-2.5 py-1 rounded-full text-[11px] font-black ${totalCompReports > 0 ? 'bg-[#fa520f] text-white' : 'bg-zinc-100 text-zinc-500'}">${totalCompReports}</span>
                <span class="text-[9px] font-bold uppercase text-[#6a6a6a] mt-0.5">REL.</span>
            `;

            card.appendChild(leftCol);
            card.appendChild(countBadge);
            desktopComContainer.appendChild(card);
        });
    } else if (comTbody) {
        renderCompaniesUI('reports-companies-tbody', companies, reportsSelectedCompany, (company) => {
            reportsSelectedCompany = company;
            reportsSelectedAssetId = null;
            renderReportsView();
        });
    }

    // 2. Render Coluna 2 (Ativos: ID EQUIPAMENTO - Desktop Cards)
    const filteredAssets = allAssetsList
        .filter(a => a.empresa && reportsSelectedCompany && normCompReports(a.empresa) === normCompReports(reportsSelectedCompany))
        .sort((a, b) => {
            const numA = parseInt(String(a.id || '').replace(/\D+/g, ''), 10) || 0;
            const numB = parseInt(String(b.id || '').replace(/\D+/g, ''), 10) || 0;
            if (numA !== numB) return numA - numB;
            return String(a.id || '').localeCompare(String(b.id || ''), undefined, { numeric: true });
        });

    if (!reportsSelectedAssetId && filteredAssets.length > 0) {
        reportsSelectedAssetId = filteredAssets[0].id;
    }

    if (desktopAssContainer) {
        desktopAssContainer.innerHTML = '';
        if (filteredAssets.length === 0) {
            desktopAssContainer.innerHTML = `
                <div class="bg-white rounded-xl p-6 text-center border border-[#e6d5a8] shadow-sm text-zinc-600">
                    <span class="material-symbols-outlined text-4xl text-zinc-400 mb-2">precision_manufacturing</span>
                    <p class="font-bold text-sm text-zinc-900 uppercase">Nenhum ativo encontrado</p>
                </div>
            `;
        } else {
            filteredAssets.forEach(a => {
                const displayTipo = a.tipo || a.nome || 'Equipamento';
                const fotoUrl = (typeof a.foto === 'string' && a.foto.trim() !== '' ? a.foto : null) ||
                                (a.custom_fields && typeof a.custom_fields.foto === 'string' && a.custom_fields.foto.trim() !== '' ? a.custom_fields.foto : null) ||
                                (typeof a.photo === 'string' && a.photo.trim() !== '' ? a.photo : null) ||
                                (typeof a.imagemUrl === 'string' && a.imagemUrl.trim() !== '' ? a.imagemUrl : null) ||
                                getDefaultAssetImage(displayTipo);
                const assetReports = filterReports(finalizedReports, reportsSelectedCompany, a.id, allAssetsList);
                const isSelected = reportsSelectedAssetId && (a.id === reportsSelectedAssetId || normAssetReports(a.id) === normAssetReports(reportsSelectedAssetId));

                const card = document.createElement('div');
                card.className = `bg-white text-[#1f1f1f] rounded-2xl p-3 min-h-[82px] border ${isSelected ? 'bg-[#fff8e0] border-[#fa520f] ring-2 ring-[#fa520f]/25 shadow-md' : 'border-[#e6d5a8] hover:border-[#fa520f] shadow-sm'} flex gap-3 items-center justify-between cursor-pointer transition-all active:scale-[0.99] select-none`;
                card.onclick = () => {
                    reportsSelectedAssetId = a.id;
                    renderReportsView();
                };

                const leftCol = document.createElement('div');
                leftCol.className = "flex items-center gap-3 min-w-0 flex-1";

                const imgBox = document.createElement('div');
                imgBox.className = "w-12 h-12 rounded-xl bg-[#fff8e0] flex-shrink-0 overflow-hidden flex items-center justify-center border border-[#e6d5a8]";
                const imgEl = document.createElement('img');
                imgEl.alt = displayTipo;
                imgEl.className = "w-full h-full object-cover";
                imgEl.src = fotoUrl;
                imgEl.onerror = function() {
                    this.onerror = null;
                    this.src = getDefaultAssetImage(displayTipo);
                };
                imgBox.appendChild(imgEl);

                const infoBox = document.createElement('div');
                infoBox.className = "flex-1 min-w-0 text-left text-[11px] leading-tight space-y-1 text-[#4a4a4a]";
                infoBox.innerHTML = `
                    <div class="font-bold text-[#1f1f1f] text-xs truncate leading-tight">${(a.nome || a.tipo || 'EQUIPAMENTO').toUpperCase()}</div>
                    <div class="text-[#1f1f1f] font-semibold flex items-center gap-1.5">ID: <span class="font-mono font-bold text-[#fa520f] bg-[#fff0c2] px-1.5 py-0.5 rounded border border-[#e6d5a8] text-[10px] leading-none">${a.id}</span></div>
                    <div class="text-[#4a4a4a] truncate font-medium">Local: <span class="text-[#1f1f1f] font-semibold">${(a.local || 'N/A').toUpperCase()}</span></div>
                `;

                leftCol.appendChild(imgBox);
                leftCol.appendChild(infoBox);

                const countBadge = document.createElement('div');
                countBadge.className = "shrink-0 flex flex-col items-end";
                countBadge.innerHTML = `
                    <span class="px-2.5 py-1 rounded-full text-[11px] font-black ${assetReports.length > 0 ? 'bg-[#fa520f] text-white' : 'bg-zinc-100 text-zinc-500'}">${assetReports.length}</span>
                    <span class="text-[9px] font-bold uppercase text-[#6a6a6a] mt-0.5">REL.</span>
                `;

                card.appendChild(leftCol);
                card.appendChild(countBadge);
                desktopAssContainer.appendChild(card);
            });
        }
    } else if (assTbody) {
        assTbody.innerHTML = filteredAssets.map(a => {
            const isSelected = reportsSelectedAssetId && (a.id === reportsSelectedAssetId || normAssetReports(a.id) === normAssetReports(reportsSelectedAssetId));
            const bgClass = isSelected ? "bg-primary-container border-l-4 border-primary font-bold" : "hover:bg-surface-container cursor-pointer border-l-4 border-transparent";
            return `
                <tr class="${bgClass} transition-colors duration-200" onclick="window.selectReportsAsset('${a.id}')">
                    <td class="px-card_padding py-3 text-label-md font-bold uppercase text-on-surface">${a.id}</td>
                    <td class="px-card_padding py-3 text-label-md uppercase text-on-surface-variant">${(a.local || 'N/A').toUpperCase()}</td>
                    <td class="px-card_padding py-3 text-label-md uppercase text-on-surface-variant">${(a.tipo || a.nome || 'N/A').toUpperCase()}</td>
                </tr>
            `;
        }).join('') || `<tr><td colspan="3" class="p-8 text-center text-on-surface-variant uppercase font-bold text-label-md">NENHUM ATIVO TÉCNICO ENCONTRADO PARA ESTA EMPRESA</td></tr>`;
    }

    // 3. Render Coluna 3 (Relatórios - Desktop Cards com Menu de 3 Pontinhos)
    const filteredReports = filterReports(finalizedReports, reportsSelectedCompany, reportsSelectedAssetId, allAssetsList);

    if (desktopRepContainer) {
        desktopRepContainer.innerHTML = '';
        if (filteredReports.length === 0) {
            desktopRepContainer.innerHTML = `
                <div class="bg-white rounded-xl p-6 text-center border border-[#e6d5a8] shadow-sm text-zinc-600">
                    <span class="material-symbols-outlined text-4xl text-zinc-400 mb-2">description</span>
                    <p class="font-bold text-sm text-zinc-900 uppercase">Nenhum relatório finalizado</p>
                    <p class="text-xs text-zinc-500 mt-1">Este equipamento ainda não possui relatórios finalizados.</p>
                </div>
            `;
        } else {
            filteredReports.forEach((report, index) => {
                const repNumber = formatReportNumber(report, index);
                const isCorretiva = (report.type || '').toUpperCase() === 'CORRETIVA';
                const typeLabel = isCorretiva ? 'CORRETIVA' : 'PREVENTIVA';
                const typeBadgeClass = isCorretiva ? 'bg-purple-100 text-purple-800 border-purple-300' : 'bg-green-100 text-green-800 border-green-300';
                const techName = getReportTechniciansDisplay(report, usersList);

                const matchingAsset = (allAssetsList || []).find(a => a && (String(a.id) === String(report.equipamentoId) || String(a.id) === String(report.equipamento)));
                const displayTipo = matchingAsset?.tipo || matchingAsset?.nome || report.equipamentoNome || 'EQUIPAMENTO';
                const fotoUrl = (matchingAsset && typeof matchingAsset.foto === 'string' && matchingAsset.foto.trim() !== '' ? matchingAsset.foto : null) ||
                                (matchingAsset && typeof matchingAsset.photo === 'string' && matchingAsset.photo.trim() !== '' ? matchingAsset.photo : null) ||
                                (matchingAsset && typeof matchingAsset.imagemUrl === 'string' && matchingAsset.imagemUrl.trim() !== '' ? matchingAsset.imagemUrl : null) ||
                                getDefaultAssetImage(displayTipo);

                const card = document.createElement('div');
                card.className = "bg-white text-[#1f1f1f] rounded-2xl p-3 min-h-[82px] shadow-sm border border-[#e6d5a8] hover:border-[#fa520f] flex gap-3 items-center hover:shadow-md transition-all select-none";

                const imgBox = document.createElement('div');
                imgBox.className = "w-12 h-12 rounded-xl bg-[#fff8e0] flex-shrink-0 overflow-hidden flex items-center justify-center border border-[#e6d5a8]";
                const imgEl = document.createElement('img');
                imgEl.alt = displayTipo;
                imgEl.className = "w-full h-full object-cover";
                imgEl.src = fotoUrl;
                imgEl.onerror = function() {
                    this.onerror = null;
                    this.src = getDefaultAssetImage(displayTipo);
                };
                imgBox.appendChild(imgEl);

                const infoBox = document.createElement('div');
                infoBox.className = "flex-1 min-w-0 text-left text-[11px] leading-tight space-y-1 text-[#4a4a4a]";
                infoBox.innerHTML = `
                    <div class="flex items-center justify-between gap-2">
                        <div class="text-[#4a4a4a] truncate font-medium flex items-center gap-1.5">
                            Rel: <span class="font-mono font-bold text-[#fa520f] bg-[#fff0c2] px-1.5 py-0.5 rounded border border-[#e6d5a8] text-[10px] leading-none">${repNumber}</span>
                        </div>
                        <div class="flex items-center gap-1.5 shrink-0">
                            <span class="px-2 py-0.5 rounded text-[9px] font-black uppercase border leading-none ${typeBadgeClass}">${typeLabel}</span>
                            <button onclick="window.toggleActionMenu(event, '${report.id}')" class="text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 p-0.5 rounded-lg transition-colors cursor-pointer flex items-center justify-center border border-zinc-200" title="Ações">
                                <span class="material-symbols-outlined text-[16px] pointer-events-none">more_vert</span>
                            </button>
                        </div>
                    </div>
                    <div class="text-[#4a4a4a] truncate font-medium">Data: <span class="text-[#1f1f1f] font-semibold">${report.date || '---'}</span></div>
                    <div class="text-[#4a4a4a] truncate font-medium">Técnico: <span class="text-[#1f1f1f] font-semibold uppercase">${techName}</span></div>
                `;

                card.appendChild(imgBox);
                card.appendChild(infoBox);
                desktopRepContainer.appendChild(card);
            });
        }
    } else if (repTbody) {
        repTbody.innerHTML = '';
        filteredReports.forEach((report, index) => {
            const tr = document.createElement('tr');
            tr.className = "hover:bg-zinc-50 transition-colors group border-b border-outline-variant";
            
            const repNumber = formatReportNumber(report, index);
            const isCorretiva = (report.type || '').toUpperCase() === 'CORRETIVA';
            const typeLabel = isCorretiva ? 'CORRETIVA' : 'PREVENTIVA';
            const techName = getReportTechniciansDisplay(report, usersList);

            tr.innerHTML = `
                <td class="px-card_padding py-3 text-label-md font-bold text-zinc-900">${repNumber}</td>
                <td class="px-card_padding py-3 text-label-md uppercase text-zinc-600">${typeLabel}</td>
                <td class="px-card_padding py-3 text-label-md uppercase text-zinc-500">${report.date || ''}</td>
                <td class="px-card_padding py-3 text-label-md uppercase text-zinc-700">${techName}</td>
                <td class="px-card_padding py-3 text-right">
                    <button onclick="window.toggleActionMenu(event, '${report.id}')" class="text-zinc-400 hover:text-black p-1">
                        <span class="material-symbols-outlined text-lg pointer-events-none">more_vert</span>
                    </button>
                </td>
            `;
            repTbody.appendChild(tr);
        });

        if (filteredReports.length === 0) {
            repTbody.innerHTML = `<tr><td colspan="5" class="p-8 text-center text-on-surface-variant uppercase font-bold text-label-md">NENHUM RELATÓRIO ENCONTRADO</td></tr>`;
        }
    }

    // 4. Mobile Render (3 Níveis em Cards Brancos)
    if (mobileContainer && mobileCompaniesList && mobileAssetsList && mobileReportsList) {
        if (window.mobileReportsViewLevel === 'reports' && reportsSelectedAssetId) {
            // Nível 3: Relatórios do Ativo Selecionado
            if (mobileCompaniesHeader) mobileCompaniesHeader.classList.add('hidden');
            mobileCompaniesList.classList.add('hidden');
            mobileCompaniesList.classList.remove('flex');
            if (mobileAssetsHeader) {
                mobileAssetsHeader.classList.add('hidden');
                mobileAssetsHeader.classList.remove('flex');
            }
            mobileAssetsList.classList.add('hidden');
            mobileAssetsList.classList.remove('flex');
            if (mobileReportsHeader) {
                mobileReportsHeader.classList.remove('hidden');
                mobileReportsHeader.classList.add('flex');
            }
            mobileReportsList.classList.remove('hidden');
            mobileReportsList.classList.add('flex');

            const matchingAsset = allAssetsList.find(a => a.id === reportsSelectedAssetId);
            if (mobileSelectedAssetTitle) {
                mobileSelectedAssetTitle.innerText = `${reportsSelectedAssetId} - ${(matchingAsset?.nome || matchingAsset?.tipo || '').toUpperCase()}`;
            }

            mobileReportsList.innerHTML = '';
            if (filteredReports.length === 0) {
                mobileReportsList.innerHTML = `
                    <div class="bg-white rounded-2xl p-6 text-center border border-zinc-200 shadow-md text-zinc-600">
                        <span class="material-symbols-outlined text-4xl text-zinc-400 mb-2">description</span>
                        <p class="font-bold text-sm text-zinc-900 uppercase">Nenhum relatório finalizado</p>
                        <p class="text-xs text-zinc-500 mt-1">Este equipamento ainda não possui relatórios finalizados.</p>
                    </div>
                `;
            } else {
                filteredReports.forEach((report, index) => {
                    const repNumber = formatReportNumber(report, index);
                    const isCorretiva = (report.type || '').toUpperCase() === 'CORRETIVA';
                    const typeLabel = isCorretiva ? 'CORRETIVA' : 'PREVENTIVA';
                    const typeBadgeClass = isCorretiva ? 'bg-purple-100 text-purple-800 border-purple-300' : 'bg-green-100 text-green-800 border-green-300';
                    const techName = getReportTechniciansDisplay(report, usersList);

                    const curUser = getCurrentUser();
                    const isAdmin = isCurrentUserAdmin(curUser);
                    const canEdit = canEditReport(report, curUser);
                    const canDel = canDeleteReport(curUser);

                    const card = document.createElement('div');
                    card.className = "bg-white text-zinc-900 rounded-2xl p-4 shadow-md border border-zinc-200/90 flex flex-col gap-3";
                    card.innerHTML = `
                        <div class="flex items-center justify-between border-b border-zinc-100 pb-2">
                            <span class="text-zinc-600 font-semibold text-xs">Rel: <span class="font-mono font-black text-sm text-zinc-950">${repNumber}</span></span>
                            <div class="flex items-center gap-1.5">
                                <span class="px-2.5 py-0.5 rounded-md text-[10px] font-black uppercase border ${typeBadgeClass}">${typeLabel}</span>
                                ${isAdmin ? `
                                    <button onclick="event.stopPropagation(); window.openAssignReportModal('${report.id}')" class="w-6 h-6 rounded-md bg-zinc-100 hover:bg-[#fff0c2] text-zinc-700 hover:text-[#fa520f] border border-zinc-200 flex items-center justify-center transition-colors cursor-pointer" title="Atribuir Técnico para Edição">
                                        <span class="material-symbols-outlined text-[16px]">add</span>
                                    </button>
                                ` : ''}
                            </div>
                        </div>
                        <div class="text-[12px] space-y-1 text-zinc-700 font-semibold">
                            <div>📅 Data: <span class="text-zinc-900 font-bold">${report.date || '---'}</span></div>
                            <div>👷 Técnico: <span class="text-zinc-900 font-bold uppercase">${techName}</span></div>
                        </div>
                        <div class="grid grid-cols-3 gap-2 pt-1 border-t border-zinc-100">
                            <button onclick="window.handleEditReport('${report.id}')" ${canEdit ? '' : 'disabled'} class="bg-zinc-100 hover:bg-zinc-200 text-zinc-800 font-bold py-2 px-2 rounded-xl flex items-center justify-center gap-1 text-xs border border-zinc-200 transition-all cursor-pointer ${canEdit ? '' : 'opacity-40 cursor-not-allowed pointer-events-none'}">
                                <span class="material-symbols-outlined text-[16px]">edit</span>
                                Editar
                            </button>
                            <button onclick="window.handleDownloadReportPDF('${report.id}')" class="bg-primary hover:brightness-105 text-on-primary font-black py-2 px-2 rounded-xl flex items-center justify-center gap-1 text-xs shadow-sm transition-all cursor-pointer">
                                <span class="material-symbols-outlined text-[16px]">picture_as_pdf</span>
                                PDF
                            </button>
                            <button onclick="window.handleDeleteReport('${report.id}')" ${canDel ? '' : 'disabled'} class="bg-red-50 hover:bg-red-100 text-red-600 font-bold py-2 px-2 rounded-xl flex items-center justify-center gap-1 text-xs border border-red-200 transition-all cursor-pointer ${canDel ? '' : 'opacity-40 cursor-not-allowed pointer-events-none'}">
                                <span class="material-symbols-outlined text-[16px]">delete</span>
                                Excluir
                            </button>
                        </div>
                    `;
                    mobileReportsList.appendChild(card);
                });
            }
        } else if (window.mobileReportsViewLevel === 'assets' && reportsSelectedCompany) {
            // Nível 2: Ativos da Empresa
            if (mobileCompaniesHeader) mobileCompaniesHeader.classList.add('hidden');
            mobileCompaniesList.classList.add('hidden');
            mobileCompaniesList.classList.remove('flex');
            if (mobileAssetsHeader) {
                mobileAssetsHeader.classList.remove('hidden');
                mobileAssetsHeader.classList.add('flex');
            }
            mobileAssetsList.classList.remove('hidden');
            mobileAssetsList.classList.add('flex');
            if (mobileReportsHeader) {
                mobileReportsHeader.classList.add('hidden');
                mobileReportsHeader.classList.remove('flex');
            }
            mobileReportsList.classList.add('hidden');
            mobileReportsList.classList.remove('flex');

            if (mobileSelectedCompTitle) {
                mobileSelectedCompTitle.innerText = reportsSelectedCompany.toUpperCase();
            }

            mobileAssetsList.innerHTML = '';
            if (filteredAssets.length === 0) {
                mobileAssetsList.innerHTML = `
                    <div class="bg-white rounded-2xl p-6 text-center border border-zinc-200 shadow-md text-zinc-600">
                        <span class="material-symbols-outlined text-4xl text-zinc-400 mb-2">precision_manufacturing</span>
                        <p class="font-bold text-sm text-zinc-900 uppercase">Nenhum ativo encontrado</p>
                    </div>
                `;
            } else {
                filteredAssets.forEach(a => {
                    const displayTipo = a.tipo || a.nome || 'Equipamento';
                    const fotoUrl = (typeof a.foto === 'string' && a.foto.trim() !== '' ? a.foto : null) ||
                                    (a.custom_fields && typeof a.custom_fields.foto === 'string' && a.custom_fields.foto.trim() !== '' ? a.custom_fields.foto : null) ||
                                    (typeof a.photo === 'string' && a.photo.trim() !== '' ? a.photo : null) ||
                                    (typeof a.imagemUrl === 'string' && a.imagemUrl.trim() !== '' ? a.imagemUrl : null) ||
                                    getDefaultAssetImage(displayTipo);
                    const assetReports = filterReports(finalizedReports, reportsSelectedCompany, a.id, allAssetsList);

                    const card = document.createElement('div');
                    card.className = "bg-white text-zinc-900 rounded-2xl p-3.5 shadow-md border border-zinc-200/90 flex gap-3.5 items-center cursor-pointer hover:shadow-lg transition-all active:scale-[0.99]";
                    card.onclick = () => {
                        reportsSelectedAssetId = a.id;
                        window.mobileReportsViewLevel = 'reports';
                        renderReportsView();
                    };

                    const imgBox = document.createElement('div');
                    imgBox.className = "w-20 h-20 rounded-xl bg-zinc-100 flex-shrink-0 overflow-hidden flex items-center justify-center border border-zinc-200";
                    const imgEl = document.createElement('img');
                    imgEl.alt = displayTipo;
                    imgEl.className = "w-full h-full object-cover";
                    imgEl.src = fotoUrl;
                    imgEl.onerror = function() {
                        this.onerror = null;
                        this.src = getDefaultAssetImage(displayTipo);
                    };
                    imgBox.appendChild(imgEl);

                    const infoBox = document.createElement('div');
                    infoBox.className = "flex-1 min-w-0 text-left text-[12px] leading-tight space-y-0.5 text-zinc-800";
                    infoBox.innerHTML = `
                        <div class="font-extrabold text-zinc-950 text-sm truncate leading-snug">${(a.nome || a.tipo || 'EQUIPAMENTO').toUpperCase()}</div>
                        <div class="text-zinc-900 font-bold">ID: <span class="font-mono font-extrabold text-orange-600">${a.id}</span></div>
                        <div class="text-zinc-700 truncate font-semibold">Local: <span class="text-zinc-900 font-bold">${(a.local || 'N/A').toUpperCase()}</span></div>
                        <div class="pt-1">
                            <span class="inline-flex items-center gap-1 px-2.5 py-0.5 bg-orange-50 text-orange-800 border border-orange-200 rounded-md text-[11px] font-bold">
                                <span class="material-symbols-outlined text-[14px] text-orange-600">description</span>
                                ${assetReports.length} ${assetReports.length === 1 ? 'RELATÓRIO' : 'RELATÓRIOS'}
                            </span>
                        </div>
                    `;

                    card.appendChild(imgBox);
                    card.appendChild(infoBox);
                    mobileAssetsList.appendChild(card);
                });
            }
        } else {
            // Nível 1: Empresas
            if (mobileCompaniesHeader) mobileCompaniesHeader.classList.remove('hidden');
            mobileCompaniesList.classList.remove('hidden');
            mobileCompaniesList.classList.add('flex');
            if (mobileAssetsHeader) {
                mobileAssetsHeader.classList.add('hidden');
                mobileAssetsHeader.classList.remove('flex');
            }
            mobileAssetsList.classList.add('hidden');
            mobileAssetsList.classList.remove('flex');
            if (mobileReportsHeader) {
                mobileReportsHeader.classList.add('hidden');
                mobileReportsHeader.classList.remove('flex');
            }
            mobileReportsList.classList.add('hidden');
            mobileReportsList.classList.remove('flex');

            mobileCompaniesList.innerHTML = '';
            if (currentList.length === 0) {
                mobileCompaniesList.innerHTML = `
                    <div class="py-12 text-center text-zinc-500 font-bold text-sm uppercase tracking-wider">
                        NENHUMA EMPRESA CADASTRADA
                    </div>
                `;
            } else {
                currentList.forEach(company => {
                const compName = typeof company === 'string' ? company : (company.name || '');
                const logoUrl = (typeof company === 'object' && company.logo) ? company.logo : getDefaultCompanyLogo();
                const totalCompReports = filterReports(finalizedReports, compName, null, allAssetsList).length;

                const card = document.createElement('div');
                card.className = "bg-white text-zinc-900 rounded-2xl p-4 shadow-md border border-zinc-200/90 flex items-center justify-between gap-3.5 cursor-pointer hover:shadow-lg transition-all active:scale-[0.99]";
                card.onclick = () => {
                    reportsSelectedCompany = compName;
                    reportsSelectedAssetId = null;
                    window.mobileReportsViewLevel = 'assets';
                    renderReportsView();
                };

                const leftCol = document.createElement('div');
                leftCol.className = "flex items-center gap-3.5 min-w-0";

                const logoBox = document.createElement('div');
                logoBox.className = "w-14 h-14 rounded-xl bg-white border border-zinc-300 shadow-sm flex-shrink-0 flex items-center justify-center overflow-hidden p-1";
                const imgEl = document.createElement('img');
                imgEl.alt = compName;
                imgEl.className = "w-full h-full object-contain";
                imgEl.src = logoUrl;
                imgEl.onerror = function() {
                    this.onerror = null;
                    this.src = getDefaultCompanyLogo();
                };
                logoBox.appendChild(imgEl);

                const infoBox = document.createElement('div');
                infoBox.className = "min-w-0";
                infoBox.innerHTML = `
                    <div class="font-extrabold text-zinc-950 text-sm uppercase leading-tight truncate">${compName}</div>
                    <div class="mt-1">
                        <span class="inline-flex items-center gap-1 px-2.5 py-0.5 bg-orange-50 text-orange-800 border border-orange-200 rounded-md text-[11px] font-bold">
                            <span class="material-symbols-outlined text-[14px] text-orange-600">folder</span>
                            ${totalCompReports} ${totalCompReports === 1 ? 'RELATÓRIO' : 'RELATÓRIOS'}
                        </span>
                    </div>
                `;

                leftCol.appendChild(logoBox);
                leftCol.appendChild(infoBox);

                const rightCol = document.createElement('div');
                rightCol.className = "text-zinc-400";
                rightCol.innerHTML = `<span class="material-symbols-outlined text-[24px]">chevron_right</span>`;

                card.appendChild(leftCol);
                card.appendChild(rightCol);
                mobileCompaniesList.appendChild(card);
            });
        }
    }
}
}
window.renderReportsView = renderReportsView;

window.handleEditReport = async function(id) {
    await editReport(id);
};

window.handleDownloadReportPDF = async function(id) {
    await window.printReportPDF(id);
};

window.handleDeleteReport = function(id) {
    const curUser = getCurrentUser();
    if (!canDeleteReport(curUser)) {
        window.showAlert('ACESSO RESTRITO: APENAS ADMINISTRADORES PODEM EXCLUIR RELATÓRIOS.', 'warning');
        return;
    }
    window.reportIdParaExcluir = id;
    const modal = document.getElementById('modal-confirm-exclusao');
    if (modal) modal.classList.remove('hidden');
};

window.extendReportTenDays = async function(reportId) {
    const curUser = getCurrentUser();
    if (!canExtendReportEditPeriod(curUser)) {
        window.showAlert('ACESSO RESTRITO: APENAS ADMINISTRADORES PODEM PRORROGAR O PRAZO DE EDIÇÃO.', 'warning');
        return;
    }
    const report = (finalizedReports || []).find(r => String(r.id) === String(reportId));
    if (!report) {
        window.showAlert('RELATÓRIO NÃO ENCONTRADO.', 'error');
        return;
    }
    const currentExtra = Number(report.extended_days || report.extendedDays || 0);
    const newExtra = currentExtra + 10;
    report.extended_days = newExtra;
    report.extendedDays = newExtra;

    await setDBValue('crane_reports', finalizedReports);
    await syncKeyToSupabase('crane_reports', finalizedReports);

    renderReportsView();
    window.showAlert('PRAZO DE EDIÇÃO ESTENDIDO EM +10 DIAS COM SUCESSO!', 'success');
};

window.selectReportsAsset = function(assetId) {
    if (reportsSelectedAssetId === assetId) {
        reportsSelectedAssetId = null;
    } else {
        reportsSelectedAssetId = assetId;
    }
    renderReportsView();
};

window.toggleActionMenu = function(event, id) {
    if (event) event.stopPropagation();
    const menu = document.getElementById('global-action-menu');
    if (!menu) return;
    if ((menu.style.display === 'block' || !menu.classList.contains('hidden')) && menu.getAttribute('data-current-id') == id) {
        menu.style.display = 'none';
        menu.classList.add('hidden');
        return;
    }
    menu.setAttribute('data-current-id', id);

    const curUser = getCurrentUser();
    const report = (finalizedReports || []).find(r => String(r.id) === String(id));
    const editBtn = document.getElementById('menu-action-edit-btn');
    const extendBtn = document.getElementById('menu-action-extend-btn');
    const assignBtn = document.getElementById('menu-action-assign-btn');
    const deleteBtn = document.getElementById('menu-action-delete-btn');

    if (editBtn) {
        const canEdit = canEditReport(report, curUser);
        if (canEdit) {
            editBtn.classList.remove('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
            editBtn.removeAttribute('disabled');
        } else {
            editBtn.classList.add('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
            editBtn.setAttribute('disabled', 'true');
        }
    }

    if (deleteBtn) {
        const canDel = canDeleteReport(curUser);
        if (canDel) {
            deleteBtn.classList.remove('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
            deleteBtn.removeAttribute('disabled');
        } else {
            deleteBtn.classList.add('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
            deleteBtn.setAttribute('disabled', 'true');
        }
    }

    if (extendBtn) {
        const canExt = canExtendReportEditPeriod(curUser);
        if (canExt) {
            extendBtn.classList.remove('opacity-40', 'cursor-not-allowed', 'pointer-events-none', 'hidden');
            extendBtn.removeAttribute('disabled');
        } else {
            extendBtn.classList.add('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
            extendBtn.setAttribute('disabled', 'true');
        }
    }

    if (assignBtn) {
        const canAssign = canAssignReport(curUser);
        if (canAssign) {
            assignBtn.classList.remove('opacity-40', 'cursor-not-allowed', 'pointer-events-none', 'hidden');
            assignBtn.removeAttribute('disabled');
        } else {
            assignBtn.classList.add('opacity-40', 'cursor-not-allowed', 'pointer-events-none', 'hidden');
            assignBtn.setAttribute('disabled', 'true');
        }
    }

    let left = event.clientX - 150;
    let top = event.clientY + 10;
    if (top + 200 > window.innerHeight) top = window.innerHeight - 210;
    if (left < 10) left = 10;
    menu.style.top = top + 'px';
    menu.style.left = left + 'px';
    menu.style.display = 'block';
    menu.classList.remove('hidden');
    const closeMenu = (e) => {
        if (!menu.contains(e.target)) {
            menu.style.display = 'none';
            menu.classList.add('hidden');
            document.removeEventListener('mousedown', closeMenu);
        }
    };
    setTimeout(() => document.addEventListener('mousedown', closeMenu), 50);
};

window.execMenuAction = async function(action) {
    const menu = document.getElementById('global-action-menu');
    const id = menu ? menu.getAttribute('data-current-id') : null;
    if (menu) {
        menu.style.display = 'none';
        menu.classList.add('hidden');
    }
    if (action === 'edit') await editReport(id);
    if (action === 'pdf') {
        await window.printReportPDF(id);
    }
    if (action === 'extend') {
        await window.extendReportTenDays(id);
    }
    if (action === 'assign') {
        window.openAssignReportModal(id);
    }
    if (action === 'delete') {
        window.handleDeleteReport(id);
    }
};

window.currentAssigningReportId = null;

window.openAssignReportModal = function(reportId) {
    const curUser = getCurrentUser();
    if (!canAssignReport(curUser)) {
        window.showAlert('ACESSO RESTRITO: APENAS ADMINISTRADORES PODEM ATRIBUIR RELATÓRIOS.', 'warning');
        return;
    }
    const report = (finalizedReports || []).find(r => String(r.id) === String(reportId));
    if (!report) return;

    window.currentAssigningReportId = report.id;

    const repNumEl = document.getElementById('assign-modal-rep-num');
    const empEl = document.getElementById('assign-modal-empresa');
    const equipEl = document.getElementById('assign-modal-equip');
    const selectEl = document.getElementById('assign-modal-tech-select');

    if (repNumEl) repNumEl.innerText = report.numero || report.id;
    if (empEl) empEl.innerText = (report.empresa || '---').toUpperCase();
    const matchingAsset = (allAssetsList || []).find(a => a && (String(a.id) === String(report.equipamentoId) || String(a.id) === String(report.equipamento)));
    const equipName = matchingAsset?.tipo || matchingAsset?.nome || report.equipamentoNome || report.equipamento || '---';
    if (equipEl) equipEl.innerText = equipName.toUpperCase();

    if (selectEl) {
        const currentAssigned = (report.assignedTo || report.assigned_to || '').trim().toUpperCase();
        const techs = (usersList || []).filter(u => {
            const p = (u.permission || u.role || u.cargo || '').trim().toUpperCase();
            return p === 'TECNICO' || p === 'TÉCNICO';
        });
        const candidates = techs.length > 0 ? techs : (usersList || []);
        selectEl.innerHTML = candidates.map(u => {
            const uName = u.name || '';
            const isSel = uName.trim().toUpperCase() === currentAssigned;
            return `<option value="${uName}" ${isSel ? 'selected' : ''}>${uName.toUpperCase()}</option>`;
        }).join('');
    }

    const modal = document.getElementById('modal-assign-report');
    if (modal) modal.classList.remove('hidden');
};

window.closeAssignReportModal = function() {
    window.currentAssigningReportId = null;
    const modal = document.getElementById('modal-assign-report');
    if (modal) modal.classList.add('hidden');
};

window.confirmAssignReport = async function() {
    const curUser = getCurrentUser();
    if (!canAssignReport(curUser)) {
        window.showAlert('ACESSO RESTRITO: APENAS ADMINISTRADORES PODEM ATRIBUIR RELATÓRIOS.', 'warning');
        return;
    }
    const reportId = window.currentAssigningReportId;
    if (!reportId) return;

    const report = (finalizedReports || []).find(r => String(r.id) === String(reportId));
    if (!report) return;

    const selectEl = document.getElementById('assign-modal-tech-select');
    const selectedTech = selectEl ? selectEl.value : '';
    if (!selectedTech) {
        window.showAlert('SELECIONE UM TÉCNICO.', 'warning');
        return;
    }

    // Atribuição de permissão de acesso nos bastidores
    // IMPORTANTE: NÃO altera os técnicos executores originais nem as assinaturas!
    report.assignedTo = selectedTech;
    report.assigned_to = selectedTech;
    report.assigned_at = new Date().toISOString();

    await setDBValue('crane_reports', finalizedReports);
    await syncKeyToSupabase('crane_reports', finalizedReports);

    window.closeAssignReportModal();
    renderReportsView();
    window.showAlert(`PERMISSÃO DE EDIÇÃO ATRIBUÍDA PARA "${selectedTech.toUpperCase()}" COM SUCESSO!`, 'success');
};

window.printReportPDF = async function(reportId) {
    return await printReportPDF(reportId, { finalizedReports, companies, allAssetsList, usersList });
};

window.toggleDashboardActionMenu = function(event) {
    if (event) event.stopPropagation();
    const menu = document.getElementById('dashboard-action-menu');
    if (!menu) return;
    if (menu.style.display === 'block' || !menu.classList.contains('hidden')) {
        menu.style.display = 'none';
        menu.classList.add('hidden');
        return;
    }
    const btn = (event && event.currentTarget) || document.getElementById('dashboard-action-menu-btn');
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    let left = rect.right - 192; // 192px = w-48 (alinhado à direita do botão)
    let top = rect.bottom + 8;
    if (left < 10) left = 10;
    menu.style.top = top + 'px';
    menu.style.left = left + 'px';
    menu.style.display = 'block';
    menu.classList.remove('hidden');

    const closeMenu = (e) => {
        if (!menu.contains(e.target) && !btn.contains(e.target)) {
            menu.style.display = 'none';
            menu.classList.add('hidden');
            document.removeEventListener('mousedown', closeMenu);
        }
    };
    setTimeout(() => document.addEventListener('mousedown', closeMenu), 50);
};

window.execDashboardMenuAction = function(action) {
    const menu = document.getElementById('dashboard-action-menu');
    if (menu) {
        menu.style.display = 'none';
        menu.classList.add('hidden');
    }
    if (action === 'programacao') {
        window.openProgModal();
    } else if (action === 'exportar') {
        window.exportOperationalDashboardData();
    }
};

window.toggleAssetActionMenu = function(event, id) {
    if (event) event.stopPropagation();
    const menu = document.getElementById('asset-action-menu');
    if (!menu) return;
    
    menu.setAttribute('data-current-id', id);
    let left = event.clientX - 150;
    let top = event.clientY + 10;
    
    if (top + 150 > window.innerHeight) top = window.innerHeight - 160;
    if (left < 10) left = 10;
    
    menu.style.top = top + 'px';
    menu.style.left = left + 'px';
    menu.style.display = 'block';
    menu.classList.remove('hidden');

    const closeMenu = (e) => {
        if (!menu.contains(e.target)) {
            menu.style.display = 'none';
            menu.classList.add('hidden');
            document.removeEventListener('mousedown', closeMenu);
        }
    };
    setTimeout(() => document.addEventListener('mousedown', closeMenu), 50);
};

window.execAssetAction = function(action) {
    const menu = document.getElementById('asset-action-menu');
    const id = menu ? menu.getAttribute('data-current-id') : null;
    if (menu) {
        menu.style.display = 'none';
        menu.classList.add('hidden');
    }
    
    if (action === 'edit-schedule') {
        window.openEditModal(id);
    } else if (action === 'edit-asset') {
        const asset = (allAssetsList || []).find(a => a && (String(a.id) === String(id) || String(a.id).toUpperCase() === String(id).toUpperCase()));
        if (asset && typeof window.openEditAssetModal === 'function') {
            window.openEditAssetModal(asset.id, asset.empresa || '');
        }
    }
};



async function editReport(id) {
    const normalizeId = (val) => String(val || '').replace(/[\s\-_]/g, '').toLowerCase();
    let report = (finalizedReports || []).find(r => 
        String(r.id) === String(id) ||
        normalizeId(r.id) === normalizeId(id) ||
        (String(r.id).replace(/\D+/g, '') !== '' && String(r.id).replace(/\D+/g, '') === String(id).replace(/\D+/g, ''))
    );
    if (!report || !report.responses || Object.keys(report.responses || {}).length === 0) {
        const localReports = await getDBValue('crane_reports', []);
        const foundLocal = (localReports || []).find(r => 
            String(r.id) === String(id) ||
            normalizeId(r.id) === normalizeId(id) ||
            (String(r.id).replace(/\D+/g, '') !== '' && String(r.id).replace(/\D+/g, '') === String(id).replace(/\D+/g, ''))
        );
        if (foundLocal) {
            report = report ? { ...report, ...foundLocal } : foundLocal;
            const idx = finalizedReports.findIndex(r => 
                String(r.id) === String(id) ||
                normalizeId(r.id) === normalizeId(id) ||
                (String(r.id).replace(/\D+/g, '') !== '' && String(r.id).replace(/\D+/g, '') === String(id).replace(/\D+/g, ''))
            );
            if (idx !== -1) finalizedReports[idx] = report;
        }
    }
    if (report) {
        const curUser = getCurrentUser();
        if (!canEditReport(report, curUser)) {
            window.showAlert('EDIÇÃO BLOQUEADA: PRAZO DE 15 DIAS EXPIRADO OU RELATÓRIO PERTENCE A OUTRO TÉCNICO.', 'warning');
            return;
        }
        const tplId = report.templateId || report.responses?.__meta?.templateId || null;
        const tplName = report.templateName || report.responses?.__meta?.templateName || null;
        openChecklistForm({
            tipo: report.type,
            empresa: report.empresa,
            equipamentoId: report.equipamentoId || report.equipamento,
            equipamentoNome: report.equipamentoNome || report.equipamento,
            assetInfo: report.assetInfo,
            schema: report.schema,
            templateId: tplId,
            templateName: tplName
        }, report);
    }
}

window.finalizarExclusaoDefinitiva = function() {
    if (window.reportIdParaExcluir) {
        deleteReportFromCloud(window.reportIdParaExcluir);
    }
    setFinalizedReports(finalizedReports.filter(r => r.id !== window.reportIdParaExcluir));
    renderReportsView();
    const modal = document.getElementById('modal-confirm-exclusao');
    if (modal) modal.classList.add('hidden');
    window.showAlert('RELATÓRIO EXCLUÍDO COM SUCESSO.', 'success');
};

window.renderAssets = function(searchTerm = '') {
    renderAssetsTable({
        tbodyId: 'assets-tbody',
        theadId: 'assets-thead',
        titleId: 'selected-company-name',
        events,
        selectedCompany,
        isGlobalFilterActive,
        filterMonthOffset,
        searchTerm
    });
    
    // Always update month display
    const targetDate = new Date();
    targetDate.setMonth(targetDate.getMonth() + filterMonthOffset);
    const monthFormatted = `${monthNames[targetDate.getMonth()]}/${targetDate.getFullYear()}`.toUpperCase();
    
    const monthDisplay = document.getElementById('filter-month-display');
    if (monthDisplay) {
        monthDisplay.innerText = monthFormatted;
    }
    const mobileMonthDisplay = document.getElementById('mobile-filter-month-display');
    if (mobileMonthDisplay) {
        mobileMonthDisplay.innerText = monthFormatted;
    }
};

window.changeFilterMonth = function(delta) {
    filterMonthOffset += delta;
    currentViewDate = new Date();
    currentViewDate.setMonth(currentViewDate.getMonth() + filterMonthOffset);
    renderAssets();
    renderCalendar();
};

window.exportOperationalDashboardData = function() {
    const targetDate = new Date();
    targetDate.setMonth(targetDate.getMonth() + filterMonthOffset);
    const monthName = monthNames[targetDate.getMonth()].toUpperCase();
    const year = targetDate.getFullYear();
    const monthYearStr = `${monthName}/${year}`;

    // 1. Filtrar eventos do mês visível
    const targetMonth = targetDate.getMonth();
    const targetYear = targetDate.getFullYear();

    let filteredEvents = events.filter(e => {
        if (!e || !e.date) return false;
        const d = new Date(e.date + 'T12:00:00');
        if (isNaN(d.getTime())) return false;
        return d.getMonth() === targetMonth && d.getFullYear() === targetYear;
    });

    filteredEvents.sort((a, b) => new Date(a.date) - new Date(b.date));

    // 2. Carregar dados do Cadastro Interno (Empresa Executante)
    const internalCompany = getStoredData('crane_internal_company', null);

    const companyName = (internalCompany && internalCompany.name) ? internalCompany.name.toUpperCase() : "CRANE PRO";
    const companyCnpj = (internalCompany && internalCompany.cnpj) ? internalCompany.cnpj : "---";
    const companyAddress = (internalCompany && internalCompany.endereco) ? 
        `${internalCompany.endereco}, ${internalCompany.numero || ''} - ${internalCompany.bairro || ''}` : "---";
    const companyCep = (internalCompany && internalCompany.cep) ? internalCompany.cep : "---";
    
    // Suporta novos campos Cidade/Estado
    const companyCityState = (internalCompany && (internalCompany.cidade || internalCompany.estado)) ? 
        `${internalCompany.cidade || ''} - ${internalCompany.estado || ''}` : (internalCompany && internalCompany.referencia ? internalCompany.referencia : "---");
        
    const companyLogo = (internalCompany && internalCompany.logo) ? 
        `<img src="${internalCompany.logo}" style="max-height: 60px; max-width: 200px; object-fit: contain;">` : 
        `<div style="font-size: 22px; font-weight: 900; color: #1e3a8a;">${companyName}</div>`;

    // Gerar linhas da tabela de eventos
    let tableRows = '';
    const dayNames = ['DOMINGO', 'SEGUNDA-FEIRA', 'TERÇA-FEIRA', 'QUARTA-FEIRA', 'QUINTA-FEIRA', 'SEXTA-FEIRA', 'SÁBADO'];

    if (filteredEvents.length === 0) {
        tableRows = `
            <tr>
                <td colspan="7" style="text-align: center; padding: 24px; color: #6b7280; font-weight: bold; font-size: 12px; text-transform: uppercase;">
                    Nenhuma programação encontrada para este mês.
                </td>
            </tr>
        `;
    } else {
        filteredEvents.forEach(ev => {
            const evDate = new Date(ev.date + 'T12:00:00');
            
            // Formatador manual de data para evitar problemas de fuso horário do toLocaleDateString
            const formattedDate = `${String(evDate.getDate()).padStart(2, '0')}/${String(evDate.getMonth() + 1).padStart(2, '0')}/${evDate.getFullYear()}`;
            const dayOfWeek = dayNames[evDate.getDay()] || '---';

            // Resolução dos Técnicos
            let displayTecnicos = ev.tecnico || '';
            if (!displayTecnicos && Array.isArray(ev.tecnicos) && ev.tecnicos.length > 0) {
                displayTecnicos = ev.tecnicos.join(' | ');
            }
            displayTecnicos = displayTecnicos ? displayTecnicos.toUpperCase() : '---';

            // Enriquecimento do Ativo e Localização
            const eqId = String(ev.equipamento || ev.id || '').trim().toUpperCase();
            const matchingAsset = (allAssetsList || []).find(a => String(a.id || '').trim().toUpperCase() === eqId) ||
                                  (typeof assets !== 'undefined' && Array.isArray(assets) ? assets.find(a => String(a.id || '').trim().toUpperCase() === eqId) : null);
            const displayTipo = (ev.tipo && ev.tipo !== 'N/A')
                ? ev.tipo
                : (matchingAsset ? (matchingAsset.tipo || matchingAsset.nome || '---') : '---');
            const displayLocal = (ev.local && ev.local !== 'SETOR OPERACIONAL')
                ? ev.local
                : (matchingAsset ? (matchingAsset.local || 'SETOR OPERACIONAL') : 'SETOR OPERACIONAL');
            
            let statusBadgeColor = "background: #f3f4f6; color: #374151;";
            let statusText = "PENDENTE";
            
            if (ev.status === 'REALIZADO' || ev.status === 'FINALIZED') {
                statusBadgeColor = "background: #d1fae5; color: #065f46;";
                statusText = "REALIZADO";
            } else if (ev.status === 'NAO_REALIZADO') {
                statusBadgeColor = "background: #fee2e2; color: #991b1b;";
                statusText = "NÃO REALIZADO";
            }

            tableRows += `
                <tr style="border-bottom: 1px solid #e5e7eb;">
                    <td style="padding: 9px 8px; text-align: left; text-transform: uppercase;">${ev.empresa || '---'}</td>
                    <td style="padding: 9px 8px; text-align: left; font-weight: bold; font-family: monospace;">${ev.equipamento || ev.id || '---'}</td>
                    <td style="padding: 9px 8px; text-align: left; text-transform: uppercase; color: #374151;">${displayTipo}</td>
                    <td style="padding: 9px 8px; text-align: left; text-transform: uppercase; color: #4b5563;">${displayLocal}</td>
                    <td style="padding: 9px 8px; text-align: center; font-weight: bold;">${formattedDate}</td>
                    <td style="padding: 9px 8px; text-align: left; color: #4b5563; text-transform: uppercase;">${dayOfWeek}</td>
                    <td style="padding: 9px 8px; text-align: left; text-transform: uppercase; font-weight: 600; color: #1f2937;">${displayTecnicos}</td>
                </tr>
            `;
        });
    }

    const reportHtml = `<!DOCTYPE html>
<html>
<head>
    <meta charset="utf-8">
    <title>Agenda de Inspeções - ${monthYearStr}</title>
    <style>
        @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800;900&display=swap');
        
        * {
            box-sizing: border-box;
            margin: 0;
            padding: 0;
        }

        body {
            font-family: 'Inter', sans-serif;
            color: #1f2937;
            background: #ffffff;
            line-height: 1.4;
            font-size: 11px;
            padding: 24px;
        }

        .header-container {
            display: grid;
            grid-template-columns: auto 1fr;
            gap: 20px;
            align-items: center;
            border-bottom: 2px solid #1f2937;
            padding-bottom: 16px;
            margin-bottom: 20px;
        }

        .logo-box {
            display: flex;
            align-items: center;
            justify-content: center;
        }

        .company-details {
            text-align: right;
            font-size: 10px;
            color: #4b5563;
        }

        .company-details h1 {
            font-size: 16px;
            font-weight: 800;
            color: #111827;
            margin-bottom: 4px;
            text-transform: uppercase;
        }

        .document-title {
            text-align: center;
            background: #f3f4f6;
            border: 1px solid #e5e7eb;
            color: #111827;
            font-size: 13px;
            font-weight: 800;
            text-transform: uppercase;
            padding: 10px;
            margin-bottom: 20px;
            border-radius: 6px;
            letter-spacing: 0.5px;
        }

        table {
            width: 100%;
            border-collapse: collapse;
            margin-top: 10px;
        }

        th {
            background: #1f2937;
            color: #ffffff;
            font-weight: 700;
            font-size: 9px;
            text-transform: uppercase;
            padding: 10px 8px;
            text-align: left;
            border: 1px solid #1f2937;
        }

        td {
            padding: 10px 8px;
            border: 1px solid #e5e7eb;
            font-size: 9px;
        }

        @media print {
            body {
                padding: 10px;
            }
            button {
                display: none;
            }
        }
    </style>
</head>
<body>
    <!-- CABEÇALHO -->
    <div class="header-container">
        <div class="logo-box">
            ${companyLogo}
        </div>
        <div class="company-details">
            <h1>${companyName}</h1>
            <div>CNPJ: ${companyCnpj}</div>
            <div>Endereço: ${companyAddress}</div>
            <div>CEP: ${companyCep} | Cidade: ${companyCityState}</div>
        </div>
    </div>

    <!-- TÍTULO DO DOCUMENTO -->
    <div class="document-title">
        Agenda Mensal de Manutenção e Inspeção - ${monthYearStr}
    </div>

    <!-- TABELA DE ATIVOS -->
    <table>
        <thead>
            <tr>
                <th style="width: 22%">Cliente / Empresa</th>
                <th style="width: 11%">ID Equipamento</th>
                <th style="width: 15%">Ativo</th>
                <th style="width: 15%">Localização</th>
                <th style="width: 11%; text-align: center;">Prox. Inspeção</th>
                <th style="width: 11%">Dia Semana</th>
                <th style="width: 15%">Nome dos Técnicos</th>
            </tr>
        </thead>
        <tbody>
            ${tableRows}
        </tbody>
    </table>
</body>
</html>`;

    // 3. Android APK Nativo (Compartilhamento Direto de PDF sem abrir tela de impressão)
    const androidPrinter = window.AndroidPrinter || (window.parent && window.parent.AndroidPrinter);
    if (androidPrinter && typeof androidPrinter.sharePdf === 'function') {
        const safeJobName = `Agenda_Inspecoes_${year}_${String(targetMonth + 1).padStart(2, '0')}`;
        androidPrinter.sharePdf(reportHtml, safeJobName);
        return;
    }

    // 4. Modo Desktop / Web (Preservado 100% de forma idêntica via iframe)
    let printFrame = document.getElementById('crane-dashboard-print-iframe');
    if (printFrame) {
        printFrame.remove();
    }
    printFrame = document.createElement('iframe');
    printFrame.id = 'crane-dashboard-print-iframe';
    printFrame.style.position = 'fixed';
    printFrame.style.left = '-9999px';
    printFrame.style.top = '-9999px';
    printFrame.style.width = '1000px';
    printFrame.style.height = '1000px';
    printFrame.style.border = '0';
    printFrame.style.opacity = '0';
    printFrame.style.pointerEvents = 'none';
    document.body.appendChild(printFrame);

    const printWindow = printFrame.contentWindow;
    const desktopHtml = reportHtml.replace('</body>', `
    <script>
        window.onload = function() {
            setTimeout(function() {
                window.focus();
                window.print();
            }, 300);
        };
    </script>
</body>`);
    printWindow.document.write(desktopHtml);
    printWindow.document.close();
};

function maskCNPJ(value) {
    const digits = value.replace(/\D/g, '').substring(0, 14);
    let masked = '';
    if (digits.length > 0) {
        masked += digits.substring(0, 2);
    }
    if (digits.length > 2) {
        masked += '.' + digits.substring(2, 5);
    }
    if (digits.length > 5) {
        masked += '.' + digits.substring(5, 8);
    }
    if (digits.length > 8) {
        masked += '/' + digits.substring(8, 12);
    }
    if (digits.length > 12) {
        masked += '-' + digits.substring(12, 14);
    }
    return masked;
}

function maskCEP(value) {
    const digits = value.replace(/\D/g, '').substring(0, 8);
    let masked = '';
    if (digits.length > 0) {
        masked += digits.substring(0, 5);
    }
    if (digits.length > 5) {
        masked += '-' + digits.substring(5, 8);
    }
    return masked;
}

window.reloadAppDataAndUI = async function() {
    if (isSupabaseConfigured) {
        await syncAllFromSupabase();
    }
    await loadAllDataFromDB();

    const dbAssets = await getDBValue('crane_assets', assets);
    updateArrayInPlace(assets, dbAssets);

    const dbEvents = await getDBValue('crane_events', eventsList);
    updateArrayInPlace(events, dbEvents);
    updateArrayInPlace(eventsList, dbEvents);

    const dbOpenOrders = await getDBValue('crane_open_orders', openOrders);
    updateArrayInPlace(openOrders, dbOpenOrders);

    const dbFinalizedReports = await getDBValue('crane_reports', finalizedReports);
    updateArrayInPlace(finalizedReports, dbFinalizedReports);

    runMigrationsAndSync();

    if (typeof renderCompanies === 'function') renderCompanies();
    if (typeof renderAssets === 'function') renderAssets();
    if (typeof window.renderCalendar === 'function') window.renderCalendar();
    if (typeof renderAtivosView === 'function') renderAtivosView();
    if (typeof renderReportsView === 'function') renderReportsView();
    if (typeof renderOpenOrders === 'function') renderOpenOrders();

    const curUser = getCurrentUser();
    if (curUser && curUser.id && curUser.id !== 'anon') {
        if (typeof window.updateMobileUserInfo === 'function') {
            window.updateMobileUserInfo(curUser);
        }
    }
};

document.addEventListener('DOMContentLoaded', async () => {
    // 1. Carrega todos os dados do IndexedDB para as variáveis globais
    await loadAllDataFromDB();
    
    // 2. Carrega as listas locais do app.js vindas do DB mantendo as referências originais de memória intactas
    const dbAssets = await getDBValue('crane_assets', assets);
    updateArrayInPlace(assets, dbAssets);

    const dbEvents = await getDBValue('crane_events', eventsList);
    updateArrayInPlace(events, dbEvents);
    updateArrayInPlace(eventsList, dbEvents);

    const dbOpenOrders = await getDBValue('crane_open_orders', openOrders);
    updateArrayInPlace(openOrders, dbOpenOrders);

    const dbFinalizedReports = await getDBValue('crane_reports', finalizedReports);
    updateArrayInPlace(finalizedReports, dbFinalizedReports);

    // Carrega modelos dinâmicos de inspeção e de ativos
    try {
        await Promise.all([loadTemplates(), loadAssetTemplates()]);
    } catch (e) {
        console.warn('CRANE PRO: Erro ao carregar templates na inicialização:', e);
    }

    // 3. Roda as migrações com os dados atualizados do DB
    runMigrationsAndSync();
    
    renderCompanies();
    renderAssets();
    renderCalendar();
    window.initCalendarVisibility();
    
    // Add masks for CNPJ and CEP
    const cnpjInput = document.getElementById('reg-empresa-cnpj');
    if (cnpjInput) {
        cnpjInput.addEventListener('input', (e) => {
            e.target.value = maskCNPJ(e.target.value);
        });
    }
    const cepInput = document.getElementById('reg-empresa-cep');
    if (cepInput) {
        cepInput.addEventListener('input', (e) => {
            e.target.value = maskCEP(e.target.value);
        });
    }

    const editCnpjInput = document.getElementById('edit-company-cnpj-input');
    if (editCnpjInput) {
        editCnpjInput.addEventListener('input', (e) => {
            e.target.value = maskCNPJ(e.target.value);
        });
    }
    const editCepInput = document.getElementById('edit-company-cep-input');
    if (editCepInput) {
        editCepInput.addEventListener('input', (e) => {
            e.target.value = maskCEP(e.target.value);
        });
    }
    
    // Atualiza imediatamente informações visuais do usuário logado
    const curUser = getCurrentUser();
    if (curUser && curUser.id && curUser.id !== 'anon') {
        if (typeof window.updateMobileUserInfo === 'function') {
            window.updateMobileUserInfo(curUser);
        }
        if (typeof window.applyUserRolePermissions === 'function') {
            window.applyUserRolePermissions(curUser);
        }
    }

    console.log('CRANE PRO: Aplicação inicializada com sucesso.');
});

window.mobileAssetsViewLevel = 'companies';

window.backToMobileCompanies = function() {
    window.mobileAssetsViewLevel = 'companies';
    renderAtivosView();
};

function renderAtivosView() {
    const tbody = document.getElementById('assets-view-tbody');
    const compTbody = document.getElementById('assets-view-companies-tbody');
    const mobileContainer = document.getElementById('assets-view-mobile-container');
    const mobileCompaniesHeader = document.getElementById('assets-mobile-companies-header');
    const mobileCompaniesList = document.getElementById('assets-mobile-companies-list');
    const mobileAssetsHeader = document.getElementById('assets-mobile-assets-header');
    const mobileAssetsList = document.getElementById('assets-mobile-assets-list');
    const mobileSelectedCompanyTitle = document.getElementById('assets-mobile-selected-company-title');

    const desktopCompaniesList = document.getElementById('assets-desktop-companies-list');
    const desktopAssetsList = document.getElementById('assets-desktop-assets-list');
    const desktopSelectedCompanyTitle = document.getElementById('assets-desktop-selected-company-title');

    const currentList = companies || [];
    if (currentList.length === 0) {
        if (compTbody) renderCompaniesUI('assets-view-companies-tbody', [], '', () => {});
        if (tbody) tbody.innerHTML = `<tr><td colspan="6" class="p-8 text-center text-on-surface-variant uppercase font-bold text-label-md">NENHUMA EMPRESA OU ATIVO CADASTRADO</td></tr>`;
        const emptyComp = `
            <div class="bg-white rounded-2xl p-6 text-center border border-zinc-200 shadow-md text-zinc-600">
                <span class="material-symbols-outlined text-4xl text-zinc-400 mb-2">domain_disabled</span>
                <p class="font-bold text-sm text-zinc-900 uppercase">Nenhuma empresa cadastrada</p>
            </div>
        `;
        if (mobileCompaniesList) mobileCompaniesList.innerHTML = emptyComp;
        if (desktopCompaniesList) desktopCompaniesList.innerHTML = emptyComp;
        if (desktopAssetsList) {
            desktopAssetsList.innerHTML = `
                <div class="col-span-full bg-white rounded-2xl p-8 text-center border border-zinc-200 shadow-sm text-zinc-600">
                    <span class="material-symbols-outlined text-4xl text-zinc-400 mb-2">precision_manufacturing</span>
                    <p class="font-bold text-sm text-zinc-900 uppercase">Nenhum ativo cadastrado</p>
                </div>
            `;
        }
        selectedCompany = "";
        return;
    }

    const validCompany = currentList.find(c => {
        const name = typeof c === 'string' ? c : (c?.name || "");
        return name.toLowerCase() === (selectedCompany || "").toLowerCase();
    });
    if (!validCompany || !selectedCompany) {
        const firstComp = currentList[0];
        selectedCompany = typeof firstComp === 'string' ? firstComp : (firstComp?.name || "");
    }

    // Sidebar de empresas na vista desktop (fallback)
    if (compTbody) {
        renderCompaniesUI('assets-view-companies-tbody', companies, selectedCompany, (company) => {
            selectedCompany = company;
            renderAtivosView();
        });
    }

    const curUser = getCurrentUser();
    const canManageAssets = canManageCompaniesAndAssets(curUser);

    const filteredAssets = allAssetsList
        .filter(a => a.empresa && selectedCompany && a.empresa.toLowerCase() === selectedCompany.toLowerCase())
        .sort((a, b) => {
            const numA = parseInt(String(a.id || '').replace(/\D+/g, ''), 10) || 0;
            const numB = parseInt(String(b.id || '').replace(/\D+/g, ''), 10) || 0;
            if (numA !== numB) return numA - numB;
            return String(a.id || '').localeCompare(String(b.id || ''), undefined, { numeric: true });
        });

    // 1. Render Desktop Cards - Coluna 1: Empresas (Padronizado com Rótulos Fixos e Dimensões Preservadas)
    if (desktopCompaniesList) {
        desktopCompaniesList.innerHTML = '';
        currentList.forEach(company => {
            const compName = typeof company === 'string' ? company : (company.name || '');
            const cnpj = (typeof company === 'object' && company.cnpj && String(company.cnpj).trim()) ? String(company.cnpj).trim().toUpperCase() : 'NÃO CADASTRADO';
            const endereco = (typeof company === 'object' && company.endereco && String(company.endereco).trim()) 
                ? `${company.endereco}${company.numero ? ', ' + company.numero : ''}`.toUpperCase() 
                : 'NÃO CADASTRADO';
            const bairro = (typeof company === 'object' && company.bairro && String(company.bairro).trim()) ? String(company.bairro).trim().toUpperCase() : 'NÃO CADASTRADO';
            const cidade = (typeof company === 'object' && company.cidade && String(company.cidade).trim()) ? String(company.cidade).trim().toUpperCase() : 'NÃO CADASTRADO';
            const estado = (typeof company === 'object' && company.estado && String(company.estado).trim()) ? String(company.estado).trim().toUpperCase() : 'NÃO CADASTRADO';
            const cep = (typeof company === 'object' && company.cep && String(company.cep).trim()) ? String(company.cep).trim().toUpperCase() : 'NÃO CADASTRADO';
            const logoUrl = (typeof company === 'object' && company.logo) ? company.logo : getDefaultCompanyLogo();
            const countAssets = allAssetsList.filter(a => a.empresa && a.empresa.toLowerCase() === compName.toLowerCase()).length;
            const isSelected = selectedCompany && compName.toLowerCase() === selectedCompany.toLowerCase();

            const card = document.createElement('div');
            card.className = `bg-white text-[#1f1f1f] rounded-xl p-3 shadow-sm border ${isSelected ? 'border-2 border-[#fa520f] shadow-md ring-1 ring-[#fa520f]/20 bg-[#fffdf7]' : 'border-[#e6d5a8] hover:border-[#fa520f]'} flex gap-3 items-center cursor-pointer transition-all active:scale-[0.99] select-none min-h-[152px] h-[152px] max-h-[152px]`;
            card.onclick = () => {
                selectedCompany = compName;
                renderAtivosView();
            };

            const logoBox = document.createElement('div');
            logoBox.className = "w-20 h-20 rounded-lg bg-white border border-[#e6d5a8] shadow-xs flex-shrink-0 flex items-center justify-center overflow-hidden p-1.5 self-center";
            const imgEl = document.createElement('img');
            imgEl.alt = compName;
            imgEl.className = "w-full h-full object-contain";
            imgEl.src = logoUrl;
            imgEl.onerror = function() {
                this.onerror = null;
                this.src = getDefaultCompanyLogo();
            };
            logoBox.appendChild(imgEl);

            const infoBox = document.createElement('div');
            infoBox.className = "flex-1 min-w-0 text-left text-[10.5px] leading-tight space-y-1 text-[#4a4a4a] py-0.5";
            infoBox.innerHTML = `
                <div class="flex items-center justify-between gap-1.5 leading-none mb-1">
                    <div class="text-[12px] truncate flex-1 min-w-0" title="${compName}">
                        <span class="text-zinc-500 font-bold uppercase text-[9.5px]">Empresa:</span>
                        <span class="font-extrabold text-[#1f1f1f] uppercase ml-1">${compName}</span>
                    </div>
                    <div class="flex items-center gap-1.5 shrink-0">
                        <span class="inline-flex items-center gap-1 px-1.5 py-0.5 bg-[#fff0c2] text-[#fa520f] border border-[#e6d5a8] rounded text-[10px] font-bold">
                            <span class="material-symbols-outlined text-[13px]">precision_manufacturing</span>
                            ${countAssets} ${countAssets === 1 ? 'ATIVO' : 'ATIVOS'}
                        </span>
                        <button onclick="event.stopPropagation(); window.openEditCompanyModal('${compName}')" ${canManageAssets ? '' : 'disabled'} class="text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 p-1 rounded-lg transition-colors cursor-pointer flex items-center justify-center border border-zinc-200 ${canManageAssets ? '' : 'opacity-40 cursor-not-allowed pointer-events-none'}" title="Editar Empresa">
                            <span class="material-symbols-outlined text-[18px] pointer-events-none">more_vert</span>
                        </button>
                    </div>
                </div>
                <div class="text-[#1f1f1f] truncate leading-tight">
                    <span class="text-zinc-500 font-bold uppercase text-[9.5px]">CNPJ:</span>
                    <span class="font-semibold font-mono text-[10.5px] ml-1 uppercase">${cnpj}</span>
                </div>
                <div class="text-[#4a4a4a] truncate leading-tight" title="${endereco}">
                    <span class="text-zinc-500 font-bold uppercase text-[9.5px]">Endereço:</span>
                    <span class="text-[#1f1f1f] font-semibold text-[10.5px] ml-1 uppercase">${endereco}</span>
                </div>
                <div class="text-[#4a4a4a] truncate leading-tight" title="${bairro}">
                    <span class="text-zinc-500 font-bold uppercase text-[9.5px]">Bairro:</span>
                    <span class="text-[#1f1f1f] font-semibold text-[10.5px] ml-1 uppercase">${bairro}</span>
                </div>
                <div class="flex items-center gap-2 truncate leading-tight">
                    <div class="truncate">
                        <span class="text-zinc-500 font-bold uppercase text-[9.5px]">Cidade:</span>
                        <span class="text-[#1f1f1f] font-semibold text-[10.5px] ml-1 uppercase">${cidade}</span>
                    </div>
                    <div class="shrink-0">
                        <span class="text-zinc-500 font-bold uppercase text-[9.5px]">Estado:</span>
                        <span class="text-[#1f1f1f] font-semibold text-[10.5px] ml-1 uppercase">${estado}</span>
                    </div>
                </div>
                <div class="text-[#4a4a4a] truncate leading-tight">
                    <span class="text-zinc-500 font-bold uppercase text-[9.5px]">CEP:</span>
                    <span class="text-[#1f1f1f] font-semibold text-[10.5px] ml-1 uppercase">${cep}</span>
                </div>
            `;

            card.appendChild(logoBox);
            card.appendChild(infoBox);
            desktopCompaniesList.appendChild(card);
        });
    }

    // 2. Render Desktop Cards - Coluna 2: Ativos da Empresa Selecionada (Coluna Única Full-Width e Todos os Campos)
    if (desktopSelectedCompanyTitle) {
        desktopSelectedCompanyTitle.innerText = `ATIVOS: ${selectedCompany.toUpperCase()} (${filteredAssets.length})`;
    }
    const headerAssetsTitle = document.getElementById('header-assets-selected-company-title');
    if (headerAssetsTitle) {
        headerAssetsTitle.innerText = `ATIVOS: ${selectedCompany.toUpperCase()} (${filteredAssets.length})`;
    }

    if (desktopAssetsList) {
        desktopAssetsList.innerHTML = '';
        if (filteredAssets.length === 0) {
            desktopAssetsList.innerHTML = `
                <div class="col-span-full bg-white rounded-xl p-8 text-center border border-[#e6d5a8] shadow-sm text-zinc-600">
                    <span class="material-symbols-outlined text-4xl text-zinc-400 mb-2">precision_manufacturing</span>
                    <p class="font-bold text-sm text-zinc-900 uppercase">Nenhum ativo cadastrado</p>
                    <p class="text-xs text-zinc-500 mt-1">Esta empresa ainda não possui equipamentos cadastrados.</p>
                </div>
            `;
        } else {
            filteredAssets.forEach(a => {
                const displayTipo = a.tipo || a.nome || 'Equipamento';
                const fotoUrl = (typeof a.foto === 'string' && a.foto.trim() !== '' ? a.foto : null) ||
                                (a.custom_fields && typeof a.custom_fields.foto === 'string' && a.custom_fields.foto.trim() !== '' ? a.custom_fields.foto : null) ||
                                (typeof a.photo === 'string' && a.photo.trim() !== '' ? a.photo : null) ||
                                (typeof a.imagemUrl === 'string' && a.imagemUrl.trim() !== '' ? a.imagemUrl : null) ||
                                getDefaultAssetImage(displayTipo);

                const card = document.createElement('div');
                card.className = "bg-white text-[#1f1f1f] rounded-xl p-3 shadow-sm border border-[#e6d5a8] hover:border-[#fa520f] flex gap-3 items-center transition-all select-none min-h-[152px] h-[152px] max-h-[152px] cursor-pointer hover:shadow-md";
                card.onclick = (e) => {
                    if (e.target.closest('button')) return;
                    window.openAssetDetailsModal(a.id);
                };

                const imgBox = document.createElement('div');
                imgBox.className = "w-20 h-20 rounded-lg bg-[#fff8e0] border border-[#e6d5a8] shadow-xs flex-shrink-0 flex items-center justify-center overflow-hidden self-center";
                const imgEl = document.createElement('img');
                imgEl.alt = displayTipo;
                imgEl.className = "w-full h-full object-cover";
                imgEl.src = fotoUrl;
                imgEl.onerror = function() {
                    this.onerror = null;
                    this.src = getDefaultAssetImage(displayTipo);
                };
                imgBox.appendChild(imgEl);

                const technicalFields = getAssetTechnicalFields(a, {
                    getTemplateById: getAssetTemplateById,
                    templates: (typeof getAssetTemplates === 'function' ? getAssetTemplates() : []),
                    excludeHeaderFields: true
                });

                const FIELD_ORDER_PRIORITY = [
                    // Coluna 1: Dimensões e Elevação Principal
                    'CAPAC. PRINCIPAL',
                    'VÃO',
                    'ALT. ELEVAÇÃO',
                    'CABO PRINCIPAL',
                    'ALIMENTAÇÃO',
                    // Coluna 2: Auxiliar e Elétrica
                    'CAPAC. AUXILIAR',
                    'CABO AUXILIAR',
                    'TENSÃO ALIM.',
                    'TENSÃO CMD.',
                    'MOT. ELEV. PRINC. (V. ALTA)',
                    // Coluna 3: Motores
                    'MOT. ELEV. PRINC. (V. BAIXA)',
                    'MOT. ELEV. AUX. (V. ALTA)',
                    'MOT. ELEV. AUX. (V. BAIXA)',
                    'MOT. DIR. CARRO',
                    'MOT. TRANS. PONTE'
                ];

                const sortedFields = [...technicalFields].sort((x, y) => {
                    const normX = (x.displayLabel || x.fullLabel || '').toUpperCase();
                    const normY = (y.displayLabel || y.fullLabel || '').toUpperCase();
                    const idxX = FIELD_ORDER_PRIORITY.findIndex(p => normX.includes(p) || p.includes(normX));
                    const idxY = FIELD_ORDER_PRIORITY.findIndex(p => normY.includes(p) || p.includes(normY));
                    const rankX = idxX >= 0 ? idxX : 999;
                    const rankY = idxY >= 0 ? idxY : 999;
                    return rankX - rankY;
                });

                const col1 = [];
                const col2 = [];
                const col3 = [];
                const totalFields = sortedFields.length;
                const col1Limit = Math.ceil(totalFields / 3);
                const col2Limit = col1Limit + Math.ceil((totalFields - col1Limit) / 2);

                sortedFields.forEach((f, idx) => {
                    if (idx < col1Limit) col1.push(f);
                    else if (idx < col2Limit) col2.push(f);
                    else col3.push(f);
                });

                const renderColItems = (items) => items.map(f => `
                    <div class="truncate text-[10.5px] leading-tight flex items-baseline gap-1" title="${f.fullLabel}: ${f.value}">
                        <span class="text-zinc-500 font-bold uppercase text-[9px] shrink-0">${f.displayLabel}:</span>
                        <span class="text-[#1f1f1f] font-semibold uppercase text-[10px] truncate">${f.value}</span>
                    </div>
                `).join('');

                const contentBox = document.createElement('div');
                contentBox.className = "flex-1 min-w-0 flex flex-col justify-start h-full py-0.5 gap-1.5";
                contentBox.innerHTML = `
                    <div class="flex items-center justify-between gap-2 border-b border-[#f0e6cc] pb-1.5 shrink-0 leading-none">
                        <div class="flex items-center gap-2.5 truncate min-w-0 flex-wrap">
                            <div class="flex items-center gap-1 shrink-0">
                                <span class="text-zinc-500 font-bold uppercase text-[9.5px]">Ativo:</span>
                                <span class="font-extrabold text-[#1f1f1f] text-[12px] uppercase truncate max-w-[220px]" title="${displayTipo}">${displayTipo}</span>
                            </div>
                            <span class="font-mono font-bold text-[#fa520f] bg-[#fff0c2] px-1.5 py-0.5 rounded border border-[#e6d5a8] text-[10px] leading-none shrink-0">ID: ${a.id}</span>
                            <div class="flex items-center gap-1 shrink-0">
                                <span class="text-zinc-500 font-bold uppercase text-[9.5px]">Fabricante:</span>
                                <span class="font-bold text-[#1f1f1f] text-[11px] uppercase truncate max-w-[150px]" title="${(a.fabricante || 'N/A').toUpperCase()}">${(a.fabricante || 'N/A').toUpperCase()}</span>
                            </div>
                            <div class="flex items-center gap-1 shrink-0">
                                <span class="text-zinc-500 font-bold uppercase text-[9.5px]">Localização:</span>
                                <span class="font-bold text-[#1f1f1f] text-[11px] uppercase truncate max-w-[150px]" title="${(a.local || 'N/A').toUpperCase()}">${(a.local || 'N/A').toUpperCase()}</span>
                            </div>
                        </div>
                        <button onclick="event.stopPropagation(); window.openEditAssetModal('${a.id}', '${selectedCompany}')" ${canManageAssets ? '' : 'disabled'} class="text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 p-1 rounded-lg transition-colors cursor-pointer flex items-center justify-center border border-zinc-200 shrink-0 ${canManageAssets ? '' : 'opacity-40 cursor-not-allowed pointer-events-none'}" title="Editar Ativo">
                            <span class="material-symbols-outlined text-[17px] pointer-events-none">more_vert</span>
                        </button>
                    </div>
                    <div class="grid grid-cols-1 md:grid-cols-3 gap-x-6 gap-y-1 py-0.5 overflow-y-auto max-h-[96px] content-start">
                        <div class="flex flex-col gap-1 min-w-0">${renderColItems(col1)}</div>
                        <div class="flex flex-col gap-1 min-w-0">${renderColItems(col2)}</div>
                        <div class="flex flex-col gap-1 min-w-0">${renderColItems(col3)}</div>
                    </div>
                `;

                card.appendChild(imgBox);
                card.appendChild(contentBox);
                desktopAssetsList.appendChild(card);
            });
        }
    }

    // Renderiza Desktop Table (retrocompatibilidade)
    if (tbody) {
        tbody.innerHTML = filteredAssets.map(a => {
            const customFields = a.custom_fields || a.customFields || {};
            let displayCapacidade = a.capacidade;
            if (!displayCapacidade && customFields) {
                const capKey = Object.keys(customFields).find(k => k.toLowerCase().includes('capacidade') || k.toLowerCase().includes('peso'));
                if (capKey && customFields[capKey]) displayCapacidade = customFields[capKey];
            }

            let displayVao = a.vao;
            if (!displayVao && customFields) {
                const vaoKey = Object.keys(customFields).find(k => k.toLowerCase().includes('vao') || k.toLowerCase().includes('ano') || k.toLowerCase().includes('data'));
                if (vaoKey && customFields[vaoKey]) displayVao = customFields[vaoKey];
            }

            return `
            <tr class="hover:bg-surface-container transition-colors duration-200 group border-b border-outline-variant/60">
                <td class="px-card_padding py-3 text-label-md font-bold uppercase text-on-surface truncate">
                    <span class="truncate">${a.id}</span>
                </td>
                <td class="px-card_padding py-3 text-label-md uppercase text-on-surface-variant truncate" title="${(a.local || 'N/A').toUpperCase()}">${(a.local || 'N/A').toUpperCase()}</td>
                <td class="px-card_padding py-3 text-label-md uppercase text-on-surface-variant truncate" title="${(a.tipo || a.nome || 'N/A').toUpperCase()}">${(a.tipo || a.nome || 'N/A').toUpperCase()}</td>
                <td class="px-card_padding py-3 text-label-md uppercase text-on-surface-variant truncate" title="${(displayCapacidade || 'N/A').toUpperCase()}">${(displayCapacidade || 'N/A').toUpperCase()}</td>
                <td class="px-card_padding py-3 text-label-md uppercase text-on-surface-variant truncate" title="${(displayVao || 'N/A').toUpperCase()}">${(displayVao || 'N/A').toUpperCase()}</td>
                <td class="px-card_padding py-3 text-label-md uppercase text-on-surface-variant truncate" title="${(a.fabricante || 'N/A').toUpperCase()}">${(a.fabricante || 'N/A').toUpperCase()}</td>
            </tr>
            `;
        }).join('') || `<tr><td colspan="6" class="p-8 text-center text-on-surface-variant uppercase font-bold text-label-md">NENHUM ATIVO TÉCNICO ENCONTRADO PARA ESTA EMPRESA</td></tr>`;
    }

    // Renderiza Mobile Cards
    if (mobileContainer && mobileCompaniesList && mobileAssetsList) {
        if (window.mobileAssetsViewLevel === 'assets' && selectedCompany) {
            if (mobileCompaniesHeader) mobileCompaniesHeader.classList.add('hidden');
            mobileCompaniesList.classList.add('hidden');
            mobileCompaniesList.classList.remove('flex');
            if (mobileAssetsHeader) {
                mobileAssetsHeader.classList.remove('hidden');
                mobileAssetsHeader.classList.add('flex');
            }
            mobileAssetsList.classList.remove('hidden');
            mobileAssetsList.classList.add('flex');

            if (mobileSelectedCompanyTitle) {
                mobileSelectedCompanyTitle.innerText = selectedCompany.toUpperCase();
            }

            mobileAssetsList.innerHTML = '';
            if (filteredAssets.length === 0) {
                mobileAssetsList.innerHTML = `
                    <div class="bg-white rounded-2xl p-6 text-center border border-zinc-200 shadow-md text-zinc-600">
                        <span class="material-symbols-outlined text-4xl text-zinc-400 mb-2">precision_manufacturing</span>
                        <p class="font-bold text-sm text-zinc-900 uppercase">Nenhum ativo cadastrado</p>
                        <p class="text-xs text-zinc-500 mt-1">Esta empresa ainda não possui equipamentos cadastrados.</p>
                    </div>
                `;
            } else {
                filteredAssets.forEach(a => {
                    const customFields = a.custom_fields || a.customFields || {};
                    let displayCapacidade = a.capacidade;
                    if (!displayCapacidade && customFields) {
                        const capKey = Object.keys(customFields).find(k => k.toLowerCase().includes('capacidade') || k.toLowerCase().includes('peso'));
                        if (capKey && customFields[capKey]) displayCapacidade = customFields[capKey];
                    }

                    let displayVao = a.vao;
                    if (!displayVao && customFields) {
                        const vaoKey = Object.keys(customFields).find(k => k.toLowerCase().includes('vao') || k.toLowerCase().includes('ano') || k.toLowerCase().includes('data'));
                        if (vaoKey && customFields[vaoKey]) displayVao = customFields[vaoKey];
                    }

                    const displayTipo = a.tipo || a.nome || 'Equipamento';
                    const fotoUrl = (typeof a.foto === 'string' && a.foto.trim() !== '' ? a.foto : null) ||
                                    (a.custom_fields && typeof a.custom_fields.foto === 'string' && a.custom_fields.foto.trim() !== '' ? a.custom_fields.foto : null) ||
                                    (typeof a.photo === 'string' && a.photo.trim() !== '' ? a.photo : null) ||
                                    (typeof a.imagemUrl === 'string' && a.imagemUrl.trim() !== '' ? a.imagemUrl : null) ||
                                    getDefaultAssetImage(displayTipo);

                    const card = document.createElement('div');
                    card.className = "bg-white text-zinc-900 rounded-2xl p-3.5 shadow-md border border-zinc-200/90 flex gap-3.5 items-center cursor-pointer active:scale-[0.99] transition-all hover:border-[#fa520f]";
                    card.onclick = () => window.openAssetDetailsModal(a.id);
                    
                    const imgBox = document.createElement('div');
                    imgBox.className = "w-24 h-24 rounded-xl bg-zinc-100 flex-shrink-0 overflow-hidden flex items-center justify-center border border-zinc-200";
                    const imgEl = document.createElement('img');
                    imgEl.alt = displayTipo;
                    imgEl.className = "w-full h-full object-cover";
                    imgEl.src = fotoUrl;
                    imgEl.onerror = function() {
                        this.onerror = null;
                        this.src = getDefaultAssetImage(displayTipo);
                    };
                    imgBox.appendChild(imgEl);

                    const infoBox = document.createElement('div');
                    infoBox.className = "flex-1 min-w-0 text-left text-[12px] leading-tight space-y-0.5 text-zinc-800";
                    infoBox.innerHTML = `
                        <div class="font-extrabold text-zinc-950 text-sm truncate leading-snug">Ativo: ${(a.nome || a.tipo || 'EQUIPAMENTO').toUpperCase()}</div>
                        <div class="text-zinc-900 font-bold">ID: <span class="font-mono font-extrabold text-amber-600">${a.id}</span></div>
                        <div class="text-zinc-700 truncate font-semibold">Local: <span class="text-zinc-900 font-bold">${(a.local || 'N/A').toUpperCase()}</span></div>
                        <div class="text-zinc-700 truncate font-semibold">Fabricante: <span class="text-zinc-900 font-bold">${(a.fabricante || 'N/A').toUpperCase()}</span></div>
                        <div class="text-zinc-700 truncate font-semibold">Capacidade: <span class="text-zinc-900 font-bold">${(displayCapacidade || 'N/A').toUpperCase()}</span></div>
                        <div class="text-zinc-700 truncate font-semibold">Vão: <span class="text-zinc-900 font-bold">${(displayVao || 'N/A').toUpperCase()}</span></div>
                    `;

                    card.appendChild(imgBox);
                    card.appendChild(infoBox);
                    mobileAssetsList.appendChild(card);
                });
            }
        } else {
            // Nível 1: Lista de Empresas
            if (mobileCompaniesHeader) mobileCompaniesHeader.classList.remove('hidden');
            mobileCompaniesList.classList.remove('hidden');
            mobileCompaniesList.classList.add('flex');
            if (mobileAssetsHeader) mobileAssetsHeader.classList.add('hidden');
            mobileAssetsList.classList.add('hidden');
            mobileAssetsList.classList.remove('flex');

            mobileCompaniesList.innerHTML = '';
            currentList.forEach(company => {
                const compName = typeof company === 'string' ? company : (company.name || '');
                const cnpj = (typeof company === 'object' && company.cnpj) ? String(company.cnpj).toUpperCase() : 'CNPJ NÃO CADASTRADO';
                const endereco = (typeof company === 'object' && company.endereco) ? `${company.endereco}${company.numero ? ', ' + company.numero : ''}${company.bairro ? ' - ' + company.bairro : ''}`.toUpperCase() : 'ENDEREÇO NÃO CADASTRADO';
                const cidadeEstado = (typeof company === 'object' && company.cidade) ? `${company.cidade}${company.estado ? ' / ' + company.estado : ''}${company.cep ? ' • CEP ' + company.cep : ''}`.toUpperCase() : '';
                const logoUrl = (typeof company === 'object' && company.logo) ? company.logo : getDefaultCompanyLogo();

                const countAssets = allAssetsList.filter(a => a.empresa && a.empresa.toLowerCase() === compName.toLowerCase()).length;

                const card = document.createElement('div');
                card.className = "bg-white text-zinc-900 rounded-2xl p-4 shadow-md border border-zinc-200/90 flex flex-col gap-3 cursor-pointer hover:shadow-lg transition-all active:scale-[0.99]";
                card.onclick = () => {
                    selectedCompany = compName;
                    window.mobileAssetsViewLevel = 'assets';
                    renderAtivosView();
                };

                const topRow = document.createElement('div');
                topRow.className = "flex items-center gap-3.5";

                const logoBox = document.createElement('div');
                logoBox.className = "w-16 h-16 rounded-xl bg-white border border-zinc-300 shadow-sm flex-shrink-0 flex items-center justify-center overflow-hidden p-1";
                const imgEl = document.createElement('img');
                imgEl.alt = compName;
                imgEl.className = "w-full h-full object-contain";
                imgEl.src = logoUrl;
                imgEl.onerror = function() {
                    this.onerror = null;
                    this.src = getDefaultCompanyLogo();
                };
                logoBox.appendChild(imgEl);

                const titleBox = document.createElement('div');
                titleBox.className = "flex-1 min-w-0";
                titleBox.innerHTML = `
                    <div class="font-extrabold text-zinc-950 text-base uppercase leading-tight truncate">${compName}</div>
                    <div class="text-zinc-600 font-mono font-bold text-xs mt-0.5">${cnpj}</div>
                `;

                topRow.appendChild(logoBox);
                topRow.appendChild(titleBox);

                const midRow = document.createElement('div');
                midRow.className = "text-[12px] leading-snug space-y-0.5 text-zinc-700 font-semibold border-t border-zinc-100 pt-2.5";
                midRow.innerHTML = `
                    <div class="truncate">📍 <span class="text-zinc-800 uppercase">${endereco}</span></div>
                    ${cidadeEstado ? `<div class="truncate">🏙️ <span class="text-zinc-800 uppercase">${cidadeEstado}</span></div>` : ''}
                `;

                const footerRow = document.createElement('div');
                footerRow.className = "flex items-center justify-between pt-1 border-t border-zinc-100";
                footerRow.innerHTML = `
                    <span class="inline-flex items-center gap-1.5 px-3 py-1 bg-amber-50 text-amber-800 border border-amber-200 rounded-lg text-xs font-bold">
                        <span class="material-symbols-outlined text-[16px] text-amber-600">precision_manufacturing</span>
                        ${countAssets} ${countAssets === 1 ? 'ATIVO' : 'ATIVOS'}
                    </span>
                    <div class="flex items-center text-xs font-bold text-zinc-400 group-hover:text-zinc-900">
                        <span>Ver Ativos</span>
                        <span class="material-symbols-outlined text-[18px]">chevron_right</span>
                    </div>
                `;

                card.appendChild(topRow);
                card.appendChild(midRow);
                card.appendChild(footerRow);
                mobileCompaniesList.appendChild(card);
            });
        }
    }
}

window.openAssetDetailsModal = function(assetId) {
    if (!assetId) return;
    const asset = (allAssetsList || []).find(a => a && String(a.id).trim().toUpperCase() === String(assetId).trim().toUpperCase());
    if (!asset) return;

    const modal = document.getElementById('asset-details-modal');
    if (!modal) return;

    const displayTipo = asset.tipo || asset.nome || 'Equipamento';
    const fotoUrl = (typeof asset.foto === 'string' && asset.foto.trim() !== '' ? asset.foto : null) ||
                    (asset.custom_fields && typeof asset.custom_fields.foto === 'string' && asset.custom_fields.foto.trim() !== '' ? asset.custom_fields.foto : null) ||
                    (typeof asset.photo === 'string' && asset.photo.trim() !== '' ? asset.photo : null) ||
                    (typeof asset.imagemUrl === 'string' && asset.imagemUrl.trim() !== '' ? asset.imagemUrl : null) ||
                    getDefaultAssetImage(displayTipo);

    const imgEl = document.getElementById('asset-details-img');
    const nomeEl = document.getElementById('asset-details-nome');
    const idEl = document.getElementById('asset-details-id');
    const empresaEl = document.getElementById('asset-details-empresa');
    const fabricanteEl = document.getElementById('asset-details-fabricante');
    const localEl = document.getElementById('asset-details-local');
    const tplEl = document.getElementById('asset-details-template');
    const specsContainer = document.getElementById('asset-details-specs-container');

    if (imgEl) {
        imgEl.src = fotoUrl;
        imgEl.onerror = function() {
            this.onerror = null;
            this.src = getDefaultAssetImage(displayTipo);
        };
    }
    if (nomeEl) nomeEl.innerText = displayTipo.toUpperCase();
    if (idEl) idEl.innerText = `#${asset.id}`;
    if (empresaEl) empresaEl.innerText = (asset.empresa || '---').toUpperCase();
    if (fabricanteEl) fabricanteEl.innerText = (asset.fabricante || '---').toUpperCase();
    if (localEl) localEl.innerText = (asset.local || '---').toUpperCase();

    // Template vinculado
    const tplTemplates = typeof getAssetTemplates === 'function' ? getAssetTemplates() : [];
    let linkedTemplate = null;
    const tplId = asset.template_id || asset.templateId;
    if (tplId) {
        linkedTemplate = tplTemplates.find(t => String(t.id) === String(tplId));
    }
    if (!linkedTemplate && asset.schema_snapshot) {
        linkedTemplate = asset.schema_snapshot;
    }
    if (tplEl) {
        tplEl.innerText = linkedTemplate?.nome ? linkedTemplate.nome.toUpperCase() : 'MODELO PADRÃO';
    }

    // Especificações Técnicas do Modelo (100% apenas visualização)
    if (specsContainer) {
        specsContainer.innerHTML = '';
        const fields = getAssetTechnicalFields(asset, {
            getTemplateById: getAssetTemplateById,
            templates: tplTemplates,
            excludeHeaderFields: true
        });

        if (!fields || fields.length === 0) {
            specsContainer.innerHTML = `
                <div class="col-span-full bg-zinc-50 rounded-xl p-4 text-center border border-zinc-200 text-zinc-500 font-bold text-xs uppercase">
                    Nenhuma especificação técnica adicional cadastrada
                </div>
            `;
        } else {
            fields.forEach(f => {
                const item = document.createElement('div');
                item.className = "bg-zinc-50 p-2.5 rounded-xl border border-zinc-200 flex flex-col justify-center";
                item.innerHTML = `
                    <span class="text-[9.5px] font-bold uppercase text-zinc-500 tracking-wider truncate" title="${f.fullLabel || f.displayLabel}">${f.displayLabel || f.fullLabel}:</span>
                    <span class="text-[11px] font-extrabold uppercase text-zinc-900 truncate mt-0.5" title="${f.value}">${f.value || '---'}</span>
                `;
                specsContainer.appendChild(item);
            });
        }
    }

    modal.classList.remove('hidden');
};

window.closeAssetDetailsModal = function() {
    const modal = document.getElementById('asset-details-modal');
    if (modal) modal.classList.add('hidden');
};

window.renderAtivosView = renderAtivosView;

window.editingCompanyName = null;

window.openEditCompanyModal = function(compName) {
    if (!compName) return;
    const curUser = getCurrentUser();
    if (!canManageCompaniesAndAssets(curUser)) {
        window.showAlert('ACESSO RESTRITO: APENAS ADMINISTRADORES PODEM EDITAR EMPRESAS.', 'warning');
        return;
    }
    const comp = (companies || []).find(c => {
        const name = typeof c === 'string' ? c : (c?.name || "");
        return name.toLowerCase() === compName.toLowerCase();
    });
    if (!comp) return;

    window.openUnifiedRegistrationModal();
    window.editingCompanyName = compName;
    const typeSelect = document.getElementById('reg-type-select');
    if (typeSelect) {
        typeSelect.value = 'empresa';
        window.handleRegistrationTypeChange();
    }

    const cObj = typeof comp === 'string' ? { name: comp } : comp;
    if (document.getElementById('reg-empresa-name')) document.getElementById('reg-empresa-name').value = cObj.name || '';
    if (document.getElementById('reg-empresa-cnpj')) document.getElementById('reg-empresa-cnpj').value = cObj.cnpj || '';
    if (document.getElementById('reg-empresa-endereco')) document.getElementById('reg-empresa-endereco').value = cObj.endereco || '';
    if (document.getElementById('reg-empresa-numero')) document.getElementById('reg-empresa-numero').value = cObj.numero || '';
    if (document.getElementById('reg-empresa-bairro')) document.getElementById('reg-empresa-bairro').value = cObj.bairro || '';
    if (document.getElementById('reg-empresa-cep')) document.getElementById('reg-empresa-cep').value = cObj.cep || '';
    if (document.getElementById('reg-empresa-cidade')) document.getElementById('reg-empresa-cidade').value = cObj.cidade || '';
    if (document.getElementById('reg-empresa-estado')) document.getElementById('reg-empresa-estado').value = cObj.estado || '';
    if (document.getElementById('reg-empresa-referencia')) document.getElementById('reg-empresa-referencia').value = cObj.referencia || '';

    if (cObj.logo) {
        window.currentLogoBase64 = cObj.logo;
        const logoPreview = document.getElementById('logo-preview-container');
        if (logoPreview) logoPreview.innerHTML = `<img src="${cObj.logo}" class="w-full h-full object-contain" />`;
    }
};

window.openEditAssetModal = function(assetId, compName) {
    if (!assetId) return;
    const curUser = getCurrentUser();
    if (!canManageCompaniesAndAssets(curUser)) {
        window.showAlert('ACESSO RESTRITO: APENAS ADMINISTRADORES PODEM EDITAR ATIVOS.', 'warning');
        return;
    }
    window.openUnifiedRegistrationModal();
    window.editingCompanyName = null;
    const typeSelect = document.getElementById('reg-type-select');
    if (typeSelect) {
        typeSelect.value = 'edit-ativo';
        window.handleRegistrationTypeChange(true);
    }
    const selectEditEmpresa = document.getElementById('reg-edit-empresa');
    if (selectEditEmpresa && compName) {
        selectEditEmpresa.value = compName;
        window.updateEditAssetList();
    }
    const selectEditAtivo = document.getElementById('reg-edit-ativo-id');
    if (selectEditAtivo) {
        selectEditAtivo.value = assetId;
        window.loadAssetDataForEdit();
    }
};

// --- UNIFIED REGISTRATION ---

window.openUnifiedRegistrationModal = async function() {
    const curUser = getCurrentUser();
    if (!canManageCompaniesAndAssets(curUser)) {
        window.showAlert('ACESSO RESTRITO: APENAS ADMINISTRADORES PODEM CADASTRAR OU EDITAR EMPRESAS E ATIVOS.', 'warning');
        return;
    }
    window.editingCompanyName = null;
    const modal = document.getElementById('modal-unified-registration');
    const panel = modal.querySelector('.relative');
    const typeSelect = document.getElementById('reg-type-select');
    
    typeSelect.value = 'empresa';
    window.handleRegistrationTypeChange();
    
    // Fill company dropdowns
    const selectAtivo = document.getElementById('reg-ativo-empresa');
    const selectEditEmpresa = document.getElementById('reg-edit-empresa');
    const list = companies || [];
    const companyOptions = list.map(c => {
        const name = typeof c === 'string' ? c : (c?.name || "");
        return `<option value="${name}">${name.toUpperCase()}</option>`;
    }).join('');
    
    selectAtivo.innerHTML = companyOptions;
    selectEditEmpresa.innerHTML = `<option value="">SELECIONAR...</option>` + companyOptions;
    document.getElementById('reg-edit-ativo-id').innerHTML = `<option value="">SELECIONAR EMPRESA PRIMEIRO</option>`;

    // Popular templates de ativo
    const tplSelect = document.getElementById('reg-ativo-template-select');
    if (tplSelect) populateAssetTemplateDropdown(tplSelect);

    // Clear Empresa fields
    ['reg-empresa-name', 'reg-empresa-cnpj', 'reg-empresa-endereco', 'reg-empresa-numero', 'reg-empresa-bairro', 'reg-empresa-cep', 'reg-empresa-referencia', 'reg-empresa-cidade', 'reg-empresa-estado'].forEach(id => {
        document.getElementById(id).value = '';
    });
    document.getElementById('logo-preview-container').innerHTML = '<span class="material-symbols-outlined text-zinc-400">add_a_photo</span>';
    window.currentLogoBase64 = null;

    // Clear Ativo fields
    [
        'reg-ativo-id', 'reg-ativo-tipo', 'reg-ativo-local', 'reg-ativo-fabricante',
        'reg-ativo-capacidade-principal', 'reg-ativo-cabo-principal',
        'reg-ativo-capacidade-auxiliar', 'reg-ativo-cabo-auxiliar',
        'reg-ativo-altura-elevacao', 'reg-ativo-vao-ponte',
        'reg-ativo-tensao-alimentacao', 'reg-ativo-tensao-comando',
        'reg-ativo-alimentacao-equipamento',
        'reg-ativo-motor-elev-principal-alta', 'reg-ativo-motor-elev-principal-baixa',
        'reg-ativo-motor-elev-auxiliar-alta', 'reg-ativo-motor-elev-auxiliar-baixa',
        'reg-ativo-motor-direcao-carro', 'reg-ativo-motor-translacao-ponte'
    ].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.value = '';
            el.disabled = false;
        }
    });
    const initialTipoEl = document.getElementById('reg-ativo-tipo');
    if (initialTipoEl) initialTipoEl.value = 'PONTE ROLANTE VIGA DUPLA';

    window.currentAssetFotoBase64 = null;
    const fotoPreview = document.getElementById('ativo-foto-preview-container');
    if (fotoPreview) fotoPreview.innerHTML = '<span class="material-symbols-outlined text-on-surface-variant">add_a_photo</span>';
    document.getElementById('remove-ativo-foto-btn')?.classList.add('hidden');
    const fotoInput = document.getElementById('reg-ativo-foto');
    if (fotoInput) fotoInput.value = '';

    modal.classList.remove('hidden');
    setTimeout(() => {
        panel.classList.remove('opacity-0', 'scale-95');
        panel.classList.add('opacity-100', 'scale-100');
    }, 10);
};

window.handleAssetFotoPreview = function(event) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function(e) {
        const base64 = e.target.result;
        window.currentAssetFotoBase64 = base64;
        const previewContainer = document.getElementById('ativo-foto-preview-container');
        if (previewContainer) {
            previewContainer.innerHTML = `<img src="${base64}" class="w-full h-full object-cover" />`;
        }
        const removeBtn = document.getElementById('remove-ativo-foto-btn');
        if (removeBtn) removeBtn.classList.remove('hidden');
    };
    reader.readAsDataURL(file);
};

window.removeAssetFoto = function() {
    window.currentAssetFotoBase64 = "";
    const previewContainer = document.getElementById('ativo-foto-preview-container');
    if (previewContainer) {
        previewContainer.innerHTML = '<span class="material-symbols-outlined text-on-surface-variant">add_a_photo</span>';
    }
    const fileInput = document.getElementById('reg-ativo-foto');
    if (fileInput) fileInput.value = '';
    const removeBtn = document.getElementById('remove-ativo-foto-btn');
    if (removeBtn) removeBtn.classList.add('hidden');
};

window.handleRegistrationTypeChange = function(keepFields = false) {
    const type = document.getElementById('reg-type-select').value;
    const fieldsEmpresa = document.getElementById('reg-fields-empresa');
    const fieldsAtivo = document.getElementById('reg-fields-ativo');
    const editSelectors = document.getElementById('reg-edit-selectors');
    const empresaContainer = document.getElementById('reg-ativo-empresa-container');
    
    // Reset fields visibility
    fieldsEmpresa.classList.add('hidden');
    fieldsAtivo.classList.add('hidden');
    editSelectors.classList.add('hidden');
    empresaContainer.classList.remove('hidden');

    // Popula templates de ativos no select
    const tplSelect = document.getElementById('reg-ativo-template-select');
    if (tplSelect) populateAssetTemplateDropdown(tplSelect);

    function clearEmpresaFields() {
        ['reg-empresa-name', 'reg-empresa-cnpj', 'reg-empresa-endereco', 'reg-empresa-numero', 'reg-empresa-bairro', 'reg-empresa-cep', 'reg-empresa-referencia'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.value = '';
        });
        const preview = document.getElementById('logo-preview-container');
        if (preview) preview.innerHTML = '<span class="material-symbols-outlined text-zinc-400">add_a_photo</span>';
        window.currentLogoBase64 = null;
    }

    function clearAtivoFields() {
        [
            'reg-ativo-id', 'reg-ativo-tipo', 'reg-ativo-local', 'reg-ativo-fabricante',
            'reg-ativo-capacidade-principal', 'reg-ativo-cabo-principal',
            'reg-ativo-capacidade-auxiliar', 'reg-ativo-cabo-auxiliar',
            'reg-ativo-altura-elevacao', 'reg-ativo-vao-ponte',
            'reg-ativo-tensao-alimentacao', 'reg-ativo-tensao-comando',
            'reg-ativo-alimentacao-equipamento',
            'reg-ativo-motor-elev-principal-alta', 'reg-ativo-motor-elev-principal-baixa',
            'reg-ativo-motor-elev-auxiliar-alta', 'reg-ativo-motor-elev-auxiliar-baixa',
            'reg-ativo-motor-direcao-carro', 'reg-ativo-motor-translacao-ponte'
        ].forEach(id => {
            const el = document.getElementById(id);
            if (el) {
                el.value = '';
                el.disabled = false;
            }
        });
        const tipoEl = document.getElementById('reg-ativo-tipo');
        if (tipoEl) tipoEl.value = 'PONTE ROLANTE VIGA DUPLA';
        const dynamicWrapper = document.getElementById('reg-ativo-dynamic-fields-wrapper');
        const dynamicContainer = document.getElementById('reg-ativo-dynamic-fields');
        const defaultExtendedFields = document.getElementById('reg-ativo-default-extended-fields');
        if (defaultExtendedFields) defaultExtendedFields.classList.remove('hidden');
        if (dynamicWrapper) dynamicWrapper.classList.add('hidden');
        if (dynamicContainer) dynamicContainer.innerHTML = '';
        if (tplSelect) tplSelect.value = '';
        const tplDisplay = document.getElementById('reg-ativo-template-display');
        if (tplDisplay) tplDisplay.value = '';

        window.currentAssetFotoBase64 = null;
        const fotoPrev = document.getElementById('ativo-foto-preview-container');
        if (fotoPrev) fotoPrev.innerHTML = '<span class="material-symbols-outlined text-on-surface-variant">add_a_photo</span>';
        document.getElementById('remove-ativo-foto-btn')?.classList.add('hidden');
        const fInput = document.getElementById('reg-ativo-foto');
        if (fInput) fInput.value = '';
    }

    const btnCancel = document.getElementById('reg-btn-cancel');
    const btnSave = document.getElementById('reg-btn-save');
    if (btnCancel) {
        if (type === 'edit-ativo') {
            btnCancel.textContent = 'EXCLUIR';
            btnCancel.className = 'border border-outline bg-white text-[#1f1f1f] hover:bg-zinc-50 font-bold p-3.5 uppercase transition-all rounded-xl cursor-pointer text-center';
            btnCancel.onclick = () => window.deleteAssetFromModal();
        } else {
            btnCancel.textContent = 'CANCELAR';
            btnCancel.className = 'border border-outline bg-white text-on-surface-variant hover:bg-zinc-50 font-bold p-3.5 uppercase transition-all rounded-xl cursor-pointer text-center';
            btnCancel.onclick = () => window.closeUnifiedRegistrationModal();
        }
    }
    if (btnSave) {
        btnSave.textContent = 'SALVAR';
    }

    if (type === 'empresa') {
        fieldsEmpresa.classList.remove('hidden');
        if (!keepFields) clearEmpresaFields();
    } else if (type === 'ativo') {
        fieldsAtivo.classList.remove('hidden');
        const idInput = document.getElementById('reg-ativo-id');
        if (idInput) {
            idInput.readOnly = true;
            idInput.classList.add('bg-zinc-100', 'cursor-not-allowed');
        }

        const tplBadge = document.getElementById('reg-ativo-template-badge');
        const tplDisplay = document.getElementById('reg-ativo-template-display');
        const tplHelp = document.getElementById('reg-ativo-template-help');
        if (tplBadge) { tplBadge.classList.add('hidden'); tplBadge.classList.remove('flex'); }
        if (tplSelect) tplSelect.classList.remove('hidden');
        if (tplDisplay) tplDisplay.classList.add('hidden');
        if (tplHelp) tplHelp.textContent = 'Selecione um modelo de formulário para carregar os campos de ficha técnica do ativo.';

        if (!keepFields) {
            clearAtivoFields();
            // Preenche automaticamente o próximo ID sequencial
            reserveNextAssetId().then(res => {
                const idEl = document.getElementById('reg-ativo-id');
                if (idEl && (!idEl.value || idEl.value.trim() === '')) {
                    idEl.value = res.id;
                }
            }).catch(err => {
                console.warn('CRANE PRO: Erro ao obter próximo ID sequencial:', err);
            });
        }
    } else if (type === 'edit-ativo') {
        fieldsAtivo.classList.remove('hidden');
        editSelectors.classList.remove('hidden');
        empresaContainer.classList.add('hidden');
        const idInput = document.getElementById('reg-ativo-id');
        if (idInput) {
            idInput.readOnly = true;
            idInput.classList.add('bg-zinc-100', 'cursor-not-allowed');
        }

        const tplBadge = document.getElementById('reg-ativo-template-badge');
        const tplDisplay = document.getElementById('reg-ativo-template-display');
        const tplHelp = document.getElementById('reg-ativo-template-help');
        if (tplBadge) { tplBadge.classList.remove('hidden'); tplBadge.classList.add('flex'); }
        if (tplSelect) tplSelect.classList.add('hidden');
        if (tplDisplay) tplDisplay.classList.remove('hidden');
        if (tplHelp) tplHelp.textContent = 'Modelo de ficha técnica vinculado automaticamente a este ativo.';
        
        if (!keepFields) {
            const selectEditEmpresa = document.getElementById('reg-edit-empresa');
            if (selectEditEmpresa) selectEditEmpresa.value = '';
            const selectEditAtivo = document.getElementById('reg-edit-ativo-id');
            if (selectEditAtivo) selectEditAtivo.innerHTML = '<option value="">SELECIONAR EMPRESA PRIMEIRO</option>';
            clearAtivoFields();
        }
    }
};

window.getAssetTemplateById = getAssetTemplateById;
window.getAssetTemplateByTypeOrName = getAssetTemplateByTypeOrName;

function renderDynamicFieldInputs(customFields, prefilledValues, container) {
    container.innerHTML = '';
    customFields.forEach(f => {
        const fieldDiv = document.createElement('div');
        fieldDiv.className = 'space-y-stack_sm';
        const fieldId = f.id || `cf_${(f.label || '').toLowerCase().replace(/[^a-z0-9]/g, '_')}`;
        
        let val = '';
        if (prefilledValues && typeof prefilledValues === 'object') {
            if (prefilledValues[fieldId] !== undefined) {
                val = prefilledValues[fieldId];
            } else if (f.label) {
                const labelKey = Object.keys(prefilledValues).find(k => k.toLowerCase() === f.label.toLowerCase() || k.toLowerCase().replace(/[^a-z0-9]/g, '_') === fieldId);
                if (labelKey && prefilledValues[labelKey] !== undefined) val = prefilledValues[labelKey];
            }

            // Fallback para campos canônicos do ativo caso não mapeados por ID explícito
            if (val === '' || val === undefined || val === null) {
                const normLabel = (f.label || '').toLowerCase();
                const normId = String(fieldId).toLowerCase();
                const check = (term) => normId.includes(term) || normLabel.includes(term);

                if (check('capacidade') && !check('auxiliar')) {
                    val = prefilledValues.capacidade || prefilledValues.capacidadePrincipal || prefilledValues.cf_2_cap_principal || '';
                } else if (check('capacidade') && check('auxiliar')) {
                    val = prefilledValues.capacidadeAuxiliar || prefilledValues.capacidadeauxiliar || prefilledValues.cf_4_cap_auxiliar || '';
                } else if (check('vao')) {
                    val = prefilledValues.vao || prefilledValues.vaoPonte || prefilledValues.cf_7_vao_ponte || '';
                } else if (check('altura')) {
                    val = prefilledValues.altura || prefilledValues.alturaElevacao || prefilledValues.cf_6_altura_elevacao || '';
                }
            }
        }

        let inputHtml = '';
        if (f.type === 'number') {
            inputHtml = `
                <input type="number" step="any" data-field-id="${fieldId}" value="${val}" class="reg-dynamic-field-input w-full bg-surface-container-low border border-outline py-2.5 px-4 text-body-md font-bold uppercase text-on-surface focus:ring-2 focus:ring-primary outline-none transition-all rounded-xl" placeholder="0.00">
            `;
        } else if (f.type === 'date') {
            inputHtml = `
                <input type="date" data-field-id="${fieldId}" value="${val}" class="reg-dynamic-field-input w-full bg-surface-container-low border border-outline py-2.5 px-4 text-body-md font-bold uppercase text-on-surface focus:ring-2 focus:ring-primary outline-none transition-all rounded-xl">
            `;
        } else {
            inputHtml = `
                <input type="text" data-field-id="${fieldId}" value="${val}" class="reg-dynamic-field-input w-full bg-surface-container-low border border-outline py-2.5 px-4 text-body-md font-bold uppercase text-on-surface focus:ring-2 focus:ring-primary outline-none transition-all rounded-xl" placeholder="PREENCHA...">
            `;
        }

        const cleanLabel = (f.label || '')
            .replace(/CAPACIDADE DE PESO PRINCIPAL/gi, 'CAPACIDADE PRINCIPAL')
            .replace(/CAPACIDADE DE PESO AUXILIAR/gi, 'CAPACIDADE AUXILIAR')
            .replace(/VÃO DA PONTE/gi, 'VÃO');

        fieldDiv.innerHTML = `
            <label class="text-label-md text-on-surface-variant uppercase font-bold">${cleanLabel}</label>
            ${inputHtml}
        `;
        container.appendChild(fieldDiv);
    });
}

window.handleAssetTemplateChange = function(prefilledValues = null) {
    const templateSelect = document.getElementById('reg-ativo-template-select');
    const templateId = templateSelect ? templateSelect.value : '';
    const wrapper = document.getElementById('reg-ativo-dynamic-fields-wrapper');
    const container = document.getElementById('reg-ativo-dynamic-fields');
    const defaultExtendedFields = document.getElementById('reg-ativo-default-extended-fields');
    const tipoInput = document.getElementById('reg-ativo-tipo');
    const isEditMode = document.getElementById('reg-type-select')?.value === 'edit-ativo';
    
    if (!wrapper || !container) return;

    // Em modo de edição, o tipo do ativo no campo #reg-ativo-tipo é a referência de verdade
    const activeType = isEditMode
        ? (tipoInput?.value || '').trim().toUpperCase()
        : '';

    let tpl = templateId ? getAssetTemplateById(templateId) : null;

    // Se não encontrou modelo por templateId em modo de edição, resolve pelo tipo real
    if (!tpl && isEditMode && activeType) {
        tpl = getAssetTemplateByTypeOrName(activeType);
    }

    // Se estamos cadastrando um NOVO ativo, atualiza o tipoInput conforme modelo selecionado
    if (!isEditMode && tipoInput) {
        if (tpl) {
            tipoInput.value = (tpl.nome || tpl.tipoEquipamento || '').toUpperCase();
        } else {
            tipoInput.value = 'PONTE ROLANTE VIGA DUPLA';
        }
    }

    // Regra estrita: os campos visíveis correspondem exclusivamente ao modelo do ativo.
    // Modelos criados pelo usuário (mesmo que tenham "PONTE" no nome) NUNCA herdam os 14 campos legados.
    const isUserTemplate = Boolean(tpl && !tpl.isSystemDefault && String(tpl.id) !== SYSTEM_ASSET_TEMPLATE_ID);

    if (isUserTemplate) {
        if (defaultExtendedFields) defaultExtendedFields.classList.add('hidden');

        const customFields = Array.isArray(tpl.customFields) ? tpl.customFields : [];
        if (customFields.length > 0) {
            renderDynamicFieldInputs(customFields, prefilledValues, container);
            wrapper.classList.remove('hidden');
        } else {
            wrapper.classList.add('hidden');
            container.innerHTML = '';
        }
    } else {
        // Modelo padrão do sistema (PONTE ROLANTE VIGA DUPLA): exibe os 14 campos padrão
        if (defaultExtendedFields) defaultExtendedFields.classList.remove('hidden');
        wrapper.classList.add('hidden');
        container.innerHTML = '';
    }
};

window.deleteAssetFromModal = function() {
    const assetId = document.getElementById('reg-edit-ativo-id').value;
    if (!assetId) {
        return window.showAlert('SELECIONE UM ATIVO PARA EXCLUIR.', 'warning');
    }
    
    window.showAlert(`DESEJA EXCLUIR O ATIVO "${assetId}" E TODOS OS SEUS EVENTOS E HISTÓRICOS?`, 'warning', () => {
        // Exclui o ativo do banco de dados na nuvem (Supabase)
        deleteAssetFromCloud(assetId);

        // 1. Remove from allAssetsList
        const newAllAssets = allAssetsList.filter(a => a.id !== assetId);
        setAllAssetsList(newAllAssets);
        
        // 2. Remove from assets (dashboard list)
        assets = assets.filter(a => a.id !== assetId);
        setStoredData('crane_assets', assets);
        
        // 3. Remove from events (calendar events)
        const eventsToDelete = events.filter(ev => ev.id === assetId || ev.equipamento === assetId);
        events = events.filter(ev => ev.id !== assetId && ev.equipamento !== assetId);
        updateArrayInPlace(eventsList, events);
        setStoredData('crane_events', events, false);
        eventsToDelete.forEach(ev => deleteEventFromCloud(ev.id));
        
        // 4. Remove from openOrders
        const ordersToDelete = openOrders.filter(order => order.equipamentoId === assetId || order.equipamento === assetId);
        setOpenOrders(openOrders.filter(order => order.equipamentoId !== assetId && order.equipamento !== assetId));
        ordersToDelete.forEach(ord => deleteOrderFromCloud(ord.id));
        
        // 5. Remove from finalizedReports
        const reportsToDelete = finalizedReports.filter(rep => rep.equipamentoId === assetId || rep.equipamento === assetId);
        setFinalizedReports(finalizedReports.filter(rep => rep.equipamentoId !== assetId && rep.equipamento !== assetId));
        reportsToDelete.forEach(rep => deleteReportFromCloud(rep.id));
        
        // Close modal and refresh UI
        window.closeUnifiedRegistrationModal();
        renderCompanies();
        renderAssets();
        if (currentView === 'assets') renderAtivosView();
        window.renderCalendar();
        
        window.showAlert('ATIVO EXCLUÍDO COM SUCESSO.', 'success');
    });
};

window.updateEditAssetList = function() {
    const empresa = document.getElementById('reg-edit-empresa').value;
    const selectAtivo = document.getElementById('reg-edit-ativo-id');
    
    // Reseta foto e visualização anterior
    window.currentAssetFotoBase64 = null;
    const fotoPreview = document.getElementById('ativo-foto-preview-container');
    const removeFotoBtn = document.getElementById('remove-ativo-foto-btn');
    if (fotoPreview) fotoPreview.innerHTML = '<span class="material-symbols-outlined text-on-surface-variant">add_a_photo</span>';
    if (removeFotoBtn) removeFotoBtn.classList.add('hidden');

    if (!empresa) {
        selectAtivo.innerHTML = `<option value="">SELECIONAR EMPRESA PRIMEIRO</option>`;
        return;
    }

    const filtered = allAssetsList
        .filter(a => a.empresa && empresa && a.empresa.toLowerCase() === empresa.toLowerCase())
        .sort((a, b) => (a.id || '').localeCompare(b.id || '', 'pt-BR', { numeric: true, sensitivity: 'base' }));
    if (filtered.length === 0) {
        selectAtivo.innerHTML = `<option value="">NENHUM ATIVO ENCONTRADO</option>`;
    } else {
        selectAtivo.innerHTML = `<option value="">SELECIONAR ATIVO...</option>` + 
            filtered.map(a => `<option value="${a.id}">${a.id} - ${(a.nome || a.tipo || '').toUpperCase()}</option>`).join('');
    }
};

window.loadAssetDataForEdit = function() {
    const id = document.getElementById('reg-edit-ativo-id').value;
    const fotoPreview = document.getElementById('ativo-foto-preview-container');
    const removeFotoBtn = document.getElementById('remove-ativo-foto-btn');

    if (!id) {
        window.currentAssetFotoBase64 = null;
        if (fotoPreview) fotoPreview.innerHTML = '<span class="material-symbols-outlined text-on-surface-variant">add_a_photo</span>';
        if (removeFotoBtn) removeFotoBtn.classList.add('hidden');
        return;
    }

    const asset = allAssetsList.find(a => a.id === id);
    if (asset) {
        document.getElementById('reg-ativo-id').value = asset.id || '';
        document.getElementById('reg-ativo-tipo').value = (asset.tipo || asset.nome || "").toUpperCase();
        document.getElementById('reg-ativo-local').value = (asset.local || "").toUpperCase();
        document.getElementById('reg-ativo-fabricante').value = (asset.fabricante || "").toUpperCase();
        
        // Foto do Ativo
        window.currentAssetFotoBase64 = asset.foto || asset.photo || asset.imagemUrl || null;
        const fotoPreview = document.getElementById('ativo-foto-preview-container');
        const removeFotoBtn = document.getElementById('remove-ativo-foto-btn');
        if (fotoPreview) {
            if (window.currentAssetFotoBase64) {
                fotoPreview.innerHTML = `<img src="${window.currentAssetFotoBase64}" class="w-full h-full object-cover" />`;
                if (removeFotoBtn) removeFotoBtn.classList.remove('hidden');
            } else {
                fotoPreview.innerHTML = '<span class="material-symbols-outlined text-on-surface-variant">add_a_photo</span>';
                if (removeFotoBtn) removeFotoBtn.classList.add('hidden');
            }
        }

        // Preenche campos técnicos preservando texto digitado
        document.getElementById('reg-ativo-capacidade-principal').value = asset.capacidade || asset.capacidadePrincipal || "";
        document.getElementById('reg-ativo-cabo-principal').value = asset.caboPrincipal || asset.caboprincipal || '';
        document.getElementById('reg-ativo-capacidade-auxiliar').value = asset.capacidadeAuxiliar || asset.capacidadeauxiliar || "";
        document.getElementById('reg-ativo-cabo-auxiliar').value = asset.caboAuxiliar || asset.caboauxiliar || '';
        document.getElementById('reg-ativo-altura-elevacao').value = asset.altura || asset.alturaElevacao || "";
        document.getElementById('reg-ativo-vao-ponte').value = asset.vao || asset.vaoPonte || "";
        
        document.getElementById('reg-ativo-tensao-alimentacao').value = asset.tensaoAlimentacao || asset.tensaoalimentacao || '';
        document.getElementById('reg-ativo-tensao-comando').value = asset.tensaoComando || asset.tensaocomando || '';
        document.getElementById('reg-ativo-alimentacao-equipamento').value = asset.alimentacaoEquipamento || asset.alimentacaoequipamento || '';
        document.getElementById('reg-ativo-motor-elev-principal-alta').value = asset.motorElevPrincipalAlta || asset.motorelevprincipalalta || '';
        document.getElementById('reg-ativo-motor-elev-principal-baixa').value = asset.motorElevPrincipalBaixa || asset.motorelevprincipalbaixa || '';
        document.getElementById('reg-ativo-motor-elev-auxiliar-alta').value = asset.motorElevAuxiliarAlta || asset.motorelevauxiliaralta || '';
        document.getElementById('reg-ativo-motor-elev-auxiliar-baixa').value = asset.motorElevAuxiliarBaixa || asset.motorelevauxiliarbaixa || '';
        document.getElementById('reg-ativo-motor-direcao-carro').value = asset.motorDirecaoCarro || asset.motordirecaocarro || '';
        document.getElementById('reg-ativo-motor-translacao-ponte').value = asset.motorTranslacaoPonte || asset.motortranslacaoponte || '';

        // Carrega template de ativo e campos customizados com integridade referencial estrita
        const tplSelect = document.getElementById('reg-ativo-template-select');
        const tplDisplay = document.getElementById('reg-ativo-template-display');
        const realTipo = (asset.tipo || asset.nome || "").trim().toUpperCase();

        if (tplSelect || tplDisplay) {
            let targetTemplate = null;
            const existingTplId = asset.template_id || asset.templateId;
            if (existingTplId) {
                const candidate = getAssetTemplateById(existingTplId);
                if (candidate) {
                    const cName = (candidate.nome || '').trim().toUpperCase();
                    const cType = (candidate.tipoEquipamento || '').trim().toUpperCase();
                    const isPonteAsset = realTipo.includes('PONTE');
                    const isPonteCandidate = cName.includes('PONTE') || cType.includes('PONTE') || String(candidate.id) === SYSTEM_ASSET_TEMPLATE_ID;

                    if (isPonteAsset && isPonteCandidate) {
                        targetTemplate = candidate;
                    } else if (!isPonteAsset && !isPonteCandidate && (cName === realTipo || cType === realTipo || realTipo.includes(cName) || cName.includes(realTipo))) {
                        targetTemplate = candidate;
                    }
                }
            }

            // Se não havia template_id ou se o template_id do banco era divergente/incompatível:
            if (!targetTemplate) {
                targetTemplate = getAssetTemplateByTypeOrName(realTipo);
            }

            // Se for Ponte Rolante e não tiver modelo customizado de ponte:
            if (!targetTemplate && realTipo.includes('PONTE')) {
                targetTemplate = SYSTEM_ASSET_TEMPLATE;
            }

            // Garante integridade referencial permanente: o ativo sempre aponta para seu template_id
            if (targetTemplate) {
                asset.template_id = targetTemplate.id;
                asset.template_name = targetTemplate.nome || targetTemplate.tipoEquipamento;
            }

            const targetTemplateId = targetTemplate ? targetTemplate.id : '';
            const templateDisplayName = (targetTemplate?.nome || targetTemplate?.tipoEquipamento || realTipo).toUpperCase();

            if (tplDisplay) {
                tplDisplay.value = templateDisplayName;
            }

            if (tplSelect) {
                populateAssetTemplateDropdown(tplSelect, targetTemplateId);
                tplSelect.value = targetTemplateId || '';
            }

            // Aciona renderização de campos dinâmicos do modelo com valores preenchidos
            window.handleAssetTemplateChange({ ...(asset.custom_fields || asset.customFields || {}), ...asset });

            // Garante que o tipo real do ativo nunca seja sobrescrito no input
            const tipoInput = document.getElementById('reg-ativo-tipo');
            if (tipoInput) {
                tipoInput.value = realTipo;
            }
        }
    }
};

window.saveUnifiedRegistration = async function() {
    const type = document.getElementById('reg-type-select').value;

    if (type === 'empresa') {
        const name = document.getElementById('reg-empresa-name').value.trim();
        const cnpj = document.getElementById('reg-empresa-cnpj').value.trim();
        const endereco = document.getElementById('reg-empresa-endereco').value.trim();
        const numero = document.getElementById('reg-empresa-numero').value.trim();
        const bairro = document.getElementById('reg-empresa-bairro').value.trim();
        const cep = document.getElementById('reg-empresa-cep').value.trim();
        const cidade = document.getElementById('reg-empresa-cidade').value.trim().toUpperCase();
        const estado = document.getElementById('reg-empresa-estado').value.trim().toUpperCase();
        const referencia = document.getElementById('reg-empresa-referencia').value.trim();
        const logo = window.currentLogoBase64 || "";

        if (!name) return window.showAlert('O NOME DA EMPRESA É OBRIGATÓRIO.', 'warning');

        if (window.editingCompanyName) {
            const editIdx = companies.findIndex(c => {
                const cName = typeof c === 'string' ? c : (c?.name || "");
                return cName.toLowerCase() === window.editingCompanyName.toLowerCase();
            });
            if (editIdx !== -1) {
                const oldComp = typeof companies[editIdx] === 'string' ? { name: companies[editIdx] } : companies[editIdx];
                const updatedComp = {
                    ...oldComp,
                    name,
                    cnpj,
                    endereco,
                    numero,
                    bairro,
                    cep,
                    cidade,
                    estado,
                    referencia,
                    logo: logo || oldComp.logo || ""
                };
                const newComps = [...companies];
                newComps[editIdx] = updatedComp;
                setCompanies(newComps);
                selectedCompany = name;
                window.editingCompanyName = null;
                window.showAlert('DADOS DA EMPRESA ATUALIZADOS COM SUCESSO!', 'success');
                const modal = document.getElementById('modal-unified-registration');
                if (modal) modal.classList.add('hidden');
                renderAtivosView();
                return;
            }
        }

        let isCloudCompConflict = false;
        if (isSupabaseConfigured) {
            try {
                const client = getActiveSupabase();
                if (client) {
                    const { data: cloudComps } = await client.from('companies').select('name, cnpj');
                    if (Array.isArray(cloudComps)) {
                        isCloudCompConflict = cloudComps.some(cc => {
                            const matchName = cc.name && cc.name.trim().toLowerCase() === name.toLowerCase();
                            const matchCnpj = cnpj && cc.cnpj && cc.cnpj.replace(/\D+/g, '') !== '' && cc.cnpj.replace(/\D+/g, '') === cnpj.replace(/\D+/g, '');
                            return matchName || matchCnpj;
                        });
                    }
                }
            } catch (e) {
                console.warn('CRANE PRO: Erro ao checar duplicidade de empresa na nuvem:', e);
            }
        }

        const existingComp = companies.find(c => {
            const cName = typeof c === 'string' ? c : (c?.name || "");
            const cCnpj = typeof c === 'object' && c?.cnpj ? c.cnpj.replace(/\D+/g, '') : '';
            const matchName = cName.toLowerCase() === name.toLowerCase();
            const matchCnpj = cnpj && cCnpj && cCnpj === cnpj.replace(/\D+/g, '');
            return matchName || matchCnpj;
        });

        if (existingComp || isCloudCompConflict) {
            return window.showAlert(`⚠️ A EMPRESA "${name.toUpperCase()}" (OU CNPJ INFORMADO) JÁ ESTÁ CADASTRADA. CASO DESEJE ALTERAR SEUS DADOS, UTILIZE A OPÇÃO EDITAR.`, 'warning');
        }

        const id = 'comp_' + (cnpj ? cnpj.replace(/\D+/g, '') : (Date.now() + '_' + name.toLowerCase().replace(/\W+/g, '_')));
        const newCompany = { id, name, cnpj, endereco, numero, bairro, cep, cidade, estado, referencia, logo };
        setCompanies([...companies, newCompany]);
        selectedCompany = name;
        
        window.showAlert('NOVA EMPRESA CADASTRADA COM SUCESSO!', 'success');
    } else {
        // Lógica para Novo Ativo OU Edição de Ativo
        const isEdit = type === 'edit-ativo';
        const oldId = isEdit ? document.getElementById('reg-edit-ativo-id').value : null;
        if (isEdit && !oldId) return window.showAlert('SELECIONE O ATIVO A SER EDITADO.', 'warning');
        const empresa = isEdit ? document.getElementById('reg-edit-empresa').value : document.getElementById('reg-ativo-empresa').value;
        let id = document.getElementById('reg-ativo-id').value.trim();
        const tipo = document.getElementById('reg-ativo-tipo').value.trim();
        const local = document.getElementById('reg-ativo-local').value.trim();
        const fabricante = document.getElementById('reg-ativo-fabricante').value.trim();

        const capPrincipalRaw = document.getElementById('reg-ativo-capacidade-principal').value.trim();
        const caboPrincipal = document.getElementById('reg-ativo-cabo-principal').value.trim();
        const capAuxiliarRaw = document.getElementById('reg-ativo-capacidade-auxiliar').value.trim();
        const caboAuxiliar = document.getElementById('reg-ativo-cabo-auxiliar').value.trim();
        const alturaRaw = document.getElementById('reg-ativo-altura-elevacao').value.trim();
        const vaoRaw = document.getElementById('reg-ativo-vao-ponte').value.trim();
        
        const tensaoAlimentacao = document.getElementById('reg-ativo-tensao-alimentacao').value.trim();
        const tensaoComando = document.getElementById('reg-ativo-tensao-comando').value.trim();
        const alimentacaoEquipamento = document.getElementById('reg-ativo-alimentacao-equipamento').value.trim();
        const motorElevPrincipalAlta = document.getElementById('reg-ativo-motor-elev-principal-alta').value.trim();
        const motorElevPrincipalBaixa = document.getElementById('reg-ativo-motor-elev-principal-baixa').value.trim();
        const motorElevAuxiliarAlta = document.getElementById('reg-ativo-motor-elev-auxiliar-alta').value.trim();
        const motorElevAuxiliarBaixa = document.getElementById('reg-ativo-motor-elev-auxiliar-baixa').value.trim();
        const motorDirecaoCarro = document.getElementById('reg-ativo-motor-direcao-carro').value.trim();
        const motorTranslacaoPonte = document.getElementById('reg-ativo-motor-translacao-ponte').value.trim();

        if (!empresa || !id || !tipo) return window.showAlert('PREENCHA TODOS OS CAMPOS OBRIGATÓRIOS.', 'warning');

        // Bloqueio rigoroso contra duplicidade de ID na criação de novo ativo (Local + Nuvem em Tempo Real)
        if (!isEdit) {
            let finalId = id;
            let isCollision = false;
            let occupyingEmpresa = '';
            let occupyingEquip = '';

            const checkMatch = (asset) => {
                if (!asset || !asset.id) return false;
                const parseA = parseAssetSequenceNumber(asset.id);
                const parseCurr = parseAssetSequenceNumber(finalId);
                if (parseA && parseCurr && parseA === parseCurr) return true;
                return String(asset.id).trim().toUpperCase() === String(finalId).trim().toUpperCase();
            };

            // 1. Checagem em memória local
            const localExisting = allAssetsList.find(checkMatch);
            if (localExisting) {
                isCollision = true;
                occupyingEmpresa = localExisting.empresa || '';
                occupyingEquip = localExisting.nome || localExisting.tipo || '';
            }

            // 2. Checagem remota em tempo real no Supabase (evita colisão entre usuários simultâneos)
            if (!isCollision && isSupabaseConfigured) {
                try {
                    const client = getActiveSupabase();
                    if (client) {
                        const { data: cloudAssets } = await client.from('all_assets').select('id, empresa, nome, tipo');
                        if (Array.isArray(cloudAssets)) {
                            const cloudExisting = cloudAssets.find(checkMatch);
                            if (cloudExisting) {
                                isCollision = true;
                                occupyingEmpresa = cloudExisting.empresa || '';
                                occupyingEquip = cloudExisting.nome || cloudExisting.tipo || '';
                            }
                        }
                    }
                } catch (err) {
                    console.warn('CRANE PRO: Falha ao verificar colisão remota de ativo:', err);
                }
            }

            if (isCollision) {
                // Aloca automaticamente o próximo ID livre na sequência global
                const res = await reserveNextAssetId();
                if (res && res.id && res.id !== finalId) {
                    const oldRequestedId = finalId;
                    finalId = res.id;
                    const idInputEl = document.getElementById('reg-ativo-id');
                    if (idInputEl) idInputEl.value = finalId;
                    console.log(`CRANE PRO: ID "${oldRequestedId}" já ocupado por "${occupyingEmpresa}". Alocado automaticamente novo ID: "${finalId}"`);
                    window.showAlert(`O ID "${oldRequestedId}" foi registrado simultaneamente por outro usuário. O equipamento foi registrado com o ID sequencial "${finalId}".`, 'info');
                } else {
                    return window.showAlert(`⚠️ O ID "${id}" JÁ ESTÁ CADASTRADO PARA O EQUIPAMENTO "${occupyingEquip.toUpperCase()}" DA EMPRESA "${occupyingEmpresa.toUpperCase()}".`, 'warning');
                }
            }
            id = finalId;
        }

        // Valores técnicos conforme digitados pelo usuário (sem sufixos automáticos)
        const capacidade = capPrincipalRaw || "";
        const vao = vaoRaw || "";
        const altura = alturaRaw || "";
        const capacidadeAuxiliar = capAuxiliarRaw || "";

        // Coleta campos customizados do template com garantia de vínculo estrito
        const templateSelect = document.getElementById('reg-ativo-template-select');
        let selectedTemplateId = templateSelect ? templateSelect.value : null;
        let selectedTemplate = selectedTemplateId ? getAssetTemplateById(selectedTemplateId) : null;
        
        // Se não selecionado ou em modo edição sem dropdown ativo, vincula automaticamente pelo tipo do equipamento
        if (!selectedTemplate) {
            selectedTemplate = getAssetTemplateByTypeOrName(tipo);
        }
        
        const customFields = {};
        const dynamicInputs = document.querySelectorAll('.reg-dynamic-field-input');
        dynamicInputs.forEach(input => {
            const fId = input.getAttribute('data-field-id');
            if (fId) {
                customFields[fId] = input.value;
            }
        });

        const searchId = (isEdit && oldId) ? oldId : id;
        const existingAsset = allAssetsList.find(a => (isEdit && oldId ? a.id === oldId : a.id === id) && (!a.empresa || !empresa || a.empresa.toLowerCase() === empresa.toLowerCase()))
            || allAssetsList.find(a => a.id === searchId);
        const fotoVal = window.currentAssetFotoBase64 !== null
            ? window.currentAssetFotoBase64
            : (existingAsset?.foto || existingAsset?.photo || existingAsset?.imagemUrl || existingAsset?.custom_fields?.foto || "");

        // Sincroniza campos dinâmicos preenchidos no template para as propriedades base do ativo
        let resolvedCapacidade = capPrincipalRaw || "";
        let resolvedVao = vaoRaw || "";
        let resolvedAltura = alturaRaw || "";
        let resolvedCapAux = capAuxiliarRaw || "";

        if (dynamicInputs.length > 0) {
            dynamicInputs.forEach(input => {
                const fId = input.getAttribute('data-field-id') || '';
                const fVal = input.value.trim();
                if (!fVal) return;
                const normId = fId.toLowerCase();
                const parentDiv = input.closest('div');
                const labelText = parentDiv ? (parentDiv.querySelector('label')?.textContent || '').toLowerCase() : '';
                const check = (term) => normId.includes(term) || labelText.includes(term);

                if (check('capacidade') && !check('auxiliar')) resolvedCapacidade = fVal;
                else if (check('capacidade') && check('auxiliar')) resolvedCapAux = fVal;
                else if (check('vao')) resolvedVao = fVal;
                else if (check('altura')) resolvedAltura = fVal;
            });
        }

        const baseAsset = { 
            id, empresa, nome: tipo, tipo, local, fabricante,
            capacidade: resolvedCapacidade, caboPrincipal, capacidadeAuxiliar: resolvedCapAux, caboAuxiliar,
            altura: resolvedAltura, vao: resolvedVao, tensaoAlimentacao, tensaoComando, alimentacaoEquipamento,
            motorElevPrincipalAlta, motorElevPrincipalBaixa, motorElevAuxiliarAlta, motorElevAuxiliarBaixa,
            motorDirecaoCarro, motorTranslacaoPonte,
            foto: fotoVal
        };

        const assetData = prepareAssetPayload(baseAsset, selectedTemplate, customFields, false);
        assetData.foto = fotoVal;
        if (window.currentAssetFotoBase64 === "") {
            assetData._photoRemoved = true;
        }
        if (assetData.custom_fields) {
            assetData.custom_fields.foto = fotoVal;
        }

        // 1. Lista Técnica Principal
        const existingIdx = allAssetsList.findIndex(a => (isEdit && oldId ? a.id === oldId : a.id === id) && (!a.empresa || !empresa || a.empresa.toLowerCase() === empresa.toLowerCase()));
        if (existingIdx !== -1) {
            allAssetsList[existingIdx] = assetData;
            setAllAssetsList(allAssetsList);
        } else {
            setAllAssetsList([...allAssetsList, assetData]);
        }

        // 2. Sincronização com Dashboard (Gestão Operacional)
        // Atualiza tanto o array 'assets' quanto o array 'events'
        const dashIdx = assets.findIndex(a => a.id === searchId && (!a.empresa || !empresa || a.empresa.toLowerCase() === empresa.toLowerCase()));
        if (dashIdx !== -1) {
            assets[dashIdx] = { ...assets[dashIdx], id: id, empresa, local, tipo, foto: fotoVal };
        } else {
            assets.push({ id, empresa, local, tipo, foto: fotoVal, data: new Date().toISOString().split('T')[0] });
        }
        
        // Sincronizar também os eventos existentes mantendo seus IDs únicos
        events.forEach((ev, idx) => {
            const isMatch = (String(ev.equipamento || ev.id || '').trim().toUpperCase() === String(searchId || '').trim().toUpperCase() ||
                            String(ev.id || '').startsWith(`${searchId}-`)) &&
                            (!ev.empresa || !empresa || ev.empresa.toLowerCase() === empresa.toLowerCase());
            if (isMatch) {
                const newId = (oldId && oldId !== id && ev.id && ev.id.startsWith(`${oldId}-`))
                    ? ev.id.replace(oldId, id)
                    : ev.id;
                events[idx] = { 
                    ...events[idx], 
                    id: newId, 
                    equipamento: id, 
                    empresa, 
                    local, 
                    tipo, 
                    foto: fotoVal 
                };
            }
        });

        // Sincronizar ordens de serviço em aberto (rascunhos)
        if (isEdit && oldId) {
            if (oldId !== id) {
                // Se o ativo possuir laudos finalizados, impede a alteração de ID
                const hasFinalizedReports = finalizedReports.some(rep => rep.equipamentoId === oldId || rep.equipamento === oldId);
                if (hasFinalizedReports) {
                    return window.showAlert('O ID DO EQUIPAMENTO NÃO PODE SER ALTERADO POIS JÁ POSSUI LAUDOS FINALIZADOS EMITIDOS.', 'warning');
                }
                // Se não possuir laudos, exclui o ID antigo no Supabase
                deleteAssetFromCloud(oldId);
            }

            setOpenOrders(openOrders.map(order => {
                if (order.equipamentoId === oldId || order.equipamento === oldId) {
                    return { ...order, equipamentoId: id, equipamento: id, empresa, tipo };
                }
                return order;
            }));
            
            // Laudos finalizados são pericialmente imutáveis e jamais devem ser alterados
        }

        if (empresa) {
            selectedCompany = empresa;
        }

        setStoredData('crane_assets', assets);
        setStoredData('crane_events', events, false);
        
        window.showAlert(isEdit ? 'ATIVO ATUALIZADO COM SUCESSO!' : 'NOVO ATIVO CADASTRADO COM SUCESSO!', 'success');
    }

    window.closeUnifiedRegistrationModal();
    renderCompanies();
    renderAssets();
    if (currentView === 'assets') renderAtivosView();
    window.renderCalendar();
};

window.closeUnifiedRegistrationModal = function() {
    if (currentAssetLockKey) {
        releaseLock(currentAssetLockKey);
        currentAssetLockKey = null;
    }
    document.getElementById('modal-unified-registration')?.classList.add('hidden');
};

let currentCompanyLockKey = null;

window.openEditCompanyModal = async function(companyName) {
    const lockKey = `company:${companyName}`;
    const lockRes = await acquireLock(lockKey);
    if (!lockRes.success) {
        window.showAlert(`🔒 REGISTRO EM MODO EDIÇÃO POR "${lockRes.lockedBy.toUpperCase()}". AGUARDE A CONCLUSÃO.`, 'warning');
        return;
    }
    if (currentCompanyLockKey && currentCompanyLockKey !== lockKey) {
        releaseLock(currentCompanyLockKey);
    }
    currentCompanyLockKey = lockKey;

    const modal = document.getElementById('modal-edit-company');
    const panel = modal.querySelector('.relative');
    const deleteBtn = document.getElementById('btn-delete-company-sidebar');
    
    // Encontra o objeto da empresa correspondente
    const companyObj = (companies || []).find(c => {
        const name = typeof c === 'string' ? c : (c?.name || "");
        return name.toLowerCase() === companyName.toLowerCase();
    }) || { name: companyName };

    const compId = companyObj.id || ('comp_' + (companyObj.cnpj ? String(companyObj.cnpj).replace(/\D+/g, '') : companyName.toLowerCase().replace(/\W+/g, '_')));

    const idInput = document.getElementById('edit-company-id-input');
    const oldNameInput = document.getElementById('edit-company-old-name-input');
    if (idInput) idInput.value = compId;
    if (oldNameInput) oldNameInput.value = companyObj.name || companyName;

    document.getElementById('edit-company-name-input').value = (companyObj.name || "").toUpperCase();
    document.getElementById('edit-company-cnpj-input').value = companyObj.cnpj || "";
    document.getElementById('edit-company-endereco-input').value = (companyObj.endereco || "").toUpperCase();
    document.getElementById('edit-company-numero-input').value = (companyObj.numero || "").toUpperCase();
    document.getElementById('edit-company-bairro-input').value = (companyObj.bairro || "").toUpperCase();
    document.getElementById('edit-company-cep-input').value = companyObj.cep || "";
    document.getElementById('edit-company-cidade-input').value = (companyObj.cidade || "").toUpperCase();
    document.getElementById('edit-company-estado-input').value = (companyObj.estado || "").toUpperCase();
    document.getElementById('edit-company-referencia-input').value = companyObj.referencia || "";
    
    window.currentEditingCompanyName = companyName;
    window.currentEditingLogoBase64 = companyObj.logo || "";

    const preview = document.getElementById('edit-logo-preview-container');
    if (preview) {
        if (companyObj.logo) {
            preview.innerHTML = `<img src="${companyObj.logo}" class="w-full h-full object-cover" />`;
        } else {
            preview.innerHTML = `<span class="material-symbols-outlined text-on-surface-variant">add_a_photo</span>`;
        }
    }

    deleteBtn.onclick = () => {
        window.showAlert(`DESEJA EXCLUIR A EMPRESA "${companyName.toUpperCase()}" E TODOS OS SEUS ATIVOS?`, 'warning', () => {
            window.deleteCompany(companyName);
            window.closeEditCompanyModal();
        });
    };

    modal.classList.remove('hidden');
    setTimeout(() => {
        panel.classList.remove('opacity-0', 'scale-95');
        panel.classList.add('opacity-100', 'scale-100');
    }, 10);
};

let currentAssetLockKey = null;

window.openEditAssetModal = async function(assetId, companyName) {
    const lockKey = `asset:${assetId}`;
    const lockRes = await acquireLock(lockKey);
    if (!lockRes.success) {
        window.showAlert(`🔒 REGISTRO EM MODO EDIÇÃO POR "${lockRes.lockedBy.toUpperCase()}". AGUARDE A CONCLUSÃO.`, 'warning');
        return;
    }
    if (currentAssetLockKey && currentAssetLockKey !== lockKey) {
        releaseLock(currentAssetLockKey);
    }
    currentAssetLockKey = lockKey;

    const modal = document.getElementById('modal-unified-registration');
    const panel = modal.querySelector('.relative');
    const typeSelect = document.getElementById('reg-type-select');
    
    // Configura o tipo para "Editar Ativo Existente"
    typeSelect.value = 'edit-ativo';
    window.handleRegistrationTypeChange(true);
    
    // Atualiza opções de empresas e seleciona a empresa do ativo
    const selectAtivo = document.getElementById('reg-ativo-empresa');
    const selectEditEmpresa = document.getElementById('reg-edit-empresa');
    const list = companies || [];
    const companyOptions = list.map(c => {
        const name = typeof c === 'string' ? c : (c?.name || "");
        return `<option value="${name}">${name.toUpperCase()}</option>`;
    }).join('');
    
    selectAtivo.innerHTML = companyOptions;
    selectEditEmpresa.innerHTML = `<option value="">SELECIONAR...</option>` + companyOptions;
    
    // Resolve correspondência de nome de empresa de forma case-insensitive
    const foundCompanyObj = list.find(c => {
        const name = typeof c === 'string' ? c : (c?.name || "");
        return name.toLowerCase() === companyName.toLowerCase();
    });
    const matchedCompanyName = foundCompanyObj 
        ? (typeof foundCompanyObj === 'string' ? foundCompanyObj : foundCompanyObj.name) 
        : companyName;
        
    selectEditEmpresa.value = matchedCompanyName;
    
    // Atualiza a lista de ativos para a empresa selecionada
    window.updateEditAssetList();
    
    // Seleciona o ativo correto
    const selectEditAtivo = document.getElementById('reg-edit-ativo-id');
    selectEditAtivo.value = assetId;
    
    // Carrega os dados do ativo no formulário
    window.loadAssetDataForEdit();
    
    // Abre o modal
    modal.classList.remove('hidden');
    setTimeout(() => {
        panel.classList.remove('opacity-0', 'scale-95');
        panel.classList.add('opacity-100', 'scale-100');
    }, 10);
};

window.handleEditCompanyLogoPreview = function(event) {
    const file = event.target.files[0];
    if (!file) return;
    
    const reader = new FileReader();
    reader.onload = function(e) {
        const base64 = e.target.result;
        window.currentEditingLogoBase64 = base64;
        const preview = document.getElementById('edit-logo-preview-container');
        if (preview) {
            preview.innerHTML = `<img src="${base64}" class="w-full h-full object-cover" />`;
        }
    };
    reader.readAsDataURL(file);
};

window.saveCompanyChange = async function() {
    const idInput = document.getElementById('edit-company-id-input');
    const oldNameInput = document.getElementById('edit-company-old-name-input');
    const companyId = idInput ? idInput.value : '';
    const oldName = (oldNameInput && oldNameInput.value) ? oldNameInput.value.trim() : (window.currentEditingCompanyName || '');
    const newName = document.getElementById('edit-company-name-input').value.trim();
    const cnpj = document.getElementById('edit-company-cnpj-input').value.trim();
    const endereco = document.getElementById('edit-company-endereco-input').value.trim();
    const numero = document.getElementById('edit-company-numero-input').value.trim();
    const bairro = document.getElementById('edit-company-bairro-input').value.trim();
    const cep = document.getElementById('edit-company-cep-input').value.trim();
    const cidade = document.getElementById('edit-company-cidade-input').value.trim().toUpperCase();
    const estado = document.getElementById('edit-company-estado-input').value.trim().toUpperCase();
    const referencia = document.getElementById('edit-company-referencia-input').value.trim();
    const logo = window.currentEditingLogoBase64 || "";
    
    if (!newName) return window.showAlert('O NOME DA EMPRESA NÃO PODE SER VAZIO.', 'warning');

    const updatedCompany = {
        id: companyId || ('comp_' + (cnpj ? cnpj.replace(/\D+/g, '') : newName.toLowerCase().replace(/\W+/g, '_'))),
        name: newName,
        cnpj: cnpj,
        endereco: endereco,
        numero: numero,
        bairro: bairro,
        cep: cep,
        cidade: cidade,
        estado: estado,
        referencia: referencia,
        logo: logo
    };

    // 1. Atualiza in-place a lista de empresas (substituição inequívoca por ID ou nome antigo)
    let found = false;
    const newCompanies = (companies || []).map(c => {
        const cId = typeof c === 'object' && c !== null ? c.id : null;
        const cName = typeof c === 'string' ? c : (c?.name || "");
        if ((companyId && cId === companyId) || (oldName && cName.toLowerCase() === oldName.toLowerCase()) || cName.toLowerCase() === newName.toLowerCase()) {
            found = true;
            return updatedCompany;
        }
        return c;
    });

    if (!found) {
        newCompanies.push(updatedCompany);
    }

    setCompanies(newCompanies);

    // 2. Se o nome mudou, propaga para todas as outras coleções e remove o registro antigo da nuvem
    if (oldName && oldName.toLowerCase() !== newName.toLowerCase()) {
        await deleteCompanyFromCloud(oldName);

        // Atualiza allAssetsList (Master)
        const newAllAssets = allAssetsList.map(a => {
            if (a.empresa && a.empresa.toLowerCase() === oldName.toLowerCase()) return { ...a, empresa: newName };
            return a;
        });
        setAllAssetsList(newAllAssets);

        // Atualiza dashboard assets
        assets = assets.map(a => {
            if (a.empresa && a.empresa.toLowerCase() === oldName.toLowerCase()) return { ...a, empresa: newName };
            return a;
        });
        setStoredData('crane_assets', assets);

        // Atualiza eventos do calendário
        events = events.map(e => {
            if (e.empresa && e.empresa.toLowerCase() === oldName.toLowerCase()) return { ...e, empresa: newName };
            return e;
        });
        setStoredData('crane_events', events, false);

        // Atualiza relatórios finalizados
        setFinalizedReports(finalizedReports.map(r => {
            if (r.empresa && r.empresa.toLowerCase() === oldName.toLowerCase()) return { ...r, empresa: newName };
            return r;
        }));

        if (selectedCompany && selectedCompany.toLowerCase() === oldName.toLowerCase()) {
            selectedCompany = newName;
        }
        if (reportsSelectedCompany && reportsSelectedCompany.toLowerCase() === oldName.toLowerCase()) {
            reportsSelectedCompany = newName;
        }
    }

    window.closeEditCompanyModal();
    renderCompanies();
    renderAssets();
    window.renderCalendar();
    if (currentView === 'assets') renderAtivosView();
    if (currentView === 'reports') renderReportsView();
    window.showAlert('DADOS DA EMPRESA ATUALIZADOS COM SUCESSO!', 'success');
};

window.closeEditCompanyModal = function() {
    if (currentCompanyLockKey) {
        releaseLock(currentCompanyLockKey);
        currentCompanyLockKey = null;
    }
    document.getElementById('modal-edit-company')?.classList.add('hidden');
};

window.deleteCompany = function(empresaNome) {
    const curUser = getCurrentUser();
    if (!canManageCompaniesAndAssets(curUser)) {
        window.showAlert('ACESSO RESTRITO: APENAS ADMINISTRADORES PODEM EXCLUIR EMPRESAS.', 'warning');
        return;
    }
    const target = empresaNome.trim().toLowerCase();
    
    // Exclui a empresa e todos os seus dados derivados do banco de dados na nuvem (Supabase)
    deleteCompanyAllDataFromCloud(empresaNome);

    // 1. Remove from companies list (objects/strings)
    const newCompanies = (companies || []).filter(c => {
        const name = typeof c === 'string' ? c : (c?.name || "");
        return name.toLowerCase() !== target;
    });
    setCompanies(newCompanies);

    // 2. Remove all assets for this company
    const newAllAssets = allAssetsList.filter(a => a.empresa.toLowerCase() !== target);
    setAllAssetsList(newAllAssets);

    // 3. Remove from dashboard assets
    assets = assets.filter(a => a.empresa.toLowerCase() !== target);
    setStoredData('crane_assets', assets);

    // 4. Remove all events for this company
    events = events.filter(e => e.empresa.toLowerCase() !== target);
    updateArrayInPlace(eventsList, events);
    setStoredData('crane_events', events, false);

    // 5. Remove open orders and finalized reports for this company
    setOpenOrders(openOrders.filter(o => (o.empresa || '').trim().toLowerCase() !== target));
    setFinalizedReports(finalizedReports.filter(r => (r.empresa || '').trim().toLowerCase() !== target));

    if (selectedCompany.toLowerCase() === target) {
        const firstComp = newCompanies[0];
        selectedCompany = typeof firstComp === 'string' ? firstComp : (firstComp?.name || "");
    }

    if (reportsSelectedCompany.toLowerCase() === target) {
        const firstComp = newCompanies[0];
        reportsSelectedCompany = typeof firstComp === 'string' ? firstComp : (firstComp?.name || "");
        reportsSelectedAssetId = null;
    }

    document.getElementById('edit-asset-data-modal')?.classList.add('hidden');
    renderCompanies();
    renderAssets();
    window.renderCalendar();
    if (currentView === 'assets') renderAtivosView();
    if (currentView === 'reports') renderReportsView();
    window.showAlert('EMPRESA E ATIVOS EXCLUÍDOS COM SUCESSO.', 'success');
};

window.toggleSectionMenu = function(event, sectionId) {
    if (event) {
        event.stopPropagation();
        event.preventDefault();
    }
    
    const existingMenu = document.getElementById('section-floating-menu');
    const isSameSection = existingMenu && existingMenu.dataset.sectionId === sectionId;
    if (existingMenu) {
        existingMenu.remove();
    }
    if (isSameSection) return;

    const btn = event?.currentTarget || event?.target?.closest('button');
    const parentContainer = btn?.parentElement || document.body;

    const menu = document.createElement('div');
    menu.id = 'section-floating-menu';
    menu.dataset.sectionId = sectionId;
    menu.className = 'absolute right-0 top-full mt-2 z-[999] bg-surface border border-outline-variant rounded-2xl shadow-xl p-2.5 min-w-[200px] flex flex-col gap-1 text-left animate-fadeIn';
    menu.innerHTML = `
        <button type="button" onclick="window.selectSectionMenuOption('obs', '${sectionId}')" class="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-surface-container-low text-on-surface font-bold text-xs uppercase transition-all duration-150 cursor-pointer">
            <span class="material-symbols-outlined text-[#EAB308] text-[22px]">chat_bubble_outline</span>
            <span>OBSERVAÇÕES</span>
        </button>
        <button type="button" onclick="window.selectSectionMenuOption('checklist', '${sectionId}')" class="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-surface-container-low text-on-surface font-bold text-xs uppercase transition-all duration-150 cursor-pointer">
            <span class="material-symbols-outlined text-[#EAB308] text-[22px]">playlist_add</span>
            <span>CHECKLIST</span>
        </button>
        <button type="button" onclick="window.selectSectionMenuOption('edit-texts', '${sectionId}')" class="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-surface-container-low text-on-surface font-bold text-xs uppercase transition-all duration-150 cursor-pointer">
            <span class="material-symbols-outlined text-[#EAB308] text-[22px]">edit</span>
            <span>EDITAR TEXTOS</span>
        </button>
        <div class="h-px bg-outline-variant/40 my-0.5"></div>
        <button type="button" onclick="window.selectSectionMenuOption('delete', '${sectionId}')" class="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-red-50 text-red-600 font-bold text-xs uppercase transition-all duration-150 cursor-pointer">
            <span class="material-symbols-outlined text-red-600 text-[22px]">delete</span>
            <span>EXCLUIR</span>
        </button>
    `;
    
    parentContainer.appendChild(menu);
};

window.selectSectionMenuOption = function(option, sectionId) {
    document.getElementById('section-floating-menu')?.remove();
    if (option === 'obs') {
        window.addAdditionalObservationBlock(null, sectionId);
    } else if (option === 'checklist') {
        window.openSectionChecklistItemModal(sectionId);
    } else if (option === 'edit-texts') {
        window.enterSectionTextEditMode(sectionId);
    } else if (option === 'delete') {
        window.enterSectionDeleteMode(sectionId);
    }
};

let currentTextEditSectionId = null;

window.enterSectionTextEditMode = function(sectionId) {
    if (currentDeleteSectionId) {
        window.cancelSectionDeleteMode(currentDeleteSectionId);
    }
    if (currentTextEditSectionId && currentTextEditSectionId !== sectionId) {
        window.cancelSectionTextEditMode(currentTextEditSectionId);
    }

    const groupCard = document.querySelector(`.checklist-inspectable-group[data-section-id="${sectionId}"]`);
    if (!groupCard) {
        return window.showAlert('SEÇÃO NÃO ENCONTRADA.', 'warning');
    }

    const itemsContainer = groupCard.querySelector('.checklist-items-container') || groupCard.querySelector('.divide-y');
    const itemRows = itemsContainer ? Array.from(itemsContainer.querySelectorAll('[data-field-id]')) : [];
    if (itemRows.length === 0) {
        return window.showAlert('ESTA SEÇÃO NÃO POSSUI ITENS DE CHECKLIST PARA EDITAR.', 'warning');
    }

    currentTextEditSectionId = sectionId;
    document.getElementById(`section-text-edit-bar-${sectionId}`)?.remove();

    const bar = document.createElement('div');
    bar.id = `section-text-edit-bar-${sectionId}`;
    bar.className = 'flex flex-wrap items-center justify-between bg-amber-50 border-2 border-amber-300 rounded-2xl p-3 mb-3 gap-2.5 animate-fadeIn shadow-sm';
    bar.innerHTML = `
        <div class="flex items-center gap-2.5">
            <span class="material-symbols-outlined text-amber-600 text-[24px]">edit</span>
            <div>
                <p class="text-xs font-black uppercase text-amber-800 tracking-wide">EDIÇÃO DE TEXTOS DO CHECKLIST</p>
                <p class="text-[11px] font-bold text-amber-700 uppercase">Altere as descrições abaixo e clique em Concluir</p>
            </div>
        </div>
        <div class="flex items-center gap-2 ml-auto">
            <button type="button" onclick="window.cancelSectionTextEditMode('${sectionId}')" class="px-3 py-1.5 rounded-xl border border-outline bg-surface text-xs font-bold uppercase text-on-surface hover:bg-surface-container-low transition-all cursor-pointer">
                CANCELAR
            </button>
            <button type="button" onclick="window.confirmSectionTextEdit('${sectionId}')" class="px-3.5 py-1.5 rounded-xl bg-primary hover:brightness-110 text-white text-xs font-black uppercase tracking-wider flex items-center gap-1.5 shadow transition-all cursor-pointer">
                <span class="material-symbols-outlined text-[16px]">check</span>
                <span>CONCLUIR</span>
            </button>
        </div>
    `;

    if (itemsContainer) {
        itemsContainer.parentNode.insertBefore(bar, itemsContainer);
    } else {
        groupCard.insertBefore(bar, groupCard.firstChild);
    }

    itemRows.forEach(row => {
        const labelSpan = row.querySelector('span');
        if (!labelSpan || row.querySelector('.section-inline-label-input')) return;
        const currentText = labelSpan.textContent.trim();
        row.dataset.originalLabel = currentText;
        labelSpan.classList.add('hidden');

        const input = document.createElement('input');
        input.type = 'text';
        input.value = currentText;
        input.className = 'section-inline-label-input flex-1 bg-surface-container-low border border-primary/50 rounded-xl px-3 py-2 text-[12px] font-bold uppercase text-on-surface focus:ring-2 focus:ring-primary outline-none';
        input.addEventListener('click', (ev) => ev.stopPropagation());
        row.insertBefore(input, labelSpan);
    });

    bar.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
};

window.cancelSectionTextEditMode = function(sectionId) {
    const groupCard = document.querySelector(`.checklist-inspectable-group[data-section-id="${sectionId}"]`);
    if (groupCard) {
        const inputs = groupCard.querySelectorAll('.section-inline-label-input');
        inputs.forEach(input => {
            const row = input.closest('[data-field-id]');
            const labelSpan = row?.querySelector('span');
            if (labelSpan) labelSpan.classList.remove('hidden');
            input.remove();
        });
    }
    document.getElementById(`section-text-edit-bar-${sectionId}`)?.remove();
    if (currentTextEditSectionId === sectionId) currentTextEditSectionId = null;
};

window.confirmSectionTextEdit = function(sectionId) {
    const groupCard = document.querySelector(`.checklist-inspectable-group[data-section-id="${sectionId}"]`);
    if (!groupCard) return;

    const updatedLabelsMap = new Map();
    const inputs = groupCard.querySelectorAll('.section-inline-label-input');
    inputs.forEach(input => {
        const row = input.closest('[data-field-id]');
        const fieldId = row?.dataset.fieldId;
        const newLabel = (input.value || '').trim().toUpperCase();
        const labelSpan = row?.querySelector('span');

        if (labelSpan) {
            if (newLabel) {
                labelSpan.textContent = newLabel;
                if (fieldId) updatedLabelsMap.set(String(fieldId), newLabel);
            }
            labelSpan.classList.remove('hidden');
        }
        input.remove();
    });

    if (updatedLabelsMap.size > 0) {
        const updateSchemaLabels = (nodes) => {
            if (!Array.isArray(nodes)) return nodes;
            return nodes.map(node => {
                const clone = { ...node };
                if (clone.id && updatedLabelsMap.has(String(clone.id))) {
                    const lbl = updatedLabelsMap.get(String(clone.id));
                    clone.label = lbl;
                    if (clone.descricao !== undefined) clone.descricao = lbl;
                }
                if (Array.isArray(clone.children)) {
                    clone.children = updateSchemaLabels(clone.children);
                }
                return clone;
            });
        };

        if (typeof currentChecklistContext !== 'undefined' && currentChecklistContext) {
            if (currentChecklistContext.schema) {
                currentChecklistContext.schema = updateSchemaLabels(currentChecklistContext.schema);
            }
            if (currentChecklistContext.schema_snapshot) {
                currentChecklistContext.schema_snapshot = updateSchemaLabels(currentChecklistContext.schema_snapshot);
            }
        }

        if (typeof activeCustomItems !== 'undefined' && Array.isArray(activeCustomItems)) {
            activeCustomItems = activeCustomItems.map(ci => {
                if (ci.id && updatedLabelsMap.has(String(ci.id))) {
                    return { ...ci, label: updatedLabelsMap.get(String(ci.id)) };
                }
                return ci;
            });
            window.activeCustomItems = activeCustomItems;
        }
    }

    document.getElementById(`section-text-edit-bar-${sectionId}`)?.remove();
    if (currentTextEditSectionId === sectionId) currentTextEditSectionId = null;

    const formRoot = document.getElementById('checklist-form-root');
    if (formRoot) {
        formRoot.dispatchEvent(new CustomEvent('checklist-input-change', { bubbles: true }));
    }
    window.showAlert('TEXTOS DO CHECKLIST ATUALIZADOS NESTE RELATÓRIO!', 'success');
};

let currentDeleteSectionId = null;
const deleteModeItemHandlers = new Map();

window.enterSectionDeleteMode = function(sectionId) {
    if (currentTextEditSectionId) {
        window.cancelSectionTextEditMode(currentTextEditSectionId);
    }
    if (currentDeleteSectionId && currentDeleteSectionId !== sectionId) {
        window.cancelSectionDeleteMode(currentDeleteSectionId);
    }

    const groupCard = document.querySelector(`.checklist-inspectable-group[data-section-id="${sectionId}"]`);
    if (!groupCard) {
        return window.showAlert('SEÇÃO NÃO ENCONTRADA.', 'warning');
    }

    const itemsContainer = groupCard.querySelector('.checklist-items-container') || groupCard.querySelector('.divide-y');
    const itemRows = itemsContainer ? Array.from(itemsContainer.querySelectorAll('[data-field-id]')) : [];
    const obsBlocks = Array.from(new Set([
        ...groupCard.querySelectorAll('.checklist-obs-block'),
        ...groupCard.querySelectorAll('.checklist-textarea-photo-block')
    ]));
    const specialTableBlocks = Array.from(groupCard.querySelectorAll('.checklist-special-table-block'));

    if (itemRows.length === 0 && obsBlocks.length === 0 && specialTableBlocks.length === 0) {
        return window.showAlert('ESTA SEÇÃO NÃO POSSUI ITENS, TABELAS OU OBSERVAÇÕES PARA EXCLUIR.', 'warning');
    }

    currentDeleteSectionId = sectionId;

    document.getElementById(`section-delete-bar-${sectionId}`)?.remove();

    const bar = document.createElement('div');
    bar.id = `section-delete-bar-${sectionId}`;
    bar.className = 'flex flex-wrap items-center justify-between bg-red-50 border-2 border-red-300 rounded-2xl p-3 mb-3 gap-2.5 animate-fadeIn shadow-sm';
    bar.innerHTML = `
        <div class="flex items-center gap-2.5">
            <span class="material-symbols-outlined text-red-600 text-[24px] animate-pulse">touch_app</span>
            <div>
                <p class="text-xs font-black uppercase text-red-700 tracking-wide">MODO EXCLUSÃO ATIVO</p>
                <p class="text-[11px] font-bold text-red-600 uppercase section-delete-count-label">Toque nos itens, tabela ou observações que deseja excluir</p>
            </div>
        </div>
        <div class="flex items-center gap-2 ml-auto">
            <button type="button" onclick="window.cancelSectionDeleteMode('${sectionId}')" class="px-3 py-1.5 rounded-xl border border-outline bg-surface text-xs font-bold uppercase text-on-surface hover:bg-surface-container-low transition-all cursor-pointer">
                CANCELAR
            </button>
            <button type="button" onclick="window.confirmSectionDelete('${sectionId}')" class="px-3.5 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-black uppercase tracking-wider flex items-center gap-1.5 shadow transition-all cursor-pointer">
                <span class="material-symbols-outlined text-[16px]">delete</span>
                <span class="section-delete-confirm-btn-label">CONFIRMAR</span>
            </button>
        </div>
    `;

    if (itemsContainer) {
        itemsContainer.parentNode.insertBefore(bar, itemsContainer);
    } else {
        groupCard.insertBefore(bar, groupCard.firstChild);
    }

    // Configura itens de checklist
    itemRows.forEach(row => {
        row.classList.add('cursor-pointer', 'transition-all', 'duration-150', 'select-none');
        row.setAttribute('title', 'Toque para marcar/desmarcar para exclusão');

        const handler = (e) => {
            if (e.target.tagName !== 'BUTTON' && !e.target.closest('button')) {
                e.preventDefault();
            }
            e.stopPropagation();

            const isMarked = row.classList.toggle('marked-for-delete');
            if (isMarked) {
                row.classList.add('bg-red-500/15', 'border-red-500', 'text-red-700', 'font-black', 'rounded-xl', 'px-2.5');
                row.classList.remove('text-on-surface');
            } else {
                row.classList.remove('bg-red-500/15', 'border-red-500', 'text-red-700', 'font-black', 'rounded-xl', 'px-2.5');
                row.classList.add('text-on-surface');
            }

            updateSectionDeleteBarCount(sectionId);
        };

        deleteModeItemHandlers.set(row, handler);
        row.addEventListener('click', handler);
    });

    // Configura blocos de observações para também responderem ao clique no modo exclusão
    obsBlocks.forEach(obsBlock => {
        obsBlock.classList.add('cursor-pointer', 'transition-all', 'duration-150', 'select-none', 'rounded-2xl', 'p-2.5');
        obsBlock.setAttribute('title', 'Toque para marcar/desmarcar campo de observação para exclusão');

        const obsHandler = (e) => {
            e.preventDefault();
            e.stopPropagation();

            const isMarked = obsBlock.classList.toggle('marked-for-delete');
            if (isMarked) {
                obsBlock.classList.add('bg-red-500/15', 'border-2', 'border-red-500', 'shadow-sm');
                let badge = obsBlock.querySelector('.obs-delete-mode-badge');
                if (!badge) {
                    badge = document.createElement('div');
                    badge.className = 'obs-delete-mode-badge flex items-center gap-1.5 text-xs font-black uppercase text-red-600 mb-2 py-1 px-2.5 bg-red-100 rounded-lg w-fit';
                    badge.innerHTML = `<span class="material-symbols-outlined text-[16px]">delete</span> <span>CAMPO DE OBSERVAÇÕES MARCADO PARA EXCLUSÃO</span>`;
                    obsBlock.insertBefore(badge, obsBlock.firstChild);
                }
            } else {
                obsBlock.classList.remove('bg-red-500/15', 'border-2', 'border-red-500', 'shadow-sm');
                obsBlock.querySelector('.obs-delete-mode-badge')?.remove();
            }

            updateSectionDeleteBarCount(sectionId);
        };

        deleteModeItemHandlers.set(obsBlock, obsHandler);
        obsBlock.addEventListener('click', obsHandler);
    });

    // Configura tabelas técnicas (Cabo de Aço / Moitão) para exclusão no modo edição
    specialTableBlocks.forEach(tblBlock => {
        tblBlock.classList.add('cursor-pointer', 'transition-all', 'duration-150', 'select-none', 'p-2');
        tblBlock.setAttribute('title', 'Toque para marcar/desmarcar tabela técnica para exclusão');

        const tblHandler = (e) => {
            e.preventDefault();
            e.stopPropagation();

            const isMarked = tblBlock.classList.toggle('marked-for-delete');
            if (isMarked) {
                tblBlock.classList.add('bg-red-500/15', 'border-2', 'border-red-500', 'shadow-sm');
                let badge = tblBlock.querySelector('.table-delete-mode-badge');
                if (!badge) {
                    badge = document.createElement('div');
                    badge.className = 'table-delete-mode-badge flex items-center gap-1.5 text-xs font-black uppercase text-red-600 mb-2 py-1 px-2.5 bg-red-100 rounded-lg w-fit';
                    badge.innerHTML = `<span class="material-symbols-outlined text-[16px]">delete</span> <span>TABELA TÉCNICA MARCADA PARA EXCLUSÃO</span>`;
                    tblBlock.insertBefore(badge, tblBlock.firstChild);
                }
            } else {
                tblBlock.classList.remove('bg-red-500/15', 'border-2', 'border-red-500', 'shadow-sm');
                tblBlock.querySelector('.table-delete-mode-badge')?.remove();
            }

            updateSectionDeleteBarCount(sectionId);
        };

        deleteModeItemHandlers.set(tblBlock, tblHandler);
        tblBlock.addEventListener('click', tblHandler);
    });

    bar.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
};

function updateSectionDeleteBarCount(sectionId) {
    const groupCard = document.querySelector(`.checklist-inspectable-group[data-section-id="${sectionId}"]`);
    if (!groupCard) return;
    const itemsContainer = groupCard.querySelector('.checklist-items-container') || groupCard.querySelector('.divide-y');
    const markedRows = itemsContainer ? itemsContainer.querySelectorAll('[data-field-id].marked-for-delete') : [];
    const markedObs = new Set([
        ...groupCard.querySelectorAll('.checklist-obs-block.marked-for-delete'),
        ...groupCard.querySelectorAll('.checklist-textarea-photo-block.marked-for-delete')
    ]);
    const markedTables = groupCard.querySelectorAll('.checklist-special-table-block.marked-for-delete');
    const count = markedRows.length + markedObs.size + markedTables.length;
    const labelEl = groupCard.querySelector('.section-delete-count-label');
    const confirmBtnLabel = groupCard.querySelector('.section-delete-confirm-btn-label');

    if (labelEl) {
        labelEl.textContent = count === 0 
            ? 'Toque nos itens, tabela ou observações que deseja excluir'
            : `${count} ${count === 1 ? 'elemento marcado' : 'elementos marcados'} para excluir`;
    }
    if (confirmBtnLabel) {
        confirmBtnLabel.textContent = count > 0 ? `CONFIRMAR (${count})` : 'CONFIRMAR';
    }
}

window.cancelSectionDeleteMode = function(sectionId) {
    const groupCard = document.querySelector(`.checklist-inspectable-group[data-section-id="${sectionId}"]`);
    if (groupCard) {
        const itemsContainer = groupCard.querySelector('.checklist-items-container') || groupCard.querySelector('.divide-y');
        const itemRows = itemsContainer ? itemsContainer.querySelectorAll('[data-field-id]') : [];
        itemRows.forEach(row => {
            row.classList.remove('marked-for-delete', 'bg-red-500/15', 'border-red-500', 'text-red-700', 'font-black', 'rounded-xl', 'px-2.5', 'cursor-pointer', 'transition-all', 'duration-150', 'select-none');
            row.classList.add('text-on-surface');
            row.removeAttribute('title');
            const handler = deleteModeItemHandlers.get(row);
            if (handler) {
                row.removeEventListener('click', handler);
                deleteModeItemHandlers.delete(row);
            }
        });

        const obsBlocks = new Set([
            ...groupCard.querySelectorAll('.checklist-obs-block'),
            ...groupCard.querySelectorAll('.checklist-textarea-photo-block')
        ]);
        obsBlocks.forEach(obsBlock => {
            obsBlock.classList.remove('marked-for-delete', 'bg-red-500/15', 'border-2', 'border-red-500', 'shadow-sm', 'cursor-pointer', 'transition-all', 'duration-150', 'select-none', 'rounded-2xl', 'p-2.5');
            obsBlock.removeAttribute('title');
            obsBlock.querySelector('.obs-delete-mode-badge')?.remove();
            const handler = deleteModeItemHandlers.get(obsBlock);
            if (handler) {
                obsBlock.removeEventListener('click', handler);
                deleteModeItemHandlers.delete(obsBlock);
            }
        });

        const specialTableBlocks = groupCard.querySelectorAll('.checklist-special-table-block');
        specialTableBlocks.forEach(tblBlock => {
            tblBlock.classList.remove('marked-for-delete', 'bg-red-500/15', 'border-2', 'border-red-500', 'shadow-sm', 'cursor-pointer', 'transition-all', 'duration-150', 'select-none', 'p-2');
            tblBlock.removeAttribute('title');
            tblBlock.querySelector('.table-delete-mode-badge')?.remove();
            const handler = deleteModeItemHandlers.get(tblBlock);
            if (handler) {
                tblBlock.removeEventListener('click', handler);
                deleteModeItemHandlers.delete(tblBlock);
            }
        });
    }

    document.getElementById(`section-delete-bar-${sectionId}`)?.remove();
    if (currentDeleteSectionId === sectionId) {
        currentDeleteSectionId = null;
    }
};

window.confirmSectionDelete = function(sectionId) {
    const groupCard = document.querySelector(`.checklist-inspectable-group[data-section-id="${sectionId}"]`);
    if (!groupCard) return;

    const itemsContainer = groupCard.querySelector('.checklist-items-container') || groupCard.querySelector('.divide-y');
    const markedRows = itemsContainer ? Array.from(itemsContainer.querySelectorAll('[data-field-id].marked-for-delete')) : [];
    const markedObs = Array.from(new Set([
        ...groupCard.querySelectorAll('.checklist-obs-block.marked-for-delete'),
        ...groupCard.querySelectorAll('.checklist-textarea-photo-block.marked-for-delete')
    ]));
    const markedTables = Array.from(groupCard.querySelectorAll('.checklist-special-table-block.marked-for-delete'));
    const totalMarked = markedRows.length + markedObs.length + markedTables.length;

    if (totalMarked === 0) {
        return window.showAlert('NENHUM ITEM, TABELA OU OBSERVAÇÃO MARCADO PARA EXCLUSÃO. TOQUE EM AO MENOS 1 ELEMENTO OU CLIQUE EM CANCELAR.', 'warning');
    }

    // 1. Remove os itens de checklist do DOM
    const deletedIds = markedRows.map(row => String(row.dataset.fieldId)).filter(Boolean);
    markedRows.forEach(row => {
        const handler = deleteModeItemHandlers.get(row);
        if (handler) {
            row.removeEventListener('click', handler);
            deleteModeItemHandlers.delete(row);
        }
        row.remove();
    });

    // 2. Remove os blocos de observação do DOM (e coleta eventuais data-field-id de observações compostas)
    markedObs.forEach(obsBlock => {
        if (obsBlock.dataset?.fieldId) {
            deletedIds.push(String(obsBlock.dataset.fieldId));
        }
        const handler = deleteModeItemHandlers.get(obsBlock);
        if (handler) {
            obsBlock.removeEventListener('click', handler);
            deleteModeItemHandlers.delete(obsBlock);
        }
        obsBlock.remove();
    });

    // 3. Remove tabelas técnicas marcadas do DOM e coleta seus subcampos
    let removedSpecialTable = false;
    markedTables.forEach(tblBlock => {
        removedSpecialTable = true;
        tblBlock.querySelectorAll('[data-field-id]').forEach(cell => {
            if (cell.dataset?.fieldId) deletedIds.push(String(cell.dataset.fieldId));
        });
        const handler = deleteModeItemHandlers.get(tblBlock);
        if (handler) {
            tblBlock.removeEventListener('click', handler);
            deleteModeItemHandlers.delete(tblBlock);
        }
        tblBlock.remove();
    });

    // 4. Atualiza schema e schema_snapshot em memória (currentChecklistContext)
    if (deletedIds.length > 0 || removedSpecialTable) {
        const removeFromSchema = (nodes) => {
            if (!Array.isArray(nodes)) return nodes;
            return nodes.map(node => {
                const clone = { ...node };
                if (removedSpecialTable && String(clone.id) === String(sectionId)) {
                    delete clone.specialType;
                }
                if (Array.isArray(clone.children)) {
                    clone.children = clone.children.filter(child => !deletedIds.includes(String(child.id)));
                    clone.children = removeFromSchema(clone.children);
                }
                return clone;
            });
        };

        if (typeof currentChecklistContext !== 'undefined' && currentChecklistContext) {
            if (currentChecklistContext.schema) {
                currentChecklistContext.schema = removeFromSchema(currentChecklistContext.schema);
            }
            if (currentChecklistContext.schema_snapshot) {
                currentChecklistContext.schema_snapshot = removeFromSchema(currentChecklistContext.schema_snapshot);
            }
        }

        // Remove de activeCustomItems se for item customizado
        if (typeof activeCustomItems !== 'undefined' && Array.isArray(activeCustomItems)) {
            activeCustomItems = activeCustomItems.filter(ci => !deletedIds.includes(String(ci.id)));
            window.activeCustomItems = activeCustomItems;
        }
    }

    // 5. Limpa o modo de exclusão da tela e desvincula handlers
    window.cancelSectionDeleteMode(sectionId);

    // 6. Dispara evento de mudança para que autosave / rascunho salve o estado atualizado
    const formRoot = document.getElementById('checklist-form-root');
    if (formRoot) {
        formRoot.dispatchEvent(new CustomEvent('checklist-input-change', { bubbles: true }));
    }

    const msg = totalMarked === 1 ? '1 elemento excluído com sucesso!' : `${totalMarked} elementos excluídos com sucesso!`;
    window.showAlert(msg, 'success');
};

document.addEventListener('click', (e) => {
    if (!e.target.closest('#section-floating-menu') && !e.target.closest('button[onclick*="toggleSectionMenu"]')) {
        document.getElementById('section-floating-menu')?.remove();
    }
});

window.openSectionChecklistItemModal = function(sectionId) {
    targetSectionIdForChecklistModal = sectionId;
    const modal = document.getElementById('section-checklist-item-modal');
    const input = document.getElementById('section-checklist-item-title');
    if (input) {
        input.value = '';
        if (typeof window.autoResizeTextarea === 'function') {
            window.autoResizeTextarea(input);
        } else {
            input.style.height = 'auto';
        }
    }
    modal?.classList.remove('hidden');
    setTimeout(() => {
        if (input) {
            if (typeof window.autoResizeTextarea === 'function') window.autoResizeTextarea(input);
            input.focus();
        }
    }, 50);
};

window.closeSectionChecklistItemModal = function() {
    document.getElementById('section-checklist-item-modal')?.classList.add('hidden');
    targetSectionIdForChecklistModal = null;
};

window.saveSectionChecklistItem = function() {
    const titleInput = document.getElementById('section-checklist-item-title');
    const titleVal = titleInput?.value.trim();
    if (!titleVal) {
        return window.showAlert('INFORME A DESCRIÇÃO DO ITEM DE CHECKLIST.', 'warning');
    }
    if (!targetSectionIdForChecklistModal) {
        return window.showAlert('SEÇÃO NÃO IDENTIFICADA.', 'error');
    }

    const sectionId = targetSectionIdForChecklistModal;
    const itemId = `custom_item_${sectionId}_${Date.now()}`;
    const newItem = {
        id: itemId,
        label: titleVal,
        fieldType: 'inspectable',
        sectionId: sectionId
    };

    activeCustomItems.push(newItem);
    window.activeCustomItems = activeCustomItems;

    const card = document.querySelector(`.checklist-inspectable-group[data-section-id="${sectionId}"]`);
    if (card) {
        const itemsContainer = card.querySelector('.checklist-items-container') || card.querySelector('.divide-y');
        if (itemsContainer) {
            const itemHtml = renderCustomChecklistItemRow(newItem, sectionId);
            itemsContainer.insertAdjacentHTML('beforeend', itemHtml);
            const addedRow = itemsContainer.lastElementChild;
            addedRow?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
    }

    window.closeSectionChecklistItemModal();
};

window.removeCustomChecklistItem = function(itemId, sectionId) {
    activeCustomItems = activeCustomItems.filter(ci => ci.id !== itemId);
    window.activeCustomItems = activeCustomItems;
    const row = document.querySelector(`[data-custom-item-id="${itemId}"]`);
    if (row) row.remove();
};

window.addResponsibleBlock = function(respId = '') {
    const container = document.getElementById('checklist-responsibles-container');
    if (!container) return;
    window.usersList = usersList;
    const cardIndex = container.children.length;
    const html = renderResponsibleCard(respId, usersList, cardIndex);
    container.insertAdjacentHTML('beforeend', html);
    const added = container.lastElementChild;
    added?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    window.updateChecklistSendButtonState?.();
};

window.handleUserSignatureUpload = function(event) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function(e) {
        const base64 = e.target.result;
        window.currentUserSignatureBase64 = base64;
        const sigPreview = document.getElementById('user-signature-preview-container');
        if (sigPreview) {
            sigPreview.innerHTML = `<img src="${base64}" class="w-full h-full object-contain p-1" />`;
        }
        document.getElementById('remove-user-signature-btn')?.classList.remove('hidden');
    };
    reader.readAsDataURL(file);
};

window.removeUserSignature = function() {
    window.currentUserSignatureBase64 = "";
    const sigPreview = document.getElementById('user-signature-preview-container');
    if (sigPreview) {
        sigPreview.innerHTML = '<span class="text-xs text-on-surface-variant uppercase font-bold text-center px-2">Sem Assinatura</span>';
    }
    document.getElementById('remove-user-signature-btn')?.classList.add('hidden');
    const fileInput = document.getElementById('user-signature-input');
    if (fileInput) fileInput.value = '';
};
window.addAdditionalObservationBlock = function(buttonEl, sectionId) {
    const card = document.querySelector(`.checklist-inspectable-group[data-section-id="${sectionId}"]`);
    if (!card) return;
    const container = card.querySelector('.checklist-obs-blocks-container');
    if (!container) return;
    
    const temp = document.createElement('div');
    temp.innerHTML = renderObservationBlock(null, true);
    const newBlock = temp.firstElementChild;
    container.appendChild(newBlock);
};

window.openCustomItemModal = function() {
    const modal = document.getElementById('custom-item-modal');
    const titleInput = document.getElementById('custom-item-title');
    const subsInput = document.getElementById('custom-item-subitems');
    if (titleInput) {
        // Sugere o próximo número (ex: 11)
        const nextNum = 11 + activeCustomSections.length;
        titleInput.value = `${nextNum} SISTEMA ADICIONAL`;
        if (typeof window.autoResizeTextarea === 'function') {
            window.autoResizeTextarea(titleInput);
        } else {
            titleInput.style.height = 'auto';
        }
    }
    if (subsInput) subsInput.value = '';
    modal?.classList.remove('hidden');
    setTimeout(() => {
        if (titleInput && typeof window.autoResizeTextarea === 'function') {
            window.autoResizeTextarea(titleInput);
        }
    }, 50);
};

window.closeCustomItemModal = function() {
    document.getElementById('custom-item-modal')?.classList.add('hidden');
};

window.saveCustomItem = function() {
    const titleVal = document.getElementById('custom-item-title')?.value.trim();
    const subsVal = document.getElementById('custom-item-subitems')?.value.trim();
    if (!titleVal) {
        return window.showAlert('INFORME O TÍTULO DO ITEM.', 'warning');
    }

    const lines = subsVal ? subsVal.split('\n').map(l => l.trim()).filter(l => l.length > 0) : [];
    const sectionId = `custom_${Date.now()}`;
    
    let children = [];
    if (lines.length === 0) {
        // Se nenhum subitem for inserido, cria apenas um campo de observações + fotos
        children = [
            {
                id: `${sectionId}_obs`,
                label: 'OBSERVAÇÕES',
                fieldType: 'textarea'
            }
        ];
    } else {
        // Se houver subitens, cria cada um com OK/NOK (o renderizador do grupo adiciona automaticamente o campo de observações/fotos abaixo deles)
        children = lines.map((label, index) => {
            return {
                id: `${sectionId}_sub_${index}`,
                label: label,
                fieldType: 'inspectable'
            };
        });
    }

    const newNode = {
        id: sectionId,
        title: titleVal,
        level: 1,
        children: children
    };

    activeCustomSections.push(newNode);
    
    // Renderiza e anexa no container
    const container = document.getElementById('checklist-sections-container');
    if (container) {
        const nextNum = 11 + activeCustomSections.length - 1;
        const html = renderNode(newNode, nextNum);
        container.insertAdjacentHTML('beforeend', html);
        
        // Rolagem suave até o novo item
        const addedEl = container.lastElementChild;
        if (addedEl) {
            addedEl.scrollIntoView({ behavior: 'smooth', block: 'end' });
        }
    }

    window.closeCustomItemModal();
    window.showAlert('ITEM ADICIONADO AO CHECKLIST.', 'success');
};

window.removeCustomSection = function(id) {
    const sectionId = id.split('_sub_')[0].split('_obs')[0];
    
    window.showAlert('DESEJA EXCLUIR ESTE ITEM ADICIONAL?', 'warning', () => {
        // Remove da lista em memória
        activeCustomSections = activeCustomSections.filter(sec => sec.id !== sectionId);
        
        // Remove do DOM
        const wrapper = document.querySelector(`.checklist-section-wrapper[data-section-id="${sectionId}"]`);
        if (wrapper) {
            wrapper.remove();
        }
        window.showAlert('ITEM ADICIONAL EXCLUÍDO.', 'success');
    });
};

window.handleLogoPreview = function(event) {
    const file = event.target.files[0];
    if (!file) return;
    
    const reader = new FileReader();
    reader.onload = function(e) {
        const base64 = e.target.result;
        window.currentLogoBase64 = base64;
        
        const previewContainer = document.getElementById('logo-preview-container');
        if (previewContainer) {
            previewContainer.innerHTML = `<img src="${base64}" class="w-full h-full object-cover" />`;
        }
    };
    reader.readAsDataURL(file);
};

// Utilitário global unificado para auto-expansão dinâmica de textareas sem travamento por animações
window.autoResizeTextarea = autoResizeTextarea;

// Listener para auto-save rápido síncrono local (zero lag, < 1ms)
if (typeof document !== 'undefined') {
    document.addEventListener('checklist-input-change', () => {
        if (!editingOrderId) return;
        const formRoot = getFormRoot() || document.getElementById('checklist-form-root');
        if (!formRoot) return;
        const formData = collectFormData(formRoot);
        saveFastLocalDraft({
            id: editingOrderId,
            ...formData,
            customSections: activeCustomSections,
            customItems: activeCustomItems,
            templateId: currentChecklistContext?.templateId || null,
            templateName: currentChecklistContext?.templateName || null,
            schema_snapshot: currentChecklistContext?.schema_snapshot || null
        });
    });
}
