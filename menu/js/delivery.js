/**
 * Menu/js/delivery.js
 * Delivery storefront — same catalog/cart/customize/promotions UX as the
 * dine-in QR app (menu/js/app.js), minus table/session concepts, plus
 * delivery-specific fields (address + location) and a direct order write
 * (menu/js/delivery-order.js) instead of a table-session attach.
 */
import { outletRef, get, set as fbSet, OUTLET, update, runTransaction, mintAnonWebviewToken } from './firebase.js';
import { Session, assertOutletEnabled, assertWalletGate } from './session.js';
import { Cart, addLine, setQty, clearCart, lineCount, subtotal as cartSubtotal, isEmpty as cartIsEmpty, restoreCart, getWebviewStorageKey } from './cart.js';
import * as UI from './ui.js';
import { haptic } from './ui.js';
import { esc } from './ui.js';
import { comboPriceTotal, bakeComboUnitPrices, isComboActive } from '../../shared/combo-math.js';
import { normalizeSizes, defaultSize, dishPrice, customizeUnitPrice } from '../shared/dish-pricing.js';
import { computeTenderPaise, round2 } from '../../shared/loyalty-math.js';
import { computeOrderTotals } from '../../shared/money-math.js';
import { validateCoupon } from './discount.js';
import { placeDeliveryOrder } from './delivery-order.js';
import { calculateDistance, getFeeFromSlabs } from './geo.js';
import { initCustomer, maybeStartOnboarding, renderCustomerPromotions, rememberIdentity, getProfile, openNotificationsTab, openLoyaltyTab,
    validateRewardCode, listActiveRewards, loadLoyaltyConfig, redeemValuePaisePerPoint, minSpendAfterRedemptionRs, maxRedeemPercentOfOrder } from './customer.js';

// Deploy watcher: shows the "Update app" popup when this site's version.json changes.
import '../../shared/app-update.js';

const M = {
    categories: [], dishes: [], combos: [],
    activeCategory: 'all',
    sortKey: 'popularity',
    draftDish: null, draftSize: null, draftAddons: [], draftQty: 1,
    appliedDiscount: null,
    appliedReward: null,     // R2: { key, code, label, points, amount } — loyalty tender preview
    location: null,          // { lat, lng } — set once geolocation permission is granted
    _placing: false,
    // URL params — set from ?session=X&src=wa&bot=918921737&token=abc123
    sessionId: '',
    source: 'direct',
    botPhone: '',
    token: '',
    _tokenValid: false,
};

// Parse URL params on load
(function parseUrlParams() {
    const params = new URLSearchParams(window.location.search);
    M.sessionId = params.get('session') || '';
    M.source = params.get('src') || 'direct';
    M.botPhone = params.get('bot') || '';
    M.token = params.get('token') || '';
})();

// ---------------------------------------------------------------
// Boot
// ---------------------------------------------------------------
async function boot() {
    try {
        // Restore cart scoped to this webview token (isolated from QR and other webview links)
        const webviewKey = getWebviewStorageKey(M.token);
        restoreCart(webviewKey);
        try {
            const nameSnap = await get(outletRef('settings/Store/storeName'));
            if (nameSnap.exists()) UI.applyBrand(nameSnap.val());
        } catch (_) { /* non-critical — keep static brand on failure */ }
        await loadMenu();
        UI.showScreen('screenMenu');
        document.getElementById('bottomNav')?.classList.remove('hidden');
        wireBottomNav();
        refreshCartUi();

        // Validate one-time token
        if (M.token) {
            const tokenSnap = await get(outletRef(`webviewTokens/${M.token}`));
            const tokenData = tokenSnap.val();
            if (!tokenData) {
                _showTokenError('This link is invalid or expired. Please ask for a new link from the bot.');
                return;
            }
            if (tokenData.used) {
                _showTokenError('This link has already been used. Please ask for a new link from the bot.');
                return;
            }
            const ageMs = Date.now() - new Date(tokenData.createdAt).getTime();
            // Match bot's WEBVIEW_TOKEN_REUSE_MS (30 min) — token not reused after this,
            // and client should enforce same window for consistency.
            if (ageMs > 30 * 60 * 1000) {
                _showTokenError('This link has expired. Please ask for a new link from the bot.');
                return;
            }
            M._tokenValid = true;
        }

        initCustomer({ mode: 'delivery' });
        const profile = getProfile();
        if (profile) {
            const nameInput = document.getElementById('checkoutName');
            const phoneInput = document.getElementById('checkoutPhone');
            if (nameInput && !nameInput.value) nameInput.value = profile.name || '';
            if (phoneInput && !phoneInput.value) phoneInput.value = profile.phone || '';
        }
        const params = new URLSearchParams(window.location.search);
        const deepTab = params.get('tab');
        if (deepTab === 'loyalty' || deepTab === 'notifications' || params.get('order')) {
            if (deepTab === 'loyalty') openLoyaltyTab();
            else openNotificationsTab();
            UI.showScreen('screenPromotions');
            renderPromotionsScreen();
        }
        if (!params.get('order') && deepTab !== 'notifications' && deepTab !== 'loyalty') {
            maybeStartOnboarding({ mode: 'delivery' });
        }
    } catch (e) {
        console.error('[Delivery] boot failed', e);
        UI.showToast('Could not load the menu — please retry.', 'error');
    } finally {
        document.getElementById('loadingOverlay')?.classList.add('hidden');
    }
}

