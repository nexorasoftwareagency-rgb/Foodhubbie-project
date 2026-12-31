import { state } from './state.js';
import { syncAppBadge } from './utils.js';
import { initRealtimeListeners, cleanupOrders } from './features/orders.js';
import { cleanupCatalog } from './features/catalog.js';
import { cleanupRiders } from './features/riders.js';
import { cleanupInventory } from './features/inventory.js';
import { cleanupFeedbacks } from './features/feedback.js';
import { cleanupLiveRiderTracker } from './features/tracker.js';
import { cleanupRiderAnalytics } from './features/rider-analytics.js';
import * as ui from './ui.js';
import { dismissOrderCard, updateNotificationUI } from './features/notifications.js';

export function clearStateForOutletSwitch() {
    console.log("[State] Clearing state for outlet isolation...");
    cleanupCatalog();
    cleanupRiders();
    cleanupInventory();
    cleanupOrders();
    cleanupFeedbacks();
    cleanupLiveRiderTracker();
    cleanupRiderAnalytics();

    state.categories = [];
    state.allWalkinDishes = [];
    state.ordersMap.clear();
    state.lastOrdersSnap = null;
    state.lastDishesSnap = null;
    state.ridersList = [];
    state.riderStatsData = {};
    state.notifications = [];
    state.unacknowledgedOrders.clear();
    dismissOrderCard();
    syncAppBadge();
    state.orderStatusSeen.clear();
    updateNotificationUI();

    const containers = [
        'categoryList', 'menuGrid', 'walkinDishGrid', 'walkinCategoryTabs',
        'ordersTable', 'ordersTableFull', 'liveOrdersTable', 'ridersTable'
    ];
    containers.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.innerHTML = "";
    });
}

export function updateBranding() {
    const badge = document.getElementById('outletBadge');
    const mobBadge = document.getElementById('mobileOutletBadge');
    const sidebarBrand = document.getElementById('sidebarBrandText');

    if (sidebarBrand) sidebarBrand.innerText = 'FOODHUBBIE';
    document.title = 'FoodHubbie | Admin Dashboard';

    const isPizza = state.currentOutlet !== 'cake';
    const ridersMenu = document.getElementById("menu-riders");
    if (ridersMenu) {
        const isSuper = state.adminData && state.adminData.isSuper;
        ridersMenu.classList.toggle('hidden', !(isPizza || isSuper));
    }
    refreshBrand();
}

async function refreshBrand() {
    const badge = document.getElementById('outletBadge');
    const mobBadge = document.getElementById('mobileOutletBadge');
    try {
        const { Outlet, get } = await import('./firebase.js');
        const snap = await get(Outlet.ref('settings/Store'));
        const storeName = snap.exists() && snap.val().storeName ? snap.val().storeName : 'Our Restaurant';
        // Cached for support hand-offs (the prefilled text names the restaurant).
        // A support click must build its text synchronously: window.open after an
        // await would be popup-blocked.
        state.storeName = snap.exists() && snap.val().storeName ? snap.val().storeName : '';
        if (badge) badge.innerText = storeName;
        if (mobBadge) mobBadge.innerText = storeName;
    } catch (_) {
        state.storeName = '';
        if (badge) badge.innerText = 'Our Restaurant';
        if (mobBadge) mobBadge.innerText = 'Our Restaurant';
    }
}

export function switchOutlet(val) {
    const isAdmin = state.adminData;
    const key = (isAdmin?.role || '').toLowerCase().trim();
    const canSwitch = isAdmin && (isAdmin.isSuper || isAdmin.isSupreme || key === 'owner');

    if (!canSwitch && isAdmin && isAdmin.outlet !== val) {
        console.error("[Security] Unauthorized switch attempt blocked:", val);
        import('./utils.js').then(u => u.showToast("Unauthorized: Access restricted to your assigned outlet", "error"));

        const desktopSwitcher = document.getElementById('outletSwitcher');
        const mobileSwitcher = document.getElementById('outletSwitcherMobile');
        if (desktopSwitcher) desktopSwitcher.value = state.currentOutlet;
        if (mobileSwitcher) mobileSwitcher.value = state.currentOutlet;
        return;
    }

    clearStateForOutletSwitch();
    sessionStorage.setItem('adminSelectedOutlet', val);
    state.currentOutlet = val;
    window.currentOutlet = val;

    const desktopSwitcher = document.getElementById('outletSwitcher');
    const mobileSwitcher = document.getElementById('outletSwitcherMobile');
    if (desktopSwitcher && desktopSwitcher.value !== val) desktopSwitcher.value = val;
    if (mobileSwitcher && mobileSwitcher.value !== val) mobileSwitcher.value = val;

    updateBranding();
    initRealtimeListeners();

    const activeTabId = document.querySelector('.nav-links li.active')?.id.replace('menu-', '') || 'dashboard';
    ui.switchTab(activeTabId);

    console.log("[Branding] Admin switched outlet to:", val);

    document.dispatchEvent(new CustomEvent('switchOutlet', { detail: { outlet: val } }));
}

export async function openOutletInNewTab() {
    // Dynamically pick the other outlet from the registry (no hardcoded ternary)
    const { BUSINESS_BY_OUTLET } = await import('./firebase.js');
    const allOutlets = Object.keys(BUSINESS_BY_OUTLET);
    const brand = allOutlets.find(o => o !== state.currentOutlet) || allOutlets[0];
    const url = new URL(window.location.origin + window.location.pathname);
    url.searchParams.set('brand', brand);
    window.open(url.toString(), '_blank');
}
