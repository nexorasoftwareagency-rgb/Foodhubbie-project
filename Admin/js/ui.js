import { syncMobileActions } from './mobile-dashboard.js';
import { syncAttention } from './features/dashboard-attention.js';
import { planState, planAlerts } from '../../shared/plan-access.js';
import { MIN_TOPUP } from '../../shared/cost-math.js';
import { haptic } from './utils.js';
import { showToast, showConfirm } from './ui-utils.js';
import { state } from './state.js';
import { BUSINESS_ID, Outlet } from './firebase.js';
import { supportWaText } from './support-wa.js';
import { toggleNotificationSheet, updateNotificationUI, updateNotificationSettingsUI } from './features/notifications.js';

const _modCache = {};
function mod(name) {
    if (!_modCache[name]) _modCache[name] = import(`./features/${name}.js`);
    return _modCache[name];
}
let _lucidePromise = null;
export async function loadLucide() {
    if (window.lucide) return window.lucide;
    if (!_lucidePromise) {
        _lucidePromise = import('https://unpkg.com/lucide@0.344.0/dist/umd/lucide.min.js')
            .then(() => window.lucide)
            .catch(() => { _lucidePromise = null; throw new Error('Failed to load Lucide'); });
    }
    return _lucidePromise;
}



let _sidebarLastClick = 0;

export const toggleSidebar = () => {
    const sidebar = document.getElementById('sidebarNav');
    const overlay = document.getElementById('sidebarOverlay');
    if (!sidebar) return;

    // Rapid-click guard: ignore clicks within 300ms of the last one
    const now = Date.now();
    if (now - _sidebarLastClick < 300) return;
    _sidebarLastClick = now;

    haptic(15);

    if (window.innerWidth > 1024) {
        document.body.classList.toggle('sidebar-collapsed');
    } else {
        const isActive = sidebar.classList.toggle('active');
        document.body.classList.toggle('sidebar-active', isActive);
        if (overlay) overlay.classList.toggle('active', isActive);
        
        if (isActive) {
            history.pushState({ action: 'closeUI', target: 'sidebar' }, "", window.location.hash);
        }
    }
};

export const closeSidebar = () => {
    const sidebar = document.getElementById('sidebarNav');
    const overlay = document.getElementById('sidebarOverlay');
    if (sidebar) sidebar.classList.remove('active');
    if (overlay) overlay.classList.remove('active');
    document.body.classList.remove('sidebar-active');
};


// --- ROLE-BASED TAB ACCESS ---
// Dashboard tabs a role can be granted (id = data-tab on the nav buttons).
export const TAB_DEFS = [
    ['dashboard', 'Dashboard'], ['orders', 'Orders'], ['live', 'Kitchen Display'],
    ['walkin', 'POS (Walk-in)'], ['tables', 'Tables'], ['promotions', 'Promotions'],
    ['discounts', 'Discounts'], ['menu', 'Menu'], ['categories', 'Categories'],
    ['combos', 'Combos'],
    ['inventory', 'Inventory'], ['staff-management', 'Staff Management'], ['riders', 'Riders'],
    ['loyalty', 'Loyalty'], ['chat', 'WhatsApp Chat'], ['reports', 'Reports'],
    ['riderAnalytics', 'Rider Analytics'], ['feedback', 'Feedback'], ['liveTracker', 'Live Tracker'],
    ['payments', 'Payments'], ['expenses', 'Expenses'], ['notifications', 'Notifications'], ['customer-app', 'Customer APP'],
    // Owner directive (2026-11-20): Customers sits directly below Customer APP
    // in the sidebar, so TAB_DEFS keeps the same order (the staff role-grant
    // list is rendered from it and should read like the nav).
    ['customers', 'Customers'],
    ['costs', 'Costs'], ['settings', 'Settings']
];
const ALL_TABS = TAB_DEFS.map(t => t[0]);

// Tabs usable while the outlet is locked ("setup mode": new restaurant before its first wallet top-up).
// Everything that takes orders or spends money (POS, orders, kitchen, riders, promotions, chat...) is excluded.
// Discounts is in: offers can be prepared before go-live and the tab has no side effects.
// Chat is NOT in: it is the customer-conversation tab, and the WhatsApp connection is done by Supreme.
// The database rules also refuse order/table-session writes while locked; this list is the friendly UI layer.
export const SETUP_TABS = ['dashboard', 'menu', 'categories', 'combos', 'staff-management', 'tables', 'discounts', 'inventory', 'settings', 'costs', 'notifications', 'customer-app'];
const _allExcept = (skip) => ALL_TABS.filter(t => !skip.includes(t));