function _showTokenError(msg) {
    document.getElementById('loadingOverlay')?.classList.add('hidden');
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    document.getElementById('bottomNav')?.classList.add('hidden');
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;z-index:9999;background:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:24px;';
    overlay.innerHTML = `
        <div style="font-size:64px;margin-bottom:16px;">🔗</div>
        <h2 style="font-size:20px;font-weight:800;margin:0 0 8px;color:#1a1a1a;">Link Unavailable</h2>
        <p style="font-size:14px;color:#666;margin:0 0 24px;max-width:300px;">${msg}</p>
        ${M.botPhone ? `<a href="https://wa.me/${M.botPhone.replace(/\D/g, '')}?text=${encodeURIComponent('hii')}" style="display:inline-flex;align-items:center;gap:8px;background:#25D366;color:#fff;font-size:15px;font-weight:700;padding:14px 28px;border-radius:12px;text-decoration:none;">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>
            Chat with Bot
        </a>` : ''}
    `;
    document.body.appendChild(overlay);
}

function wireBottomNav() {
    document.querySelectorAll('#bottomNav .bottom-nav-item').forEach(btn => {
        btn.addEventListener('click', () => {
            const target = btn.dataset.bottomTab;
            if (target === 'screenCart') openCart();
            else if (target === 'screenPromotions') renderPromotionsScreen();
            UI.showScreen(target);
        });
    });
}

async function loadMenu() {
    const [catSnap, dishSnap, comboSnap, dineSnap] = await Promise.all([
        get(outletRef('categories')), get(outletRef('dishes')), get(outletRef('combos')),
        get(outletRef('dineinSettings'))  // same tax source placeDeliveryOrder charges by
    ]);
    _dineSettingsCache = dineSnap.val() || {};
    M.categories = Object.entries(catSnap.val() || {}).map(([id, c]) => ({ id, ...c }));
    M.dishes = Object.entries(dishSnap.val() || {}).filter(([, d]) => d.stock !== false).map(([id, d]) => ({ id, ...d }));
    const now = Date.now();
    M.combos = Object.entries(comboSnap.val() || {})
        .filter(([, c]) => isComboActive(c, now) && _comboVisibleForCustomer(c))
        .map(([id, c]) => ({ id, ...c }));
    renderMenuScreen();
    renderRecentSearches();
}

