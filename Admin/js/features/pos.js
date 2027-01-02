import { planState } from '../../shared/plan-access.js';
/**
 * FoodHubbie ERP | POS (WALK-IN) MODULE
 * Handles walk-in sales, menu selection, cart management, and receipt generation.
 */

import { state } from '../state.js';
import { db, auth, Outlet, tenantRef, serverTimestamp, increment, get, set, runTransaction, ref, update, push, isConnected, onConnectionChange } from '../firebase.js';
import { standardizeOrderData, haptic, escapeHtml, playSuccessSound, logAudit, gateManualDiscountPin, clearCounterStaffSession, getCounterStaffUid, debounce } from '../utils.js';
import { autoDeductStock } from './inventory.js';
import { ui, loadLucide, canAccessTab, switchTab } from '../ui.js';
import { printOrderReceipt } from './printing.js';
import { t } from '../l10n.js';
import { evaluateDiscount, recordDiscountUsage, clearDiscountCache, getAllDiscounts, getEligibleOffersForDisplay } from './discount-evaluator.js';
import { logger } from '../utils/logger.js';
import { comboPriceTotal, bakeComboUnitPrices, isComboActive } from '../../shared/combo-math.js';
import { dishPrice, hasSizeVariants } from '../../shared/dish-pricing.js';
import { computeOrderTotals } from '../../shared/money-math.js';

let _connUnsub = null;
let _dineinSettings = {};
let _tablesByNumber = {}; // table number -> { id, number, status, capacity }
let _lastWalkinSearch = ''; // guard: skip re-render when debounced dish-search term is unchanged

/**
 * D4 wallet gate validation for POS
 * Reads the public walletGate flag from the outlet
 */
async function assertWalletGate() {
    const { Outlet, get, billingRef } = await import('../firebase.js');
    const access = (await get(billingRef('planAccess'))).val();
    if (access?.version === 2) {
        if (!planState(access).pos) { const e = new Error('PLAN_EXPIRED'); e.userMessage = 'FoodHubbie has suspended your POS channel. Contact support.'; throw e; }
        return null;
    }
    const snap = await get(Outlet.ref('walletGate'));
    const gate = snap.exists() ? String(snap.val()) : null;
    if (gate === 'closed') {
        const err = new Error('WALLET_CLOSED');
        err.userMessage = 'Ordering is temporarily unavailable. Please try again later.';
        err.code = 'WALLET_CLOSED';
        throw err;
    }
    return gate; // 'low' or null/undefined = open
}

/**
 * Loads the tables node and builds a number->table map for assign-table validation.
 * Rechecked on checkout before collecting payment.
 */
async function _loadTablesForWalkin() {
    const scope = Outlet.ref('tables');
    _tablesByNumber = {};
    try {
        const snap = await get(scope);
        if (scope.toString() !== Outlet.ref('tables').toString()) return;
        for (const [id, t] of Object.entries(snap.val() || {})) {
            if (t?.number) _tablesByNumber[String(t.number)] = { ...t, id };
        }
        _updateTableNoBadge();
    } catch (e) {
        logger.warn('POS', 'Failed to load tables for validation', e);
    }
}

// RTDB can first call the transaction with null, even for an existing row.
// Seed that first attempt only. A retry must respect deletion or reassignment.
function claimPaidTable(seed, sessionId) {
    let first = true;
    return current => {
        const row = first && current == null ? seed : current;
        first = false;
        if (!row || row.status !== 'free' || row.currentSession || row.active === false ||
            row.number !== seed.number || row.token !== seed.token) return;
        return { ...row, status: 'occupied', currentSession: sessionId, updatedAt: Date.now() };
    };
}

/**
 * Builds and shows a status badge next to the walkinTableNo input.
 */
function _updateTableNoBadge() {
    const input = document.getElementById('walkinTableNo');
    if (!input) return;
    const badge = document.getElementById('tableNoBadge');
    if (!badge) return;
    const val = input.value.trim();
    if (!val) {
        badge.className = 'table-no-badge';
        badge.textContent = '';
        badge.removeAttribute('title');
        return;
    }
    const t = _tablesByNumber[val];
    if (!t) {
        badge.className = 'table-no-badge table-no-unknown';
        badge.title = 'Table not found';
        badge.textContent = 'Unknown table';
        return;
    }

    const meta = {
        free:     { label: 'Free',     cls: 'table-no-free',   emoji: '✅' },
        occupied: { label: 'Occupied', cls: 'table-no-occupied', emoji: '⚙️' },
        billing:  { label: 'Billing',  cls: 'table-no-billing', emoji: '🧾' },
        disabled: { label: 'Disabled', cls: 'table-no-disabled', emoji: '🚫' }
    }[t.status] || { label: 'Unknown', cls: 'table-no-unknown', emoji: '❓' };

    badge.className = `table-no-badge ${meta.cls}`;
    badge.title = `Table ${t.number} — ${meta.label}`;
    badge.textContent = `${meta.emoji} ${meta.label}`;
}

/**
 * Wires input validation + status badge on walkinTableNo.
 */
function _wireTableNoValidation() {
    const input = document.getElementById('walkinTableNo');
    if (!input) return;

    _updateTableNoBadge();
    if (input.dataset.tableWired) return;
    input.dataset.tableWired = '1';
    input.addEventListener('input', _updateTableNoBadge);

    // Wire up the Assign Next Free Table button
    const btn = document.getElementById('btnAssignNextTable');
    if (btn) {
        btn.addEventListener('click', () => {
            const next = _getNextFreeTable();
            if (next) {
                input.value = next.number;
                _updateTableNoBadge();
                ui.showToast('Table ' + next.number + ' assigned', 'success');
            } else {
                ui.showToast('No free tables available', 'warning');
            }
        });
    }
}


/**
 * Returns the table record for a given table number, or null.
 */
function _getTableByNumber(number) {
    return _tablesByNumber[String(number)] || null;
}

/**
 * Returns the next free table number, or null if none available.
 */
function _getNextFreeTable() {
    const tables = Object.values(_tablesByNumber)
        .filter(t => t.status === 'free')
        .sort((a, b) => Number(a.number) - Number(b.number));
    return tables[0] || null;
}

/**
 * Loads the menu for the Walk-in POS view
 */
export async function loadWalkinMenu() {
    const grid = document.getElementById("walkinDishGrid");
    if (!grid) {
        logger.warn('POS', 'walkinDishGrid not found, skipping load');
        return;
    }

    if (_connUnsub) { _connUnsub(); _connUnsub = null; }

    if (!isConnected()) {
        grid.innerHTML = '<div class="offline-placeholder"><div class="offline-icon">📡</div><h4>Waiting for connection</h4><p>The POS menu will load automatically when the connection is restored.</p></div>';
        if (!_connUnsub) _connUnsub = onConnectionChange(function _retryPos(online) {
            if (!online) return;
            if (_connUnsub) { _connUnsub(); _connUnsub = null; }
            loadWalkinMenu();
        });
        return;
    }

    try {
        // Role gate: switchTab already enforced canAccessTab('walkin') to reach
        // this view — re-check here (direct calls), then auto sign-in the logged-in
        // user for attribution + discount ceiling. No Counter PIN prompt at start.
        if (!canAccessTab('walkin')) {
            grid.innerHTML = '<div class="offline-placeholder"><div class="offline-icon">🚫</div><h4>Access Denied</h4><p>Your role does not have access to the POS.</p></div>';
            return;
        }
        // Unconditional re-sign: sessionStorage can hold a stale uid from a
        // previous login on this tab (shared till) — always trust current user.
        if (state.adminData?.uid) {
            sessionStorage.setItem('counterStaffUid', state.adminData.uid);
        }

        grid.innerHTML = '<div class="pos-loader">Loading Menu...</div>';
        logger.info('POS', 'Fetching walkin menu from Firebase...');
        const snap = await get(Outlet.ref("dishes"));
        await loadWalkinCombos();
        const count = Object.keys(snap.val() || {}).length;
        logger.firebase('POS', `Fetched ${count} dishes`);
        state.allWalkinDishes = [];

        snap.forEach(child => {
            const dish = child.val();
            state.allWalkinDishes.push({ id: child.key, ...dish });
        });

        // Load categories if not already loaded to render tabs
        if (state.categories.length === 0) {
            logger.info('POS', 'Loading categories...');
            const catSnap = await get(Outlet.ref("categories"));
            state.categories = [];
            catSnap.forEach(c => {
                state.categories.push({ id: c.key, ...c.val() });
            });
            logger.firebase('POS', `Loaded ${state.categories.length} categories`);
        }

        // Cache dine-in settings for tax/SC display
        try { const s = await get(Outlet.ref("dineinSettings")); _dineinSettings = s.val() || {}; } catch (e) {}

        // Load tables for assign-table validation
        try { await _loadTablesForWalkin(); } catch (e) { logger.warn('POS', 'Tables load failed', e); }

        if (!['All','Combos'].includes(state.activeWalkinCategory) &&
            !state.categories.some(c=>c.name===state.activeWalkinCategory)) state.activeWalkinCategory='All';
        renderWalkinCategoryTabs();
        applyWalkinFilters();
        const back=document.getElementById('walkinBackToMenu');
        const cart=document.querySelector('#tab-walkin .walkin-cart');
        const summary=document.getElementById('mobileCartSummary');
        if (cart && summary && !summary.dataset.observed && 'IntersectionObserver' in window) {
            summary.dataset.observed='true';
            new IntersectionObserver(([entry])=>{
                summary.classList.toggle('pos-cart-visible',entry.isIntersecting);
            },{rootMargin:'0px 0px -140px 0px'}).observe(cart);
        }
        if(back) back.onclick=()=>{
            const search=document.getElementById('walkinDishSearch');
            search?.scrollIntoView({block:'center'});
            search?.focus({preventScroll:true});
            search?.select();
        };

        // Debounced + guarded dish search: typing collapses to one grid
        // re-render after the user pauses. Category-tab clicks still call
        // applyWalkinFilters() directly (immediate, not debounced).
        const dishSearch = document.getElementById('walkinDishSearch');
        if (dishSearch && !dishSearch.dataset.wired) {
            dishSearch.dataset.wired = '1';
            dishSearch.addEventListener('input', debounce(() => {
                const term = dishSearch.value;
                if (term === _lastWalkinSearch) return;
                _lastWalkinSearch = term;
                applyWalkinFilters();
            }, 200));
        }

        logger.success('POS', 'Walkin menu loaded');

        // Wire table number input validation + status badge
        _wireTableNoValidation();

    } catch (e) {
        logger.error('POS', `Menu load error: ${e.message}`, e);
        ui.showToast("Failed to load POS menu.", "error");
    }
}

/**
 * Renders category tabs for the POS view
 */
export function renderWalkinCategoryTabs() {
    const container = document.getElementById('walkinCategoryTabs');
    if (!container) return;

    // "Combos" is treated as a pseudo-category on the POS:
    // selecting it shows only combo tiles; selecting any dish category hides combos.
    let html = `
        <div class="category-tab ${state.activeWalkinCategory === 'All' ? 'active' : ''}" 
             role="tab" 
             aria-selected="${state.activeWalkinCategory === 'All' ? 'true' : 'false'}"
             tabindex="${state.activeWalkinCategory === 'All' ? '0' : '-1'}"
             data-action="filterWalkinByCategory" 
             data-val="All" 
             aria-controls="walkinDishGrid"
             id="tab-walkin-All">All</div>
        <div class="category-tab ${state.activeWalkinCategory === 'Combos' ? 'active' : ''}" 
             role="tab" 
             aria-selected="${state.activeWalkinCategory === 'Combos' ? 'true' : 'false'}"
             tabindex="${state.activeWalkinCategory === 'Combos' ? '0' : '-1'}"
             data-action="filterWalkinByCategory" 
             data-val="Combos" 
             aria-controls="walkinDishGrid"
             id="tab-walkin-Combos">Combos</div>
    `;

    state.categories.forEach(cat => {
        const isActive = state.activeWalkinCategory === cat.name;
        const tabId = `tab-walkin-${cat.name.replace(/\s+/g, '-')}`;
        html += `
            <div class="category-tab ${isActive ? 'active' : ''}" 
                 role="tab" 
                 aria-selected="${isActive ? 'true' : 'false'}"
                 tabindex="${isActive ? '0' : '-1'}"
                 data-action="filterWalkinByCategory" 
                 data-val="${escapeHtml(cat.name)}" 
                 aria-controls="walkinDishGrid"
                 id="${escapeHtml(tabId)}">${escapeHtml(cat.name)}</div>
        `;
    });

    container.innerHTML = html;
    container.setAttribute('role', 'tablist');
    container.setAttribute('aria-label', 'POS Menu Categories');
}