// Built-in matrix — the default for every outlet until an admin saves a
// customized copy to settings/roles (Staff Management → Roles).
// Levels feed staff-edit hierarchy: supreme 4, super 3, owner 2, manager 1, cashier 0, waiter -1.
export const DEFAULT_ROLES = {
    // 'Admin' is auth.js's default role (role: adminData.role || 'Admin') — must exist here or canAccessTab fail-closed denies every default login (03df0f7 fallout)
    admin:   { name: 'Admin',   level: 2, tabs: ALL_TABS },
    owner:   { name: 'Owner',   level: 2, tabs: ALL_TABS },
    manager: { name: 'Manager', level: 1, tabs: _allExcept(['settings']) },
    cashier: { name: 'Cashier', level: 0, tabs: ['dashboard', 'walkin', 'tables', 'orders', 'live', 'notifications'] },
    waiter:  { name: 'Waiter',  level: -1, tabs: ['orders', 'live', 'notifications'] }
};

// Active role set for this outlet (settings/roles) — defaults until customized.
export const getRoles = () => state.roles || DEFAULT_ROLES;

// Hierarchy level for a role name. Supreme/super are email-derived fixed
// tiers; everything else comes from its role record. Unknown role = -99.
export const roleLevel = (role) => {
    const k = (role || '').toLowerCase().trim();
    if (k === 'supreme admin') return 4;
    if (k === 'super admin') return 3;
    return Number(getRoles()[k]?.level ?? -99);
};

let _roleWarned = false;
// Menu, Categories and Combos share one sidebar entry (sub-tabs inside the page).
export const MENU_GROUP = ['menu', 'categories', 'combos'];
const navIdFor = (tabId) => `menu-${MENU_GROUP.includes(tabId) ? 'menu' : tabId}`;

// Staff access is fixed, never inferred from a custom level or tab grant.
export const staffAccess = (actor) => {
    if (!actor || actor.isActive === false || actor.disabled === true) return false;
    return actor.isSuper === true || actor.isSupreme === true ||
        ['admin', 'owner', 'manager'].includes(String(actor.role || '').trim().toLowerCase());
};

export const canAccessTab = (tabId) => {
    if (tabId === 'staff-management') return staffAccess(state.adminData);
    if (state.adminData?.isSuper || state.adminData?.isSupreme) return true; // supreme/super bypass the matrix
    const key = (state.adminData?.role || '').toLowerCase().trim();
    // Treat "Super Admin"/"Supreme Admin" role names as full access even when
    // the email doesn't match the configured SUPER_ADMIN_EMAIL (isSuper=false).
    if (key === 'super admin' || key === 'supreme admin') return true;
    const role = getRoles()[key];
    if (role) {
        if (!Array.isArray(role.tabs)) return true;
        if (role.tabs.includes(tabId)) return true;
        // Legacy id: 'app-notifications' was renamed to 'customer-app'. The stored
        // roles are only rewritten when the Settings tab is opened, so honour the
        // old id too — otherwise the Customer APP tab is invisible (a dead end)
        // for every tenant whose roles were saved before the rename.
        if (tabId === 'customer-app' && role.tabs.includes('app-notifications')) return true;
        return false;
    }
    if (!_roleWarned) {
        _roleWarned = true;
        console.warn(`[RoleAccess] Missing/unknown role "${key}" — access denied`);
    }
    return false; // deny by default for unknown roles
};

/**
 * Role-based edit permission for Customer APP sub-tabs.
 * Levels 4/3/2 (supreme/super/owner): full edit + delete.
 * Level 1 (manager): edit only, no delete.
 * Level 0/-1 (cashier/waiter): view only.
 */
export const canEditTab = (tabId) => {
    if (!canAccessTab(tabId)) return false;
    if (state.adminData?.isSuper || state.adminData?.isSupreme) return true;
    const key = (state.adminData?.role || '').toLowerCase().trim();
    if (key === 'super admin' || key === 'supreme admin') return true;
    const role = getRoles()[key];
    const level = role ? role.level : -99;
    return level >= 2; // owner+ can edit
};

/**
 * Role-based delete permission for Customer APP sub-tabs.
 * Only levels 4/3/2 (supreme/super/owner) can delete.
 */
export const canDeleteTab = (tabId) => {
    if (!canAccessTab(tabId)) return false;
    if (state.adminData?.isSuper || state.adminData?.isSupreme) return true;
    const key = (state.adminData?.role || '').toLowerCase().trim();
    if (key === 'super admin' || key === 'supreme admin') return true;
    const role = getRoles()[key];
    const level = role ? role.level : -99;
    return level >= 2; // owner+ can delete
};

/**
 * Returns a human-readable role label for display.
 */
export const roleLabel = () => {
    if (state.adminData?.isSupreme) return 'Supreme Admin';
    if (state.adminData?.isSuper) return 'Super Admin';
    const key = (state.adminData?.role || '').toLowerCase().trim();
    const role = getRoles()[key];
    return role ? role.name : key;
};

