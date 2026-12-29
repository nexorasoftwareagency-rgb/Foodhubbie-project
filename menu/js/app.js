/**
 * Menu/js/app.js
 * Wires together firebase.js, session.js, cart.js, order.js, ui.js.
 * This is the only file with top-level event listener registration.
 */
import { outletRef, get, onValue, push, set, OUTLET, BUSINESS_ID, ensureAnonAuth, isConnected, update, runTransaction, LINK_INCOMPLETE, query, orderByChild, equalTo } from './firebase.js';
import { initSession, ensureSession, Session, saveCheckoutContact, cleanupSession, detachSessionListeners, reattachSessionWatch, touchSession, createOrderGroup, getCurrentGroupOrders, assertOutletEnabled, assertWalletGate } from './session.js';
import { Cart, addLine, setQty, clearCart, lineCount, subtotal as cartSubtotal, isEmpty as cartIsEmpty, restoreCart, getQRStorageKey, setCartScope } from './cart.js';
import { placeOrder } from './order.js';
import { validateCoupon } from './discount.js';
import * as UI from './ui.js';
import { haptic } from './ui.js';
import { esc } from './ui.js';
import { comboPriceTotal, bakeComboUnitPrices, isComboActive } from '../../shared/combo-math.js';
import { normalizeSizes, defaultSize, dishPrice, customizeUnitPrice } from '../shared/dish-pricing.js';
import { initAppCheckout, openCheckout, cancelAppOrder } from './app-checkout.js';
import { ensureDeviceAccess, renderOrdersTab, renderLoyaltyTab, openAccountTab, signInWithPhone, isSignedIn, initCustomer, maybeStartOnboarding, renderCustomerPromotions, rememberIdentity, getProfile, openNotificationsTab, listActiveRewards } from './customer.js';
import { promptInstall, isInstalled, isIOS } from './pwa-install.js';

// Deploy watcher: shows the "Update app" popup when this site's version.json changes.
import '../../shared/app-update.js';

// ---------------------------------------------------------------
// Module state for menu browsing
// ---------------------------------------------------------------
const M = {
    categories: [], dishes: [], combos: [],
    activeCategory: 'all',
    sortKey: 'popularity',
    draftDish: null, draftSize: null, draftAddons: [], draftQty: 1,
    _savedDraft: null, // preserved draft when group choice interrupts customization
    taxEnabled: true, taxName: 'GST', taxPercent: 5, taxRates: [{ name: 'GST', rate: 5 }],
    serviceChargeEnabled: false, serviceChargeName: 'Service Charge', serviceChargeRate: 0,
    ordersCache: {},     // local cache of orders belonging to this session, for the bill summary
    _sessionOrders: {},  // raw session-order map from the live session query
    _sessionOrdersUnsub: null, // one live query listener for the whole session
    _sessionOrdersSid: null,   // the session that listener is bound to
    currentOrderId: null,
    guestCount: 1,
    _guestCountDirty: false,
    _placing: false,
    appliedDiscount: null,  // { discountId, name, couponCode, amount, ... }
};

// ---------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------

// The guest may NOT read orders/{id} directly: that would expose any
// order whose id they could guess. The rules grant ONE filtered query
// instead - "every order of MY table session" - and only when the
// queried sessionId is a live table session of this outlet:
//   database.rules.json -> businesses/$bid/outlets/$oid/orders/.read
// One query replaces the per-order reads (N reads -> 1) and it keeps
// the live status updates for the tracking screen.
function sessionOrdersQuery(sessionId) {
    const sid = sessionId || Session.sessionId;
    if (!sid) return null;
    return query(outletRef('orders'), orderByChild('sessionId'), equalTo(sid));
}

// One-shot read of the session's orders. Returns {} when there is no
// session yet (a direct/app order has no table session) or when the read
// is denied/offline - the caller never has to guard the call.
async function _fetchSessionOrders() {
    const q = sessionOrdersQuery();
    if (!q) return {};
    try { const snap = await get(q); return snap.val() || {}; } catch (_) { return {}; }
}

// One live listener for the whole session. The cache keeps ONLY the
// current group's orders, so a multi-bill group never sees another
// group's items (the bill card and history read the group list).
function _ensureSessionOrdersListener() {
    const sid = Session.sessionId;
    if (!sid) return;
    if (M._sessionOrdersUnsub && M._sessionOrdersSid === sid) return;
    if (M._sessionOrdersUnsub) { M._sessionOrdersUnsub(); M._sessionOrdersUnsub = null; }
    M._sessionOrdersSid = sid;
    M._sessionOrdersUnsub = onValue(sessionOrdersQuery(sid), (snap) => {
        const val = snap.val() || {};
        const prev = M._sessionOrders;
        M._sessionOrders = val;
        const groupOrders = _syncOrdersCache();
        // Status-change toast (current group only - another group's order
        // is not this guest's business).
        groupOrders.forEach(oid => {
            const newStatus = val[oid]?.status;
            const oldStatus = prev[oid]?.status;
            if (oldStatus && oldStatus !== newStatus && ['Confirmed', 'Preparing', 'Ready', 'Served'].includes(newStatus)) {
                const labels = { Confirmed: 'Order Confirmed', Preparing: 'Order being prepared', Ready: 'Order Ready', Served: 'Order Served' };
                UI.showToast(labels[newStatus] || `Order ${newStatus}`, 'success');
            }
        });
        // The tracking screen follows the order it is showing.
        if (M.currentOrderId && val[M.currentOrderId]) {
            UI.renderTracking(M.currentOrderId, val[M.currentOrderId], Session.table?.number);
        }
        const session = Session.session;
        if (session) {
            UI.renderSessionBillCard(session, M.ordersCache, M.taxName, M.taxPercent, M.taxEnabled, M.serviceChargeEnabled, M.serviceChargeName, M.serviceChargeRate, M.taxRates, groupOrders);
        }
    }, () => { /* permission denied / offline - the cache simply stays as it is */ });
}

// Rebuild the order cache from the raw session map, keeping ONLY the
// current group's orders. Called from BOTH the session-query listener and
// the session-update handler: the two arrive in either order (the order
// write lands before the session's group list is updated), and the bill
// card must not miss an order in between.
function _syncOrdersCache() {
    const groupOrders = getCurrentGroupOrders();
    const next = {};
    groupOrders.forEach(oid => { if (M._sessionOrders[oid]) next[oid] = M._sessionOrders[oid]; });
    M.ordersCache = next;
    return groupOrders;
}

async function _allOrdersServed() {
    const groupOrders = getCurrentGroupOrders();
    if (groupOrders.length === 0) return true;
    const map = await _fetchSessionOrders();
    groupOrders.forEach(oid => { if (map[oid]) M.ordersCache[oid] = map[oid]; });
    return groupOrders.every(oid => {
        const o = M.ordersCache[oid];
        return o && (o.status === 'Cancelled' || o.status === 'Served' || o.status === 'Delivered');
    });
}

function _groupTotalForBill() {
    const groupOrders = getCurrentGroupOrders();
    let total = 0;
    groupOrders.forEach(oid => {
        const o = M.ordersCache[oid];
        if (o && o.status !== 'Cancelled') total += Number(o.total || 0);
    });
    return total;
}

// ---------------------------------------------------------------
// BOOT
// ---------------------------------------------------------------
let _bootReady = false;
let _bootWatchdog = null;

// Token genuinely doesn't match any table on this outlet — a data/config
// problem, NOT a network problem. Shows the already-built #screenInvalid
// screen instead of the misleading offline banner.
function _showInvalidToken() {
    document.getElementById('loadingOverlay').style.display = 'none';
    document.getElementById('offlineBanner').classList.remove('visible');
    UI.showScreen('screenInvalid');
}

// The URL cannot identify a restaurant (?o= without ?b= on a non-legacy
// outlet, or ?b= without ?o=). Shows the Customer App features page —
// multi-business SaaS: no default outlet, every restaurant identified by
// its own ?b= (business) + ?o= (outlet) pair.
// ?t= table token links bypass this: initSession() resolves the outlet
// from the token itself.
function _showIncompleteLink() {
    document.getElementById('loadingOverlay').style.display = 'none';
    document.getElementById('offlineBanner').classList.remove('visible');
    UI.showScreen('screenCustomerApp');
}

// The link carries a table token but names no restaurant (QRs printed before
// 2026-09-22, which put ?t= on the root URL). There is nothing to resolve —
// say so, instead of offering a "tap to retry" that can never succeed.
function _showOutdatedQr() {
    document.getElementById('loadingOverlay').style.display = 'none';
    document.getElementById('offlineBanner').classList.remove('visible');
    const title = document.getElementById('invalidTitle');
    const body = document.getElementById('invalidBody');
    const retry = document.getElementById('invalidRetry');
    if (title) title.textContent = 'This QR code is outdated';
    if (body) body.textContent = 'This link does not say which restaurant it belongs to, so it cannot be opened. Please ask a staff member for the current QR code.';
    if (retry) retry.classList.add('hidden');
    UI.showScreen('screenInvalid');
}

// Real timeout / thrown error / a later step hanging — an actual
// connectivity problem. Shows the offline banner with a working retry.
function _showConnectionIssue() {
    document.getElementById('loadingOverlay').style.display = 'none';
    document.getElementById('offlineBanner').classList.add('visible');
    UI.showScreen('screenWelcome');
    window.addEventListener('online', _retryBoot, { once: true });
}