/**
 * Filters the walk-in menu by category
 * @param {String} category - The category to filter by
 * @param {HTMLElement} el - The clicked tab element
 */
export function filterWalkinByCategory(category, el) {
    state.activeWalkinCategory = category;
    if (el) {
        document.querySelectorAll('#walkinCategoryTabs .category-tab').forEach(t => {
            t.classList.remove('active');
            t.setAttribute('aria-selected', 'false');
            t.setAttribute('tabindex', '-1');
        });
        el.classList.add('active');
        el.setAttribute('aria-selected', 'true');
        el.setAttribute('tabindex', '0');
        el.scrollIntoView({block:'nearest',inline:'nearest'});
    }
    applyWalkinFilters();
}

/**
 * Applies search and category filters to the menu
 * When "Combos" is the active category, no dishes are shown — combos are
 * rendered separately by renderWalkinDishGrid. When a specific dish category
 * is active, combos are hidden (they only show under "All" or "Combos").
 */
export function applyWalkinFilters() {
    _lastWalkinSearch = document.getElementById("walkinDishSearch")?.value || "";
    const search = _lastWalkinSearch.trim().toLowerCase();

    // Combos are a pseudo-category: when active, show no dishes.
    // When a specific dish category is active, combos are hidden by the
    // caller (renderWalkinDishGrid skips comboTiles).
    let filtered;
    if (state.activeWalkinCategory === 'Combos') {
        filtered = [];
    } else {
        filtered = state.allWalkinDishes.filter(d => {
            // Match the name OR the category: typing "pizza" should find every
            // pizza even when the word is not in the dish name.
            const matchesSearch = !search
                || (d.name || '').toLowerCase().includes(search)
                || (d.category || '').toLowerCase().includes(search);
            const matchesCat = state.activeWalkinCategory === "All" || d.category === state.activeWalkinCategory;
            return matchesSearch && matchesCat;
        });
    }

    renderWalkinDishGrid(filtered);
}

/**
 * The price a tile advertises.
 *
 * A dish with size variants is sold at a different amount per size, so the
 * tile may only advertise the CHEAPEST one — and it has to say so ("₹69+").
 * The old code showed `dish.price` (the base price) next to a sheet that
 * preselected a DIFFERENT size, so the cashier could charge a different
 * amount than the tile showed. `from: true` means "starts at".
 *
 * @param {{price?:number, sizes?:Object}} dish
 * @returns {{price:number, from:boolean}}
 */
export function posPriceInfo(dish) {
    // shared/dish-pricing.js is the one place that decides "from ₹X" — the
    // customer app quotes the same number on its dish card and opens its
    // customise sheet on the same size (menu/js/ui.js + app.js + delivery.js).
    return { price: dishPrice(dish), from: hasSizeVariants(dish) };
}

/**
 * True when a dish has nothing to choose: no size variants and no add-ons for
 * its category. Those tiles are added to the cart with one tap instead of
 * opening a sheet that only offers a "- Default -" card.
 *
 * @param {Object} dish
 * @param {Array} categories - state.categories (each may carry `addons`)
 */
export function posDishIsQuickAddable(dish, categories) {
    if (!dish) return false;
    if (Object.keys(dish.sizes || {}).length) return false;
    const cat = (categories || []).find(c => c.name === dish.category);
    if (cat?.addons && Object.keys(cat.addons).length) return false;
    return true;
}

/**
 * Renders the dish grid in POS
 * @param {Array} dishes - The filtered dishes to display
 */
export function renderWalkinDishGrid(dishes) {
    const grid = document.getElementById("walkinDishGrid");
    if (!grid) return;

    // Combos are a pseudo-category: only show them under "All" or "Combos".
    // Selecting any dish category hides combos; selecting "Combos" hides dishes.
    const showCombos = state.activeWalkinCategory === 'All' || state.activeWalkinCategory === 'Combos';
    const search=document.getElementById('walkinDishSearch');
    const term=search?.value.trim().toLowerCase() || '';
    const comboTiles = showCombos ? _comboTilesHtml(term) : '';
    const active=document.querySelector('#walkinCategoryTabs [aria-selected="true"]');
    if(active) grid.setAttribute('aria-labelledby',active.id);
    const count=dishes.length+(comboTiles.match(/class="pos-combo-tile"/g)||[]).length;
    const results=document.getElementById('walkinMatches');
    if(results) results.textContent=term ? count+' '+(count===1?'match':'matches') : 'Select items';

    const hasDishes = dishes.length > 0;
    const hasCombos = !!comboTiles;

    if (!hasDishes && !hasCombos) {
        const emptyMsg = state.activeWalkinCategory === 'Combos'
            ? 'No combos available.'
            : 'No items found matching filters.';
        grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1">${term?'No matches in this selection.':emptyMsg}</div>`;
        if(term || state.activeWalkinCategory!=='All'){
            const reset=document.createElement('button');
            reset.type='button';
            reset.className='btn-secondary';
            reset.textContent=term && state.activeWalkinCategory!=='All'?'Search all categories':'Show all items';
            reset.style.cssText='display:block;margin:12px auto;min-height:44px';
            reset.onclick=()=>{
                if(search && state.activeWalkinCategory==='All') search.value=_lastWalkinSearch='';
                filterWalkinByCategory('All',document.getElementById('tab-walkin-All'));
                search?.focus();
            };
            grid.firstElementChild.append(reset);
        }
        return;
    }

    // Dishes first, combos after: a counter taps single dishes all day, so the
    // prime space of the screen belongs to them. "Combos" (a chip in the
    // category strip) shows the combos on their own.
    grid.innerHTML = dishes.map(d => {
        const { price, from } = posPriceInfo(d);
        const isOos = d.stock === false;
        const quick = posDishIsQuickAddable(d, state.categories);
        const oosClass = isOos ? ' oos-wrap is-out-of-stock' : '';
        const oosOverlay = isOos ? '<div class="oos-overlay" aria-hidden="true">Out of stock</div>' : '';
        // Native text content (dish-name + dish-category) will be the accessible name.
        // For out-of-stock, add visually-hidden status text.
        const oosStatus = isOos ? '<span class="visually-hidden"> - Currently unavailable</span>' : '';
        return `
            <div class="pos-dish-btn-v4${oosClass}" 
                 role="button" 
                 tabindex="${isOos ? '-1' : '0'}"
                 data-action="openPOSSelectionModal" 
                 data-id="${d.id}"
                 ${quick ? 'data-quick-add="1"' : ''}
                 ${isOos ? ' aria-disabled="true" data-out-of-stock="true"' : ''}>
                <div class="dish-visual">
                    <img src="${escapeHtml(d.image || 'assets/images/placeholder-dish.jpg')}" alt="${escapeHtml(d.name)}" loading="lazy">
                    <div class="dish-overlay" aria-hidden="true">
                        <span class="price-chip">₹${price}${from ? '+' : ''}</span>
                    </div>
                    ${oosOverlay}
                </div>
                <div class="dish-content">
                    <div class="dish-name">${escapeHtml(d.name)}</div>
                    <div class="dish-category">${escapeHtml(d.category || '')}</div>
                    ${oosStatus}
                </div>
            </div>
        `;
    }).join('') + comboTiles;
}

/**
 * Selection Modal Logic
 */

export async function openPOSSelectionModal(dishId) {
    haptic(10);
    const dish = state.allWalkinDishes.find(d => d.id === dishId);
    if (!dish) return;
    if (dish.stock === false) {
        ui.showToast(t('inv.unavailable', '📦 Item is currently unavailable'), 'warning');
        return;
    }

    // Nothing to choose (no sizes, no add-ons): one tap = one line in the
    // cart. The sheet would only offer a "- Default -" card.
    if (posDishIsQuickAddable(dish, state.categories)) {
        addSimpleDishToCart(dish);
        return;
    }

    state.currentPOSModalDish = dish;
    state.currentPOSModalQty = 1;
    state.currentPOSModalAddons = {};
    state.currentPOSModalSize = null;
    state.editingCartKey = null;

    const submitBtn = document.getElementById('posAddBtn');
    if (submitBtn) {
        submitBtn.innerHTML = '<i data-lucide="shopping-cart" class="icon-18"></i> <span>Add to Cart</span>';
    }

    document.getElementById('posModalDishName').innerText = dish.name;
    document.getElementById('posModalDishCategory').innerText = dish.category;
    document.getElementById('posModalQty').innerText = "1";
    document.getElementById('posSizeSection').classList.remove('hidden');

    // 2. Populate Sizes
    const sizeGrid = document.getElementById('posSizeGrid');
    sizeGrid.innerHTML = '';
    
    let sizes = dish.sizes || {};
    if (Object.keys(sizes).length === 0) {
        sizes = { "- Default -": dish.price || 0 };
    }

    // The tile advertises the CHEAPEST size ("₹69+"), so the sheet must open
    // on that same size — otherwise the first "Add to Cart" silently charges
    // a different amount than the price on the tile.
    const advertised = posPriceInfo(dish).price;
    const sizeEntries = Object.entries(sizes);
    const defaultIdx = Math.max(0, sizeEntries.findIndex(([, p]) => Number(p) === advertised));

    sizeEntries.forEach(([name, price], idx) => {
        const isDefault = idx === defaultIdx;
        if (isDefault) {
            state.currentPOSModalSize = { name, price: Number(price) };
        }

        const card = document.createElement('div');
        card.className = `size-card ${isDefault ? 'active' : ''}`;
        card.setAttribute('role', 'button');
        card.setAttribute('tabindex', '0');
        card.setAttribute('aria-pressed', isDefault ? 'true' : 'false');
        card.setAttribute('data-action', 'selectPOSSize');
        card.setAttribute('data-name', name);
        card.setAttribute('data-price', price);
        card.innerHTML = `
            <span class="size-name">${escapeHtml(name)}</span>
            <span class="size-price">₹${Number(price).toLocaleString()}</span>
        `;
        sizeGrid.appendChild(card);
    });

    // 3. Populate Addons
    const addonsList = document.getElementById('posAddonsList');
    addonsList.innerHTML = '';
    
    const cat = state.categories.find(c => c.name === dish.category);
    if (cat && cat.addons) {
        document.getElementById('posAddonsSection').classList.remove('hidden');
        Object.entries(cat.addons).forEach(([name, price]) => {
            const item = document.createElement('div');
            item.className = 'addon-check-item';
            item.setAttribute('role', 'checkbox');
            item.setAttribute('aria-checked', 'false');
            item.setAttribute('tabindex', '0');
            item.setAttribute('data-action', 'togglePOSAddon');
            item.setAttribute('data-name', name);
            item.setAttribute('data-price', price);
            item.innerHTML = `
                <div class="flex-row flex-center flex-gap-10">
                    <div class="custom-checkbox" aria-hidden="true"></div>
                    <span class="addon-name">${escapeHtml(name)}</span>
                </div>
                <span class="addon-price">+₹${Number(price).toLocaleString()}</span>
            `;
            addonsList.appendChild(item);
        });
    } else {
        document.getElementById('posAddonsSection').classList.add('hidden');
    }

    logger.info('POS', `Opening selection modal for: ${dish.name} (${dish.category || 'no category'})`);
    updatePOSModalTotal();
    const modal = document.getElementById('posSelectionModal');
    if (modal) {
        modal.classList.remove('hidden');
        modal.classList.add('active', 'side-panel-active');
        document.body.classList.add('pos-selection-mode');
        modal._kbLastFocus = document.activeElement;
        modal._kbRestore = () => {
            const el = document.querySelector(`.pos-dish-btn-v4[data-id="${CSS.escape(String(dish.id))}"]`);
            (el || (modal._kbLastFocus?.isConnected ? modal._kbLastFocus : null))?.focus();
        };
        modal._kbClose = hidePOSSelectionModal;
        // On phones the sheet is a bottom sheet: tapping the dimmed area above
        // it dismisses it (the standard mobile affordance). Desktop keeps the
        // right-hand panel, where an accidental click should not lose the
        // size / add-on selection.
        if (window.matchMedia('(max-width: 1024px)').matches) {
            modal.onclick = (e) => {
                if (e.target === modal) hidePOSSelectionModal();
            };
        }
        // Focus the primary action ("Add to Cart") button explicitly so keyboard
        // users land on the most likely next interaction instead of whichever
        // focusable element happens to be first in the DOM.
        // preventScroll matters: on the compact mobile sheet a plain focus()
        // scrolls the body to the bottom and hides the QUANTITY row the
        // cashier came for.
        const addBtn = document.getElementById('posAddBtn');
        const focusPrimary = () => {
            try { addBtn?.focus({ preventScroll: true }); }
            catch (_) { addBtn?.focus(); }
        };
        const sheetBody = modal.querySelector('.modal-body');
        const resetSheetScroll = () => { if (sheetBody) sheetBody.scrollTop = 0; };
        requestAnimationFrame(() => { focusPrimary(); resetSheetScroll(); });
        if (!modal.contains(document.activeElement)) setTimeout(() => { focusPrimary(); resetSheetScroll(); }, 300);
        // Ensure all icons (including ones in headers and the button) are rendered
        await loadLucide();
        window.lucide.createIcons({ root: modal });
    } else {
        logger.error('POS', 'Modal element #posSelectionModal not found!');
    }
}