// --- PHASE 3.25: DATA LOADING (extracted for clarity) ---
export async function loadTabData(tabId) {
    switch (tabId) {
        case 'dashboard': {
            const [{ loadRiders: lr, isRidersSubscribed }, { renderOrders }] = await Promise.all([
                mod('riders'), mod('orders')
            ]);
            // Dashboard boot can land after the Riders tab already subscribed
            // (module imports are async) — reloading here would drop the
            // riderStats listener and blank every rider's Orders/Wallet.
            if (!isRidersSubscribed()) lr({ withStats: false });
            renderOrders(state.lastOrdersSnap);
            mod('promotions').then(m => m.watchDashboardStatus?.(canAccessTab('promotions'))).catch(e => console.warn('[UI] Promotion status unavailable',e));
                mod('wallet-alert').then(m => m.loadWalletAlert()).catch(e => console.warn('[UI] wallet alert failed:', e));
            mod('setup-checklist').then(m => m.loadSetupChecklist()).catch(e => console.warn('[UI] setup checklist failed:', e));
            break;
        }
        case 'orders': {
            const { loadOrdersPage } = await mod('orders');
            loadOrdersPage(true);
            break;
        }
        case 'live': {
            const { loadTableManagement } = await mod('tables');
            loadTableManagement();
            break;
        }
        case 'liveTracker': {
            const { initLiveRiderTracker } = await mod('tracker');
            initLiveRiderTracker();
            break;
        }
        case 'catalog':
        case 'categories':
        case 'menu': {
            const { loadCategories, loadMenu } = await mod('catalog');
            loadCategories();
            loadMenu();
            break;
        }
        case 'combos': {
            const { loadCombos } = await mod('catalog');
            loadCombos();
            break;
        }
        case 'riders': {
            const { loadRiders } = await mod('riders');
            loadRiders();
            break;
        }
        case 'feedback': {
            const { loadFeedbacks } = await mod('feedback');
            loadFeedbacks();
            break;
        }
        case 'loyalty': {
            const { state } = await import('./state.js');
            if (!state.features?.loyalty) {
                showToast('Loyalty feature is disabled. Enable it in Settings > Features.', 'info');
                const prevTab = document.querySelector('.nav-btn.active')?.dataset.tab || 'dashboard';
                document.querySelector(`[data-tab="${prevTab}"]`)?.click();
                return;
            }
            const { loadLoyalty } = await mod('loyalty');
            await loadLoyalty();
            break;
        }
        case 'walkin': {
            const { loadWalkinMenu, _initPosKeyboardShortcuts } = await mod('pos');
            loadWalkinMenu();
            _initPosKeyboardShortcuts();
            break;
        }
        case 'staff-management': {
            if (!staffAccess(state.adminData)) return;
            const staff = await mod('staff-management');
            await staff.mountStaff();
            break;
        }
        case 'settings': {
            const { loadStoreSettings } = await mod('settings');
            loadStoreSettings();
            break;
        }
        case 'customers': {
            const { loadCustomers } = await mod('customers');
            loadCustomers();
            break;
        }
        case 'reports': {
            const { loadReports } = await mod('analytics');
            loadReports();
            break;
        }
        case 'inventory': {
            const { loadInventory } = await mod('inventory');
            loadInventory();
            break;
        }
        case 'riderAnalytics': {
            const { initRiderAnalytics } = await mod('rider-analytics');
            initRiderAnalytics();
            break;
        }
        case 'payments': { const { renderOrders } = await mod('orders'); renderOrders(state.lastOrdersSnap); break; }
        case 'costs': {
            const { loadCosts } = await mod('costs');
            loadCosts();
            break;
        }
        case 'expenses': {
            const { state } = await import('./state.js');
            if (!state.features?.expense) {
                showToast('Expense feature is disabled. Enable it in Settings > Features.', 'info');
                // Switch back to previous tab or dashboard
                const prevTab = document.querySelector('.nav-btn.active')?.dataset.tab || 'dashboard';
                document.querySelector(`[data-tab="${prevTab}"]`)?.click();
                return;
            }
            const { loadExpenses, initExpenseModals } = await mod('expenses');
            loadExpenses();
            initExpenseModals();
            break;
        }
        case 'promotions': {
            const { loadPromotions } = await mod('promotions');
            loadPromotions();
            break;
        }
        case 'customer-app': {
            const { loadCustomerApp } = await mod('customer-app');
            loadCustomerApp();
            break;
        }
        case 'discounts': {
            const { loadDiscounts } = await mod('discounts');
            loadDiscounts();
            break;
        }
        case 'tables': {
            const { loadTableManagement } = await mod('tables');
            loadTableManagement();
            break;
        }
        case 'chat': {
            const { loadChat } = await mod('chat');
            loadChat();
            break;
        }
        default: {
            console.warn('[loadTabData] No data loader for tab:', tabId);
        }
    }
}