async function boot() {
    // Diagnostic line — if this ever fails again, check the console for
    // exactly which outlet + token were checked, and whether Firebase
    // was actually connected at that moment.
    const _tokenAttempted = new URLSearchParams(window.location.search).get('t');
    console.log('[Boot] outlet =', OUTLET, '| token =', _tokenAttempted, '| firebase connected =', isConnected());

    // Refuse an ambiguous tenant BEFORE any outletRef() is built — an empty
    // BUSINESS_ID would produce an invalid path and a confusing crash.
    if (LINK_INCOMPLETE) {
        console.warn('[Boot] Incomplete link — business id / outlet id missing.');
        _showIncompleteLink();
        return;
    }

    // A ?t= link bypasses the check above, but one that still names no tenant
    // would read `businesses//…` → PERMISSION_DENIED, which this function then
    // reported as a connection problem the customer retried forever.
    if (_tokenAttempted && (!BUSINESS_ID || !OUTLET)) {
        console.warn('[Boot] Token link names no tenant — outdated QR.', { outlet: OUTLET, business: BUSINESS_ID });
        _showOutdatedQr();
        return;
    }

    // Watchdog: if boot() doesn't finish within 15s for ANY reason
    // (e.g. loadMenu()/ensureSession() hanging on a bad connection —
    // none of those calls have their own timeout), don't leave the
    // user staring at the spinner forever.
    _bootWatchdog = setTimeout(() => {
        if (!_bootReady) {
            console.warn('[Boot] Watchdog fired — boot did not complete in time.');
            _showConnectionIssue();
        }
    }, 15000);

    try {
        const result = await Promise.race([
            initSession().catch((e) => ({ ok: false, reason: 'error', error: e })),
            new Promise(resolve => setTimeout(() => resolve({ ok: false, reason: 'timeout' }), 8000))
        ]);

        // No table at all (installed app / bare link): open as the restaurant's
        // own app — sign in once, then the full menu.
        if (!result.ok && result.reason === 'no-table') {
            await bootDirect();
            return;
        }

        if (!result.ok) {
            console.warn('[Boot] initSession failed — reason:', result.reason, result.error || '');
            if (result.reason === 'invalid-token') {
                _showInvalidToken();
            } else {
                _showConnectionIssue();
            }
            return;
        }

        // Restaurant-disabled gate: if this outlet is disabled, the whole
        // ordering app is blocked regardless of token validity. The rules
        // also deny all unauth writes, so this screen is defense-in-depth
        // plus a clear message instead of a silent permission error.
        try {
            await assertOutletEnabled();
            await assertWalletGate();
        } catch (e) {
            if (e.code === 'OUTLET_DISABLED' || e.code === 'WALLET_CLOSED') {
                document.getElementById('loadingOverlay').style.display = 'none';
                document.getElementById('offlineBanner').classList.remove('visible');
                if (e.code === 'WALLET_CLOSED') {
                    const h3 = document.querySelector('#screenDisabled h3');
                    const p = document.querySelector('#screenDisabled p');
                    if (h3) h3.textContent = 'Ordering temporarily unavailable';
                    if (p) p.textContent = 'Online ordering is paused right now. Please check back later or ask a staff member for assistance.';
                }
                UI.showScreen('screenDisabled');
                clearTimeout(_bootWatchdog);
                return;
            }
            console.warn('[Boot] Disabled check failed (proceeding):', e?.message || e);
        }

        // Register event listeners immediately after session init
        // so the first session:updated event from watchSession() is captured
        window.addEventListener('session:updated', (e) => onSessionUpdated(e.detail));
        window.addEventListener('cart:changed', onCartChanged);

        const t = Session.table;
        document.getElementById('welcomeTableNum').textContent = String(t.number).padStart(2, '0');
        document.querySelectorAll('#menuTableChip').forEach(el => el.textContent = `TABLE ${String(t.number).padStart(2, '0')}`);
        document.getElementById('cartHeaderTitle').textContent = `Your Cart (Table ${String(t.number).padStart(2, '0')})`;

        // Branding + dine-in settings (tax %, etc.) — non-critical, use defaults on failure
        let brandName = '', dineSettings = {};
        try {
            const [brandSnap, dineSettingsSnap] = await Promise.all([
                get(outletRef('settings/Store/storeName')),
                get(outletRef('dineinSettings'))
            ]);
            if (brandSnap.exists()) brandName = brandSnap.val();
            dineSettings = dineSettingsSnap.val() || {};
        } catch (e) {
            console.warn('[Boot] Settings fetch failed, using defaults:', e?.message || e);
        }
        if (brandName) UI.applyBrand(brandName);
        M.taxEnabled = dineSettings.taxEnabled !== false;
        M.taxName = dineSettings.taxName || 'GST';
        M.taxPercent = typeof dineSettings.taxRate === 'number' ? dineSettings.taxRate : 5;
        M.taxRates = (dineSettings.taxRates && Array.isArray(dineSettings.taxRates) && dineSettings.taxRates.length > 0) ? dineSettings.taxRates : (M.taxEnabled ? [{ name: M.taxName, rate: M.taxPercent }] : []);
        M.serviceChargeEnabled = dineSettings.serviceChargeEnabled === true;
        M.serviceChargeName = dineSettings.serviceChargeName || 'Service Charge';
        M.serviceChargeRate = typeof dineSettings.serviceChargeRate === 'number' ? dineSettings.serviceChargeRate : 0;

        // Render today's offers on welcome screen
        const offersRaw = dineSettings.offers;
        const offers = Array.isArray(offersRaw) ? offersRaw : (offersRaw ? Object.values(offersRaw) : []);
        if (offers.length > 0) {
            const offersEl = document.getElementById('welcomeOffers');
            offersEl.innerHTML = offers.slice(0, 3).map(o => `
                <div class="welcome-offer-card">
                    <div class="welcome-offer-title">${UI.esc(o.title || '')}</div>
                    ${o.description ? `<div class="welcome-offer-desc">${UI.esc(o.description)}</div>` : ''}
                    ${o.code ? `<span class="welcome-offer-code">${UI.esc(o.code)}</span>` : ''}
                </div>`).join('');
            offersEl.classList.remove('hidden');
        }

        const bgSnap = await get(outletRef('settings/Store/customerMenuBgImage'));
        if (bgSnap.exists() && bgSnap.val()) {
            const welcomeEl = document.getElementById('screenWelcome');
            const img = new Image();
            img.onload = () => {
                welcomeEl.style.backgroundImage = `url("${encodeURI(String(bgSnap.val())).replace(/"/g, '%22')}")`;
                welcomeEl.classList.add('has-photo');
            };
            img.src = bgSnap.val();
        }

        await loadMenu();

        // Auto-rejoin: if this table already has an active session, create/join
        // it immediately so returning users see their orders without delay.
        // Token validation already set Session.table. If currentSession exists,
        // ensureSession() will find it and restore the user's group context.
        if (Session.table?.currentSession) {
            const sessResult = await ensureSession();
            const qrKey = getQRStorageKey(Session.sessionId); // session-scoped basket
            if (sessResult.isNewSession) {
                clearCart(qrKey); // old expired session's cart has no place in the new one
            } else {
                // Joining an existing session — restore the cart for this session
                restoreCart(qrKey);
            }
            if (sessResult.ok) {
                _bootReady = true;
                if (sessResult.groupChoiceNeeded) {
                    renderGroupChoiceScreen();
                    UI.showScreen('screenChooseGroup');
                    document.getElementById('loadingOverlay').style.display = 'none';
                    return;
                }
                const groupOrders = getCurrentGroupOrders();
                if (groupOrders.length > 0) {
                    const lastOrderId = groupOrders[groupOrders.length - 1];
                    watchOrder(lastOrderId);
                    UI.showScreen('screenTracking');
                    document.getElementById('loadingOverlay').style.display = 'none';
                    return;
                }
                // Session active but no orders — go straight to menu, not welcome
                document.getElementById('loadingOverlay').style.display = 'none';
                UI.showScreen('screenMenu');
                return;
            }
        }

        // No existing session — first visit, start with empty cart
        clearCart();
        document.getElementById('loadingOverlay').style.display = 'none';
        UI.showScreen('screenWelcome');
        _bootReady = true;
    } catch (e) {
        console.error('[Boot] Unexpected error:', e);
        _showConnectionIssue();
    } finally {
        clearTimeout(_bootWatchdog);
        if (_bootReady) _afterBoot();
        _appReady();
    }
}

// Make #app visible once boot completes — prevents FOUC on refresh.
// .app-ready releases the inline pre-boot gate in index.html; without it the
// loading overlay can never be hidden (a stylesheet !important beats
// style.display).
function _appReady() {
    document.documentElement.classList.add('app-ready');
    const app = document.getElementById('app');
    if (app) app.style.visibility = 'visible';
}

// ---------------------------------------------------------------
// DIRECT MODE (no table): sign in once with phone (+ optional name), then the
// full menu is always the first screen. Ordering happens in-app (delivery or
// pickup) via js/app-checkout.js — no table and no WhatsApp link needed.
// ---------------------------------------------------------------
async function bootDirect() {
    M.direct = true;
    document.body.classList.add('direct-mode');
    // No table: hide table chips and the table-only tabs.
    document.querySelectorAll('#menuTableChip').forEach(el => el.classList.add('hidden'));
    document.querySelectorAll('[data-bottom-tab="screenTracking"], [data-bottom-tab="screenHistory"]').forEach(el => el.classList.add('hidden'));
    // Dedicated-app tabs: Menu · Cart · Orders · Loyalty · Account
    document.querySelectorAll('#bottomNav .direct-only').forEach(el => el.classList.remove('hidden'));
    const promosLabel = document.getElementById('navPromosLabel');
    if (promosLabel) promosLabel.textContent = 'Account';
    document.getElementById('cartHeaderTitle').textContent = 'Your Cart';

    // App mode never registered a cart:changed listener — only the table boot
    // did — so adding an item never updated the bottom-nav badge or the
    // floating cart bar. It also never restored the persisted cart, so a
    // refresh (or iOS killing the tab) silently emptied the basket.
    if (!M._cartListenerBound) {
        M._cartListenerBound = true;
        window.addEventListener('cart:changed', onCartChanged);
    }
    onCartChanged();

    // Brand, in order: settings/Store/storeName -> its legacy `name`.
    // Both are public; the outlet's own `name` is deliberately NOT read here
    // because it is rule-gated for anonymous customers (it would always fail).
    try {
        const storeSnap = await get(outletRef('settings/Store')).catch(() => null);
        const store = (storeSnap && storeSnap.val()) || {};
        const brand = String(store.storeName || store.name || '').trim();
        if (brand) {
            UI.applyBrand(brand);
            const b = document.getElementById('signInBrand');
            if (b) b.textContent = brand;
        }
    } catch (e) { console.warn('[Direct] brand fetch failed:', e?.message || e); }

    await loadMenu();
    // Direct-mode carts sit under the origin-wide default key, so a basket
    // built on one outlet would otherwise survive a link to another. Keep
    // only lines this outlet actually sells (also drops deleted dishes).
    restoreCart();
    let pruned = 0;
    if (M.dishes.length) {
        const known = new Set(M.dishes.map(d => d.id));
        Object.keys(Cart.lines).forEach(id => {
            if (!known.has(Cart.lines[id].dishId)) { setQty(id, 0); pruned++; }
        });
    }
    initCustomer({ mode: 'dine-in' });
    document.getElementById('loadingOverlay').style.display = 'none';
    _bootReady = true;
    // Say it, don't silently shrink the basket the customer left behind.
    if (pruned) UI.showToast(`${pruned} item${pruned === 1 ? '' : 's'} removed — not on this menu`, 'info');

    if (isSignedIn()) {
        const p = getProfile();
        if (p?.name && p.name !== 'Guest') UI.updateGreeting(p.name);
        UI.showScreen('screenMenu');
        // Notification tap: bot links to /?tab=orders (order updates) or /?tab=loyalty (tier-up)
        const deepTab = new URLSearchParams(window.location.search).get('tab');
        if (deepTab === 'orders') {
            UI.showScreen('screenOrders');
            renderOrdersTab();
        } else if (deepTab === 'loyalty') {
            UI.showScreen('screenLoyalty');
            renderLoyaltyTab();
        }
    } else {
        UI.showScreen('screenSignIn');
    }
}