export function hidePOSSelectionModal() {
    const modal = document.getElementById('posSelectionModal');
    if (modal) {
        const wasEditing = !!state.editingCartKey;
        modal.classList.add('hidden');
        modal.classList.remove('active', 'side-panel-active');
        modal._kbRestore?.();
        document.body.classList.remove('pos-selection-mode');
        state.editingCartKey = null;
        if (wasEditing) renderWalkinCart().catch(() => {});
        logger.info('POS', 'Selection modal closed');
    }
}

export function selectPOSSize(name, price, el) {
    logger.info('POS', `Selecting Size: ${name} (Price: ₹${price})`);
    document.querySelectorAll('.size-card').forEach(c => {
        c.classList.remove('active');
        c.setAttribute('aria-pressed', 'false');
    });
    el.classList.add('active');
    el.setAttribute('aria-pressed', 'true');
    state.currentPOSModalSize = { name, price };
    updatePOSModalTotal();
}

export function togglePOSAddon(name, price, el) {
    const isSelected = el.classList.contains('active');
    if (!isSelected) {
        state.currentPOSModalAddons[name] = Number(price);
        el.classList.add('active');
        el.setAttribute('aria-checked', 'true');
        el.querySelector('.custom-checkbox').classList.add('checked');
    } else {
        delete state.currentPOSModalAddons[name];
        el.classList.remove('active');
        el.setAttribute('aria-checked', 'false');
        el.querySelector('.custom-checkbox').classList.remove('checked');
    }
    updatePOSModalTotal();
}

export function adjustPOSModalQty(delta) {
    state.currentPOSModalQty = Math.max(1, state.currentPOSModalQty + delta);
    document.getElementById('posModalQty').innerText = state.currentPOSModalQty;
    updatePOSModalTotal();
}

function updatePOSModalTotal() {
    let base = state.currentPOSModalSize ? state.currentPOSModalSize.price : 0;
    let addonsTotal = Object.values(state.currentPOSModalAddons).reduce((a, b) => a + b, 0);
    let total = (Number(base) + addonsTotal) * state.currentPOSModalQty;
    document.getElementById('posModalTotal').innerText = `\u20B9${total}`;
}

/**
 * Cart Management
 */

/**
 * Adds a dish that has no variants straight to the cart (one tap).
 * The cart key matches the modal's "- Default -" line, so a quick add and a
 * manual add of the same dish merge into one row instead of two.
 *
 * @param {Object} dish
 */
function addSimpleDishToCart(dish) {
    try {
        const price = Number(dish.price) || 0;
        const cartKey = `${dish.id}::- Default -::`;
        if (state.walkinCart[cartKey]) {
            state.walkinCart[cartKey].qty += 1;
        } else {
            state.walkinCart[cartKey] = {
                id: dish.id,
                name: dish.name,
                category: dish.category,
                size: '- Default -',
                price,
                qty: 1,
                addons: []
            };
        }
        renderWalkinCart();
        haptic(20);
        playSuccessSound();
        logger.success('POS', `Quick add: ${dish.name}`, { cartKey, price });
        ui.showToast(`Added ${dish.name} · ₹${price.toLocaleString()}`, 'success');
    } catch (error) {
        logger.error('POS', `Quick add error: ${error.message}`, error);
        ui.showToast('Failed to add to cart', 'error');
    }
}

export function addToWalkinCartFromModal() {
    try {
        haptic(5);
        const dish = state.currentPOSModalDish;
        logger.info('POS', `addToWalkinCartFromModal triggered: ${dish ? dish.name : 'NULL'}`);
        if (!dish) {
            logger.error('POS', 'No dish selected in modal context');
            ui.showToast("No item selected", "error");
            return;
        }
        if (!state.currentPOSModalSize) {
            logger.warn('POS', 'No size selected');
            ui.showToast("Please select a size", "warning");
            return;
        }

        const size = state.currentPOSModalSize;
        const qty = state.currentPOSModalQty;
        const addonNames = Object.keys(state.currentPOSModalAddons);

        // Create unique key for cart item
        const cartKey = `${dish.id}::${size.name}::${addonNames.sort().join('|')}`;
        const pricePerItem = Number(size.price) + Object.values(state.currentPOSModalAddons).reduce((a, b) => a + b, 0);

        // If editing and key changed, remove old one
        if (state.editingCartKey && state.editingCartKey !== cartKey) {
            delete state.walkinCart[state.editingCartKey];
        }

        if (state.walkinCart[cartKey]) {
            if (state.editingCartKey === cartKey) {
                state.walkinCart[cartKey].qty = qty;
            } else {
                state.walkinCart[cartKey].qty += qty;
            }
        } else {
            state.walkinCart[cartKey] = {
                id: dish.id,
                name: dish.name,
                category: dish.category,
                size: size.name,
                price: pricePerItem,
                qty: qty,
                addons: addonNames.map(name => ({ name, price: state.currentPOSModalAddons[name] }))
            };
        }

        state.editingCartKey = null;
        hidePOSSelectionModal();
        renderWalkinCart();
        haptic(20);
        playSuccessSound();
        logger.success('POS', `Cart updated: ${qty}x ${dish.name} (${size.name})`, { cartKey, pricePerItem, addons: addonNames });
        ui.showToast(`Added ${qty}x ${dish.name} (${size.name})`, "success");
    } catch (error) {
        logger.error('POS', `Add to Cart error: ${error.message}`, error);
        ui.showToast("Failed to add to cart", "error");
    }
}

export function removeFromWalkinCart(cartKey) {
    delete state.walkinCart[cartKey];
    renderWalkinCart();
}

export function walkinQtyChange(cartKey, delta) {
    if (state.walkinCart[cartKey]) {
        const oldQty = state.walkinCart[cartKey].qty;
        state.walkinCart[cartKey].qty = Math.max(1, state.walkinCart[cartKey].qty + delta);
        logger.info('POS', `Cart qty: ${oldQty} → ${state.walkinCart[cartKey].qty} for ${state.walkinCart[cartKey].name}`);
        renderWalkinCart();
    }
}

export async function clearWalkinCart({ confirm = true } = {}) {
    const count = Object.keys(state.walkinCart).length;
    if (count === 0) return;

    // Confirm before clearing - prevents accidental loss of cart contents.
    // Programmatic clears (after a completed sale) pass confirm:false.
    if (confirm) {
        const confirmed = await ui.showConfirm(
            `Clear cart?`,
            `You have ${count} item${count !== 1 ? 's' : ''} in your cart. Clear everything?`,
            'Clear Cart',
            'Cancel'
        );
        if (!confirmed) return;
    }

    state.walkinCart = {};
    state.walkinDiscount = 0;
    state.walkinDiscountPct = 0;
    state.walkinAutoDiscount = null;
    state.walkinCouponCode = null;
    state.walkinPinnedDiscountId = null;
    if (document.getElementById('counterCode')) document.getElementById('counterCode').value = '';
    if (document.getElementById('walkinCustPhone')) document.getElementById('walkinCustPhone').value = "";
    if (document.getElementById('walkinCustName')) document.getElementById('walkinCustName').value = "";
    if (document.getElementById('walkinTableNo')) {
        document.getElementById('walkinTableNo').value = "";
        _updateTableNoBadge();
    }
    if (document.getElementById('walkinCustNote')) document.getElementById('walkinCustNote').value = "";
    if (document.getElementById('walkinDiscountRow')) document.getElementById('walkinDiscountRow').classList.add('hidden');
    if (document.getElementById('walkinDiscountVal')) document.getElementById('walkinDiscountVal').innerText = "-₹0";
    if (document.getElementById('walkinDiscount')) document.getElementById('walkinDiscount').value = "0";
    if (document.getElementById('walkinCouponCode')) document.getElementById('walkinCouponCode').value = "";
    if (document.getElementById('walkinCouponHint'))  document.getElementById('walkinCouponHint').classList.add('hidden');
    if (document.getElementById('walkinCouponClearBtn')) document.getElementById('walkinCouponClearBtn').classList.add('hidden');
    logger.info('POS', `Cart cleared (${count} items removed)`);
    renderWalkinCart();
}

export function endShift() {
    clearCounterStaffSession();
    clearWalkinCart();
    ui.showToast('Shift ended. Re-open the POS tab to sign in again.', 'success');
}