function renderMenuScreen(searchTerm) {
    UI.renderCategoryPills(M.categories, M.activeCategory, (catId) => {
        M.activeCategory = catId;
        const input = document.getElementById('dishSearchInput');
        if (input) input.value = '';
        renderMenuScreen();
    });

    const combosOnly = M.activeCategory === '__combos';
    _renderComboOffers();

    let dishes = M.dishes;
    if (M.activeCategory !== 'all' && !combosOnly) {
        const activeCat = M.categories.find(c => c.id === M.activeCategory);
        if (activeCat) dishes = dishes.filter(d => d.category === activeCat.name);
    }
    if (searchTerm) dishes = dishes.filter(d => (d.name || '').toLowerCase().includes(searchTerm.toLowerCase()));

    if (M.sortKey === 'price-asc') {
        dishes = [...dishes].sort((a, b) => (a.price || 0) - (b.price || 0));
    } else if (M.sortKey === 'price-desc') {
        dishes = [...dishes].sort((a, b) => (b.price || 0) - (a.price || 0));
    }

    const dishList = document.getElementById('dishListContainer');
    const dishTitle = document.getElementById('menuSectionTitle');
    if (combosOnly) {
        if (dishList) dishList.classList.add('hidden');
        if (dishTitle) dishTitle.classList.add('hidden');
        return;
    }
    if (dishList) dishList.classList.remove('hidden');
    if (dishTitle) dishTitle.classList.remove('hidden');

    const activeCategoryName = M.activeCategory === 'all' ? 'Popular Items' : (M.categories.find(c => c.id === M.activeCategory)?.name || 'Items');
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
function _comboData(c) {
    const entries = Object.values(c.items || {}).map(it => {
        const d = M.dishes.find(x => x.id === it.dishId);
        return { dish: d, base: d ? Number(d.price ?? (d.sizes ? Object.values(d.sizes)[0] : 0)) : 0, qty: it.qty || 1 };
    }).filter(e => e.dish);
    const prices = bakeComboUnitPrices(entries.map(e => ({ base: e.base, qty: e.qty })), c.discountType, c.discountValue);
    const disc = c.discountType === 'percentage' ? `${c.discountValue}% OFF` : `₹${c.discountValue} OFF`;
    const originalTotal = entries.reduce((s, e, i) => s + prices[i], 0);
    const comboPrice = comboPriceTotal(originalTotal, c.discountType, c.discountValue);
    return { entries, prices, disc, originalTotal, comboPrice, saving: originalTotal - comboPrice };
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
        const comboDishIds = new Set(d.entries.map(e => e.dish.id));
        const crossSell = M.dishes.filter(d => !comboDishIds.has(d.id) && dishPrice(d) > 0 && dishPrice(d) <= 150).slice(0, 2).map(d => ({ id: d.id, name: d.name, price: dishPrice(d) }));
        return `
            <div class="combo-card" data-combo-id="${esc(c.id)}">
                <div class="combo-card-img">
                    <div class="combo-img-frame">${c.image ? `<img src="${esc(c.image)}" alt="${esc(c.name)}" loading="lazy" width="200" height="200">` : `<div class="combo-placeholder">🏷️</div>`}</div>
                    <div class="combo-img-scrim"></div>
                    <span class="${_comboVegMark(c)}" aria-label="${_comboVegMark(c) === 'combo-veg' ? 'Veg' : 'Non-Veg'}"></span>
                </div>
                <button class="combo-fab" data-action="addCombo" data-id="${c.id}">ADD</button>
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
        const comboDishIds = new Set(cd.entries.map(en => en.dish.id));
        const crossSell = M.dishes.filter(d => !comboDishIds.has(d.id) && dishPrice(d) > 0 && dishPrice(d) <= 150).slice(0, 2).map(d => ({ id: d.id, name: d.name, price: dishPrice(d) }));
        UI.showComboSheet({
            name: combo.name,
            discLabel: cd.disc,
            saving: cd.saving,
            price: cd.comboPrice,
            rows: cd.entries.map((e, i) => ({ name: e.dish.name, qty: e.qty, unitPrice: cd.prices[i] })),
            crossSell
        }, () => _addComboToCart(combo.id));
        });
    }
}

async function _addComboToCart(comboId) {
    const combo = M.combos.find(c => c.id === comboId);
    if (!combo) return;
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
        const customerId = M.sessionId || 'default';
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
        refreshCartUi();
    } else {
        UI.showToast('Combo dishes unavailable');
    }
}

let _searchTimer;
document.getElementById('dishSearchInput')?.addEventListener('input', (e) => {
    clearTimeout(_searchTimer);
    const val = e.target.value.trim();
    _searchTimer = setTimeout(() => renderMenuScreen(val), 150);
});
// ── Sort: same labelled button + sheet as the menu page (shared in ui.js) ──
UI.initSort({
    onChange: (v) => {
        M.sortKey = v;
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
        <div class="recent-search-chip" data-search-term="${esc(term)}">
            ${esc(term)} <span class="remove" title="Remove">×</span>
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
const _origSearchInput2 = document.getElementById('dishSearchInput');
if (_origSearchInput2) {
    _origSearchInput2.addEventListener('input', () => {
        const val = _origSearchInput2.value.trim();
        if (val) _saveRecentSearch(val);
    });
}

// ---------------------------------------------------------------
// Customize (identical to app.js)
// ---------------------------------------------------------------
function openCustomize(dishId) {
    const dish = M.dishes.find(d => d.id === dishId);
    if (!dish) return;
    M.draftDish = dish;
    const sizes = normalizeSizes(dish.sizes, dish.price);
    // Open on the CHEAPEST size — the same number the dish card quoted, so
    // the price never jumps when the customer taps a dish.
    M.draftSize = defaultSize(sizes) || { label: 'Regular', price: Number(dish.price) || 0 };
    M.draftAddons = [];
    M.draftQty = 1;

    const heroImg = document.getElementById('customHeroImg');
    if (heroImg && dish.image) heroImg.src = dish.image;
    document.getElementById('customDishName').textContent = dish.name || '';
    const descEl = document.getElementById('customDishDesc');
    if (descEl) {
        descEl.textContent = dish.description || '';
        descEl.style.display = dish.description ? '' : 'none';
    }
    document.getElementById('specialInstructions').value = '';
    renderCustomizeScreen();
    UI.showScreen('screenCustomize');
}

function renderCustomizeScreen() {
    const sizes = normalizeSizes(M.draftDish.sizes, M.draftDish.price);
    // ONE quoted price for both customer surfaces: the size + the chosen
    // add-ons, in the header AND on the primary button (the cart line charges
    // exactly this - see addLine below).
    UI.updateCustomizePrice(M.draftSize.price, M.draftDish.addons || [], M.draftAddons, M.draftQty);
    UI.renderSizeOptions(sizes, M.draftSize.label, (idx) => { M.draftSize = sizes[idx]; renderCustomizeScreen(); });
    UI.renderAddonRows(M.draftDish.addons || [], M.draftAddons, (idx) => {
        const pos = M.draftAddons.indexOf(idx);
        if (pos >= 0) M.draftAddons.splice(pos, 1); else M.draftAddons.push(idx);
        renderCustomizeScreen();
    });
    document.getElementById('draftQtyVal').textContent = String(M.draftQty);
}

document.getElementById('btnBackFromCustomize')?.addEventListener('click', () => UI.showScreen('screenMenu'));
document.getElementById('btnOpenCartFromCustomize')?.addEventListener('click', openCart);
document.getElementById('btnDraftQtyMinus')?.addEventListener('click', () => { M.draftQty = Math.max(1, M.draftQty - 1); renderCustomizeScreen(); });
document.getElementById('btnDraftQtyPlus')?.addEventListener('click', () => { M.draftQty = Math.min(50, M.draftQty + 1); renderCustomizeScreen(); });

document.getElementById('btnAddToOrder')?.addEventListener('click', () => {
    const dish = M.draftDish;
    const addonObjs = M.draftAddons.map(i => (dish.addons || [])[i]).filter(Boolean);
    addLine({
        dishId: dish.id,
        name: dish.name,
        img: dish.image || '',
        size: M.draftSize.label,
        addons: addonObjs.map(a => a.name),
        addonPrices: addonObjs.map(a => a.price),
        unitPrice: customizeUnitPrice(M.draftSize.price, dish.addons || [], M.draftAddons),
        qty: M.draftQty,
        instructions: document.getElementById('specialInstructions').value.trim(),
    });
    haptic(15);
    UI.showToast(`${dish.name} added to cart`, 'success');
    clearDiscountIfCartChanged();
    refreshCartUi();
    UI.showScreen('screenMenu');
});

// ---------------------------------------------------------------
// Cart (mirrors app.js's cart section, minus tax/service-charge —
// bot/index.js's Online orders never carry tax, only Dine-in does)
// ---------------------------------------------------------------
function refreshCartUi() {
    const count = lineCount();
    UI.updateCartBadges(count);
    UI.updateCartBar(count, cartSubtotal());
    if (document.getElementById('screenCart')?.classList.contains('active')) renderCartScreen();
}

// Delivery fee: same settings → slabs → distance calc as delivery-order.js and
// bot/index.js, so the cart row always matches the final placed order.
let _deliveryFeeCache = null;
let _deliveryFee = 0;
async function ensureDeliveryFee() {
    if (M.location) {
        if (_deliveryFeeCache) {
            _deliveryFee = _deliveryFeeCache;
        } else {
            try {
                const [delSnap, storeSnap] = await Promise.all([
                    get(outletRef('settings/Delivery/slabs')),
                    get(outletRef('settings/Store')),
                ]);
                const delSettings = delSnap.val() || [];
                const storeSettings = storeSnap.val() || {};
                const outletCoords = {
                    lat: parseFloat(storeSettings.lat ?? (OUTLET === 'cake' ? 25.887472 : 25.887944)),
                    lng: parseFloat(storeSettings.lng ?? (OUTLET === 'cake' ? 85.026861 : 85.026194)),
                };
                const dist = calculateDistance(M.location.lat, M.location.lng, outletCoords.lat, outletCoords.lng);
                _deliveryFee = getFeeFromSlabs(dist, delSettings);
                _deliveryFeeCache = _deliveryFee;
            } catch (e) {
                console.error('[Delivery] fee calc failed', e);
                _deliveryFeeCache = null;
                _deliveryFee = 0;
                UI.showToast('Could not calculate delivery fee — check outlet settings', 'error');
            }
        }
    }
    renderCartScreen();
}

function renderCartScreen() {
    UI.renderCartList(Cart.lines, {
        onStep: (lineId, delta) => {
            const line = Cart.lines[lineId];
            if (!line) return;
            setQty(lineId, line.qty + delta);
            clearDiscountIfCartChanged();
            renderCartScreen();
            refreshCartUi();
        }
    });
    _refreshCartTotals();
    updatePlaceOrderAvailability();
}

function openCart() { renderCartScreen(); UI.showScreen('screenCart'); ensureDeliveryFee(); void loadCheckoutRewards(); }
document.getElementById('btnOpenCartFromMenu')?.addEventListener('click', openCart);
document.getElementById('btnViewCartBar')?.addEventListener('click', openCart);
document.getElementById('btnBackFromCart')?.addEventListener('click', () => UI.showScreen('screenMenu'));

// ---- Discount code (identical wiring to app.js, reusing discount.js) ----
function _clearDiscount() {
    M.appliedDiscount = null;
    UI.resetDiscountInput();
}
function clearDiscountIfCartChanged() {
    if (M.appliedDiscount) _clearDiscount();
}

// Store tax settings for the DISPLAY — must match what placeDeliveryOrder
// charges (it reads the `dineinSettings` node; loaded in loadMenu's parallel
// fetch). The old hardcoded taxEnabled=false display predates the
// 2026-10-26 delivery-GST decision and under-displayed the total.
let _dineSettingsCache = null;
function _deliveryTaxArgs() {
    const s = _dineSettingsCache || {};
    const taxEnabled = s.taxEnabled !== false;
    const rates = (s.taxRates && Array.isArray(s.taxRates) && s.taxRates.length > 0)
        ? s.taxRates
        : (taxEnabled ? [{ name: s.taxName || 'GST', rate: typeof s.taxPercent === 'number' ? s.taxPercent : 5 }] : []);
    return { taxEnabled, rates };
}

// R2 tender preview for the CURRENT cart (₹) — mirrors the bot's server-side
// math via the shared loyalty-math twin: points × point value, capped at
// (total − minSpendAfterRedemption). Preview only: the bot validates + burns
// the code server-side, and the WhatsApp confirmation shows the final payable.
function _currentTotalRs() {
    const { rates } = _deliveryTaxArgs();
    const t = computeOrderTotals({
        subtotal: cartSubtotal(),
        discount: M.appliedDiscount && M.appliedDiscount.amount > 0 ? M.appliedDiscount.amount : 0,
        taxRates: rates,
        serviceChargeEnabled: false,
        deliveryFee: _deliveryFee || 0,
    });
    return t.total;
}

function _tenderFor(points) {
    const paise = computeTenderPaise({
        points,
        redeemValuePaisePerPoint: redeemValuePaisePerPoint(),
        totalDuePaise: Math.round(_currentTotalRs() * 100),
        minSpendAfterRedemptionPaise: Math.round(minSpendAfterRedemptionRs() * 100),
        // R10: same cap basis the bot enforces server-side (subtotal − discount).
        subtotalPaise: Math.round(Math.max(0, cartSubtotal() - (M.appliedDiscount && M.appliedDiscount.amount > 0 ? M.appliedDiscount.amount : 0)) * 100),
        maxRedeemPercentOfOrder: maxRedeemPercentOfOrder(),
    });
    return round2(paise / 100);
}

function _refreshCartTotals() {
    const { taxEnabled, rates } = _deliveryTaxArgs();
    if (M.appliedReward) {
        const amount = _tenderFor(M.appliedReward.points);
        if (amount > 0) {
            M.appliedReward.amount = amount;
        } else {
            // Bill shrank below the redemption minimum — drop the tender.
            M.appliedReward = null;
            UI.resetDiscountInput();
        }
    }
    const tender = M.appliedReward
        ? { label: `Loyalty points (${M.appliedReward.points} pts)`, amount: M.appliedReward.amount }
        : null;
    UI.updateCartTotals(cartSubtotal(), 0, '', taxEnabled, false, '', 0, M.appliedDiscount, rates, _deliveryFee, tender);
}

const checkoutPhone = () => (document.getElementById('checkoutPhone')?.value || '').replace(/\D/g, '').slice(-10);
let rewardFetch = 0;

async function loadCheckoutRewards() {
    const request = ++rewardFetch;
    const phone = checkoutPhone();
    const slot = document.getElementById('discountInputWrap');
    if (!slot) return;
    let list = document.getElementById('deliverySavedRewards');
    if (!list) {
        list = document.createElement('div');
        list.id = 'deliverySavedRewards';
        list.className = 'loyalty-wallet';
        slot.before(list);
    }
    list.replaceChildren();
    if (!phone || phone !== getProfile()?.phone) return;
    await loadLoyaltyConfig();
    const rewards = await listActiveRewards(phone);
    if (request !== rewardFetch || phone !== checkoutPhone() || !rewards.length) return;
    const heading = document.createElement('h3');
    heading.textContent = 'Saved rewards';
    const choices = document.createElement('div');
    choices.className = 'co-reward-chips';
    for (const reward of rewards) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'co-reward-chip';
        button.classList.toggle('active', M.appliedReward?.key === reward.key);
        button.textContent = `${reward.label} · ${reward.cost} pts`;
        button.setAttribute('aria-pressed', String(M.appliedReward?.key === reward.key));
        button.addEventListener('click', () => {
            if (M.appliedReward?.key === reward.key) {
                M.appliedReward = null;
                UI.resetDiscountInput();
                _refreshCartTotals();
            } else {
                if (M.appliedDiscount) { UI.showDiscountMsg('Remove the coupon before using a reward.', 'error'); return; }
                if (!applyCheckoutReward(reward, phone)) return;
            }
            for (const item of choices.children) {
                const selected = item === button && !!M.appliedReward;
                item.setAttribute('aria-pressed', String(selected));
                item.classList.toggle('active', selected);
            }
        });
        choices.append(button);
    }
    list.append(heading, choices);
}

function applyCheckoutReward(reward, phone) {
    if (phone !== checkoutPhone()) return false;
    const amount = _tenderFor(reward.cost);
    if (amount <= 0) {
        UI.showDiscountMsg('This reward does not apply to this bill.', 'error');
        return false;
    }
    M.appliedReward = { key: reward.key, code: reward.code, label: reward.label || 'Loyalty reward', points: reward.cost, amount, phone };
    _refreshCartTotals();
    UI.showAppliedReward(M.appliedReward.label, amount, M.appliedReward.points);
    updatePlaceOrderAvailability();
    return true;
}

document.getElementById('checkoutPhone')?.addEventListener('change', () => {
    if (M.appliedReward && M.appliedReward.phone !== checkoutPhone()) {
        M.appliedReward = null;
        UI.resetDiscountInput();
        _refreshCartTotals();
    }
    void loadCheckoutRewards();
});

document.getElementById('btnApplyDiscount')?.addEventListener('click', async () => {
    const input = document.getElementById('discountCodeInput');
    if (!input) return;

    if (M.appliedDiscount) { _clearDiscount(); _refreshCartTotals(); return; }
    if (M.appliedReward) { M.appliedReward = null; UI.resetDiscountInput(); _refreshCartTotals(); return; }

    const code = input.value.trim();
    if (!code) { UI.showDiscountMsg('Please enter a code', 'error'); return; }

    UI.setDiscountInputLoading(true);
    try {
        const result = await validateCoupon(code, cartSubtotal());
        if (result) {
            M.appliedReward = null; // one redemption slot — coupon wins
            M.appliedDiscount = result;
            _refreshCartTotals();
            UI.showAppliedDiscount(result.name || result.couponCode, result.amount, result.mode, result.value);
            UI.setDiscountInputLoading(false);
            updatePlaceOrderAvailability();
            return;
        }
        // R2: not a coupon — try the customer's own loyalty reward code as
        // payment tender (delivery checkout only; dine-in has no reward input
        // by design — staff handle redemption at the table).
        const phone = checkoutPhone();
        if (!/^[6-9]\d{9}$/.test(phone)) {
            UI.showDiscountMsg('Enter your mobile number below first, then apply the code', 'error');
            UI.setDiscountInputLoading(false);
            return;
        }
        const hit = await validateRewardCode(code, phone);
        if (hit) {
            applyCheckoutReward(hit, phone);
            UI.setDiscountInputLoading(false);
            return;
        }
        UI.showDiscountMsg('Invalid or expired discount code', 'error');
        UI.setDiscountInputLoading(false);
    } catch (e) {
        console.error('[Discount]', e);
        UI.showDiscountMsg('Could not verify code. Try again.', 'error');
        UI.setDiscountInputLoading(false);
    }
});

// ---------------------------------------------------------------
// Location — requested on page load (real-app pattern), re-offered if
// denied, and the ONLY thing gating "PLACE ORDER".
// ---------------------------------------------------------------
// DIAGNOSTIC — only renders when the URL has ?debug=1 (customers never see it).
function _diag(msg) {
    if (!new URLSearchParams(location.search).has('debug')) return;
    let el = document.getElementById('geoDiag');
    if (!el) {
        el = document.createElement('div');
        el.id = 'geoDiag';
        el.style.cssText = 'position:fixed;left:8px;right:8px;bottom:8px;z-index:99999;background:#000;color:#0f0;font:11px/1.45 monospace;padding:8px;border-radius:8px;max-height:45vh;overflow:auto;white-space:pre-wrap;word-break:break-all;';
        document.body.appendChild(el);
    }
    el.textContent += (el.textContent ? '\n' : '') + msg;
    el.scrollTop = el.scrollHeight;
}

function requestLocationPermission() {
    if (!navigator.geolocation) {
        _diag('geo=ABSENT');
        showLocationBanner("Location isn't supported on this device — the delivery fee can't be calculated automatically.");
        return;
    }
    _diag('env geo=1 perm=' + (!!navigator.permissions) + ' iframe=' + (window.top !== window.self) + ' sw=' + (!!(navigator.serviceWorker && navigator.serviceWorker.controller)));
    _diag('ua=' + navigator.userAgent);

    if (navigator.permissions?.query) {
        let qResolved = false;
        navigator.permissions.query({ name: 'geolocation' }).then((status) => {
            qResolved = true;
            _diag('permState=' + status.state);
            if (status.state === 'denied') { showLocationBlockedHelp(); return; }
            _callGetLocation();
        }).catch((e) => { _diag('permQueryErr=' + (e && e.message)); _callGetLocation(); });
        setTimeout(() => { if (!qResolved) { _diag('permQuery STUCK >2s → calling getCurrentPosition anyway'); _callGetLocation(); } }, 2000);
    } else {
        _diag('perm API absent → direct getCurrentPosition');
        _callGetLocation();
    }
}

function _callGetLocation() {
    const t0 = Date.now();
    let settled = false;
    const hb = setInterval(() => { if (!settled) _diag('waiting ' + ((Date.now() - t0) / 1000).toFixed(1) + 's...'); }, 1000);
    setTimeout(() => { if (!settled) _diag('WATCHDOG: 10s no callback from getCurrentPosition'); }, 10000);
    _diag('getCurrentPosition() called');
    navigator.geolocation.getCurrentPosition(
        (pos) => {
            settled = true; clearInterval(hb);
            _diag('SUCCESS ' + pos.coords.latitude + ',' + pos.coords.longitude);
            M.location = { lat: pos.coords.latitude, lng: pos.coords.longitude };
            hideLocationBanner();
            closeLocDialog();
            updatePlaceOrderAvailability();
            ensureDeliveryFee();
        },
        (err) => {
            settled = true; clearInterval(hb);
            _diag('ERROR code=' + err.code + ' msg=' + err.message);
            if (err.code === 1) { showLocationBlockedHelp(); return; }
            const statusEl = document.getElementById('locDialogStatus');
            if (statusEl) statusEl.textContent = 'Could not get your location. Check that Location is ON in phone Settings, then try again.';
        },
        // ponytail: network fix (fast) over GPS (slow) — was enableHighAccuracy:true, timeout:10000
        { enableHighAccuracy: false, timeout: 5000, maximumAge: 30000 }
    );
}

function showLocationBlockedHelp() {
    const statusEl = document.getElementById('locDialogStatus');
    if (statusEl) {
        statusEl.innerHTML = `
            <div style="text-align:left;font-size:13px;line-height:1.6;">
                <strong>Location is blocked in Chrome for this site.</strong><br><br>
                1. Tap the <strong>&#128274; lock icon</strong> in the address bar above.<br>
                2. Tap <strong>Permissions &rarr; Location</strong>.<br>
                3. Select <strong>Allow</strong>.<br>
                4. Then tap the button below to reload.<br><br>
                Also verify: phone <strong>Settings &rarr; Location</strong> is ON.
            </div>`;
    }
    const grantBtn = document.getElementById('btnLocGrant');
    if (grantBtn) {
        grantBtn.textContent = "I've Allowed It — Reload";
        grantBtn.dataset.reload = '1';
    }
}

function showLocationBanner(text) {
    const el = document.getElementById('locationBanner');
    if (!el) return;
    el.innerHTML = `
        <span class="loc-icon">📍</span>
        <span class="loc-text">
            <strong>Location Required for Delivery</strong>
            ${text}
        </span>
        <button type="button" class="loc-banner-btn">Enable</button>
    `;
    el.querySelector('.loc-banner-btn')?.addEventListener('click', () => openLocDialog());
    el.classList.remove('hidden');
}

function hideLocationBanner() {
    document.getElementById('locationBanner')?.classList.add('hidden');
}

// Location Permission Dialog
function openLocDialog() {
    const overlay = document.getElementById('locDialogOverlay');
    if (overlay) {
        overlay.classList.add('open');
        const statusEl = document.getElementById('locDialogStatus');
        if (statusEl) statusEl.textContent = '';
        // Reset grant button from blocked-help state back to normal
        const grantBtn = document.getElementById('btnLocGrant');
        if (grantBtn) {
            grantBtn.textContent = 'Allow Location Access';
            delete grantBtn.dataset.reload;
        }
    }
}

function closeLocDialog() {
    const overlay = document.getElementById('locDialogOverlay');
    if (overlay) overlay.classList.remove('open');
}

// Dialog button handlers
document.getElementById('btnLocGrant')?.addEventListener('click', (e) => {
    // If showLocationBlockedHelp set the reload flag, reload instead of re-requesting
    if (e.currentTarget.dataset.reload) { location.reload(); return; }
    const statusEl = document.getElementById('locDialogStatus');
    if (statusEl) statusEl.textContent = 'Requesting location...';
    requestLocationPermission();
});

document.getElementById('btnLocDismiss')?.addEventListener('click', () => {
    closeLocDialog();
    // Optionally show banner again if no location
    if (!M.location) {
        showLocationBanner('Location access is needed to deliver to you and calculate the delivery fee.');
    }
});

// Close dialog on overlay click
document.getElementById('locDialogOverlay')?.addEventListener('click', (e) => {
    if (e.target.id === 'locDialogOverlay') closeLocDialog();
});

function updatePlaceOrderAvailability() {
    const btn = document.getElementById('btnPlaceOrder');
    if (!btn) return;
    if (M.location) {
        btn.disabled = false;
        btn.textContent = 'PLACE ORDER';
        btn.onclick = null; // Use default click handler
    } else {
        btn.disabled = false; // NOT disabled — clicking opens dialog
        btn.textContent = 'ENABLE LOCATION TO ORDER';
        btn.onclick = (e) => { e.preventDefault(); openLocDialog(); };
    }
}

// ---------------------------------------------------------------
// Promotions screen (identical to app.js)
// ---------------------------------------------------------------
let _storeSettingsCache = null;
async function renderPromotionsScreen() {
    if (!_storeSettingsCache) {
        const snap = await get(outletRef('settings/Store'));
        _storeSettingsCache = snap.val() || {};
    }
    await renderCustomerPromotions(_storeSettingsCache, 'delivery');
}

document.getElementById('btnPlaceOrder')?.addEventListener('click', async (e) => {
    if (M._placing) return;
    if (cartIsEmpty()) { UI.showToast('Your cart is empty', 'error'); return; }
    // If no location, button onclick already opens dialog — just bail
    if (!M.location) return;

    // Outlet and wallet gate — same as the WhatsApp delivery webview (delivery-order.js).
    // Pre-check before minting a token; placeDeliveryOrder re-checks server-side-ish inside its try.
    try {
        await assertOutletEnabled();
        await assertWalletGate();
    } catch (err) {
        UI.showToast(err?.userMessage || 'Ordering is temporarily unavailable', 'error');
        return;
    }
    // Block if token is invalid/used
    if (M.token && !M._tokenValid) { UI.showToast('This link is no longer valid. Ask the bot for a new one.', 'error'); return; }

    // Ensure delivery fee is calculated before allowing order
    await ensureDeliveryFee();
    if (!_deliveryFeeCache) {
        UI.showToast('Delivery fee not ready — please wait', 'error');
        openCart();
        return;
    }

    const name = document.getElementById('checkoutName').value.trim();
    const phoneRaw = document.getElementById('checkoutPhone').value.trim();
    const address = document.getElementById('checkoutAddress').value.trim();
    const note = document.getElementById('checkoutNote').value.trim();

    if (!name) { UI.showToast('Please enter your name', 'error'); return; }
    const phone = phoneRaw.replace(/\D/g, '').slice(-10);
    if (phone.length !== 10) { UI.showToast('Please enter a valid 10-digit mobile number', 'error'); return; }
    if (M.appliedReward && M.appliedReward.phone !== phone) {
        M.appliedReward = null;
        UI.resetDiscountInput();
        _refreshCartTotals();
        UI.showToast('The mobile number changed. Review the updated total before placing your order.', 'error');
        return;
    }
    if (!address) { UI.showToast('Please enter your delivery address', 'error'); return; }

    // Direct mode (bare URL, no bot-issued token): mint an anonymous one-time
    // token now — the orders rule requires webviewTokens/{token}/used == false.
    // Lazy (checkout-time, not boot) so only real orderers sign in anonymously.
    const cartKey = getWebviewStorageKey(M.token); // captured BEFORE mint — cart was restored under this key
    if (!M.token) {
        try {
            M.token = await mintAnonWebviewToken();
            M._tokenValid = true;
        } catch (err) {
            console.error('anon webview token mint failed', err);
            UI.showToast('Could not start your order — please try again', 'error');
            return;
        }
    }

    M._placing = true;
    rememberIdentity(name, phone);
    // ponytail: invalidate token IMMEDIATELY on click to prevent double-submit race
    // (guard at line 425 checks _tokenValid; doing it here beats any race to the write)
    if (M.token) M._tokenValid = false;
    const btn = document.getElementById('btnPlaceOrder');
    btn.disabled = true;
    const originalLabel = btn.textContent;
    btn.textContent = 'Placing your order…';

    try {
        const { total } = await placeDeliveryOrder({
            cartLines: Object.values(Cart.lines),
            customerName: name,
            customerPhone: phone,
            address,
            location: M.location,
            note,
            discount: M.appliedDiscount,
            rewardCode: M.appliedReward ? { key: M.appliedReward.key, code: M.appliedReward.code } : null,
            sessionId: M.sessionId,
            source: M.source,
            botPhone: M.botPhone,
            webviewToken: M.token,
        });

        // Clear cart scoped to the token key it was restored under (pre-mint
        // key for direct mode — the mint swapped M.token after restore)
        clearCart(cartKey);
        M.appliedDiscount = null;
        M.appliedReward = null;
        haptic([10, 30, 10]);

        // Mark token as used so this URL can't be reused
        if (M.token) {
            fbSet(outletRef(`webviewTokens/${M.token}/used`), true).catch(() => {});
            M._tokenValid = false;
        }

        // If from WhatsApp (src=wa), show success screen with "Back to WhatsApp" button
        if (M.source === 'wa' && M.botPhone) {
            showOrderSuccess(total, M.botPhone);
        } else {
            UI.showToast(`Order placed! Total ₹${total} — check WhatsApp for updates.`, 'success');
            UI.showScreen('screenMenu');
            refreshCartUi();
        }
    } catch (e) {
        console.error('[Delivery] checkout failed', e);
        UI.showToast(e.userMessage || e.message || 'Something went wrong — please try again', 'error');
    } finally {
        btn.disabled = !M.location;
        btn.textContent = M.location ? 'PLACE ORDER' : 'ENABLE LOCATION TO ORDER';
        M._placing = false;
    }
});

// ---------------------------------------------------------------
// Order Success Screen (WhatsApp flow)
// ---------------------------------------------------------------
function showOrderSuccess(total, botPhone) {
    // Hide all screens, show a custom success overlay
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    document.getElementById('bottomNav')?.classList.add('hidden');

    const overlay = document.createElement('div');
    overlay.id = 'orderSuccessOverlay';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:9999;background:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:24px;';
    overlay.innerHTML = `
        <div style="font-size:64px;margin-bottom:16px;">✅</div>
        <h2 style="font-size:22px;font-weight:800;margin:0 0 8px;color:#1a1a1a;">Order Placed!</h2>
        <p style="font-size:15px;color:#666;margin:0 0 4px;">Total: ₹${total}</p>
        <p style="font-size:13px;color:#999;margin:0 0 24px;">Check WhatsApp for updates</p>
        <a href="https://wa.me/${botPhone.replace(/\D/g, '')}?text=${encodeURIComponent('hii')}" 
           style="display:inline-flex;align-items:center;gap:8px;background:#25D366;color:#fff;font-size:16px;font-weight:700;padding:14px 28px;border-radius:12px;text-decoration:none;">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>
            Back to WhatsApp
        </a>
        <p style="font-size:12px;color:var(--text-sub,#64748b);margin-top:20px;">You'll receive order updates there</p>
    `;
    document.body.appendChild(overlay);
}

// ---------------------------------------------------------------
// Connectivity banner
// ---------------------------------------------------------------
document.getElementById('btnRetryConnection')?.addEventListener('click', () => window.location.reload());

window.addEventListener('fh:open-order', () => {
    openNotificationsTab();
    UI.showScreen('screenPromotions');
    renderPromotionsScreen();
});

// ---------------------------------------------------------------
// SIDE HAMBURGER MENU (delivery webview)
// ---------------------------------------------------------------
const dhHamburgerOverlay = document.getElementById('hamburgerOverlay');
const dhHamburgerDrawer = document.getElementById('hamburgerDrawer');
const dhHamburgerList = document.getElementById('hamburgerList');
const dhHamburgerFooter = document.getElementById('hamburgerFooter');
const dhHamburgerBrand = document.getElementById('hamburgerBrand');

const dhHamburgerBtns = document.querySelectorAll('.hamburger-btn');
const dhHamburgerClose = document.getElementById('btnHamburgerClose');

// Icon map — single source of truth for SVG icons used in the drawer
const DH_ICONS = {
    menu: '<svg viewBox="0 0 24 24"><path d="M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z"/></svg>',
    cart: '<svg viewBox="0 0 24 24"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/></svg>',
    promotions: '<svg viewBox="0 0 24 24"><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/></svg>',
    help: '<svg viewBox="0 0 24 24"><path d="M20 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 4l-8 5-8-5V6l8 5 8-5v2z"/></svg>',
    signout: '<svg viewBox="0 0 24 24"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
};

function dhOpenHamburger() {
    const badge = document.getElementById('hamburgerCartBadge');
    if (badge) badge.textContent = String(lineCount());
    // Built once on boot — follow the live screen for the active row.
    const activeId = document.querySelector('.screen.active')?.id || '';
    dhHamburgerList.querySelectorAll('.hamburger-item').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.hamburgerTab === activeId);
    });
    dhHamburgerOverlay.classList.add('open');
    dhHamburgerDrawer.classList.add('open');
    document.body.style.overflow = 'hidden';
}

function dhCloseHamburger() {
    dhHamburgerOverlay.classList.remove('open');
    dhHamburgerDrawer.classList.remove('open');
    document.body.style.overflow = '';
}

async function dhBuildHamburgerMenu() {
    const brandSnap = await get(outletRef('settings/Store/storeName')).catch(() => null);
    if (brandSnap?.exists()) {
        dhHamburgerBrand.textContent = brandSnap.val();
    }

    // `state` only exists on pages that load app.js — delivery.html doesn't, and
    // an unguarded read threw (swallowed by the caller's .catch), leaving the
    // drawer with zero items. Same guard as app.js.
    const activeTab = document.querySelector('.screen.active')?.id || '';

    const sections = [
        {
            label: 'MENU',
            items: [
                { id: 'screenMenu', label: 'Menu', icon: 'menu' },
                { id: 'screenCart', label: 'Cart', icon: 'cart', badge: true },
            ],
        },
        {
            label: 'PROMOTIONS',
            items: [
                { id: 'screenPromotions', label: 'Promos', icon: 'promotions' },
            ],
        },
    ];

    dhHamburgerList.innerHTML = sections.map(section => {
        const itemsHtml = section.items.map(item => {
            const isActive = activeTab === item.id;
            const badgeHtml = item.badge ? `<span class="hamburger-badge" id="hamburgerCartBadge">${lineCount()}</span>` : '';
            return `
                <button class="hamburger-item${isActive ? ' active' : ''}" data-hamburger-tab="${item.id}">
                    ${DH_ICONS[item.icon]}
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

    dhHamburgerList.querySelectorAll('.hamburger-item').forEach(btn => {
        btn.addEventListener('click', () => {
            const target = btn.dataset.hamburgerTab;
            dhCloseHamburger();
            haptic(10);
            if (target === 'screenCart') { renderCartScreen(); ensureDeliveryFee(); void loadCheckoutRewards(); }
            if (target === 'screenPromotions') { renderPromotionsScreen(); }
            UI.showScreen(target);
        });
    });

    const footerItems = [
        { label: 'Help / Contact', icon: 'help' },
        { label: 'Sign out', icon: 'signout' },
    ];

    dhHamburgerFooter.innerHTML = footerItems.map(item => `
        <div class="hamburger-footer-item" data-hamburger-action="${item.label.toLowerCase().replace(/\s+/g,'-')}">
            ${DH_ICONS[item.icon]}
            <span>${item.label}</span>
        </div>
    `).join('');

    dhHamburgerFooter.querySelectorAll('.hamburger-footer-item').forEach(btn => {
        btn.addEventListener('click', () => {
            dhCloseHamburger();
            const action = btn.dataset.hamburgerAction;
            if (action === 'help-contact') {
                UI.showToast('Opening WhatsApp…', 'info');
            } else if (action === 'sign-out') {
                clearCart(getWebviewStorageKey(M.token));
                UI.showScreen('screenMenu');
                UI.showToast('Signed out', 'info');
            }
        });
    });
}

dhHamburgerBtns.forEach(btn => btn.addEventListener('click', (e) => { e.stopPropagation(); dhOpenHamburger(); }));
dhHamburgerClose?.addEventListener('click', dhCloseHamburger);
dhHamburgerOverlay?.addEventListener('click', (e) => { if (e.target === dhHamburgerOverlay) dhCloseHamburger(); });
// Same as app.js: Escape / Back must release the drawer's inline scroll lock.
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') dhCloseHamburger(); });
window.addEventListener('popstate', () => dhCloseHamburger());

dhBuildHamburgerMenu().catch(() => {});

boot();