export function planNotice(tabId) {
    const a = state.planAccess;
    if (a?.version !== 2) return '';
    const p = planState(a);
    if (tabId === 'chat' && !p.whatsapp) return 'WhatsApp ordering requires its own paid add-on.';
    if ((['riders','riderAnalytics','liveTracker'].includes(tabId) && !p.riders) || (['loyalty','feedback','website'].includes(tabId) && !p.growth))
        return 'Upgrade to Growth to use this feature.';
    if (!p.pos && ['walkin'].includes(tabId)) return 'FoodHubbie has suspended this channel. Contact support.';
    return '';
}
// Channel-specific guidance stays on the relevant tab so a restaurant can
// manage existing tables, view its setup/history and understand how to resume.
export function renderOrderingPlanNotice(tabId) {
    const channel = tabId === 'customer-app' ? 'app' : ['tables','qr-menu-offer'].includes(tabId) ? 'qr' : null;
    if (!channel) return;
    const host = tabId === 'qr-menu-offer' ? document.querySelector('[data-settings-section="qr-menu-offer"]') : document.getElementById('tab-' + tabId);
    if (!host) return;
    host.querySelector('[data-ordering-plan-notice]')?.remove();
    const a = state.planAccess;
    if (a?.version !== 2) return;
    const p = planState(a), name = channel === 'qr' ? 'QR ordering' : 'Customer App ordering';
    const paused = !p[channel], suspended = a.stoppedChannels?.[channel] === true;
    const notice = document.createElement('section');
    notice.dataset.orderingPlanNotice = channel;
    notice.setAttribute('role', paused ? 'alert' : 'status');
    notice.style.cssText = 'margin:0 0 16px;padding:16px 18px;border:1px solid '+(paused?'#e9b567':'#a7d8be')+';border-radius:12px;background:'+(paused?'#fff4df':'#eaf8f0')+';color:'+(paused?'#854d0e':'#164d34')+';display:grid;gap:8px;text-align:left';
    const title = document.createElement('strong');
    title.textContent = paused ? name + ' paused' : name + (p.status === 'trial' ? ' · free setup trial' : ' · Growth');
    const detail = document.createElement('p'); detail.style.margin = '0';
    detail.textContent = suspended ? 'FoodHubbie has manually suspended this channel. Contact support to restore ordering.' : paused ? (a.plan === 'trial' ? 'Your five-day free trial has ended. ' : 'Starter does not include this ordering channel. ') + 'New customer orders are paused. POS, existing orders and your saved data remain available.' : p.status === 'trial' ? 'Explore without usage charges during your five-day setup trial. Activate Growth before the trial ends to keep new orders flowing.' : 'QR and Customer App orders use your prepaid Growth credit at 1% of the eligible item subtotal.';
    notice.append(title, detail);
    if (!suspended && (paused || p.status === 'trial')) {
        const cost = document.createElement('p'); cost.style.margin = '0';
        cost.textContent = 'Choose Growth in Costs: ₹300/month + 1% per eligible QR/App order, with ₹1,000 initial usage credit. Ordering resumes after verified activation.' + (a.ledgerEnabled === true ? '' : ' Online payments are not available yet; contact FoodHubbie for assistance.');
        notice.append(cost);
        if (canAccessTab('costs')) {
            const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'btn-primary btn-sm';
            btn.style.justifySelf = 'start'; btn.textContent = 'Activate Growth';
            btn.onclick = async () => { await switchTab('costs'); document.querySelector('[data-plan-buy="growth"]')?.scrollIntoView({block:'center'}); };
            notice.append(btn);
        } else {
            const hint = document.createElement('p'); hint.textContent = 'Ask your restaurant owner to activate Growth.'; notice.append(hint);
        }
    }
    host.prepend(notice);
}
let planDeadlineTimer;
export function renderPlanBanner() {
    clearTimeout(planDeadlineTimer);
    for (const tab of ['tables','customer-app','qr-menu-offer']) renderOrderingPlanNotice(tab);
    let banner = document.getElementById('plan-trial-banner');
    if (state.planAccess?.version !== 2) { banner?.remove(); return; }
    const p = planState(state.planAccess);
    if (p.status === 'trial') planDeadlineTimer = setTimeout(renderPlanBanner, Math.max(1, state.planAccess.trialEndsAt - Date.now()));
    if (!banner) {
        banner = document.createElement('div'); banner.id = 'plan-trial-banner'; banner.setAttribute('role','status');
        banner.style.cssText = 'padding:10px 14px;margin:8px 0;display:flex;gap:10px;flex-wrap:wrap;justify-content:space-between;align-items:center;border-radius:10px;background:#e4f5ed;color:#164d34';
        (document.querySelector('.main') || document.body).prepend(banner);
    }
    banner.replaceChildren();
    const label = document.createElement('span');
    label.textContent = p.status === 'trial' ? `Free setup trial · ${p.daysRemaining} day${p.daysRemaining === 1 ? '' : 's'} remaining` : p.status === 'expired' ? (state.planAccess.plan === 'trial' ? 'Trial ended: QR and Customer App ordering paused. Activate Growth to resume.' : 'Subscription renewal due. Please renew your plan.') : `${state.planAccess.plan === 'growth' ? 'Growth' : 'Starter'} active`;
    const alerts = planAlerts({ planAccess: state.planAccess, planCredits: state.planCredits });
    if (alerts.length) { label.textContent += ' · ' + alerts.map(x => x.text).join(' · '); banner.style.background = '#fff4d7'; banner.style.color = '#854d0e'; } else { banner.style.background = '#e4f5ed'; banner.style.color = '#164d34'; }
    banner.append(label);
    if (canAccessTab('costs')) {
        const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'btn-primary btn-sm';
        btn.textContent = p.status === 'active' ? 'Manage plan' : 'Choose a plan'; btn.onclick = () => switchTab('costs'); banner.append(btn);
    }
}