let cartRevision=0;
export async function renderWalkinCart() {
    const revision=++cartRevision;
    const list = document.getElementById("walkinCartItems");
    if (!list) return;

    // Chips re-render independently — a cold-cache discount read must never
    // delay painting the cart rows.
    _renderDiscountPresets().catch(() => {});

    const items = Object.entries(state.walkinCart);
    const submitBtn = document.getElementById('walkinSubmitBtn');
    if (submitBtn && !submitBtn.hasAttribute('aria-busy')) submitBtn.disabled = items.length === 0;
    if (items.length === 0) {
        document.getElementById('walkinDiscountRow')?.classList.add('hidden');
        list.innerHTML = `
            <div class="empty-cart" role="status" aria-live="polite">
                <div class="empty-cart-title">Your cart is empty</div>
                <div class="empty-cart-subtitle">Browse dishes to add items</div>
            </div>
        `;
        document.getElementById("walkinSubtotal").innerText = "\u20B90";
        document.getElementById("walkinTotal").innerText = "\u20B90";
        const _taxRows = document.getElementById("walkinTaxRows");
        const _scRow = document.getElementById("walkinServiceChargeRow");
        if (_taxRows) _taxRows.classList.add('hidden');
        if (_scRow) _scRow.classList.add('hidden');
        updateMobileCartSummaryState(0, 0);
        return;
    }

    let subtotal = 0;
    list.innerHTML = items.map(([key, item]) => {
        const itemTotal = item.price * item.qty;
        subtotal += itemTotal;
        const addonText = item.addons && item.addons.length > 0 ? `<div class="cart-item-addons-v4 mt-4">${item.addons.map(a => `<span class="addon-tag">+ ${escapeHtml(a.name)}</span>`).join('')}</div>` : '';
        
        return `
            <div class="premium-row-v4 p-12 mb-8 br-16 bg-white shadow-sm border-ghost walkin-cart-item${key === state.editingCartKey ? ' editing' : ''}">
                <div class="flex-between flex-center">
                    <div class="identity-info-v4 flex-1">
                        <span class="name font-700 fs-14">${escapeHtml(item.name)} <span class="text-muted font-normal fs-11">(${escapeHtml(item.size)})</span></span>
                        ${addonText}
                        <div class="fs-12 color-primary font-700 mt-4">₹${item.price.toLocaleString()} <span class="text-muted font-normal">per item</span></div>
                    </div>
                    <div class="identity-info-v4 text-right ml-10">
                        <div class="qty-control-v4 mb-4" role="group" aria-label="Quantity for ${escapeHtml(item.name)}">
                            <button class="qty-btn" data-action="walkinQtyChange" data-id="${key}" data-val="-1" aria-label="Decrease quantity" aria-controls="qty-${key}">
                                <i data-lucide="minus"></i>
                            </button>
                            <span class="qty-val" id="qty-${key}" aria-live="polite">${item.qty}</span>
                            <button class="qty-btn" data-action="walkinQtyChange" data-id="${key}" data-val="1" aria-label="Increase quantity" aria-controls="qty-${key}">
                                <i data-lucide="plus"></i>
                            </button>
                        </div>
                        <div class="font-800 fs-15 color-dark">₹${itemTotal.toLocaleString()}</div>
                    </div>
                </div>
                <div class="flex-row mt-8 border-t-ghost pt-8">
                   <button class="btn-remove-v4 flex-center flex-gap-6 fs-11" data-action="walkinRemoveItem" data-id="${key}" aria-label="Remove ${escapeHtml(item.name)} from cart">
                       <i data-lucide="trash-2" style="width:12px;"></i> Remove
                   </button>
                   ${item.comboId ? '' : `<button class="btn-remove-v4 flex-center flex-gap-6 fs-11 ml-8" data-action="openCartAddonPicker" data-id="${key}" aria-label="Edit add-ons for ${escapeHtml(item.name)}">
                       <i data-lucide="settings-2" style="width:12px;"></i> Edit
                   </button>`}
                </div>
            </div>
        `;
    }).join('');

    await loadLucide();
    if (revision!==cartRevision) return;
    window.lucide.createIcons({ root: list });

    // Re-evaluate the auto discount when the cart total changed (a frozen amount
    // would show a stale total that differs from what submit re-computes).
    const pinnedId = state.walkinPinnedDiscountId || null;
    // A cached preview is stale when the cart total moved, or when the pin changed.
    if (state.walkinAutoDiscount && (
        state.walkinAutoDiscount.subtotal !== subtotal ||
        (pinnedId && state.walkinAutoDiscount.discount?.id !== pinnedId)
    )) {
        state.walkinAutoDiscount = null;
    }
    let discountValue = state.walkinDiscount;
    let discountLabel = null;
    if (state.walkinDiscountPct > 0) {
        discountValue = (subtotal * state.walkinDiscountPct) / 100;
        discountLabel = null; // manual % override hides auto label
    } else if (state.walkinDiscount === 0 && state.walkinAutoDiscount && state.walkinAutoDiscount.amount > 0) {
        discountValue = state.walkinAutoDiscount.amount;
        discountLabel = state.walkinAutoDiscount.label;
    } else if (state.walkinDiscount === 0 && state.walkinAutoDiscount === null) {
        try {
            const items = Object.values(state.walkinCart);
            // Exclude combo lines from discount matching — they already have their discount baked into unitPrice
            const nonCombo = items.filter(i => i.size !== 'Combo');
            const evalResult = await evaluateDiscount({
                customer: null, subtotal, couponCode: state.walkinCouponCode || null,
                onlyDiscountId: pinnedId || undefined,
                cart: nonCombo.map(i => ({ category: i.category, categories: i.categories, name: i.name, id: i.id })),
                channel: 'pos'
            });
            if (revision!==cartRevision) return;
            if (evalResult && evalResult.amount > 0) {
                state.walkinAutoDiscount = { ...evalResult, subtotal };
                discountValue = evalResult.amount;
                discountLabel = evalResult.label;
            } else if (pinnedId && state.walkinPinnedDiscountId === pinnedId) {
                // The pinned offer stopped qualifying (cart shrank, cap hit by
                // another terminal, window closed) — drop it rather than show a
                // discount submit will refuse.
                state.walkinPinnedDiscountId = null;
                ui.showToast('Offer unavailable for this cart. Review the total.', 'warning');
                console.warn('[POS] Pinned offer no longer applies:', pinnedId);
            }
        } catch (e) { console.warn('[POS] auto-discount eval failed:', e?.message || e); }
    }

    if (revision!==cartRevision) return;
    // Tax & Service Charge from cached dineinSettings
    const de = _dineinSettings;
    const taxRates = (de.taxRates && Array.isArray(de.taxRates) && de.taxRates.length > 0) ? de.taxRates : (de.taxEnabled !== false ? [{ name: de.taxName || 'GST', rate: typeof de.taxRate === 'number' ? de.taxRate : 5 }] : []);
    const scPct = typeof de.serviceChargeRate === 'number' ? de.serviceChargeRate : 0;
    // GST is charged on the net taxable value (after trade discounts — CGST Sec 15(3)(a)),
    // via the shared money-math (identical to menu checkout + bot re-verify).
    const roundedDiscount = Math.max(0, Math.round(discountValue));
    const totals = computeOrderTotals({ subtotal, discount: roundedDiscount, taxRates, serviceChargeEnabled: de.serviceChargeEnabled === true, serviceChargeRate: scPct });
    const taxItems = totals.taxItems;
    const tax = totals.tax;
    // Service charge from settings (unchanged policy).
    const sc = totals.serviceCharge;
    const finalTotal = totals.total;

    document.getElementById("walkinSubtotal").innerText = `₹${subtotal.toLocaleString()}`;

    const discRow = document.getElementById("walkinDiscountRow");
    const discVal = document.getElementById("walkinDiscountVal");
    if (discountValue > 0) {
        if (discRow) discRow.classList.remove('hidden');
        // Show the offer name when we have one — a capped percentage would
        // otherwise print "10%"-style text next to an amount that isn't 10%.
        if (discVal) discVal.innerText = state.walkinDiscountPct > 0
            ? `-₹${roundedDiscount.toLocaleString()} (${state.walkinDiscountPct}%)`
            : discountLabel
            ? `-₹${roundedDiscount.toLocaleString()} (${discountLabel})`
            : `-₹${roundedDiscount.toLocaleString()}`;
    } else {
        if (discRow) discRow.classList.add('hidden');
    }

    // Tax & Service Charge display
    const taxRows = document.getElementById("walkinTaxRows");
    if (taxRows) {
        taxRows.innerHTML = taxItems.map(t => `<div class="flex-between mb-8"><span class="text-muted-small font-800">${escapeHtml(t.name)} (${t.rate}%)</span><span class="font-800">₹${t.amount.toLocaleString()}</span></div>`).join('');
        taxRows.classList.toggle('hidden', tax === 0);
    }
    const scRow = document.getElementById("walkinServiceChargeRow");
    const scVal = document.getElementById("walkinServiceChargeVal");
    const scLabel = document.getElementById("walkinServiceChargeLabel");
    if (scRow) scRow.classList.toggle('hidden', sc === 0);
    if (scVal) scVal.innerText = `₹${sc.toLocaleString()}`;
    if (scLabel && de.serviceChargeName) scLabel.innerText = de.serviceChargeName + (de.serviceChargeRate ? ` (${de.serviceChargeRate}%)` : '');

    document.getElementById("walkinTotal").innerText = `₹${finalTotal.toLocaleString()}`;

    // Ensure manual discount input updates correctly
    const discountInput = document.getElementById('walkinDiscount');
    if (discountInput) {
        if (!discountInput.dataset.listener) {
            discountInput.addEventListener('input', (e) => {
                const val = parseFloat(e.target.value) || 0;
                state.walkinDiscount = val;
                state.walkinDiscountPct = 0;
                // Manual discount overrides any auto-applied discount or pinned offer
                if (val > 0) {
                    state.walkinAutoDiscount = null;
                    state.walkinPinnedDiscountId = null;
                    state.walkinCouponCode = null;
                    if (document.getElementById('walkinCouponCode')) document.getElementById('walkinCouponCode').value = "";
                    if (document.getElementById('walkinCouponHint'))  document.getElementById('walkinCouponHint').classList.add('hidden');
                    if (document.getElementById('walkinCouponClearBtn')) document.getElementById('walkinCouponClearBtn').classList.add('hidden');
                }
                // Re-calculate totals
                renderWalkinCart();
            });
            discountInput.dataset.listener = "true";
        }
        // Update input value to reflect state (e.g. if preset was used)
        if (state.walkinDiscountPct === 0) {
            discountInput.value = state.walkinDiscount;
        } else {
            discountInput.value = 0; // Clear manual if percentage is active
        }
    }

    // Calculate total qty for mobile summary
    const totalQty = Object.values(state.walkinCart).reduce((sum, item) => sum + item.qty, 0);
    updateMobileCartSummaryState(totalQty, finalTotal);
}

/**
 * Syncs mobile cart summary visibility and values
 */
export function updateMobileCartSummaryState(count, total) {
    const summary = document.getElementById('mobileCartSummary');
    if (!summary) return;

    if (count > 0) {
        summary.classList.remove('hidden');
        summary.setAttribute('data-action', 'toggleMobileCart');
        summary.removeAttribute('data-tab'); // Use action instead of tab switch if items present

        const countElem = document.getElementById('mobileCartCount');
        const totalElem = document.getElementById('mobileCartTotal');
        if (countElem) countElem.innerText = `${count} ${count===1?'item':'items'}`;
        if (totalElem) totalElem.innerText = `₹${total.toLocaleString()}`;
    } else {
        summary.classList.add('hidden');
        summary.setAttribute('data-tab', 'walkin');
        summary.removeAttribute('data-action');
    }
}

/**
 * Toggles the full-screen cart sheet on mobile
 */
export async function toggleMobileCart() {
    // Switch to walkin tab first if not already there, so the cart sheet is visible
    if (!document.getElementById('tab-walkin')?.getClientRects().length) await switchTab('walkin');

    const cart = document.querySelector('.walkin-cart');
    if (!cart) return;

    haptic(10);
    cart.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth', block: 'start' });
    document.getElementById('walkinBackToMenu')?.focus({preventScroll:true});
}


/**
 * Customer & Discount Logic
 */

export async function checkWalkinCustomer() {
    const phone = document.getElementById("walkinCustPhone").value.trim().replace(/\D/g, '').slice(-10);
    if (phone.length < 10) return;

    try {
        const snap = await get(Outlet.ref(`customers/${phone}`));
        const nameInput = document.getElementById("walkinCustName");
        
        // Never overwrite a name the cashier already typed for this sale.
        if (snap.exists() && nameInput && !nameInput.value.trim()) {
            const c = snap.val();
            nameInput.value = c.name || "";
            if (c.name) ui.showToast(`Welcome back, ${c.name}!`, "success");
        }
    } catch (e) { console.error(e); }
}

export function setDiscount(amt) {
    state.walkinDiscount = amt;
    state.walkinDiscountPct = 0;
    state.walkinPinnedDiscountId = null;
    renderWalkinCart();
}

export function setDiscountPct(pct) {
    state.walkinDiscountPct = pct;
    state.walkinDiscount = 0;
    state.walkinPinnedDiscountId = null;
    renderWalkinCart();
}

/**
 * Apply a configured offer from a preset chip by pinning its id. The amount is
 * NOT frozen: renderWalkinCart and submitWalkinSale both re-evaluate that exact
 * offer through evaluateDiscount, so maxCap / category scope / limits / windows
 * are enforced. Tapping the active chip removes it.
 */