document.getElementById('signInForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const errEl = document.getElementById('signInError');
    const res = signInWithPhone(
        document.getElementById('signInName').value,
        document.getElementById('signInPhone').value
    );
    if (!res.ok) {
        errEl.textContent = res.error;
        errEl.classList.remove('hidden');
        return;
    }
    errEl.classList.add('hidden');
    if (res.profile?.name && res.profile.name !== 'Guest') UI.updateGreeting(res.profile.name);
    UI.showScreen('screenMenu');
    // Privacy check runs in the background: if another phone already owns this
    // number, tell the customer how to link this one (details live in Account).
    ensureDeviceAccess(res.profile.phone).then((st) => {
        if (st === 'taken') UI.showToast('This number is already used on another phone. Open Account to enter its link code.', 'error');
    });
});

document.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-cancel-order]');
    if (!btn) return;
    if (!window.confirm('Cancel this order?')) return;
    btn.disabled = true;
    try {
        await cancelAppOrder(btn.dataset.cancelOrder);
        UI.showToast('Order cancelled', 'success');
        renderOrdersTab();
    } catch (err) {
        btn.disabled = false;
        UI.showToast('Too late to cancel — the restaurant has already started on it. Please call them.', 'error');
    }
});

// Direct mode checkout: delivery or pickup, placed inside this app (js/app-checkout.js).
initAppCheckout({
    onBack: () => { renderCartScreen(); UI.showScreen('screenCart'); },
    onPlaced: () => { renderOrdersTab(); UI.showScreen('screenOrders'); },
});

let _postBootStarted = false;
function _afterBoot() {
    if (_postBootStarted) return;
    _postBootStarted = true;

    initCustomer({ mode: 'dine-in' });
    const profile = getProfile();
    if (profile?.name) UI.updateGreeting(profile.name);

    if (profile) {
        const nameInput = document.getElementById('checkoutName');
        const phoneInput = document.getElementById('checkoutPhone');
        if (nameInput && !nameInput.value) nameInput.value = profile.name || '';
        if (phoneInput && !phoneInput.value) phoneInput.value = profile.phone || '';
    }

    const params = new URLSearchParams(window.location.search);
    if (params.get('tab') === 'notifications') {
        openNotificationsTab();
        UI.showScreen('screenPromotions');
        renderPromotionsScreen();
    }

    // Direct mode replaces the identity step with the sign-in screen.
    if (!M.direct && !params.get('order') && params.get('tab') !== 'notifications') {
        maybeStartOnboarding({ mode: 'dine-in' });
    }

    const orderId = params.get('order');
    if (orderId) setTimeout(() => openOrderFromPush(orderId), 700);
}

async function openOrderFromPush(orderId) {
    const oid = String(orderId || '');
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(oid)) return;
    let order = M.ordersCache[oid];
    if (!order) {
        const map = await _fetchSessionOrders();
        order = map[oid];
        if (order) M.ordersCache[oid] = order;
    }
    if (order && String(order.sessionId || '') === String(Session.session?.sessionId || '')) {
        watchOrder(oid);
        UI.showScreen('screenTracking');
        return;
    }
    openNotificationsTab();
    UI.showScreen('screenPromotions');
    renderPromotionsScreen();
    UI.showToast('Open updates for this order in Notifications.', 'success');
}

async function _retryBoot() {
    if (_bootReady) return;
    document.getElementById('offlineBanner').classList.remove('visible');
    document.getElementById('loadingOverlay').style.display = '';
    await boot();
}

// Manual retry button inside the offline banner (see index.html change) —
// covers the common real-world case where the device was never actually
// marked offline by the OS, so the 'online' event above never fires.
// Offline banner retry countdown — shows remaining retry attempts so the
// customer knows how many tries are left before they need to wait longer.
let _retryCount = 0;
const MAX_RETRIES = 3;
const _retryBtn = document.getElementById('btnRetryConnection');
const _retryBanner = document.getElementById('offlineBanner');

function _refreshRetryLabel() {
    if (!_retryBtn) return;
    const remaining = MAX_RETRIES - _retryCount;
    if (remaining <= 0) {
        _retryBtn.textContent = 'Try again later';
        _retryBtn.disabled = true;
        _retryBtn.style.opacity = '0.5';
        return;
    }
    _retryBtn.textContent = remaining === 1 ? 'Last retry' : `Retry (${remaining})`;
    _retryBtn.disabled = false;
    _retryBtn.style.opacity = '1';
}

document.getElementById('btnRetryConnection')?.addEventListener('click', () => {
    haptic(10);
    _retryCount++;
    _refreshRetryLabel();
    if (_retryCount >= MAX_RETRIES) {
        // Don't auto-reload after max retries; let the user tap again later
        return;
    }
    _retryBoot();
});

// ---------------------------------------------------------------
// GROUP CHOICE (Multi-Bill)
// ---------------------------------------------------------------
function renderGroupChoiceScreen() {
    const groups = Session.session?.orderGroups || {};
    const list = document.getElementById('existingGroupsList');
    const section = document.getElementById('joinGroupSection');
    const entries = Object.entries(groups).filter(([, g]) => g.status === 'active');
    if (entries.length > 0) {
        section.classList.remove('hidden');
        list.innerHTML = entries.map(([id, g]) => {
            const orderCount = (g.orders || []).length;
            return `<div class="group-card" data-group-id="${id}" tabindex="0" role="button" aria-label="Join ${UI.esc(g.label)}">
                <div>
                    <div class="group-card-label">${UI.esc(g.label)}</div>
                    <div class="group-card-sub">${orderCount} order${orderCount !== 1 ? 's' : ''}</div>
                </div>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m9 18 6-6-6-6"/></svg>
            </div>`;
        }).join('');
        list.querySelectorAll('.group-card').forEach(card => {
            card.addEventListener('click', () => selectGroup(card.dataset.groupId));
            card.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    selectGroup(card.dataset.groupId);
                }
            });
        });
    } else {
        section.classList.add('hidden');
        list.innerHTML = '<p style="font-size:12px;color:var(--text-sub);margin:12px 0 8px;">No joinable groups at the moment.</p>';
    }
}

async function selectGroup(groupId) {
    if (!groupId || !Session.session?.orderGroups?.[groupId]) return;
    Session.currentGroupId = groupId;
    sessionStorage.setItem(`_pizza_group_${Session.sessionId}`, groupId);
    document.getElementById('loadingOverlay').style.display = '';
    try {
        if (M._savedDraft) {
            const d = M._savedDraft;
            await loadMenu();
            openCustomize(d.dish.id);
            M.draftSize = d.size;
            M.draftAddons = d.addons;
            M.draftQty = d.qty;
            renderCustomizeSections();
            M._savedDraft = null;
            if (d.instructions) {
                document.getElementById('specialInstructions').value = d.instructions;
            }
            return;
        }
        await loadMenu();
        const groupOrders = getCurrentGroupOrders();
        if (groupOrders.length > 0) {
            const lastOrderId = groupOrders[groupOrders.length - 1];
            watchOrder(lastOrderId);
            UI.showScreen('screenTracking');
        } else {
            UI.showScreen('screenMenu');
        }
    } finally {
        document.getElementById('loadingOverlay').style.display = 'none';
    }
}

let _groupClicking = false;
document.getElementById('btnStartOwnGroup')?.addEventListener('click', async () => {
    if (_groupClicking) return;
    _groupClicking = true;
    const btn = document.getElementById('btnStartOwnGroup');
    btn.disabled = true;
    btn.textContent = 'Creating…';
    try {
        const groupId = await createOrderGroup();
        if (!groupId) {
            UI.showToast('Could not create group. Please try again.');
            return;
        }
        // New group = fresh cart for this group
        clearCart(getQRStorageKey(Session.sessionId));
        document.getElementById('loadingOverlay').style.display = '';
        await loadMenu();
        UI.showScreen('screenMenu');
    } catch (e) {
        console.error('[GroupCreate]', e);
        UI.showToast('Could not create group. Please try again.');
    } finally {
        document.getElementById('loadingOverlay').style.display = 'none';
        _groupClicking = false;
        btn.disabled = false;
        btn.textContent = 'Start My Own Bill';
    }
});

function onSessionUpdated(session) {
    const bill = Session.currentGroupId ? session.orderGroups?.[Session.currentGroupId] : session;
    if (session.status === 'expired' || session.status === 'closed') {
        if (bill?.loyaltyTender?.amountPaise > 0) UI.showToast(`Bill paid. ${UI.fmtMoney(bill.loyaltyTender.amountPaise / 100)} in rewards applied.`, 'success');
        // Session ended (expired or closed by admin) — clear cart and show expired screen
        cleanupSession();
        UI.showScreen('screenSessionExpired');
        return;
    }
    // If group choice screen is active, refresh the group list in real-time
    if (document.getElementById('screenChooseGroup')?.classList.contains('active')) {
        renderGroupChoiceScreen();
    }
    const groupOrders = getCurrentGroupOrders();
    // Show billing-status indicator on tracking screen
    const gStatus = Session.currentGroupId ? session.orderGroups?.[Session.currentGroupId]?.status : null;
    const isBilling = session.status === 'billing' || gStatus === 'billing' || gStatus === 'paid' || !!bill?.loyaltyPending;
    const billingBanner = document.getElementById('billingStatusBanner');
    if (billingBanner) {
        billingBanner.classList.toggle('hidden', !isBilling);
        if (isBilling) {
            const text = gStatus === 'paid' ? '✓ Bill Paid' : '⏳ Bill Requested — Awaiting Staff';
            billingBanner.textContent = text;
            if (gStatus === 'paid' && bill?.loyaltyTender?.amountPaise > 0) {
                billingBanner.textContent = `Bill paid · ${UI.fmtMoney(bill.loyaltyTender.amountPaise / 100)} in rewards applied`;
            } else if (bill?.loyaltyPending) billingBanner.textContent = 'Bill requested with a loyalty reward';
        }
    }
    UI.updateRunningBillStrip(session, groupOrders, _groupTotalForBill());
    UI.updateSessionNoteInCart(session, groupOrders, _groupTotalForBill());
    // Show greeting / pre-fill checkout from this session or the saved profile
    const savedProfile = getProfile();
    if (session.customerName || savedProfile?.name) {
        UI.updateGreeting(session.customerName || savedProfile.name);
        const nameInput = document.getElementById('checkoutName');
        const phoneInput = document.getElementById('checkoutPhone');
        if (nameInput && !nameInput.value) nameInput.value = session.customerName || savedProfile.name || '';
        if (phoneInput && !phoneInput.value) phoneInput.value = session.customerPhone || savedProfile?.phone || '';
    }
    // Pre-fill guest count from session (only if user hasn't manually changed it)
    if (!M._guestCountDirty && session.guestCount && session.guestCount > 0) {
        M.guestCount = session.guestCount;
        const gcEl = document.getElementById('guestCountVal');
        if (gcEl) gcEl.textContent = String(M.guestCount);
    }
    // Pre-fill special note from session
    const noteInput = document.getElementById('checkoutNote');
    if (noteInput && session.specialNote && !noteInput.value) noteInput.value = session.specialNote;
    // Keep the order cache live. The rules only allow ONE filtered query
    // ("orders whose sessionId is mine"), so one listener now covers the
    // whole session instead of one listener per order.
    _ensureSessionOrdersListener();
    // The group's order list can change after the query snapshot landed
    // (a new order is written first, the session group list second), so
    // rebuild the cache from the raw session map here too.
    _syncOrdersCache();
    UI.renderSessionBillCard(session, M.ordersCache, M.taxName, M.taxPercent, M.taxEnabled, M.serviceChargeEnabled, M.serviceChargeName, M.serviceChargeRate, M.taxRates, groupOrders);
}