export const switchTab = async (tabId, skipHistory = false) => {
    if (!canAccessTab(tabId)) {
        // Boot with a blocked landing tab (e.g. hash/#dashboard for a waiter):
        // fall back to the first tab this role can open instead of a blank shell.
        if (!state.currentActiveTab) {
            const fallback = TAB_DEFS.find(([id]) => canAccessTab(id));
            if (fallback) return switchTab(fallback[0], true);
        }
        window.__adminLogger?.warn?.('NAV', `Blocked by role: ${tabId}`);
        showToast(`You don't have access to that section`, 'warning');
        return;
    }
    const planMessage = planNotice(tabId);
    if (planMessage) {
        showToast(planMessage, 'warning');
        if (!state.currentActiveTab) return switchTab('dashboard', true);
        if (canAccessTab('costs')) return switchTab('costs');
        return;
    }
    if (state.locked && !SETUP_TABS.includes(tabId)) {
        if (!state.currentActiveTab) return switchTab('dashboard', true);
        showLockedScreen();
        return;
    }
    if (state.currentActiveTab === tabId) {
        window.__adminLogger?.info('NAV', `Tab already active: ${tabId}`);
        return;
    }

    // --- PHASE 3: DIRTY STATE TRACKING ---
    if (state.settingsDirty && state.currentActiveTab === 'settings') {
        const discard = await showConfirm(
            'You have unsaved changes in Settings. Do you want to discard them?',
            'Unsaved Changes'
        );
        
        if (!discard) {
            document.querySelectorAll('.sidebar li, .bottom-nav .nav-item').forEach(el => {
                el.classList.remove('active');
                if (el.id === navIdFor(state.currentActiveTab) || el.getAttribute('data-tab') === state.currentActiveTab) {
                    el.classList.add('active');
                }
            });
            return;
        }
        state.settingsDirty = false;
        document.getElementById('fhDirty')?.setAttribute('hidden','');
    }

    const previousTab = state.currentActiveTab;
    if (state.currentActiveTab === 'staff-management') window.dispatchEvent(new Event('fh-staff-exit'));
    state.currentActiveTab = tabId;
    syncAttention();
    const titleEl = document.getElementById('currentTabTitle');
    if (titleEl) titleEl.textContent = TAB_DEFS.find(([id]) => id === tabId)?.[1] || tabId;
    window.__adminLogger?.nav('TAB', `Switching: ${previousTab || '(none)'} → ${tabId}`);

    // Reset orders pagination when leaving the orders tab
    if (previousTab === 'orders' && tabId !== 'orders') {
        state.ordersPageData = [];
        state.ordersPageCursor = null;
        state.ordersPageLoading = false;
        state.hasMoreOrders = true;
    }

    if (!skipHistory) {
        history.pushState({ tabId }, "", `#${tabId}`);
    }

    closeSidebar();
    
    // Close other mobile drawers
    const orderDrawer = document.getElementById('orderDrawer');
    const orderOverlay = document.getElementById('orderDrawerOverlay');
    const drawerWasOpen = orderDrawer?.classList.contains('active');
    if (orderDrawer) orderDrawer.classList.remove('active');
    if (orderOverlay) orderOverlay.classList.remove('active');
    if (drawerWasOpen) document.body.style.overflow = '';
    
    window.__tables?.closeDrawer?.();
    
    toggleNotificationSheet(false);

    if (tabId === 'notifications') {
        state.isNotificationPending = false;
        updateNotificationUI();
    }

    if (tabId === 'settings') {
        updateNotificationSettingsUI();
    }

    const body = document.body;
    const posTab = document.getElementById('tab-walkin');

    // Handle POS (Walk-in) Fullscreen on Mobile
    const mobileHeader = document.getElementById('mobileAppHeader');
    if (tabId === 'walkin') {
        if (window.innerWidth < 768) {
            body.classList.add('pos-immersion-active');
            if (mobileHeader) mobileHeader.style.setProperty('display', 'none', 'important');
        }
        if (posTab) posTab.classList.add('pos-fullscreen');
    } else {
        body.classList.remove('pos-immersion-active');
        if (mobileHeader) mobileHeader.style.display = '';
        if (posTab) posTab.classList.remove('pos-fullscreen');
    }

    // Handle Reports Fullscreen/Immersive
    if (tabId === 'reports') {
        body.classList.add('reports-immersive');
    } else {
        body.classList.remove('reports-immersive');
    }

    // Update Sidebar Navigation Active State
    document.querySelectorAll('.sidebar li').forEach(li => li.classList.remove('active'));
    const mainItem = document.getElementById(navIdFor(tabId));
    if (mainItem) mainItem.classList.add('active');

    // Update Mobile Bottom Nav & Header Title
    const mobileTitle = document.getElementById('mobileTabTitle');
    let mobileLabel = null;
    document.querySelectorAll('.bottom-nav .nav-item').forEach(item => {
        item.classList.remove('active');
        if (item.getAttribute('data-tab') === tabId) {
            item.classList.add('active');
            const label = item.querySelector('span:not(.nav-icon)');
            if (label) mobileLabel = label.textContent;
        }
    });
    // Most tabs are not in the bottom bar at all, so without this fallback the
    // header kept the previous tab's name (e.g. "Orders" while on Promotions).
    document.getElementById('mobileMoreBtn')?.classList.toggle('active', !mobileLabel || (tabId === 'live' && canAccessTab('dashboard')));
    if (!mobileLabel) mobileLabel = mainItem?.querySelector('span')?.textContent?.trim() || null;
    if (mobileTitle && mobileLabel) mobileTitle.textContent = mobileLabel;

    // Settings registers its delegated subtab handler at module eval — load it
    // before the tab is visible so the first subtab click can't land in the gap.
    // (Preloading at boot was worse: settings.js ran pre-auth and its blocked-
    // numbers read was denied, leaving an empty cache that Save then wrote as null.)
    if (tabId === 'settings') await mod('settings').catch(e => console.warn('[UI] settings module load failed:', e));

    // Switch Content Tabs
    document.querySelectorAll('.tab-content').forEach(div => {
        div.classList.add('hidden');
    });

    const target = document.getElementById(`tab-${tabId}`);
    const wasAlreadyVisible = !!(target && !target.classList.contains('hidden'));
    console.log(`[SWITCH] target=${!!target}, id=tab-${tabId}`);
    if (target) {
        target.classList.remove('hidden');
        // Prompt 13: fade the newly revealed pane in (skip when re-selecting the
        // already-visible tab, and when the user wants reduced motion — the
        // CSS has no animation then, so this is just a class add/remove).
        if (!wasAlreadyVisible) {
            target.classList.add('fade-in');
            setTimeout(() => target.classList.remove('fade-in'), 150);
        }
        const _targetDisplay = getComputedStyle(target).display;
        const _targetHeight = target.offsetHeight;
        console.log(`[SWITCH] removed hidden, classes="${target.className}", display=${_targetDisplay}, height=${_targetHeight}`);

        const mainEl = document.querySelector('.main');
        if (mainEl) mainEl.scrollTop = 0;
        if (document.documentElement) document.documentElement.scrollTop = 0;
        if (document.body) document.body.scrollTop = 0;

        // --- PHASE 3.25: PARALLEL CLEANUP (error-isolated) ---
        const cleanupTasks = [];
        if (tabId !== 'catalog' && tabId !== 'categories') cleanupTasks.push(mod('catalog').then(m => m.cleanupCatalog?.()));
        if (tabId !== 'riders' && tabId !== 'dashboard' && tabId !== 'live') cleanupTasks.push(mod('riders').then(m => m.cleanupRiders?.()));
        if (tabId !== 'feedback') cleanupTasks.push(mod('feedback').then(m => m.cleanupFeedbacks?.()));
        if (tabId !== 'liveTracker') cleanupTasks.push(mod('tracker').then(m => { m.stopRiderLocationListener?.(); m.cleanupLiveRiderTracker?.(); }));
        if (tabId !== 'inventory') cleanupTasks.push(mod('inventory').then(m => m.cleanupInventory?.()));
        if (tabId !== 'reports') cleanupTasks.push(mod('analytics').then(m => m.cleanupReports?.()));
        if (tabId !== 'promotions') cleanupTasks.push(mod('promotions').then(m => m.cleanupPromotions?.()));
        if (tabId !== 'customer-app') cleanupTasks.push(mod('customer-app').then(m => m.cleanupCustomerApp?.()));
        if (tabId !== 'discounts') cleanupTasks.push(mod('discounts').then(m => m.cleanupDiscounts?.()));
        if (tabId !== 'discounts') cleanupTasks.push(mod('discountsReports').then(m => m.closeDiscountsReports?.()));
        if (tabId !== 'tables') cleanupTasks.push(mod('tables').then(m => m.cleanupTables?.()));
        if (tabId !== 'chat') cleanupTasks.push(mod('chat').then(m => m.cleanupChat?.()));
        if (tabId !== 'expenses') cleanupTasks.push(mod('expenses').then(m => m.cleanupExpenses?.()));
        if (tabId !== 'costs') cleanupTasks.push(mod('costs').then(m => m.cleanupCosts?.()));
        if (tabId !== 'security-audit') cleanupTasks.push(mod('security-audit').then(m => m.cleanupSecurityAudit?.()));
        await Promise.allSettled(cleanupTasks);
        console.log(`[SWITCH] cleanup done for ${tabId}`);

// --- PHASE 3.25: DATA REFRESH ---
    window.__adminLogger?.data('TAB', `Loading data for: ${tabId}`);
    try {
        await loadTabData(tabId);
        renderOrderingPlanNotice(tabId);
    } catch (loadErr) {
        window.__adminLogger?.error('TAB', `Load error for ${tabId}: ${loadErr.message}`, loadErr);
    }

    await loadLucide();
        window.lucide.createIcons({ root: target });

        applyDataLabels();

        console.log(`[SWITCH] DONE: tab=${tabId}, height=${target.offsetHeight}, childCount=${target.children.length}`);
        window.__adminLogger?.success('TAB', `Tab loaded: ${tabId}`);
    } else {
        window.__adminLogger?.warn('TAB', `Tab target not found: tab-${tabId}`);
    }
};