let lastPreset;
export function setPinnedDiscount(id) {
    if (!id || collectingSale) return;
    const now = Date.now();
    const repeated = lastPreset?.id === id && now - lastPreset.time < 500;
    lastPreset = { id, time: now };
    if (repeated) return;
    state.walkinPinnedDiscountId = state.walkinPinnedDiscountId === id ? null : id;
    state.walkinDiscount = 0;
    state.walkinDiscountPct = 0;
    state.walkinAutoDiscount = null;
    state.walkinCouponCode = null;
    const input = document.getElementById('walkinCouponCode');
    if (input) input.value = "";
    const hint = document.getElementById('walkinCouponHint');
    if (hint) hint.classList.add('hidden');
    const clear = document.getElementById('walkinCouponClearBtn');
    if (clear) clear.classList.add('hidden');
    const selected = state.walkinPinnedDiscountId;
    renderWalkinCart().then(() => {
        if (selected !== state.walkinPinnedDiscountId) return;
        const offer = state.walkinAutoDiscount;
        ui.showToast(selected && offer ? 'Offer selected · ₹' + offer.amount + ' off' :
            'Automatic pricing restored', 'info');
    }).catch(e => logger.warn('POS', e.message));
}

function matchesCoupon(result, code) {
    return (result?.allApplied || [result?.discount]).some(d =>
        d?.type === 'coupon' && String(d.couponCode || '').toUpperCase() === code.toUpperCase());
}

export async function applyWalkinCoupon() {
    const input = document.getElementById('walkinCouponCode');
    const hint  = document.getElementById('walkinCouponHint');
    const clear = document.getElementById('walkinCouponClearBtn');
    if (!input) return;
    const code = (input.value || '').trim();
    const startRevision = cartRevision;
    const scope = Outlet.ref('discounts').toString();
    if (!code) {
        if (hint) { hint.classList.remove('hidden'); hint.innerText = 'Enter a code first.'; }
        return;
    }
    if (state.walkinDiscount > 0 || state.walkinDiscountPct > 0) {
        if (hint) { hint.classList.remove('hidden'); hint.innerText = 'Clear the manual discount first.'; }
        return;
    }
    const items = Object.values(state.walkinCart);
    if (items.length === 0) {
        if (hint) { hint.classList.remove('hidden'); hint.innerText = 'Add items to the cart first.'; }
        return;
    }
    const subtotal = items.reduce((s, i) => s + (Number(i.price) * Number(i.qty)), 0);
    let customer = null;
    const phoneInput = document.getElementById('walkinCustPhone');
    if (phoneInput && phoneInput.value.trim().length >= 10) {
        try {
            const cleanPhone = phoneInput.value.trim().replace(/\D/g, '').slice(-10);
            const snap = await get(Outlet.ref(`customers/${cleanPhone}`));
            if (snap.exists()) customer = snap.val();
        } catch (e) { console.warn('[POS] customer fetch failed', e); }
    }
    try {
        const nonCombo = items.filter(i => i.size !== 'Combo');
        const evalResult = await evaluateDiscount({
            customer,
            subtotal,
            couponCode: code,
            cart: nonCombo.map(i => ({ category: i.category, categories: i.categories, name: i.name, id: i.id })),
            channel: 'pos'
        });
        if (startRevision !== cartRevision || collectingSale || input.value.trim() !== code ||
            scope !== Outlet.ref('discounts').toString()) return;
        if (!matchesCoupon(evalResult, code)) {
            ui.showToast('Coupon did not apply. Check the offer terms.', 'warning');
            state.walkinAutoDiscount = null;
            state.walkinCouponCode = null;
            if (hint) { hint.classList.remove('hidden'); hint.innerText = `❌ Code "${code}" is not valid or doesn't apply to this cart.`; }
            if (clear) clear.classList.add('hidden');
            renderWalkinCart();
            return;
        }
        state.walkinAutoDiscount = { ...evalResult, subtotal };
        state.walkinCouponCode = code;
        ui.showToast('Coupon applied · ₹' + evalResult.amount + ' total discount', 'success');
        state.walkinPinnedDiscountId = null; // coupon takes over from any pinned offer
        if (hint) {
            hint.classList.remove('hidden');
            hint.innerText = `✅ Applied: ${evalResult.label} (saved ₹${evalResult.amount.toLocaleString()})`;
        }
        if (clear) clear.classList.remove('hidden');
        renderWalkinCart();
    } catch (e) {
        console.error('[POS] applyWalkinCoupon failed', e);
        if (hint) { hint.classList.remove('hidden'); hint.innerText = 'Error evaluating discount. Try again.'; }
    }
}

export function clearWalkinCoupon() {
    state.walkinAutoDiscount = null;
    state.walkinCouponCode = null;
    const input = document.getElementById('walkinCouponCode');
    const hint  = document.getElementById('walkinCouponHint');
    const clear = document.getElementById('walkinCouponClearBtn');
    if (input) input.value = "";
    if (hint)  hint.classList.add('hidden');
    if (clear) clear.classList.add('hidden');
    renderWalkinCart();
}

/**
 * Active Offers panel — lets staff see every currently-running,
 * POS-eligible discount/coupon at a glance and apply a coupon in one
 * tap, instead of needing the customer to already know (or the staff to
 * remember) the exact code. "You ran a promotion so we came" → staff
 * opens this, finds it, taps Apply.
 *
 * Reuses applyWalkinCoupon()'s existing validated flow for coupon-type
 * discounts (manual-discount conflict check, cart-empty check, customer
 * lookup, evaluateDiscount, usage recording on checkout) rather than
 * duplicating any of it — this panel is just a friendlier way to fill
 * in the same coupon-code input.
 */
function _walkinSubtotal() {
    return Object.values(state.walkinCart).reduce((s, i) => s + (Number(i.price) * Number(i.qty)), 0);
}

let _presetsSeq = 0;

/**
 * Render dynamic discount preset chips from eligible POS discounts.
 * Replaces hardcoded chips — only shows discounts that are actually
 * applicable to this outlet/channel. Coupon-type discounts are excluded
 * here (they live in the offers panel / coupon input).
 *
 * A chip pins the offer's ID (nothing else) — the amount is re-evaluated by
 * the shared rules engine on every cart render and at submit, so maxCap,
 * category scope, minSubtotal, schedule and redemption limits all apply.
 */
export async function _renderDiscountPresets() {
    const container = document.getElementById('discountPresets');
    if (!container) return;
    const seq = ++_presetsSeq;

    let all;
    try {
        all = await getAllDiscounts();
    } catch (e) {
        console.warn('[POS] Discount presets: failed to load discounts:', e?.message || e);
        if (seq === _presetsSeq) container.innerHTML = '';
        return;
    }

    const now = Date.now();
    const subtotal = _walkinSubtotal();

    // Build the same eligibility context used by the offers panel
    const cart = Object.values(state.walkinCart)
        .filter(i => i.size !== 'Combo')
        .map(i => ({ category: i.category, categories: i.categories, name: i.name, id: i.id }));

    const eligible = await getEligibleOffersForDisplay(all, { channel: 'pos', now, cart });
    if (seq !== _presetsSeq) return; // a newer render already won

    const pinnedId = state.walkinPinnedDiscountId;
    const chips = eligible
        .filter(d => d.type !== 'coupon') // coupons handled via offers panel / coupon input
        .map(d => {
            const isPct = d.mode === 'percent';
            const label = isPct
                ? `${Number(d.value).toFixed(d.value % 1 === 0 ? 0 : 1)}%`
                : `₹${Number(d.value).toLocaleString()}`;
            const cap = d.maxCap ? ` (cap ₹${Number(d.maxCap).toLocaleString()})` : '';
            const min = d.minSubtotal ? ` · min ₹${Number(d.minSubtotal).toLocaleString()}` : '';
            const active = pinnedId === d.id;
            // An already-applied offer stays tappable (tap = remove) even if the
            // cart shrank below its minimum — otherwise it could never be undone.
            const disabled = !!d.minSubtotal && subtotal < d.minSubtotal && !active;
            return `
                <button type="button" class="chip btn-discount-preset${disabled ? ' disabled' : ''}${active ? ' active' : ''}"
                    data-action="applyWalkinDiscount"
                    data-id="${escapeHtml(d.id)}"
                    aria-pressed="${active ? 'true' : 'false'}"
                    title="${escapeHtml(d.name || '')}${cap}${min}${disabled ? ' — add more to cart to qualify' : active ? ' — applied (tap to remove)' : ' — tap to apply'}"
                    ${disabled ? 'disabled' : ''}>
                    ${active ? '✓ ' : ''}${label}${cap}
                </button>`;
        })
        .join('');

    container.innerHTML = chips || '<div class="text-muted-small fs-11">No active discounts</div>';
}

export async function toggleWalkinOffersPanel() {
    const panel = document.getElementById('walkinOffersPanel');
    const btn = document.getElementById('walkinOffersBtn');
    if (!panel) return;
    const opening = panel.classList.contains('hidden');
    if (!opening) {
        panel.classList.add('hidden');
        if (btn) btn.setAttribute('aria-expanded', 'false');
        return;
    }
    panel.classList.remove('hidden');
    if (btn) btn.setAttribute('aria-expanded', 'true');
    panel.innerHTML = '<div class="text-muted-small" style="padding:10px;">Loading offers…</div>';
    await _renderWalkinOffers();
}

async function _renderWalkinOffers() {
    const panel = document.getElementById('walkinOffersPanel');
    if (!panel) return;

    let all;
    try {
        all = await getAllDiscounts();
    } catch (e) {
        panel.innerHTML = '<div class="text-muted-small" style="padding:10px;">Could not load offers. Try again.</div>';
        return;
    }

    const now = Date.now();
    const subtotal = _walkinSubtotal();
    const list = await getEligibleOffersForDisplay(all, { channel: 'pos', now, cart: Object.values(state.walkinCart) });

    if (list.length === 0) {
        panel.innerHTML = '<div class="text-muted-small" style="padding:10px;">No active offers right now. <button type="button" data-action="switchTab" data-tab="discounts" class="walkin-offers-manage-link">Manage discounts →</button></div>';
        return;
    }

    panel.innerHTML = list.map(d => {
        const valueLabel = d.mode === 'percent'
            ? `${Number(d.value).toFixed(d.value % 1 === 0 ? 0 : 1)}% off`
            : `₹${Number(d.value).toFixed(0)} off`;
        const capLabel = d.maxCap ? ` (cap ₹${Number(d.maxCap).toFixed(0)})` : '';
        const minLabel = d.minSubtotal ? ` · min ₹${Number(d.minSubtotal).toFixed(0)}` : '';
        const used = d.stats?.usedCount || 0;
        const usedLabel = used > 0 ? ` · used ${used}${d.globalLimit ? `/${d.globalLimit}` : ''}×` : '';

        if (d.type === 'coupon') {
            const meetsMin = !d.minSubtotal || subtotal >= d.minSubtotal;
            const shortfall = meetsMin ? 0 : Math.ceil(d.minSubtotal - subtotal);
            return `
                <div class="walkin-offer-item${meetsMin ? '' : ' walkin-offer-disabled'}">
                    <div class="walkin-offer-info">
                        <div class="walkin-offer-name"><code>${escapeHtml(d.couponCode)}</code> — ${escapeHtml(d.name || '')}</div>
                        <div class="walkin-offer-meta">${valueLabel}${capLabel}${minLabel}${usedLabel}</div>
                    </div>
                    <button type="button" class="chip walkin-offer-apply-btn" data-action="applyOfferFromPanel" data-code="${escapeHtml(d.couponCode)}" ${meetsMin ? '' : 'disabled'} title="${meetsMin ? 'Apply this code' : `Add ₹${shortfall} more to qualify`}">
                        ${meetsMin ? 'Apply' : `+₹${shortfall} to use`}
                    </button>
                </div>`;
        }

        // global / category / firstOrder discounts auto-apply at checkout —
        // shown for visibility only, no Apply button (there's nothing to click).
        const typeLabel = d.type === 'firstOrder' ? 'New customer' : d.type === 'category' ? 'Category' : 'Storewide';
        return `
            <div class="walkin-offer-item walkin-offer-auto">
                <div class="walkin-offer-info">
                    <div class="walkin-offer-name">${escapeHtml(d.name || typeLabel)} <span class="badge badge-info walkin-offer-auto-badge">auto</span></div>
                    <div class="walkin-offer-meta">${valueLabel}${capLabel}${minLabel}${usedLabel} · applies automatically if eligible</div>
                </div>
            </div>`;
    }).join('') + '<div class="walkin-offers-manage-row"><button type="button" data-action="switchTab" data-tab="discounts" class="walkin-offers-manage-link">Manage discounts →</button></div>';
}