function onCartChanged() {
    UI.updateCartBadges(lineCount());
    UI.updateCartBar(lineCount(), cartSubtotal());
    if (document.getElementById('screenCart')?.classList.contains('active')) renderCartScreen();
}

// ---------------------------------------------------------------
// MENU
// ---------------------------------------------------------------
async function loadMenu() {
    const dishList = document.getElementById('dishListContainer');
    if (dishList) {
        dishList.innerHTML = '<div class="skeleton-loader"></div>'.repeat(6);
    }
    const comboGrid = document.getElementById('comboOffersGrid');
    if (comboGrid) {
        comboGrid.innerHTML = '<div class="skeleton-loader"></div>'.repeat(3);
    }
    
    const [catSnap, dishSnap, comboSnap] = await Promise.all([
        get(outletRef('categories')), get(outletRef('dishes')), get(outletRef('combos'))
    ]);
    // Admin > Customer APP > App Visibility writes `visible:false` to hide a category or dish.
    const allCats = Object.entries(catSnap.val() || {}).map(([id, c]) => ({ id, ...c }));
    const hiddenCats = allCats.filter(c => c.visible === false);
    const hiddenCatKeys = new Set(hiddenCats.flatMap(c => [c.id, c.name].filter(Boolean)));
    M.categories = allCats.filter(c => c.visible !== false);
    M.dishes = Object.entries(dishSnap.val() || {})
        .filter(([, d]) => d && d.stock !== false && d.visible !== false && !hiddenCatKeys.has(d.category))
        .map(([id, d]) => ({ id, ...d }));
    const now = Date.now();
    M.combos = Object.entries(comboSnap.val() || {})
        .filter(([, c]) => isComboActive(c, now) && _comboVisibleForCustomer(c))
        .map(([id, c]) => ({ id, ...c }));
    renderMenuScreen();
    renderRecentSearches();
}

function renderMenuScreen(searchTerm) {
    UI.renderCategoryPills(M.categories, M.activeCategory, (catId) => {     M.activeCategory = catId; document.getElementById('dishSearchInput').value = ''; renderMenuScreen(); }, M.combos.length > 0);

    const combosOnly = M.activeCategory === '__combos';
    _renderComboOffers();

    let dishes = M.dishes;
    if (M.activeCategory !== 'all' && !combosOnly) {
        const activeCat = M.categories.find(c => c.id === M.activeCategory);
        if (activeCat) dishes = dishes.filter(d => d.category === activeCat.name);
    }
    if (searchTerm) dishes = dishes.filter(d => (d.name || '').toLowerCase().includes(searchTerm.toLowerCase()));

    // Sort dishes
    if (M.sortKey === 'price-asc') {
        dishes = [...dishes].sort((a, b) => (a.price || 0) - (b.price || 0));
    } else if (M.sortKey === 'price-desc') {
        dishes = [...dishes].sort((a, b) => (b.price || 0) - (a.price || 0));
    }
    // popularity: keep original order (RTDB order)

    // Hide dish list when "Combos" filter is active
    const dishList = document.getElementById('dishListContainer');
    const dishTitle = document.getElementById('menuSectionTitle');
    if (combosOnly) {
        if (dishList) {
            dishList.classList.add('hidden');
            dishList.innerHTML = '<div class="empty-cart" role="status" aria-live="polite">Select "All" or "Combos" category to see combo offers.</div>';
        }
        if (dishTitle) dishTitle.classList.add('hidden');
        return;
    }
    if (dishList) dishList.classList.remove('hidden');
    if (dishTitle) dishTitle.classList.remove('hidden');

    const activeCategoryName = M.activeCategory === 'all' ? 'Popular Items' : (M.categories.find(c => c.id === M.activeCategory)?.name || 'Items');
    if (dishTitle) dishTitle.textContent = activeCategoryName;
    UI.renderDishList(dishes, { searchTerm, activeCategoryName }, openCustomize);
}

function _comboVegMark(c) {
    const items = c.items || [];
    for (const it of items) {
        const d = M.dishes.find(x => x.id === it.dishId);
        if (d && d.veg === false) return 'combo-nonveg';
    }
    return 'combo-veg';
}

function _comboVisibleForCustomer(c) {
    const segment = c.customerSegment || 'all';
    if (segment === 'all') return true;
    const session = Session.session || {};
    const orderCount = (session.orders || []).length;
    if (segment === 'new') return orderCount === 0;
    if (segment === 'returning') return orderCount > 0;
    return true;
}
function _comboData(c) {
    const entries = Object.values(c.items || {}).map(it => {
        const d = M.dishes.find(x => x.id === it.dishId);
        return { dish: d, base: d ? Number(d.price ?? (d.sizes ? Object.values(d.sizes)[0] : 0)) : 0, qty: it.qty || 1 };
    }).filter(e => e.dish);
    const prices = bakeComboUnitPrices(entries.map(e => ({ base: e.base, qty: e.qty })), c.discountType, c.discountValue);
    const disc = c.discountType === 'percentage' ? `${esc(c.discountValue)}% OFF` : `₹${esc(c.discountValue)} OFF`;
    // Sum BASE prices — the baked prices are already discounted; summing them
    // applied the discount twice (Zomato-style card showed ~₹58 off a ₹58% off).
    const originalTotal = entries.reduce((s, e) => s + e.base * e.qty, 0);
    const comboPrice = comboPriceTotal(originalTotal, c.discountType, c.discountValue);
    return { entries, prices, disc, originalTotal, comboPrice, saving: originalTotal - comboPrice };
}

function _renderComboOffers() {
    const section = document.getElementById('comboOffersSection');
    const grid = document.getElementById('comboOffersGrid');
    if (!section || !grid) return;
    const combos = (M.combos || []).filter(c => isComboActive(c, Date.now()));
    if (!combos.length) { section.classList.add('hidden'); return; }
    section.classList.remove('hidden');
    grid.className = 'combo-offers-grid';
    grid.innerHTML = combos.map(c => {
        const d = _comboData(c);
        const dishNames = d.entries.map(e => `${e.dish.name} x${e.qty}`).join(', ');
        return `
        <div class="combo-card" data-combo-id="${c.id}" tabindex="0" role="button" aria-label="${esc(c.name)} - ${d.disc} - ${UI.fmtMoney(d.comboPrice)}">
            <div class="combo-card-img">
                <div class="combo-img-frame">${c.image && /^(https?:|data:image\/)/.test(c.image) ? `<img src="${esc(c.image)}" alt="${esc(c.name)}" loading="lazy" width="92" height="92">` : `<div class="combo-placeholder">🏷️</div>`}</div>
                <div class="combo-img-scrim"></div>
                <span class="${_comboVegMark(c)}" aria-label="${_comboVegMark(c) === 'combo-veg' ? 'Veg' : 'Non-Veg'}"></span>
                <button class="combo-fab" data-action="addCombo" data-id="${c.id}" aria-label="Add ${esc(c.name)} to cart">ADD</button>
            </div>
            <div class="combo-card-body">
                <div class="combo-card-title">${esc(c.name)}</div>
                <div class="combo-card-items">${esc(dishNames)}</div>
                <div class="combo-card-price-row">
                    <span class="combo-card-orig">${UI.fmtMoney(d.originalTotal)}</span>
                    <span class="combo-card-price">${UI.fmtMoney(d.comboPrice)}</span>
                    <span class="combo-card-disc">${d.disc}</span>
                    <span class="combo-card-hint">Tap for details ›</span>
                </div>
            </div>
        </div>`;
    }).join('');
    if (!grid._cbListener) {
        // Auto-advance every 2s; pause while/4s after the user touches.
        grid.addEventListener('pointerdown', () => { grid._cbHold = true; clearTimeout(grid._cbResume); });
        const release = () => { clearTimeout(grid._cbResume); grid._cbResume = setTimeout(() => { grid._cbHold = false; }, 4000); };
        grid.addEventListener('pointerup', release);
        grid.addEventListener('pointercancel', release);
        grid._cbAuto = setInterval(() => {
            if (grid._cbHold || document.hidden || section.classList.contains('hidden') || grid.scrollWidth <= grid.clientWidth + 4) return;
            const step = (grid.firstElementChild?.offsetWidth || grid.clientWidth) + 12;
            if (grid.scrollLeft >= grid.scrollWidth - grid.clientWidth - 4) grid.scrollTo({ left: 0, behavior: 'smooth' });
            else grid.scrollBy({ left: step, behavior: 'smooth' });
        }, 2000);
        grid._cbListener = true;
        grid.addEventListener('click', e => {
        const fab = e.target.closest('.combo-fab');
        if (fab) {
            fab.classList.add('combo-fab-added'); fab.textContent = '✓';
            setTimeout(() => { fab.classList.remove('combo-fab-added'); fab.textContent = 'ADD'; }, 700);
            _addComboToCart(fab.getAttribute('data-id'));
            return;
        }
        const card = e.target.closest('.combo-card');
        if (!card) return;
        const combo = combos.find(c => c.id === card.getAttribute('data-combo-id'));
        if (!combo) return;
        const cd = _comboData(combo);
        const comboDishIds = new Set(cd.entries.map(e => e.dish.id));
        const crossSell = M.dishes
            .filter(d => !comboDishIds.has(d.id) && dishPrice(d) > 0 && dishPrice(d) <= 150)
            .slice(0, 2)
            .map(d => ({ id: d.id, name: d.name, price: dishPrice(d) }));
        UI.showComboSheet({
            name: combo.name,
            discLabel: cd.disc,
            saving: cd.saving,
            price: cd.comboPrice,
            rows: cd.entries.map((e, i) => ({ name: e.dish.name, qty: e.qty, unitPrice: cd.prices[i] })),
            crossSell
        }, () => _addComboToCart(combo.id), (dishId) => {
            const dish = M.dishes.find(x => x.id === dishId);
            if (!dish) return;
            // A cross-sell goes in at its CHEAPEST size — the same number the
            // card quoted. Adding it as "Regular" made the server re-price the
            // line to the LARGEST size, so the customer was quoted ₹69 and
            // charged ₹119.
            const s = defaultSize(normalizeSizes(dish.sizes, dish.price)) || { label: 'Regular', price: Number(dish.price) || 0 };
            addLine({ dishId: dish.id, name: dish.name, img: dish.image || '', size: s.label, addons: [], instructions: '', qty: 1, unitPrice: Number(s.price) || 0 });
            clearDiscountIfCartChanged();
            UI.showToast(`${dish.name} added to cart`);
        });
        });

    // Keyboard navigation for combo cards
    grid.addEventListener('keydown', (e) => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'Enter', ' '].includes(e.key)) return;
        const cards = grid.querySelectorAll('.combo-card[tabindex="0"]');
        if (cards.length === 0) return;
        const currentIndex = Array.from(cards).indexOf(document.activeElement);
        if (currentIndex === -1) return;

        // Enter/Space activate the focused card, like a real button.
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            cards[currentIndex].click();
            return;
        }

        // For horizontal scrolling grid, only left/right/Home/End make sense
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
        
        e.preventDefault();
        let nextIndex = currentIndex;
        switch (e.key) {
            case 'ArrowRight':
                nextIndex = Math.min(currentIndex + 1, cards.length - 1);
                break;
            case 'ArrowLeft':
                nextIndex = Math.max(currentIndex - 1, 0);
                break;
            case 'Home':
                nextIndex = 0;
                break;
            case 'End':
                nextIndex = cards.length - 1;
                break;
        }
        if (nextIndex !== currentIndex) {
            cards[nextIndex].focus();
            cards[nextIndex].scrollIntoView({ behavior: 'smooth', inline: 'center' });
        }
    });
    }
}