export const applyDataLabels = () => {
    const isMobile = window.innerWidth <= 768;
    document.querySelectorAll('table.premium-table-v4, table.mobile-card-table').forEach(table => {
        // Tables in inactive tabs are invisible; labelling them is pure work and
        // this runs on every DOM mutation. Modals live outside .tab-content, so
        // they are still labelled.
        if (table.closest('.tab-content.hidden')) return;
        const headers = [];
        table.querySelectorAll('thead th').forEach(th => {
            headers.push(th.textContent.trim());
        });
        if (headers.length === 0) return;
        table.querySelectorAll('tbody tr').forEach(row => {
            row.querySelectorAll('td').forEach((td, index) => {
                if (index < headers.length) {
                    td.setAttribute('data-label', headers[index]);
                }
            });
        });
        table.classList.toggle('mobile-card-table', isMobile);
    });
};

let _dataLabelTimer = null;
const tableObserver = new MutationObserver(() => {
    if (_dataLabelTimer) cancelAnimationFrame(_dataLabelTimer);
    _dataLabelTimer = requestAnimationFrame(() => { _dataLabelTimer = null; applyDataLabels(); });
});
const observerTarget = document.getElementById('main-content') || document.body;
tableObserver.observe(observerTarget, { childList: true, subtree: true });