export function applyOfferFromPanel(code) {
    const input = document.getElementById('walkinCouponCode');
    if (input) input.value = code;
    document.getElementById('walkinOffersPanel')?.classList.add('hidden');
    document.getElementById('walkinOffersBtn')?.setAttribute('aria-expanded', 'false');
    applyWalkinCoupon();
}

export function selectWalkinPayment(method, el) {
    state.walkinPayMethod = method;
    document.querySelectorAll('.walkin-pay-btn').forEach(c => {
        const selected=c.dataset.method===method;
        c.classList.toggle('active',selected);
        c.setAttribute('aria-pressed',String(selected));
    });
}

/**
 * Sale Submission
 */

let collectingSale = false;
export async function submitWalkinSale() {
    if (collectingSale) return;
    collectingSale = true;
    try { await collectWalkinSale(); } finally { collectingSale = false; }
}

async function collectWalkinSale() {
    const initialOutlet = Outlet.ref('orders').toString();
    // Wallet gate validation (D4): prevent orders when wallet is closed
    try {
        await assertWalletGate();
    } catch (e) {
        if (e.code === 'WALLET_CLOSED') {
            logger.warn('POS', 'Submit blocked: wallet closed');
            ui.showToast("Ordering is temporarily unavailable. Please try again later.", "error");
            return;
        }
        throw e;
    }

    const items = Object.values(state.walkinCart);
    if (items.length === 0) {
        logger.warn('POS', 'Submit blocked: cart is empty');
        ui.showToast("Cart is empty!", "error");
        return;
    }

    const phone = document.getElementById("walkinCustPhone").value.trim().replace(/\D/g, '').slice(-10);
    const name = document.getElementById("walkinCustName").value.trim() || "Guest";
    const tableNo = document.getElementById("walkinTableNo")?.value.trim() || "";
    const note = document.getElementById("walkinCustNote").value.trim() || "";
    const combinedNote = tableNo ? `[Table: ${tableNo}] ${note}` : note;
    
    // Check fresh availability before collecting payment.
    if (tableNo) {
        const tableScope = Outlet.ref('tables').toString();
        await _loadTablesForWalkin();
        if (tableScope !== Outlet.ref('tables').toString()) return;
        const t = _getTableByNumber(tableNo);
        if (!t) {
            ui.showToast("Table " + tableNo + " not found", "error");
            return;
        }
        if (t.status !== 'free' || t.currentSession || t.active === false) {
            const meta = { occupied: 'Occupied', billing: 'Billing', disabled: 'Disabled' }[t.status] || 'unavailable';
            ui.showToast("Table " + tableNo + " is " + meta.toLowerCase(), "error");
            return;
        }
    }
    const btn = document.getElementById('walkinSubmitBtn');

    // In-flight guard: Enter is a direct call, so the disabled button alone
    // cannot stop a second submission (which would write the sale twice).
    if (btn?.disabled) {
        logger.warn('POS', 'Submit ignored: sale already in progress');
        return;
    }
    
    logger.info('POS', `Submitting walkin sale: ${items.length} items`, { items: items.map(i => `${i.qty}x ${i.name}`), name, phone, tableNo });

    if (btn) {
        btn.disabled = true;
        btn.setAttribute('aria-busy','true');
        btn.innerHTML = '<span class="spinner"></span> Processing...';
    }

    // Once the order doc is written the sale HAS happened: a later failure
    // (LTV/print) must not report failure and leave the cart for a retry,
    // which would write the same sale twice.
    let savedOrderId = null;
    try {
        // --- PHASE 3.22: PRICE VALIDATION ---
        const [dishesSnap, categoriesSnap, dineinSnap] = await Promise.all([
            get(Outlet.ref("dishes")),
            get(Outlet.ref("categories")),
            get(Outlet.ref("dineinSettings"))
        ]);
        
        const freshDishes = dishesSnap.val() || {};
        const freshCategories = categoriesSnap.val() || {};
        
        let validatedSubtotal = 0;
        for (const item of items) {
            const dish = freshDishes[item.id];
            if (!dish) throw new Error(`Item '${item.name}' is no longer available.`);

            // Combo lines carry a baked (discounted) unit price — validate against
            // the current dish base price and keep the baked price as-is.
            if (item.comboId) {
                const basePrice = Number(dish.price ?? (dish.sizes ? Object.values(dish.sizes)[0] : 0)) || 0;
                const original = Math.round(basePrice * item.qty * 100) / 100;
                item.comboLineOriginal = original;
                if (!(item.price > 0 && item.price <= original)) {
                    throw new Error(`Combo price for '${item.name}' is invalid — re-add the combo.`);
                }
                validatedSubtotal += (item.price * item.qty);
                continue;
            }

            // Validate Base Price
            let basePrice = 0;
            if (dish.sizes && dish.sizes[item.size]) {
                basePrice = Number(dish.sizes[item.size]);
            } else if (item.size === "- Default -" || !dish.sizes) {
                basePrice = Number(dish.price || 0);
            } else {
                throw new Error(`Size '${item.size}' for '${item.name}' not found.`);
            }

            // Validate Addons
            let addonsPrice = 0;
            if (item.addons && item.addons.length > 0) {
                const cat = Object.values(freshCategories).find(c => c.name === dish.category);
                if (cat && cat.addons) {
                    for (const addon of item.addons) {
                        if (cat.addons[addon.name] !== undefined) {
                            addonsPrice += Number(cat.addons[addon.name]);
                        } else {
                            throw new Error(`Addon '${addon.name}' is invalid for ${dish.category}.`);
                        }
                    }
                }
            }

            const expectedPrice = basePrice + addonsPrice;
            if (Math.abs(item.price - expectedPrice) > 0.01) {
                console.warn(`Price manipulation detected for ${item.name}. Correcting...`);
                item.price = expectedPrice;
            }
            validatedSubtotal += (item.price * item.qty);
        }

        const subtotal = validatedSubtotal;

        // Tax & Service Charge from dineinSettings (matches QR menu pattern)
        const dine = dineinSnap.val() || {};
        const taxRates = (dine.taxRates && Array.isArray(dine.taxRates) && dine.taxRates.length > 0) ? dine.taxRates : (dine.taxEnabled !== false ? [{ name: dine.taxName || 'GST', rate: typeof dine.taxRate === 'number' ? dine.taxRate : 5 }] : []);
        const taxName = taxRates.map(r => r.name).join(' + ') || 'Tax';
        const scPct = typeof dine.serviceChargeRate === 'number' ? dine.serviceChargeRate : 0;
        const scName = dine.serviceChargeName || 'Service Charge';
        const scEnabled = dine.serviceChargeEnabled === true;

        // Determine final discount: manual overrides auto
        let discountValue = 0;
        let discountId = null;
        let discountLabel = null;
        let discountSource = 'none';
        let discountGlobalLimit = null;
        let couponConfirmed = false;
        if (state.walkinDiscount > 0) {
            discountValue = state.walkinDiscount;
            discountSource = 'manual:flat';
            discountId = 'manual:flat';
            discountLabel = 'Manual Discount';
        } else if (state.walkinDiscountPct > 0) {
            discountValue = (subtotal * state.walkinDiscountPct) / 100;
            discountSource = 'manual:percent';
            discountId = 'manual:percent';
            discountLabel = `${state.walkinDiscountPct}%`;
        } else {
            // Auto-evaluate (best of: firstOrder / coupon / global / category)
            try {
                let customer = null;
                if (phone && phone.length >= 10) {
                    const cleanPhone = phone.replace(/\D/g, '').slice(-10);
                    const custSnap = await get(Outlet.ref(`customers/${cleanPhone}`));
                    if (custSnap.exists()) customer = custSnap.val();
                }
                const nonCombo = items.filter(i => i.size !== 'Combo');
                const evalResult = await evaluateDiscount({
                    customer,
                    subtotal,
                    couponCode: state.walkinCouponCode || null,
                    onlyDiscountId: state.walkinPinnedDiscountId || undefined,
                    cart: nonCombo.map(i => ({ category: i.category, categories: i.categories, name: i.name, id: i.id })),
                    channel: 'pos'
                });
                couponConfirmed = !!state.walkinCouponCode && matchesCoupon(evalResult, state.walkinCouponCode);
                if (evalResult && evalResult.amount > 0) {
                    discountValue = evalResult.amount;
                    discountId = evalResult.discount.id;
                    // Offer name beats "10%" — a capped percent would otherwise
                    // record a rate that doesn't match the amount given.
                    discountLabel = evalResult.label || evalResult.discount.name || 'Discount';
                    discountSource = evalResult.source;
                    discountGlobalLimit = evalResult.discount.globalLimit;
                }
            } catch (e) {
                console.warn('[POS] auto-discount evaluation failed:', e?.message || e);
            }
            if (state.walkinCouponCode && !couponConfirmed) {
                clearWalkinCoupon();
                ui.showToast('Coupon no longer applies. Review the total before recording the sale.', 'warning');
                return;
            }
            // A pinned offer that no longer qualifies must stop the sale, not
            // silently re-price it to a different (or no) discount.
            if (state.walkinPinnedDiscountId && discountValue <= 0) {
                state.walkinPinnedDiscountId = null;
                state.walkinAutoDiscount = null;
                renderWalkinCart().catch(() => {});
                ui.showToast('That offer no longer applies and was removed. Check the total, then submit again.', 'warning');
                return;
            }
        }
        discountValue = Math.max(0, Math.round(discountValue));
        const isManualDiscount = discountSource === 'manual:flat' || discountSource === 'manual:percent';

        // GST on the net taxable value after discount (CGST Sec 15(3)(a)) —
        // shared money-math, identical to the menu checkout and bot re-verify.
        const totals = computeOrderTotals({ subtotal, discount: discountValue, taxRates, serviceChargeEnabled: scEnabled, serviceChargeRate: scPct });
        const taxItems = totals.taxItems;
        const tax = totals.tax;
        const sc = totals.serviceCharge;

        // Approval ceiling: a manual discount above settings/Security/discountCeilingPct
        // needs a manager PIN before the sale is written.
        // Use per-person ceiling from counterStaffUid (shift sign-in) or current admin.
        const counterStaffUid = sessionStorage.getItem('counterStaffUid') || state.adminData?.uid;
        if (!await gateManualDiscountPin({ discountValue, subtotal, discountId, staffUid: counterStaffUid })) return;

        const total = totals.total;
        const code = document.getElementById('counterCode')?.value.trim().toUpperCase();
        if (initialOutlet !== Outlet.ref('orders').toString()) throw Error('Outlet changed. Review the sale.');
        const saleOutlet = Outlet.current;
        const method = state.walkinPayMethod || 'Cash';
        const counter = async (action, extra = {}) => {
            const response = await fetch('https://us-central1-foodhubbie-10.cloudfunctions.net/tableLoyalty/' + action, {
                method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await auth.currentUser.getIdToken() },
                body: JSON.stringify({ outlet: saleOutlet, code, phone, subtotal, discount: discountValue, total, ...extra }),
                signal: AbortSignal.timeout(15000)
            });
            const result = await response.json();
            if (!response.ok) throw Object.assign(new Error(result.error || 'Reward unavailable.'), { status: response.status });
            return result;
        };
        let quote;
        if (code) {
            quote = await counter('counter');
            const money = p => 'Rs ' + (p / 100).toFixed(2);
            if (!await ui.showConfirm('Review ' + money(quote.duePaise) + (quote.duePaise ? ' by ' + method : ''),
                'Bill ' + money(Math.round(total * 100)) + ' less loyalty ' + money(quote.tender.amountPaise) +
                '. This uses the entire saved reward. Reserve before collecting payment.', 'Reserve reward', 'Back')) return;
            if (Outlet.current !== saleOutlet) throw new Error('Outlet changed. Review the sale.');
        }

        const cashier = await import('./cashier.js');
        if (Outlet.current !== saleOutlet) throw Error('Outlet changed. Review sale.');
        const paymentEntries = total ? [{method, amount:total}] : [];
        const collection = quote ? null : await cashier.reviewCollection(paymentEntries, 'Counter sale · '+method);
        if (!quote && !collection) return;
        if (Outlet.current !== saleOutlet) throw Error('Outlet changed. Check Payments.');
        const today = new Date();
        const dd = today.getDate().toString().padStart(2, '0');
        const mm = (today.getMonth() + 1).toString().padStart(2, '0');
        const yy = String(today.getFullYear()).slice(-2);
        const dateStr = `${dd}${mm}${yy}`;

        // Get sequence from database
        const seqSnap = await runTransaction(tenantRef(Outlet.current, `metadata/orderSequence/${dateStr}`), (current) => (current || 0) + 1);
        const seqNum = seqSnap.snapshot.val() || 1;
        let outletNo = '';
        try { outletNo = (await get(tenantRef(Outlet.current, 'outletNo'))).val() || ''; } catch (_) {}
        const oid = outletNo || (/^\d+$/.test(Outlet.current) ? String(Outlet.current).padStart(2, '0') : Outlet.current);
        const orderId = `${oid}-${dateStr}-${seqNum}`;
        logger.firebase('POS', `Generated order ID: ${orderId}`);

        const orderData = {
            orderId,
            items,
            subtotal,
            tax,
            taxName,
            taxItems,
            serviceCharge: sc,
            serviceChargeName: scName,
            serviceChargeRate: scPct,
            discount: discountValue,
            discountId,
            discountLabel,
            discountSource,
            total,
            paymentMethod: method,
            paymentStatus: "Paid",
            paidAt: serverTimestamp(),
            customerName: name,
            customerNote: combinedNote,
            phone,
            tableNo: tableNo,
            status: "Delivered",
            type: "Dine-in",
            source: "POS",
            stockDeducted: true,
            timestamp: serverTimestamp(),
            createdAt: new Date().toISOString(),
            outlet: Outlet.current,
            assignedRider: "",
            createdBy: auth.currentUser ? auth.currentUser.email : 'admin',
            // ponytail: uid-only attribution; join staff/{uid} for name when a UI needs it
            counterStaffUid: getCounterStaffUid()
        };

        // 1. Save Order
        logger.firebase('POS', `Saving order to Firebase: orders/${orderId}`);
        if (Outlet.current !== saleOutlet) throw Error('Outlet changed. Review sale.');
        if (quote) {
            const { tender, duePaise } = await counter('reserve', { orderId, ...quote.tender });
            if (Outlet.current !== saleOutlet) throw new Error('Outlet changed. Review the reserved reward.');
            orderData.collection = await cashier.reviewCollection([{method, amount:duePaise/100}], 'After loyalty · '+method, true);
            if (!orderData.collection) {
                const cancellation = { entry:tender.entry, orderId, rewardKey:tender.rewardKey };
                try {
                    await counter('release', cancellation);
                } catch (error) {
                    // Only cancellation is retryable. Never repeat a reservation or a payment.
                    if (!(error.status >= 500 || ['TypeError', 'TimeoutError', 'SyntaxError'].includes(error.name))) throw error;
                    await counter('release', cancellation);
                }
                ui.showToast('Reservation released. No sale recorded.', 'info');
                return;
            }
            if (Outlet.current !== saleOutlet) throw new Error('Outlet changed. Review the reserved reward before retrying.');
            orderData.loyaltyTender = tender;
            orderData.totalDue = duePaise / 100;
            orderData.paymentMethod = 'Loyalty Rs ' + (tender.amountPaise / 100).toFixed(2) +
                (duePaise ? ' + ' + method + ' Rs ' + (duePaise / 100).toFixed(2) : '');
            orderData.paymentEntries = duePaise ? [{ method, amount: duePaise / 100 }] : [];
        } else {
            orderData.paymentEntries = paymentEntries;
            orderData.collection = collection;
        }
        const history = await import('./receipt-history.js');
            if (Outlet.current !== saleOutlet) throw Error('Outlet changed. Review sale before continuing.');
            const receipt = await history.saveSettlement(orderData,[orderId],{},true);
        savedOrderId = orderId;
        if (Outlet.current===saleOutlet) cashier.receiptActions(receipt,null,ui.showToast);
        logger.firebase('POS', `Order saved: ${orderId}`);

        // Payment is final. Link the paid visit without replacing table metadata.
        if (Outlet.current !== saleOutlet) throw Error('Outlet changed. Check the saved receipt.');
        if (tableNo) {
            const t = _getTableByNumber(tableNo);
            const sid = push(Outlet.ref('tableSessions')).key;
            const tableRef = t && Outlet.ref('tables/' + t.id);
            const root = tenantRef(saleOutlet);
            let claimed = false;
            try {
                if (!t) throw Error('Table unavailable');
                const seed = (await get(tableRef)).val();
                if (!seed || String(seed.number) !== tableNo || seed.token !== t.token) throw Error('Table changed');
                const tx = await runTransaction(tableRef, claimPaidTable(seed, sid), { applyLocally: false });
                if (!tx.committed) throw Error('Table no longer free');
                claimed = true;
                await update(root, {
                    ['tableSessions/' + sid]: {
                        sessionId: sid, tableId: t.id, tableNumber: tableNo, orders: [orderId],
                        source: 'POS', status: 'billing', posSettled: true, paidAmount: total,
                        grandTotal: total, openedAt: serverTimestamp(), paidAt: serverTimestamp()
                    },
                    ['orders/' + orderId + '/tableId']: t.id,
                    ['orders/' + orderId + '/sessionId']: sid
                });
                t.status = 'occupied';
                t.currentSession = sid;
            } catch (e) {
                if (claimed) await runTransaction(tableRef, row => {
                    if (row?.currentSession !== sid) return;
                    return { ...row, status: 'free', currentSession: null, updatedAt: Date.now() };
                }).catch(err => logger.warn('POS', 'Check table release: ' + err.message));
                logger.warn('POS', 'Table session creation failed: ' + e.message);
                ui.showToast('Sale saved. Check table ' + tableNo + '. Do not charge again.', 'warning');
            }
        }
        if (Outlet.current !== saleOutlet) throw Error('Outlet changed. Check the saved receipt.');

        // 2. Auto-deduct inventory
        logger.info('POS', 'Auto-deducting stock...');
        await autoDeductStock(items);
        logger.info('POS', 'Stock deducted');

        // 2b. Record discount usage + mark first-order as consumed (best-effort).
        // The sale is already written — if usage recording fails, warn the cashier
        // so the discount isn't silently under-tracked (limits/caps could be exceeded).
        if (discountId && discountValue > 0) {
            try {
                await recordDiscountUsage({
                    discountId,
                    orderId,
                    customerPhone: phone || 'Walk-in',
                    amountGiven: discountValue,
                    channel: 'pos',
                    discountLabel,
                    discountSource,
                    globalLimit: discountGlobalLimit
                });
            } catch (e) {
                console.warn('[POS] recordDiscountUsage failed:', e?.message || e);
                ui.showToast('Discount usage not recorded — this discount may be reusable.', 'warning');
            }
        }

        // 3. Update customer totals with atomic increments.
        if (phone && phone.length >= 10) {
            const custRef = Outlet.ref(`customers/${phone}`);
            const isFirstOrderDiscount = discountSource === 'firstOrder' && discountId;
            // Only update profile leaves. Never replace loyalty, consent, device or reward records.
            const profile = { phone, orderCount: increment(1), totalSpent: increment(total),
                lastSeen: serverTimestamp(), lastAddress: 'Walk-in' };
            if (name && name !== 'Guest') profile.name = name;
            if (isFirstOrderDiscount) {
                profile.firstOrderDiscountUsed = serverTimestamp();
                profile.firstOrderDiscountId = discountId;
            }
            if (discountId && !isManualDiscount && discountValue > 0 && /^[a-zA-Z0-9_-]+$/.test(discountId))
                profile['discountUsage/' + discountId] = increment(1);
            await update(custRef, profile).catch(e => console.warn('[POS] customer LTV update failed:', e?.message || e));
            await runTransaction(Outlet.ref(`customers/${phone}/registeredAt`), value => value || Date.now())
                .catch(() => {});
        }

        playSuccessSound();
        ui.showToast(`Sale #${orderId} completed!`, "success");
        logAudit("Sales", `POS Sale Recorded: #${orderId}`, `Total: ₹${total}`);
        logger.success('POS', `Sale completed: #${orderId} (Total: ₹${total}, ${state.walkinPayMethod || 'Cash'})`);

        // 4. Print Receipt (best-effort — a printer failure must not fail the sale)
        if (Outlet.current===saleOutlet) import('./printing.js').then(m=>m.showArchivedReceipt(receipt.id,receipt,false))
                .catch(()=>ui.showToast('Sale saved. Reprint from Payments.','warning'));
        logger.info('POS', 'Receipt print requested');

        // 4. Reset (no confirm — the sale is already written)
        clearWalkinCart({ confirm: false });

    } catch (e) {
        if (savedOrderId) {
            // Order already written — never invite a retry that duplicates it.
            logger.error('POS', `Sale #${savedOrderId} saved, post-sale step failed: ${e.message}`, e);
            ui.showToast(`Sale #${savedOrderId} was saved, but a follow-up step failed: ${e.message}`, "warning");
            clearWalkinCart({ confirm: false });
            return;
        }
        logger.error('POS', `Sale failed: ${e.message}`, e);
        ui.showToast("Failed to process sale: " + e.message, "error");
        // Only clear counter staff session on auth/permission errors, not transient failures
        const msg = String(e.message || '').toLowerCase();
        if (msg.includes('permission') || msg.includes('unauthorized') || msg.includes('auth') || msg.includes('permission-denied')) {
            clearCounterStaffSession();
        }
    } finally {
        if (btn) {
            btn.removeAttribute('aria-busy');
            // Respect the empty-cart rule from renderWalkinCart.
            btn.disabled = Object.keys(state.walkinCart).length === 0;
            btn.textContent = 'Record Sale';
            logger.info('POS', 'Submit button re-enabled');
        }
    }
}