async function _addComboToCart(comboId) {
    const combo = M.combos.find(c => c.id === comboId);
    if (!combo) return;
    if (Session.session?.status === 'expired') { UI.showScreen('screenSessionExpired'); return; }
    const gStatus = Session.session?.orderGroups?.[Session.currentGroupId]?.status;
    if (gStatus === 'billing' || gStatus === 'paid' || Session.session?.status === 'billing') {
        UI.showToast('Cannot add items — bill already requested for this group');
        return;
    }
    const now = Date.now();
    if (!isComboActive(combo, now)) {
        UI.showToast('This combo is no longer active');
        return;
    }

    // --- Coupon code enforcement ---
    if (combo.couponCode) {
        const applied = M.appliedDiscount;
        if (!applied || applied.couponCode !== combo.couponCode) {
            UI.showToast(`This combo requires coupon code: ${combo.couponCode}. Enter it at checkout first.`);
            const input = document.getElementById('discountCodeInput');
            if (input) { input.focus(); input.select(); }
            return;
        }
    }

    // --- Redemption cap enforcement ---
    const maxRedemptions = combo.maxRedemptions || 0;
    if (maxRedemptions > 0) {
        const current = combo.currentRedemptions || 0;
        if (current >= maxRedemptions) {
            UI.showToast('Combo limit reached — no more available');
            return;
        }
        const ref = outletRef(`combos/${combo.id}/currentRedemptions`);
        const result = await runTransaction(ref, (val) => {
            const next = (val || 0) + 1;
            if (next > maxRedemptions) return null;
            return next;
        });
        if (!result.committed) {
            UI.showToast('Combo limit reached — no more available');
            return;
        }
    }

    const perCustomerLimit = combo.perCustomerLimit || 0;
    if (perCustomerLimit > 0) {
        const customerId = Session.sessionId || Session.tableId || 'default';
        const ref = outletRef(`combos/${combo.id}/redemptionsByCustomer/${customerId}`);
        const result = await runTransaction(ref, (val) => {
            const next = (val || 0) + 1;
            if (next > perCustomerLimit) return null;
            return next;
        });
        if (!result.committed) {
            UI.showToast('You have reached your limit for this combo');
            return;
        }
    }

    const perDayLimit = combo.perDayLimit || 0;
    if (perDayLimit > 0) {
        const today = new Date().toISOString().slice(0, 10);
        const ref = outletRef(`combos/${combo.id}/redemptionsByDay/${today}`);
        const result = await runTransaction(ref, (val) => {
            const next = (val || 0) + 1;
            if (next > perDayLimit) return null;
            return next;
        });
        if (!result.committed) {
            UI.showToast('Daily limit reached for this combo');
            return;
        }
    }

    touchSession();
    const items = Object.values(combo.items || {});
    const entries = [];
    items.forEach(it => {
        const dish = M.dishes.find(d => d.id === it.dishId);
        if (!dish) return;
        const base = Number(dish.price ?? (dish.sizes ? Object.values(dish.sizes)[0] : 0)) || 0;
        entries.push({ dish, base, qty: it.qty || 1 });
    });
    const prices = bakeComboUnitPrices(entries.map(e => ({ base: e.base, qty: e.qty })), combo.discountType, combo.discountValue);
    let added = 0;
    entries.forEach((e, i) => {
        addLine({
            dishId: e.dish.id, name: e.dish.name, img: e.dish.image,
            size: 'Regular', addons: [], instructions: '',
            qty: e.qty, unitPrice: prices[i],
            comboId: combo.id, comboName: combo.name, comboLineOriginal: Math.round(e.base * e.qty * 100) / 100
        });
        added += e.qty;
    });
    if (added > 0) {
        clearDiscountIfCartChanged();
        UI.showToast(`${combo.name} added — ${added} item${added > 1 ? 's' : ''}`);
    } else {
        UI.showToast('Combo dishes unavailable');
    }
}

let _searchTimer;
document.getElementById('dishSearchInput')?.addEventListener('input', (e) => {
    clearTimeout(_searchTimer);
    touchSession();
    const val = e.target.value.trim();
    _searchTimer = setTimeout(() => renderMenuScreen(val), 150);
});
// ── Sort: the sheet logic lives once in ui.js (shared with delivery.html) ──
// The hidden #menuSortSelect stays the single source of truth.
UI.initSort({
    onChange: (v) => {
        M.sortKey = v;
        touchSession();
        renderMenuScreen(document.getElementById('dishSearchInput').value.trim());
    }
});

// --- Recent searches ---
function _getRecentSearches() {
    try { return JSON.parse(sessionStorage.getItem('recentSearches') || '[]'); } catch (_) { return []; }
}
function _saveRecentSearch(term) {
    if (!term || term.length < 2) return;
    let recent = _getRecentSearches();
    recent = recent.filter(t => t !== term);
    recent.unshift(term);
    if (recent.length > 8) recent.pop();
    try { sessionStorage.setItem('recentSearches', JSON.stringify(recent)); } catch (_) {}
    renderRecentSearches();
}
function renderRecentSearches() {
    const container = document.getElementById('recentSearches');
    if (!container) return;
    const recent = _getRecentSearches();
    if (!recent.length) {
        container.innerHTML = '';
        return;
    }
    container.innerHTML = recent.map(term => `
        <button class="recent-search-chip" data-search-term="${esc(term)}">
            ${esc(term)} <span class="remove" title="Remove">&times;</span>
        </div>`).join('');
    container.querySelectorAll('.recent-search-chip').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const term = btn.dataset.searchTerm;
            const input = document.getElementById('dishSearchInput');
            if (input) { input.value = term; input.focus(); }
            renderMenuScreen(term);
        });
        btn.querySelector('.remove')?.addEventListener('click', (e) => {
            e.stopPropagation();
            let recent = _getRecentSearches();
            recent = recent.filter(t => t !== btn.dataset.searchTerm);
            try { sessionStorage.setItem('recentSearches', JSON.stringify(recent)); } catch (_) {}
            renderRecentSearches();
        });
    });
}
// Hook into search input to save searches
const _origSearchInput = document.getElementById('dishSearchInput');
if (_origSearchInput) {
    _origSearchInput.addEventListener('input', () => {
        const val = _origSearchInput.value.trim();
        if (val) _saveRecentSearch(val);
    });
}

// Pull-to-refresh on menu screen
let _ptrStartY = 0;
let _ptrActive = false;
const _ptrThreshold = 80;
document.addEventListener('touchstart', (e) => {
    if (window.scrollY === 0 && document.getElementById('screenMenu')?.classList.contains('active')) {
        _ptrStartY = e.touches[0].clientY;
        _ptrActive = true;
    }
}, { passive: true });
document.addEventListener('touchmove', (e) => {
    if (!_ptrActive) return;
    const deltaY = e.touches[0].clientY - _ptrStartY;
    if (deltaY > _ptrThreshold) {
        e.preventDefault();
        _ptrActive = false;
        loadMenu();
    }
}, { passive: false });
document.addEventListener('touchend', () => { _ptrActive = false; });
document.addEventListener('touchcancel', () => { _ptrActive = false; });

// ---------------------------------------------------------------
// CUSTOMIZATION
// ---------------------------------------------------------------
function openCustomize(dishId) {
    if (Session.session?.status === 'expired') { UI.showScreen('screenSessionExpired'); return; }
    const gStatus = Session.session?.orderGroups?.[Session.currentGroupId]?.status;
    if (gStatus === 'billing' || gStatus === 'paid' || Session.session?.status === 'billing') {
        UI.showToast('Cannot add items — bill already requested for this group');
        return;
    }
    const dish = M.dishes.find(d => d.id === dishId);
    if (!dish) return;
    touchSession();
    M.draftDish = dish;
    const sizes = normalizeSizes(dish.sizes, dish.price);
    // Open on the CHEAPEST size — the same number the dish card quoted, so
    // the price never jumps when the customer taps a dish.
    M.draftSize = defaultSize(sizes) || { label: 'Regular', price: Number(dish.price) || 0 };
    M.draftAddons = [];
    M.draftQty = 1;

    const heroImg = document.getElementById('customHeroImg');
    heroImg.src = dish.image || '';
    heroImg.onerror = () => { heroImg.style.display = 'none'; };
    heroImg.alt = dish.name || 'Dish image';
    document.getElementById('customDishName').textContent = dish.name;
    const descEl = document.getElementById('customDishDesc');
    if (descEl) {
        descEl.textContent = dish.description || '';
        descEl.style.display = dish.description ? '' : 'none';
    }
    document.getElementById('draftQtyVal').textContent = '1';
    renderCustomizeSections();
    document.getElementById('specialInstructions').value = '';
    UI.showScreen('screenCustomize');
}