export const toggleMobileCart = (state) => import('./features/pos.js').then(m => m.toggleMobileCart(state));

const SUPPORT_NUMBER = '919724649971';
// Build a prefilled support link so every hand-off says what the owner actually needs.
export const supportWa = (text) => `https://wa.me/${SUPPORT_NUMBER}?text=${encodeURIComponent(text)}`;
// A hand-off must identify the tenant: Supreme Admin finds an outlet by its
// business id + outlet id (that exact pair is the profile URL) and the admin
// email says who is asking. A store name alone is ambiguous. Wording lives once
// in support-wa.js; every "contact support" button goes through here.
export function supportWaFor(kind = 'topup', opts = {}) {
    return supportWa(supportWaText(kind, {
        storeName: opts.storeName || state.storeName,
        amount: opts.amount,
        bid: BUSINESS_ID(),
        oid: Outlet.current,
        email: (state.adminData && state.adminData.email) || '',
        outletName: opts.outletName,
        outletNo: opts.outletNo,
        phone: opts.phone,
    }));
}
const LOCK_MSG = `Your restaurant is in <strong>setup mode</strong>. You can set up your menu, tables and settings now. To start taking orders, add a minimum wallet balance of <strong>\u20B9${MIN_TOPUP.toLocaleString('en-IN')}</strong>. Contact FoodHubbie support and we will add it once your payment is received.`;

// Dismissible popup shown when a locked outlet tries something that needs go-live.
export function showLockedScreen() {
    let el = document.getElementById('locked-screen');
    if (!el) {
        el = document.createElement('div');
        el.id = 'locked-screen';
        el.setAttribute('role', 'dialog');
        el.setAttribute('aria-modal', 'true');
        el.setAttribute('aria-label', 'Top up required to go live');
        el.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(10,10,10,.8);display:flex;align-items:center;justify-content:center;text-align:center;padding:24px;';
        el.innerHTML = `
            <div style="max-width:480px;color:#fff">
                <h2 style="font-size:22px;font-weight:800;margin-bottom:12px">Top up to go live</h2>
                <p style="font-size:15px;color:rgba(255,255,255,.8);line-height:1.7;margin-bottom:24px">${LOCK_MSG}</p>
                <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
                    <button type="button" class="btn btn-primary" id="lockedContactBtn" style="padding:12px 24px;font-size:15px">Contact support</button>
                    <button type="button" class="btn btn-secondary" id="lockedCloseBtn" style="padding:12px 24px;font-size:15px">Continue setup</button>
                </div>
            </div>`;
        document.body.appendChild(el);
        el.querySelector('#lockedContactBtn').addEventListener('click', () => window.open(supportWaFor('topup'), '_blank', 'noopener'));
        const close = () => { el.style.display = 'none'; };
        el.querySelector('#lockedCloseBtn').addEventListener('click', close);
        el.addEventListener('click', (e) => { if (e.target === el) close(); });
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && el.style.display !== 'none') close(); });
    }
    el.style.display = 'flex';
    el.querySelector('#lockedCloseBtn')?.focus();
}