/**
 * Mobile UI Helpers
 */


export async function openCartAddonPicker(cartKey) {
    const item = state.walkinCart[cartKey];
    if (!item) return;
    if (item.comboId) {
        ui.showToast("Remove and re-add the combo to change it", "warning");
        return;
    }

    // Fetch full dish data for addons
    const snap = await get(Outlet.ref(`dishes/${item.id}`));
    const dish = snap.val();
    if (!dish) return;

    state.currentPOSModalDish = { id: item.id, ...dish };
    state.currentPOSModalQty = item.qty;
    state.currentPOSModalSize = { 
        name: item.size, 
        price: item.price - (item.addons ? item.addons.reduce((a, b) => a + b.price, 0) : 0) 
    };
    state.currentPOSModalAddons = {};
    if (item.addons) {
        item.addons.forEach(a => state.currentPOSModalAddons[a.name] = a.price);
    }

    // Refresh Modal UI
    document.getElementById('posModalDishName').innerText = dish.name + " (Addons)";
    document.getElementById('posModalDishCategory').innerText = dish.category;
    document.getElementById('posModalQty').innerText = state.currentPOSModalQty;

    document.getElementById('posSizeSection').classList.add('hidden');

    const addonsList = document.getElementById('posAddonsList');
    addonsList.innerHTML = "";
    const cat = state.categories.find(c => c.name === dish.category);
    if (cat && cat.addons) {
        document.getElementById('posAddonsSection').classList.remove('hidden');
        Object.entries(cat.addons).forEach(([name, price]) => {
            const isChecked = state.currentPOSModalAddons[name] !== undefined;
            const item = document.createElement('div');
            item.className = `addon-check-item ${isChecked ? 'active' : ''}`;
            item.setAttribute('data-action', 'togglePOSAddon');
            item.setAttribute('data-name', name);
            item.setAttribute('data-price', price);
            item.innerHTML = `
                <div class="flex-row flex-center flex-gap-10">
                    <div class="custom-checkbox ${isChecked ? 'checked' : ''}"></div>
                    <span class="addon-name">${escapeHtml(name)}</span>
                </div>
                <span class="addon-price">+₹${Number(price).toLocaleString()}</span>
            `;
            addonsList.appendChild(item);
        });
    } else {
        document.getElementById('posAddonsSection').classList.add('hidden');
    }

    state.editingCartKey = cartKey;
    // Repaint the cart so the "editing" highlight follows the row being edited.
    renderWalkinCart().catch(() => {});

    const submitBtn = document.getElementById('posAddBtn');
    if (submitBtn) {
        submitBtn.innerHTML = '<i data-lucide="save" class="icon-18"></i> <span>Update Item</span>';
    }

    updatePOSModalTotal();
    const modal = document.getElementById('posSelectionModal');
    modal.classList.remove('hidden');
    modal.classList.add('active', 'side-panel-active');
}