function renderCustomizeSections() {
    const dish = M.draftDish;
    const sizes = normalizeSizes(dish.sizes, dish.price);
    UI.renderSizeOptions(sizes, M.draftSize.label, (idx) => { haptic(12); M.draftSize = sizes[idx]; renderCustomizeSections(); updateCustomizePrice(); });
    UI.renderAddonRows(dish.addons || [], M.draftAddons, (idx) => {
        haptic(12);
        const pos = M.draftAddons.indexOf(idx);
        if (pos >= 0) M.draftAddons.splice(pos, 1); else M.draftAddons.push(idx);
        renderCustomizeSections();
        updateCustomizePrice();
    });
    updateCustomizePrice();
}

function updateCustomizePrice() {
    UI.updateCustomizePrice(M.draftSize.price, M.draftDish.addons || [], M.draftAddons, M.draftQty);
}

document.getElementById('btnDraftQtyMinus')?.addEventListener('click', () => { haptic(10); M.draftQty = Math.max(1, M.draftQty - 1); document.getElementById('draftQtyVal').textContent = String(M.draftQty); updateCustomizePrice(); });
document.getElementById('btnDraftQtyPlus')?.addEventListener('click', () => { haptic(10); M.draftQty += 1; document.getElementById('draftQtyVal').textContent = String(M.draftQty); updateCustomizePrice(); });

document.getElementById('btnAddToOrder')?.addEventListener('click', async () => {
    haptic([15, 40, 15]);
    const btn = document.getElementById('btnAddToOrder');
    btn.disabled = true;
    try {
        // Reject if group/session is already in billing state
        const gStatus = Session.session?.orderGroups?.[Session.currentGroupId]?.status;
        if (gStatus === 'billing' || gStatus === 'paid' || Session.session?.status === 'billing') {
            UI.showToast('Cannot add items — bill already requested for this group');
            return;
        }
        // Direct mode has no table session: the cart is local until checkout.
        const sessResult = M.direct ? { ok: true } : await ensureSession();
        if (!sessResult.ok) {
            UI.showToast('Could not start session. Please scan the QR code again.');
            return;
        }
        // Bind the basket to this table session BEFORE the first line is written.
        // The session is usually created right here (first add), so the scope has
        // to move off the default key at this point, not only at boot.
        if (!M.direct && Session.sessionId) {
            const qrKey = getQRStorageKey(Session.sessionId);
            if (sessResult.isNewSession) clearCart(qrKey);
            setCartScope(qrKey);
        }
        if (sessResult.groupChoiceNeeded) {
            // Save draft so it can be restored after group selection
            if (M.draftDish) {
                M._savedDraft = {
                    dish: M.draftDish, size: M.draftSize, addons: M.draftAddons,
                    qty: M.draftQty, instructions: document.getElementById('specialInstructions')?.value?.trim() || ''
                };
            }
            renderGroupChoiceScreen();
            UI.showScreen('screenChooseGroup');
            return;
        }
        touchSession();
        const addonNames = M.draftAddons.map(i => M.draftDish.addons[i]?.name).filter(Boolean);
        addLine({
            dishId: M.draftDish.id, name: M.draftDish.name, img: M.draftDish.image,
            size: M.draftSize.label, addons: addonNames,
            instructions: document.getElementById('specialInstructions').value.trim(),
            qty: M.draftQty, unitPrice: customizeUnitPrice(M.draftSize.price, M.draftDish.addons || [], M.draftAddons)
        });
        clearDiscountIfCartChanged();
        UI.showToast(`${M.draftDish.name} added to cart`);
        UI.showScreen('screenMenu');
    } finally {
        btn.disabled = false;
    }
});

// ---------------------------------------------------------------
// DISCOUNT CODE
// ---------------------------------------------------------------
function _refreshDiscountInput() {
    if (M.appliedDiscount) {
        UI.showAppliedDiscount(M.appliedDiscount.name || M.appliedDiscount.couponCode, M.appliedDiscount.amount, M.appliedDiscount.mode, M.appliedDiscount.value);
    } else {
        UI.resetDiscountInput();
    }
}

function _clearDiscount() {
    M.appliedDiscount = null;
    UI.resetDiscountInput();
    UI.updateCartTotals(cartSubtotal(), M.taxPercent, M.taxName, M.taxEnabled, M.serviceChargeEnabled, M.serviceChargeName, M.serviceChargeRate, null, M.taxRates);
}

function clearDiscountIfCartChanged() {
    if (M.appliedDiscount) _clearDiscount();
}

document.getElementById('btnApplyDiscount')?.addEventListener('click', async () => {
    const btn = document.getElementById('btnApplyDiscount');
    const input = document.getElementById('discountCodeInput');
    if (!input) return;
    haptic(10);

    // If already applied, remove
    if (M.appliedDiscount) {
        _clearDiscount();
        return;
    }

    const code = input.value.trim();
    if (!code) { UI.showDiscountMsg('Please enter a code', 'error'); return; }

    UI.setDiscountInputLoading(true);
    try {
        const result = await validateCoupon(code, cartSubtotal());
        if (!result) {
            UI.showDiscountMsg('Invalid or expired discount code', 'error');
            UI.setDiscountInputLoading(false);
            return;
        }
        M.appliedDiscount = result;
        UI.updateCartTotals(cartSubtotal(), M.taxPercent, M.taxName, M.taxEnabled, M.serviceChargeEnabled, M.serviceChargeName, M.serviceChargeRate, M.appliedDiscount, M.taxRates);
        UI.showAppliedDiscount(result.name || result.couponCode, result.amount, result.mode, result.value);
        UI.setDiscountInputLoading(false);
        haptic([10, 30, 10]);
    } catch (e) {
        console.error('[Discount]', e);
        UI.showDiscountMsg('Could not verify code. Try again.', 'error');
        UI.setDiscountInputLoading(false);
    }
});

// ---------------------------------------------------------------
// CART / CHECKOUT
// ---------------------------------------------------------------
function renderCartScreen() {
    UI.renderCartList(Cart.lines, { onStep: (id, delta) => {
        haptic(10);
        const newQty = (Cart.lines[id]?.qty || 0) + delta;
        if (newQty <= 0 && !confirm('Remove this item from your cart?')) return;
        setQty(id, newQty);
        clearDiscountIfCartChanged();
    } });
    UI.updateCartTotals(cartSubtotal(), M.taxPercent, M.taxName, M.taxEnabled, M.serviceChargeEnabled, M.serviceChargeName, M.serviceChargeRate, M.appliedDiscount, M.taxRates);
    UI.updateSessionNoteInCart(Session.session, getCurrentGroupOrders(), _groupTotalForBill());
    _refreshDiscountInput();
}

['btnOpenCartFromMenu', 'btnOpenCartFromCustomize', 'btnViewCartBar'].forEach(id => {
    document.getElementById(id)?.addEventListener('click', () => { renderCartScreen(); UI.showScreen('screenCart'); });
});
document.getElementById('btnBackFromCart')?.addEventListener('click', () => UI.showScreen('screenMenu'));
document.getElementById('btnBackFromCustomize')?.addEventListener('click', () => UI.showScreen('screenMenu'));

// Guest count stepper
document.getElementById('btnGuestMinus')?.addEventListener('click', () => { haptic(10); M.guestCount = Math.max(1, M.guestCount - 1); M._guestCountDirty = true; document.getElementById('guestCountVal').textContent = String(M.guestCount); });
document.getElementById('btnGuestPlus')?.addEventListener('click', () => { haptic(10); M.guestCount = Math.min(20, M.guestCount + 1); M._guestCountDirty = true; document.getElementById('guestCountVal').textContent = String(M.guestCount); });

// Keyboard Enter on checkout fields triggers Place Order
['checkoutName', 'checkoutPhone', 'checkoutNote'].forEach(id => {
    document.getElementById(id)?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); document.getElementById('btnPlaceOrder')?.click(); }
    });
});

document.getElementById('btnPlaceOrder')?.addEventListener('click', async () => {
    if (M._placing) return;
    if (cartIsEmpty()) { UI.showToast('Your cart is empty'); return; }
    if (M.direct) { openCheckout(); return; }
    M._placing = true;
    const btn = document.getElementById('btnPlaceOrder');
    btn.disabled = true;
    btn.textContent = 'Placing order…';
    const gStatus = Session.session?.orderGroups?.[Session.currentGroupId]?.status;
    if (gStatus === 'billing' || gStatus === 'paid' || Session.session?.status === 'billing') {
        UI.showToast('Cannot place order — bill already requested for this group');
        M._placing = false; btn.disabled = false; btn.textContent = 'PLACE ORDER';
        return;
    }
    const sessResult = await ensureSession();
    if (!sessResult.ok) { M._placing = false; btn.disabled = false; btn.textContent = 'PLACE ORDER'; UI.showToast('Could not start session. Please scan the QR code again.'); return; }
    if (sessResult.groupChoiceNeeded) { M._placing = false; btn.disabled = false; btn.textContent = 'PLACE ORDER'; renderGroupChoiceScreen(); UI.showScreen('screenChooseGroup'); return; }
    if (Session.session?.status === 'expired') {
        M._placing = false; btn.disabled = false; btn.textContent = 'PLACE ORDER';
        UI.showScreen('screenSessionExpired');
        return;
    }
    haptic([20, 50, 20]);
    const nameEl = document.getElementById('checkoutName');
    const phoneEl = document.getElementById('checkoutPhone');
    const name = nameEl?.value.trim();
    const phone = phoneEl?.value.trim();
    [nameEl, phoneEl].forEach(el => el?.classList.remove('input-error'));
    if (!name) { nameEl?.classList.add('input-error'); UI.showToast('Please enter your name'); nameEl?.focus(); M._placing = false; btn.disabled = false; btn.textContent = 'PLACE ORDER'; return; }
    if (!phone || !/^\d{10}$/.test(phone)) { phoneEl?.classList.add('input-error'); UI.showToast('Please enter a valid 10-digit mobile number'); phoneEl?.focus(); M._placing = false; btn.disabled = false; btn.textContent = 'PLACE ORDER'; return; }

    try {
        const note = document.getElementById('checkoutNote')?.value.trim() || '';
        rememberIdentity(name, phone);
        // Fire-and-forget: contact save is important but shouldn't block order
        saveCheckoutContact(name, phone, M.guestCount, note).catch(e => console.warn('[PlaceOrder] saveCheckoutContact failed:', e?.message || e));

        const { orderId } = await placeOrder({ taxPercent: M.taxPercent, taxEnabled: M.taxEnabled, taxRates: M.taxRates, serviceChargeEnabled: M.serviceChargeEnabled, serviceChargeRate: M.serviceChargeRate, customerName: name, customerPhone: phone, discount: M.appliedDiscount });
        M.appliedDiscount = null;
        watchOrder(orderId);
        UI.showScreen('screenTracking');
    } catch (e) {
        console.error('[PlaceOrder]', e);
        UI.showToast(e?.message || 'Could not place order. Please try again.');
    } finally {
        M._placing = false;
        btn.disabled = false;
        btn.textContent = 'PLACE ORDER';
    }
});