// Called once the outlet is known to be locked: show a slim persistent banner and make sure
// we are not sitting on an operations tab.
export function enterSetupMode() {
    syncAttention(true);
    document.body.classList.add('setup-mode');
    if (!document.getElementById('locked-banner')) {
        const b = document.createElement('div');
        b.id = 'locked-banner';
        b.setAttribute('role', 'status');
        b.style.cssText = 'position:sticky;top:0;z-index:60;background:#fef3c7;color:#78350f;padding:8px 14px;font-size:13px;display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap;';
        b.innerHTML = `<span>Setup mode: add a minimum wallet balance of \u20B9${MIN_TOPUP.toLocaleString('en-IN')} to start taking orders.</span><button type="button" class="btn-secondary btn-sm" id="lockedBannerBtn">Contact support</button>`;
        (document.querySelector('.main') || document.body).prepend(b);
        b.querySelector('#lockedBannerBtn').addEventListener('click', () => window.open(supportWaFor('topup'), '_blank', 'noopener'));
    }
    if (state.currentActiveTab && !SETUP_TABS.includes(state.currentActiveTab)) {
        switchTab('dashboard', true);
        // Keep the URL in step, otherwise a refresh deep-links straight back to the blocked tab.
        history.replaceState({ tabId: 'dashboard' }, '', '#dashboard');
    }
    // Dim the sections that cannot be used yet, so the sidebar shows what is actually open
    // instead of offering seven paywalls. They stay clickable — the popup explains why.
    document.querySelectorAll('.nav-btn[data-tab], .nav-item[data-tab]').forEach((b) => {
        b.classList.toggle('is-setup-locked', !SETUP_TABS.includes(b.dataset.tab));
    });
}

export function leaveSetupMode() {
    document.body.classList.remove('setup-mode');
    document.getElementById('locked-banner')?.remove();
    document.getElementById('locked-screen')?.remove();
    document.querySelectorAll('.is-setup-locked').forEach((b) => b.classList.remove('is-setup-locked'));
}

export const ui = {
    showConfirm,
    showToast,
    toggleSidebar,
    closeSidebar,
    switchTab,
    toggleMobileCart
};


// --- INITIAL DATA-LABEL APPLICATION ---
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', applyDataLabels);
} else {
    applyDataLabels();
}

window.addEventListener('resize', applyDataLabels);

// --- NAV VISIBILITY (role gates + expense feature flag) ---
async function refreshNavVisibility() {
    const { state } = await import('./state.js');
    const expenseOn = state.features?.expense === true;
    const loyaltyOn = state.features?.loyalty === true;
    TAB_DEFS.forEach(([tab]) => {
        const show = canAccessTab(tab) && (tab !== 'expenses' || expenseOn) && (tab !== 'loyalty' || loyaltyOn);
        if (MENU_GROUP.includes(tab)) return; // handled below: one shared entry
        const li = document.getElementById(`menu-${tab}`);
        if (li) li.style.display = show ? '' : 'none';
        document.querySelectorAll(`.nav-item[data-tab="${tab}"]`).forEach(b => b.style.display = show ? '' : 'none');
    });
    refreshMenuGroupNav();
    syncMobileActions(canAccessTab);
}

// Menu / Categories / Combos: one sidebar entry, shown if the role can reach any of the three,
// opening the first one it can reach; each sub-tab shows only if that tab is allowed (same rules as before).
function refreshMenuGroupNav() {
    const allowed = MENU_GROUP.filter(canAccessTab);
    const li = document.getElementById('menu-menu');
    if (li) {
        li.style.display = allowed.length ? '' : 'none';
        const btn = li.querySelector('[data-tab]');
        if (btn && allowed.length) btn.setAttribute('data-tab', allowed[0]);
    }
    document.querySelectorAll('.mc-subtab').forEach(b => { b.style.display = allowed.includes(b.dataset.tab) ? '' : 'none'; });
    document.querySelectorAll('.mc-subtabs').forEach(bar => { bar.style.display = allowed.length > 1 ? '' : 'none'; });
}

let _featureWatchInterval = null;
function startFeatureFlagWatcher() {
    if (_featureWatchInterval) return;
    _featureWatchInterval = setInterval(() => {
        refreshNavVisibility().catch(console.error);
    }, 500);
}
function stopFeatureFlagWatcher() {
    if (_featureWatchInterval) {
        clearInterval(_featureWatchInterval);
        _featureWatchInterval = null;
    }
}

document.addEventListener('DOMContentLoaded', async () => {
    await refreshNavVisibility();
    startFeatureFlagWatcher();
});

window.addEventListener('popstate', (event) => {
    const state = event.state;
    
    // 1. Handle UI Component closing (Back button closes drawer/sidebar first)
    if (state && (state.action === 'closeDrawer' || state.action === 'closeUI')) {
        if (state.action === 'closeDrawer') {
            const el = document.getElementById(state.targetId);
            if (el) el.classList.remove('active');
        } else if (state.target === 'sidebar') {
            closeSidebar();
        } else if (state.target === 'notifications') {
            toggleNotificationSheet(false);
        }
        return;
    }

    // 2. Handle Tab Navigation
    if (state && state.tabId) {
        console.log(`[History] Navigating to tab: ${state.tabId}`);
        switchTab(state.tabId, true);
    } else {
        const hash = window.location.hash.replace('#', '');
        if (hash) switchTab(hash, true);
        else switchTab('dashboard', true);
    }
});