// No window re-exposures here. All functions are exported or available via standard module imports.

// --- POS combo tiles: load active combos + render above dish grid ---
// state.combos is filled in loadWalkinMenu; renderWalkinDishGrid prefixes combo tiles.

export function loadWalkinCombos() {
    return get(Outlet.ref('combos')).then(snap => {
        state.combos = Object.entries(snap.val() || {})
            .filter(([, c]) => isComboActive(c))
            .map(([id, c]) => ({ id, ...c }));
    }).catch(() => { state.combos = []; });
}

function _comboTilesHtml(term='') {
    const combos = state.combos || [];
    if (!combos.length) return '';
    return combos.map(c => {
        const dishNames = (c.items || []).map(it => {
            const d = state.allWalkinDishes.find(x => x.id === it.dishId);
            return `${d ? d.name : it.dishId} x${it.qty || 1}`;
        }).join(', ');
        if(term && ![c.name,'combos',dishNames].some(value=>String(value||'').toLowerCase().includes(term)))return '';
        const disc = c.discountType === 'percentage' ? `${c.discountValue}% OFF` : `₹${c.discountValue} OFF`;
        const originalTotal = (c.items || []).reduce((s, it) => {
            const d = state.allWalkinDishes.find(x => x.id === it.dishId);
            return s + ((d ? (d.price ?? (d.sizes ? Object.values(d.sizes)[0] : 0)) : 0) * (it.qty || 1));
        }, 0);
        const comboPrice = comboPriceTotal(originalTotal, c.discountType, c.discountValue);
        return `
        <div class="pos-combo-tile" tabindex="0" role="button" data-action="addComboToWalkinCart" data-id="${c.id}" style="grid-column:1/-1;display:flex;gap:12px;align-items:center;padding:12px;border:2px solid var(--accent);border-radius:12px;background:linear-gradient(135deg,#fff8f5,#fff);cursor:pointer;">
            <div style="flex-shrink:0;width:52px;height:52px;border-radius:10px;background:var(--accent);display:flex;align-items:center;justify-content:center;font-size:22px;">🏷️</div>
            <div style="flex:1;min-width:0;">
                <div style="font-weight:800;font-size:14px;">${escapeHtml(c.name)}</div>
                <div style="font-size: 12px;color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(dishNames)}</div>
                <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:3px;">
                    <span style="font-size: 12px;color:var(--text-muted);text-decoration:line-through;">₹${originalTotal}</span>
                    <span style="font-size:15px;font-weight:800;color:var(--accent);">₹${comboPrice}</span>
                    <span style="font-size: 12px;font-weight:700;background:#fff0e6;color:#b45309;border-radius:6px;padding:2px 6px;">${disc}</span>
                </div>
            </div>
            <div style="flex-shrink:0;font-size: 12px;font-weight:700;color:var(--accent);">+ ADD</div>
        </div>`;
    }).join('');
}

export function addComboToWalkinCart(comboId) {
    const combo = (state.combos || []).find(c => c.id === comboId);
    if (!combo) return;
    const now = Date.now();
    if (!isComboActive(combo, now)) {
        ui.showToast('This combo is no longer active', 'warning');
        return;
    }
    const items = Object.values(combo.items || {});
    const entries = [];
    items.forEach(it => {
        const dish = state.allWalkinDishes.find(d => d.id === it.dishId);
        if (!dish) return;
        const base = Number(dish.price ?? (dish.sizes ? Object.values(dish.sizes)[0] : 0)) || 0;
        entries.push({ dish, base, qty: it.qty || 1 });
    });
    const prices = bakeComboUnitPrices(entries.map(e => ({ base: e.base, qty: e.qty })), combo.discountType, combo.discountValue);
    let added = 0;
    entries.forEach((e, i) => {
        const dish = e.dish;
        const unit = prices[i];
        const qty = e.qty;
        const cartKey = `${dish.id}::Combo::${combo.id}`;
        if (state.walkinCart[cartKey]) {
            state.walkinCart[cartKey].qty += qty;
        } else {
            state.walkinCart[cartKey] = {
                id: dish.id,
                name: dish.name,
                category: dish.category,
                size: 'Combo',
                price: unit,
                qty: qty,
                addons: [],
                comboId: combo.id,
                comboName: combo.name,
                comboLineOriginal: Math.round(e.base * qty * 100) / 100
            };
        }
        added += qty;
    });
    if (added > 0) {
        renderWalkinCart();
        haptic(20);
        ui.showToast(`${combo.name} added — ${added} item${added > 1 ? 's' : ''}`, 'success');
    } else {
        ui.showToast('Combo dishes unavailable', 'warning');
    }
}

/**
 * Keyboard shortcuts for the POS counter workflow.
 * Active only when the Walk-in (POS) tab is visible and no dialog/panel is open.
 *
 *   Enter  → submit sale (if cart non-empty; never while a button/tile has focus)
 *   Esc    → close selection modal / offers panel
 *   c      → clear cart (if cart non-empty)
 *   ?      → show shortcut hints (toast)
 *   Arrows → navigate dish grid (when focused on a dish tile)
 *
 * Ignored while typing, with any modifier held (Ctrl+C must stay copy),
 * while the selection modal / offers panel is open, and on key repeat.
 */
let _keyboardShortcutsActive = false;
export function _initPosKeyboardShortcuts() {
    if (_keyboardShortcutsActive) return;
    _keyboardShortcutsActive = true;

    const posTabActive = () => document.getElementById('tab-walkin')?.classList.contains('tab-content') &&
        !document.getElementById('tab-walkin')?.classList.contains('hidden');

    const overlayOpen = () => {
        const modal = document.getElementById('posSelectionModal');
        const panel = document.getElementById('walkinOffersPanel');
        return !!(modal?.classList.contains('active') ||
            (panel && !panel.classList.contains('hidden')));
    };

    document.addEventListener('keydown', (e) => {
        if (e.defaultPrevented || e.repeat) return;
        // Never eat browser/OS combos — Ctrl/Cmd+C is copy, not "clear cart".
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (!posTabActive()) return;

        // An open dialog owns the keyboard; only Esc does something here.
        if (overlayOpen()) {
            if (e.key === 'Escape') {
                e.preventDefault();
                const modal = document.getElementById('posSelectionModal');
                if (modal?.classList.contains('active')) hidePOSSelectionModal();
                else toggleWalkinOffersPanel();
            }
            return;
        }

        const el = document.activeElement;
        const tag = el?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return;

        if (el?.closest('dialog[open]') || tag==='SUMMARY') return;
        if ((e.key==='Enter'||e.key===' ') && el?.matches('#walkinCategoryTabs [role="tab"], #walkinDishGrid [role="button"]')) {
            e.preventDefault();
            if(el.getAttribute('aria-disabled')!=='true') el.click();
            return;
        }
        // Let native activation win: Enter on #posAddBtn must add the dish,
        // not submit the sale from behind the modal.
        if (e.key === 'Enter' && (tag === 'BUTTON' || tag === 'A' || el?.getAttribute?.('role') === 'button')) return;

        // Arrow key navigation for POS category tabs (Left/Right)
        const tabButtons = document.querySelectorAll('#walkinCategoryTabs .category-tab[role="tab"]');
        if (tabButtons.length > 0 && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key) && tabButtons.length > 1) {
            const currentIndex = Array.from(tabButtons).indexOf(document.activeElement);
            if (currentIndex >= 0) {
                e.preventDefault();
                let nextIndex = currentIndex;
                switch (e.key) {
                    case 'ArrowRight':
                        nextIndex = (currentIndex + 1) % tabButtons.length;
                        break;
                    case 'ArrowLeft':
                        nextIndex = (currentIndex - 1 + tabButtons.length) % tabButtons.length;
                        break;
                    case 'Home':
                        nextIndex = 0;
                        break;
                    case 'End':
                        nextIndex = tabButtons.length - 1;
                        break;
                }
                if (nextIndex !== currentIndex) {
                    tabButtons[nextIndex].focus();
                    tabButtons[nextIndex].click(); // Activate the tab
                }
                return;
            }
        }

        // Arrow key navigation for POS dish grid
        const dishButtons = document.querySelectorAll('#walkinDishGrid .pos-dish-btn-v4[tabindex="0"]');
        if (Array.from(dishButtons).includes(el) && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
            e.preventDefault();
            const currentIndex = Array.from(dishButtons).indexOf(document.activeElement);
            let nextIndex = currentIndex;

            // Calculate grid columns (approximate based on container width)
            const grid = document.getElementById('walkinDishGrid');
            const columns = grid ? getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).length : 4;

            switch (e.key) {
                case 'ArrowRight':
                    nextIndex = Math.min(currentIndex + 1, dishButtons.length - 1);
                    break;
                case 'ArrowLeft':
                    nextIndex = Math.max(currentIndex - 1, 0);
                    break;
                case 'ArrowDown':
                    nextIndex = Math.min(currentIndex + columns, dishButtons.length - 1);
                    break;
                case 'ArrowUp':
                    nextIndex = Math.max(currentIndex - columns, 0);
                    break;
                case 'Home':
                    nextIndex = 0;
                    break;
                case 'End':
                    nextIndex = dishButtons.length - 1;
                    break;
            }

            if (nextIndex !== currentIndex && nextIndex >= 0 && nextIndex < dishButtons.length) {
                dishButtons[nextIndex].focus();
                dishButtons[nextIndex].scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
            return;
        }

        switch (e.key.toLowerCase()) {
            case 'enter':
                e.preventDefault();
                if (Object.values(state.walkinCart).length > 0) {
                    submitWalkinSale();
                }
                break;
            case 'c':
                e.preventDefault();
                if (Object.values(state.walkinCart).length > 0) {
                    // clearWalkinCart is async (confirm dialog) — toast only if it really cleared.
                    Promise.resolve(clearWalkinCart()).then(() => {
                        if (Object.values(state.walkinCart).length === 0) {
                            ui.showToast('Cart cleared', 'warning');
                        }
                    }).catch(() => {});
                }
                break;
            case '?':
                e.preventDefault();
                ui.showToast('POS shortcuts: Enter = submit sale · Esc = close · c = clear cart · ? = help · Arrows = navigate dishes', 'info');
                break;
        }
    });
}