// ---------------------------------------------------------------
// ORDER TRACKING
// ---------------------------------------------------------------
function watchOrder(orderId) {
    M.currentOrderId = orderId;
    // One session-scoped query listener feeds the tracking screen - the
    // guest cannot read an order document directly (see sessionOrdersQuery).
    _ensureSessionOrdersListener();
    const cached = M._sessionOrders?.[orderId];
    if (cached) {
        UI.renderTracking(orderId, cached, Session.table?.number);
        return;
    }
    // The order was written moments ago and the query snapshot may not have
    // landed yet - one-shot read fills the gap (the live listener keeps it
    // updated from then on).
    _fetchSessionOrders().then(map => {
        const o = map[orderId];
        if (!o) return;
        M.ordersCache[orderId] = o;
        UI.renderTracking(orderId, o, Session.table?.number);
    });
}

document.getElementById('btnMenuFromTracking')?.addEventListener('click', () => UI.showScreen('screenMenu'));
document.getElementById('btnOrderMore')?.addEventListener('click', () => UI.showScreen('screenMenu'));
document.getElementById('btnGotoCallWaiter')?.addEventListener('click', () => UI.showScreen('screenWaiter'));
document.getElementById('btnStartOrdering')?.addEventListener('click', () => UI.showScreen('screenMenu'));

function chooseTableReward(rewards) {
    return new Promise(resolve => {
        const dialog = document.createElement('dialog');
        dialog.className = 'loyalty-wallet-dialog';
        dialog.setAttribute('aria-label', 'Apply a reward before requesting the bill');
        const form = document.createElement('form');
        form.method = 'dialog';
        const heading = document.createElement('h2');
        heading.textContent = 'Apply a reward';
        const note = document.createElement('p');
        note.textContent = 'Choose a saved reward before sending your bill request.';
        const list = document.createElement('select');
        list.setAttribute('aria-label', 'Saved reward');
        list.add(new Option('No reward', ''));
        for (const reward of rewards) list.add(new Option(`${reward.label} · ${reward.cost} pts`, reward.key));
        const submit = document.createElement('button');
        submit.value = 'request';
        submit.textContent = 'Request bill';
        const cancel = document.createElement('button');
        cancel.value = 'cancel';
        cancel.textContent = 'Cancel';
        form.append(heading, note, list, submit, cancel);
        dialog.append(form);
        document.body.append(dialog);
        dialog.addEventListener('close', () => {
            const selected = dialog.returnValue === 'request' ? list.value : null;
            dialog.remove();
            resolve(selected);
        }, { once: true });
        dialog.showModal();
    });
}

let billRequestPending = false;
async function requestGuestBill() {
    if (billRequestPending) return false;
    billRequestPending = true;
    try {
        if (!(await _allOrdersServed())) throw new Error('Please wait until all orders are served before requesting the bill.');
        const phone = getProfile()?.phone;
        const groupId = Session.currentGroupId;
        const sessionId = Session.sessionId;
        const table = Session.table;
        const bill = groupId ? Session.session?.orderGroups?.[groupId] : Session.session;
        if (bill?.loyaltyPending) throw new Error('Your bill already has a reward attached.');
        const tableRewards = phone ? await get(outletRef('loyalty/config/tableRedeemEnabled')).then(snap => snap.val() === true).catch(() => false) : false;
        const rewards = tableRewards ? await listActiveRewards(phone) : [];
        const rewardKey = rewards.length ? await chooseTableReward(rewards) : '';
        if (rewardKey === null) return false;
        if (Session.sessionId !== sessionId || Session.currentGroupId !== groupId) throw new Error('Your table bill changed. Open it again.');
        if (rewardKey) {
            const user = await ensureAnonAuth();
            const response = await fetch('https://us-central1-foodhubbie-10.cloudfunctions.net/tableLoyalty/request', {
                method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}` },
                body: JSON.stringify({ bid: BUSINESS_ID, oid: OUTLET, phone, rewardKey, sessionId, groupId, tableToken: table?.token }),
                signal: AbortSignal.timeout(15000),
            });
            const result = await response.json().catch(() => null);
            if (!response.ok || !result?.amountPaise) throw new Error(result?.error || 'Could not apply the reward. Try again.');
            UI.showToast('Reward attached. Your bill request was sent.', 'success');
            return true;
        }
        await set(push(outletRef('tableRequests')), {
            tableId: Session.tableId, tableNumber: table.number, type: 'bill', status: 'pending', createdAt: Date.now()
        });
        UI.showToast('Bill requested. Our team will process it shortly.', 'success');
        return true;
    } catch (error) {
        UI.showToast(error?.message || 'Could not request the bill.', 'error');
        return false;
    } finally {
        billRequestPending = false;
    }
}

document.getElementById('btnRequestBillFromTracking')?.addEventListener('click', async () => {
    haptic(20);
    if (Session.session?.status === 'expired') { UI.showScreen('screenSessionExpired'); return; }
    await requestGuestBill();
});

document.getElementById('btnBackToMenuFromBill')?.addEventListener('click', () => {
    UI.showScreen(UI.getPreviousScreen() || 'screenMenu');
});

// ---------------------------------------------------------------
// CALL WAITER
// ---------------------------------------------------------------
document.getElementById('btnBackFromWaiter')?.addEventListener('click', () => UI.showScreen('screenTracking'));
document.querySelectorAll('[data-request]').forEach(btn => {
    btn.addEventListener('click', async () => {
        if (btn.disabled) return;
        haptic(15);
        touchSession();
        const type = btn.dataset.request;
        const labels = { waiter: 'Waiter called', water: 'Water requested', bill: 'Bill requested', clean: 'Table cleaning requested' };
        UI.setRequestSending(btn);
        try {
            if (type === 'bill') {
                if (!(await requestGuestBill())) { UI.resetRequestCard(btn); return; }
                UI.setRequestSent(btn);
                haptic([10, 30, 10]);
                return;
            } else {
                await set(push(outletRef('tableRequests')), {
                    tableId: Session.tableId, tableNumber: Session.table.number,
                    type, status: 'pending', createdAt: Date.now()
                });
            }
            UI.setRequestSent(btn);
            haptic([10, 30, 10]);
            UI.showToast(labels[type] || 'Request sent', 'success');
        } catch (e) {
            UI.resetRequestCard(btn);
            UI.showToast('Could not send request. Please try again.', 'error');
        }
    });
});

// ---------------------------------------------------------------
// BOTTOM NAVIGATION (Menu / Cart / Status / History / Promos)
// ---------------------------------------------------------------
document.querySelectorAll('#bottomNav .bottom-nav-item').forEach(btn => {
    btn.addEventListener('click', () => {
        haptic(10);
        touchSession();
        const target = btn.dataset.bottomTab;
        if (target === 'screenCart') renderCartScreen();
        if (target === 'screenTracking') renderTrackingOrEmptyState();
        if (target === 'screenHistory') renderHistoryScreen();
        if (target === 'screenOrders') renderOrdersTab();
        if (target === 'screenLoyalty') renderLoyaltyTab();
        if (target === 'screenPromotions') {
            if (M.direct) openAccountTab();   // the "Account" tab of the dedicated app
            renderPromotionsScreen();
        }
        UI.showScreen(target);
    });
});
document.getElementById('btnCancelGroupChoice')?.addEventListener('click', () => {
    M._savedDraft = null;
    UI.showScreen('screenMenu');
});

function renderTrackingOrEmptyState() {
    if (M.currentOrderId) return;
    const groupOrders = getCurrentGroupOrders();
    const hasGroupOrders = groupOrders.length > 0;
    if (hasGroupOrders) {
        const lastOrderId = groupOrders[groupOrders.length - 1];
        watchOrder(lastOrderId);
        return;
    }
    document.getElementById('trackingOrderId').textContent = '';
    document.getElementById('trackingTableLabel').textContent = 'No orders yet';
    document.getElementById('trackerStepsContainer').innerHTML = `<div class="history-empty">Nothing to track yet.<br>Place an order from the menu first.</div>`;
    document.getElementById('trackingThanksCard').innerHTML = '';
    document.getElementById('sessionBillCard')?.classList.add('hidden');
}

function renderHistoryScreen() {
    const orderIds = getCurrentGroupOrders();
    // The session query keeps the cache live (one listener for the whole
    // session). The fallback read below fills the gap before the first
    // query result has landed.
    UI.renderHistoryList(orderIds, M.ordersCache);
    const missing = orderIds.filter(oid => !M.ordersCache[oid]);
    if (missing.length > 0) {
        _fetchSessionOrders().then(map => {
            orderIds.forEach(oid => { if (map[oid]) M.ordersCache[oid] = map[oid]; });
            UI.renderHistoryList(orderIds, M.ordersCache);
        });
    }
}

let _storeSettingsCache = null;
async function renderPromotionsScreen() {
    if (!_storeSettingsCache) {
        const snap = await get(outletRef('settings/Store'));
        _storeSettingsCache = snap.val() || {};
    }
    await renderCustomerPromotions(_storeSettingsCache, 'dine-in');
}

// Cleanup Firebase listeners on page unload
function _cleanupOrderListeners() {
    if (M._sessionOrdersUnsub) { M._sessionOrdersUnsub(); M._sessionOrdersUnsub = null; }
    M._sessionOrdersSid = null;
    M._sessionOrders = {};
    M.ordersCache = {};
}
document.getElementById('discountCodeInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); document.getElementById('btnApplyDiscount')?.click(); }
});

// Cleanup Firebase listeners on page unload — listeners only. A refresh or a
// tab close is not the end of the meal: the cart and the group choice live in
// sessionStorage and must be back when the page reloads.
window.addEventListener('beforeunload', () => { detachSessionListeners(); _cleanupOrderListeners(); });
window.addEventListener('pagehide', () => { detachSessionListeners(); _cleanupOrderListeners(); });

// Back/forward cache restore: the page is alive but boot() will not run again,
// so re-arm the session listener that pagehide detached.
window.addEventListener('pageshow', (e) => { if (e.persisted) reattachSessionWatch(); });
window.addEventListener('popstate', UI.handlePopState);
window.addEventListener('fh:open-order', (e) => openOrderFromPush(e.detail?.orderId));

// ---------------------------------------------------------------
// SIDE HAMBURGER MENU
// ---------------------------------------------------------------
const hamburgerOverlay = document.getElementById('hamburgerOverlay');
const hamburgerDrawer = document.getElementById('hamburgerDrawer');
const hamburgerList = document.getElementById('hamburgerList');
const hamburgerFooter = document.getElementById('hamburgerFooter');
const hamburgerBrand = document.getElementById('hamburgerBrand');

const hamburgerBtns = document.querySelectorAll('.hamburger-btn');
const hamburgerClose = document.getElementById('btnHamburgerClose');

// Icon map — single source of truth for SVG icons used in the drawer
const ICONS = {
    menu: '<svg viewBox="0 0 24 24"><path d="M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z"/></svg>',
    cart: '<svg viewBox="0 0 24 24"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/></svg>',
    orders: '<svg viewBox="0 0 24 24"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>',
    loyalty: '<svg viewBox="0 0 24 24"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01z"/></svg>',
    status: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>',
    history: '<svg viewBox="0 0 24 24"><path d="M3 3v5h5"/><path d="M3.05 13A9 9 0 1 0 6 5.3L3 8"/><path d="M12 7v5l4 2"/></svg>',
    promotions: '<svg viewBox="0 0 24 24"><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/></svg>',
    account: '<svg viewBox="0 0 24 24"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>',
    help: '<svg viewBox="0 0 24 24"><path d="M20 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 4l-8 5-8-5V6l8 5 8-5v2z"/></svg>',
    signout: '<svg viewBox="0 0 24 24"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
};

function openHamburger() {
    const badge = document.getElementById('hamburgerCartBadge');
    if (badge) badge.textContent = String(lineCount());
    // Built once on boot — follow the live screen so the active row is right
    // wherever the drawer is opened from (owner review item 7).
    const activeId = document.querySelector('.screen.active')?.id || '';
    hamburgerList.querySelectorAll('.hamburger-item').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.hamburgerTab === activeId);
    });
    hamburgerOverlay.classList.add('open');
    hamburgerDrawer.classList.add('open');
    hamburgerDrawer.removeAttribute('aria-hidden');
    hamburgerOverlay.removeAttribute('aria-hidden');
    document.body.style.overflow = 'hidden';
}

function closeHamburger() {
    hamburgerOverlay.classList.remove('open');
    hamburgerDrawer.classList.remove('open');
    hamburgerDrawer.setAttribute('aria-hidden', 'true');
    hamburgerOverlay.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
}

async function buildHamburgerMenu() {
    const isDirect = !!M.direct;
    // The live active screen is the source of truth. (The old read of
    // `state.currentActiveTab` always fell through — no such object exists —
    // so no row was ever marked active. The drawer is built once on boot, so
    // openHamburger() re-syncs these classes on every open.)
    const activeTab = document.querySelector('.screen.active')?.id || '';

    // Build menu HTML first — never depends on Firebase, so the drawer
    // always has content even if the brand fetch fails.
    const sections = [
        {
            label: 'MENU',
            items: [
                { id: 'screenMenu', label: 'Menu', icon: 'menu' },
                { id: 'screenCart', label: 'Cart', icon: 'cart', badge: true },
            ],
        },
    ];

    if (isDirect) {
        sections.push({
            label: 'ORDERS',
            items: [
                { id: 'screenOrders', label: 'Orders', icon: 'orders' },
                { id: 'screenLoyalty', label: 'Loyalty', icon: 'loyalty' },
                { id: 'screenTracking', label: 'Status', icon: 'status' },
                { id: 'screenHistory', label: 'History', icon: 'history' },
            ],
        });
    } else {
        sections.push({
            label: 'ORDERS',
            items: [
                { id: 'screenTracking', label: 'Status', icon: 'status' },
                { id: 'screenHistory', label: 'History', icon: 'history' },
            ],
        });
    }
    sections.push({
        label: 'PROMOTIONS',
        items: [
            { id: 'screenPromotions', label: 'Promos', icon: 'promotions' },
        ],
    });

    // Build HTML from sections
    const html = sections.map(section => {
        const itemsHtml = section.items.map(item => {
            const isActive = activeTab === item.id;
            const badgeHtml = item.badge ? `<span class="hamburger-badge" id="hamburgerCartBadge">${lineCount()}</span>` : '';
            return `
                <button class="hamburger-item${isActive ? ' active' : ''}" data-hamburger-tab="${item.id}">
                    ${ICONS[item.icon]}
                    <span class="hamburger-label">${item.label}</span>
                    ${badgeHtml}
                </button>`;
        }).join('');
        return `
            <div class="hamburger-section">
                <div class="hamburger-section-label">${section.label}</div>
                ${itemsHtml}
            </div>
        `;
    }).join('');

    hamburgerList.innerHTML = html;

    hamburgerList.querySelectorAll('.hamburger-item').forEach(btn => {
        btn.addEventListener('click', () => {
            const target = btn.dataset.hamburgerTab;
            closeHamburger();
            haptic(10);
            touchSession();
            if (target === 'screenCart') renderCartScreen();
            if (target === 'screenTracking') renderTrackingOrEmptyState();
            if (target === 'screenHistory') renderHistoryScreen();
            if (target === 'screenOrders') renderOrdersTab();
            if (target === 'screenLoyalty') renderLoyaltyTab();
            if (target === 'screenPromotions') {
                if (M.direct) openAccountTab();
                renderPromotionsScreen();
            }
            UI.showScreen(target);
        });
    });

    const footerItems = [
        { label: 'Account', icon: 'account', directOnly: true },
        { label: 'Help / Contact', icon: 'help' },
        { label: 'Sign out', icon: 'signout' },
    ];

    hamburgerFooter.innerHTML = footerItems
        .filter(item => !item.directOnly || isDirect)
        .map(item => `
            <div class="hamburger-footer-item" data-hamburger-action="${item.label.toLowerCase().replace(/\s+/g,'-')}">
                ${ICONS[item.icon]}
                <span>${item.label}</span>
            </div>
        `).join('');

    hamburgerFooter.querySelectorAll('.hamburger-footer-item').forEach(btn => {
        btn.addEventListener('click', () => {
            closeHamburger();
            const action = btn.dataset.hamburgerAction;
            if (action === 'account') {
                if (M.direct) openAccountTab();
                renderPromotionsScreen();
                UI.showScreen('screenPromotions');
            } else if (action === 'help-contact') {
                UI.showToast('Opening WhatsApp…', 'info');
            } else if (action === 'sign-out') {
                clearCart(M.direct ? undefined : getQRStorageKey(Session.sessionId));
                UI.showScreen('screenWelcome');
                UI.showToast('Signed out', 'info');
            }
        });
    });

    // Brand name fetched independently — non-blocking, never prevents menu render.
    get(outletRef('settings/Store/storeName')).then(snap => {
        if (snap?.exists()) {
            hamburgerBrand.textContent = snap.val();
        }
    }).catch(() => {});
}

// Wire open/close
hamburgerBtns.forEach(btn => btn.addEventListener('click', (e) => { e.stopPropagation(); openHamburger(); }));
hamburgerClose?.addEventListener('click', closeHamburger);
hamburgerOverlay?.addEventListener('click', (e) => { if (e.target === hamburgerOverlay) closeHamburger(); });
// Escape and browser Back must release the drawer too: openHamburger locks
// body scroll inline, so a drawer nobody can close = a page nobody can scroll
// (owner review item 3). Both are no-ops while the drawer is shut.
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeHamburger(); });
window.addEventListener('popstate', () => closeHamburger());

// Customer App features page — "Go" button for restaurant link input
document.getElementById('btnGoToRestaurantLink')?.addEventListener('click', () => {
    const input = document.getElementById('customerAppLinkInput');
    const val = (input?.value || '').trim();
    if (!val) { UI.showToast('Please enter a restaurant link', 'warning'); return; }
    // Parse ?b= and ?o= from a full URL or query string
    try {
        const url = val.startsWith('http') ? new URL(val) : new URL('https://x?' + val);
        const b = url.searchParams.get('b');
        const o = url.searchParams.get('o');
        if (b && o) {
            window.location.href = `/?b=${encodeURIComponent(b)}&o=${encodeURIComponent(o)}`;
        } else {
            UI.showToast('Link needs both ?b= (business) and ?o= (outlet)', 'warning');
        }
    } catch { UI.showToast('Invalid link format', 'warning'); }
});

// Customer App features page — Download PWA button.
// The install prompt itself lives in pwa-install.js (one capture of the
// single-use beforeinstallprompt event for the whole app); this screen only
// renders the current install state.
const btnDownloadPwa = document.getElementById('btnDownloadPwa');
const downloadAppTitle = document.getElementById('downloadAppTitle');
const downloadAppSub = document.getElementById('downloadAppSub');
const downloadAppNote = document.getElementById('downloadAppNote');

function syncInstallState() {
    const installed = isInstalled();
    btnDownloadPwa?.classList.toggle('hidden', installed);
    if (downloadAppTitle) {
        downloadAppTitle.textContent = installed
            ? 'FoodHubbie is installed'
            : 'Download the FoodHubbie Customer App';
    }
    if (downloadAppSub) {
        downloadAppSub.textContent = installed
            ? 'Open FoodHubbie from your home screen. This page is only for installing on another device.'
            : 'Install FoodHubbie as a Progressive Web App (PWA) — works offline, loads instantly, and feels like a native app. No app store needed.';
    }
    if (downloadAppNote) {
        downloadAppNote.textContent = installed
            ? 'Installed on this device.'
            : 'Works on Android & iPhone. Adds to your home screen like any other app.';
    }
}

btnDownloadPwa?.addEventListener('click', async () => {
    if (isInstalled()) return;
    const outcome = await promptInstall(); // 'accepted' | 'dismissed' | 'unavailable'
    if (outcome === 'dismissed') UI.showToast('Install dismissed', 'info');
    if (outcome === 'unavailable') {
        UI.showToast(isIOS()
            ? 'Tap Share, then "Add to Home Screen" to install FoodHubbie.'
            : 'Open your browser menu and choose "Install app" or "Add to Home Screen".', 'info');
    }
    // 'accepted' is only the dialog answer — the success toast waits for appinstalled.
});

window.addEventListener('appinstalled', () => {
    syncInstallState();
    UI.showToast('FoodHubbie installed!', 'success');
});

syncInstallState();

// Customer App features page — Share App Link button
document.getElementById('btnShareApp')?.addEventListener('click', () => {
    const url = window.location.origin + window.location.pathname;
    if (navigator.share) {
        navigator.share({
            title: 'FoodHubbie Customer App',
            text: 'Order from any restaurant on FoodHubbie — QR dining, delivery, loyalty points, and more.',
            url: url
        }).catch(() => {});
    } else {
        // Fallback: copy to clipboard
        navigator.clipboard.writeText(url).then(() => {
            UI.showToast('App link copied to clipboard', 'success');
        }).catch(() => {
            UI.showToast('Could not copy link', 'warning');
        });
    }
});

// Build menu on boot
boot().then(() => {
    buildHamburgerMenu().catch(() => {});
    _appReady();
}).catch(err => {
    console.error('[Boot]', err);
    if (!_bootReady) _showConnectionIssue();
    _appReady();
});
