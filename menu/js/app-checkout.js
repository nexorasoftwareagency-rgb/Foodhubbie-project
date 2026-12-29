/**
 * menu/js/app-checkout.js
 * Checkout of the dedicated restaurant app (no table, no WhatsApp link).
 * Two ways to receive the order: DELIVERY (address + location, fee from the
 * outlet's distance slabs) or PICKUP (collect at the restaurant, no fee).
 *
 * The order is written straight to {outlet}/orders with source 'APP' (rules:
 * anonymous auth, appUid == auth.uid, status Placed, payment Pending). After
 * that the bot finalizes it exactly like a webview order (discount re-check,
 * reward tender, stock, customer profile) and the customer follows every
 * status in the Orders tab + push notifications. Payment is collected by the
 * restaurant (cash / UPI at delivery or pickup) — there is no online gateway.
 */
import { outletRef, get, set, ensureAnonAuth, OUTLET, BUSINESS_ID } from './firebase.js';
import { Cart, clearCart, subtotal as cartSubtotal, isEmpty as cartIsEmpty } from './cart.js';
import * as UI from './ui.js';
import { validateCoupon } from './discount.js';
import { getProfile, rememberIdentity, writeCustomerOrder, loadLoyaltyConfig, listActiveRewards, loadClaimedCouponsWithDetails, redeemValuePaisePerPoint, minSpendAfterRedemptionRs, maxRedeemPercentOfOrder } from './customer.js';
import { calculateDistance, getFeeFromSlabs } from './geo.js';
import { generateOrderId } from './order.js';
import { assertOutletEnabled, assertWalletGate } from './session.js';
import { computeOrderTotals, round2 } from '../shared/money-math.js';
import { computeTenderPaise } from '../shared/loyalty-math.js';

const S = {
    mode: 'delivery',          // 'delivery' | 'pickup'
    location: null,            // { lat, lng, accuracy }
    slabs: null,               // settings/Delivery/slabs
    store: null,               // settings/Store
    dine: null,                // dineinSettings (tax)
    discount: null,            // validated coupon
    reward: null,              // { key, code, label, points, amount }
    placing: false,
    ready: false,
    onPlaced: null,
    locPerm: 'unknown',        // 'unknown' | 'granted' | 'denied' | 'unsupported'
    locAccuracy: null,         // meters, from last successful position
};

// Active rewards of the checkout phone ('customers/{phone}/rewards', active
// only). Rendered as one-tap chips — the customer never types a code.
let _rewards = [];

// Claimed coupons of the checkout phone ('customers/{phone}/claimedCoupons').
// Rendered as one-tap chips — tap to apply as the checkout discount.
let _claimedCoupons = [];

// Location persistence key (per outlet so locations don't leak between restaurants).
const LOC_STORAGE_KEY = 'fh_loc_' + OUTLET;
// Geofence: max delivery radius in km. Read from settings/Delivery/maxRadiusKm
// or fall back to the largest slab km. 0 means no geofence limit.
let MAX_DELIVERY_RADIUS_KM = 0;

const $ = (id) => document.getElementById(id);

// ── pure helpers (exported for tests) ─────────────────────────────
export function taxRatesFrom(dine) {
    const d = dine || {};
    const enabled = d.taxEnabled !== false;
    if (Array.isArray(d.taxRates) && d.taxRates.length > 0) return d.taxRates;
    return enabled ? [{ name: d.taxName || 'GST', rate: typeof d.taxPercent === 'number' ? d.taxPercent : 5 }] : [];
}

export function deliveryFeeFor(location, store, slabs) {
    if (!location) return { fee: 0, distanceKm: 0 };
    const s = store || {};
    const outlet = {
        lat: parseFloat(s.lat ?? (OUTLET === 'cake' ? 25.887472 : 25.887944)),
        lng: parseFloat(s.lng ?? (OUTLET === 'cake' ? 85.026861 : 85.026194)),
    };
    const dist = calculateDistance(location.lat, location.lng, outlet.lat, outlet.lng);
    return { fee: getFeeFromSlabs(dist, Array.isArray(slabs) ? slabs : []), distanceKm: round2(dist) };
}

export function computeCheckout({ subtotal, mode, discount, rewardPoints, fee, dine, redeemPaise = 100, minSpendRs = 0, maxRedeemPct = 0 }) {
    const rates = taxRatesFrom(dine);
    const deliveryFee = mode === 'delivery' ? (Number(fee) || 0) : 0;
    const t = computeOrderTotals({ subtotal, discount: discount && discount.amount > 0 ? discount.amount : 0, taxRates: rates, serviceChargeEnabled: false, deliveryFee });
    let tender = 0;
    if (rewardPoints > 0) {
        // Same R10 cap the bot applies (maxRedeemPercentOfOrder of the pre-tax
        // order value) so the previewed "To pay" always equals the final bill.
        const capBasePaise = Math.round(Math.max(0, t.subtotal - t.discount) * 100);
        tender = round2(computeTenderPaise({
            points: rewardPoints, redeemValuePaisePerPoint: redeemPaise,
            totalDuePaise: Math.round(t.total * 100), minSpendAfterRedemptionPaise: Math.round(minSpendRs * 100),
            subtotalPaise: capBasePaise, maxRedeemPercentOfOrder: maxRedeemPct,
        }) / 100);
    }
    return { ...t, tender, payable: round2(Math.max(0, t.total - tender)) };
}

/** Builds the order record. Pure: everything environmental is passed in. */
export function buildAppOrder({ orderId, mode, cartLines, name, phone, address, location, distanceKm, note, totals, discount, reward, appUid, business, outlet, now = new Date() }) {
    const items = cartLines.map(l => ({
        name: l.name, size: l.size, unitPrice: l.unitPrice, dishId: l.dishId,
        addons: (l.addons || []).map((n, i) => ({ name: n, price: (l.addonPrices || [])[i] || 0 })),
        quantity: l.qty, total: round2(l.unitPrice * l.qty), outlet,
        instructions: l.instructions || '',
        ...(l.comboId ? { comboId: l.comboId, comboName: l.comboName, comboLineOriginal: l.comboLineOriginal } : {}),
    }));
    const delivery = mode === 'delivery';
    const o = {
        orderId, outlet, business,
        type: delivery ? 'Online' : 'Pickup',
        orderMode: delivery ? 'delivery' : 'pickup',
        source: 'APP', channel: 'app', appUid,
        customerName: name, phone,
        subtotal: totals.subtotal, deliveryFee: totals.deliveryFee, tax: totals.tax, taxItems: totals.taxItems,
        taxName: (totals.taxItems || []).map(r => r.name).join(' + '),
        total: totals.total,
        status: 'Placed',
        paymentMethod: delivery ? 'COD' : null, paymentStatus: 'Pending',
        createdAt: now.toISOString(),
        assignedRider: null,
        items, stockDeducted: false, note: note || '',
    };
    if (delivery) { o.address = address; o.lat = location.lat; o.lng = location.lng; o.distanceKm = distanceKm; }
    if (totals.discount > 0 && discount) {
        o.discount = totals.discount; o.discountId = discount.discountId || null;
        o.discountLabel = discount.name || discount.couponCode || null;
        o.discountSource = 'coupon:' + (discount.couponCode || '');
        o.discountMode = discount.mode || 'fixed'; o.discountValue = discount.value || 0; o.discountGlobalLimit = discount.maxCap || 0;
    }
    if (reward && reward.key && reward.code) o.rewardCode = { key: String(reward.key), code: String(reward.code) };
    return o;
}

// ── data ──────────────────────────────────────────────────────────
async function loadSettings() {
    const [slabs, store, dine, maxRadius] = await Promise.all([
        get(outletRef('settings/Delivery/slabs')), get(outletRef('settings/Store')), get(outletRef('dineinSettings')),
        get(outletRef('settings/Delivery/maxRadiusKm')),
    ]);
    S.slabs = slabs.val() || []; S.store = store.val() || {}; S.dine = dine.val() || {};
    MAX_DELIVERY_RADIUS_KM = Number(maxRadius.val()) || 0;
    S.ready = true;
}

function currentFee() {
    if (S.mode !== 'delivery') return { fee: 0, distanceKm: 0, inRange: true };
    if (!S.location) return { fee: 0, distanceKm: 0, inRange: true };
    const { fee, distanceKm } = deliveryFeeFor(S.location, S.store, S.slabs);
    let inRange = true;
    if (MAX_DELIVERY_RADIUS_KM > 0 && distanceKm > MAX_DELIVERY_RADIUS_KM) inRange = false;
    return { fee, distanceKm, inRange };
}

function currentTotals() {
    const { fee } = currentFee();
    return computeCheckout({
        subtotal: cartSubtotal(), mode: S.mode, discount: S.discount,
        rewardPoints: S.reward ? S.reward.points : 0, fee, dine: S.dine,
        redeemPaise: redeemValuePaisePerPoint(), minSpendRs: minSpendAfterRedemptionRs(),
        maxRedeemPct: maxRedeemPercentOfOrder(),
    });
}

function checkoutPhone() {
    return ($('coPhone')?.value || '').replace(/\D/g, '').slice(-10);
}

async function loadRewards() {
    const phone = checkoutPhone();
    _rewards = /^[6-9]\d{9}$/.test(phone) ? await listActiveRewards(phone) : [];
    if (S.reward && !_rewards.some(r => r.key === S.reward.key)) S.reward = null;
}

// Load claimed coupons for the checkout phone.
async function loadClaimedCouponsForCheckout() {
    const phone = checkoutPhone();
    if (!/^[6-9]\d{9}$/.test(phone)) { _claimedCoupons = []; return; }
    _claimedCoupons = await loadClaimedCouponsWithDetails(phone);
    if (S.discount && !_claimedCoupons.some(c => c.discountId === S.discount.discountId)) S.discount = null;
}

function renderRewardChips() {
    const wrap = $('coRewardWrap'); const box = $('coRewardChips');
    if (!wrap || !box) return;
    if (!_rewards.length) { wrap.classList.add('hidden'); box.innerHTML = ''; return; }
    wrap.classList.remove('hidden');
    box.innerHTML = _rewards.map(r => {
        const on = !!(S.reward && S.reward.key === r.key);
        return `<button type="button" class="co-reward-chip${on ? ' active' : ''}" data-reward-key="${UI.esc(r.key)}" aria-pressed="${on}">🎁 ${UI.esc(r.label)} <span>${r.cost} pts</span></button>`;
    }).join('');
}

function toggleReward(key) {
    const r = _rewards.find(x => x.key === key);
    if (!r) return;
    if (S.reward && S.reward.key === key) { S.reward = null; render(); return; }
    S.reward = { key: r.key, code: r.code, label: r.label, points: r.cost, amount: 0 };
    if (!(currentTotals().tender > 0)) {
        S.reward = null;
        UI.showToast('This reward does not apply to this bill', 'error');
    }
    render();
}

// Claimed coupon chips — tap to apply as the checkout discount.
function renderClaimedCouponChips() {
    const wrap = $('coClaimedCouponWrap'); const box = $('coClaimedCouponChips');
    if (!wrap || !box) return;
    if (!_claimedCoupons.length) { wrap.classList.add('hidden'); box.innerHTML = ''; return; }
    wrap.classList.remove('hidden');
    box.innerHTML = _claimedCoupons.map(c => {
        const on = !!(S.discount && S.discount.discountId === c.discountId);
        const amt = UI.fmtMoney(c.amount);
        return `<button type="button" class="co-coupon-chip${on ? ' active' : ''}" data-coupon-id="${UI.esc(c.discountId)}" aria-pressed="${on}">🏷 ${UI.esc(c.name || c.couponCode)} <span>-${amt}</span></button>`;
    }).join('');
}

function toggleClaimedCoupon(discountId) {
    const c = _claimedCoupons.find(x => x.discountId === discountId);
    if (!c) return;
    if (S.discount && S.discount.discountId === discountId) { S.discount = null; render(); return; }
    // Convert claimed coupon to the discount shape the checkout expects
    S.discount = {
        discountId: c.discountId,
        name: c.name || c.couponCode,
        label: c.name || c.couponCode,
        couponCode: c.couponCode,
        mode: c.mode || 'fixed',
        value: c.amount,
        maxCap: c.maxCap,
        amount: c.amount,
        source: 'coupon:' + c.couponCode
    };
    render();
}

// ── view ──────────────────────────────────────────────────────────
function row(label, value, cls = '') { return `<div class="cart-summary-row ${cls}"><span>${UI.esc(label)}</span><span>${value}</span></div>`; }

function render() {
    const isDelivery = S.mode === 'delivery';
    document.querySelectorAll('[data-co-mode]').forEach(b => {
        const on = b.dataset.coMode === S.mode;
        b.classList.toggle('active', on); b.setAttribute('aria-selected', String(on));
    });
    $('coAddressWrap')?.classList.toggle('hidden', !isDelivery);
    $('coPickupNote')?.classList.toggle('hidden', isDelivery);
    const t = currentTotals();
    if (S.reward) {
        if (t.tender > 0) S.reward.amount = t.tender;
        else { S.reward = null; UI.showToast('Reward no longer applies to this bill', 'error'); }
    }
    let html = row('Item total', UI.fmtMoney(t.subtotal));
    if (t.discount > 0) html += row(S.discount?.name || 'Discount', '-' + UI.fmtMoney(t.discount), 'cart-summary-discount');
    (t.taxItems || []).forEach(x => { if (x.amount > 0) html += row(`${x.name || 'Tax'} (${x.rate}%)`, UI.fmtMoney(x.amount)); });
    if (isDelivery) {
        const { fee, distanceKm, inRange } = currentFee();
        if (!S.location) {
            html += row('Delivery fee', 'Enable location');
        } else if (!inRange) {
            html += row('Delivery fee', 'Outside delivery area');
        } else {
            html += row('Delivery fee', S.location ? UI.fmtMoney(fee) : 'Enable location');
        }
        if (S.location && S.locAccuracy) {
            html += row('Location accuracy', Math.round(S.locAccuracy) + 'm', 'loc-accuracy');
        }
    }
    if (t.tender > 0) html += row(`Loyalty points (${S.reward.points} pts)`, '-' + UI.fmtMoney(t.tender), 'cart-summary-discount');
    html += row(t.tender > 0 ? 'Total' : 'Total', UI.fmtMoney(t.total), 'cart-summary-total');
    if (t.tender > 0) html += row('To pay', UI.fmtMoney(t.payable), 'cart-summary-total');
    $('coLines').innerHTML = html;
    const btn = $('btnCoPlace');
    if (btn && !S.placing) {
        let btnText;
        if (isDelivery) {
            if (S.locPerm === 'denied' || S.locPerm === 'unsupported') {
                btn.disabled = false;
                btnText = 'ENTER ADDRESS MANUALLY';
            } else if (!S.location) {
                btn.disabled = false;
                btnText = 'SHARE LOCATION TO CONTINUE';
            } else {
                const { inRange } = currentFee();
                if (!inRange) {
                    btn.disabled = true;
                    btnText = 'OUTSIDE DELIVERY AREA';
                } else {
                    btn.disabled = false;
                    btnText = 'PLACE DELIVERY ORDER';
                }
            }
        } else {
            btn.disabled = false;
            btnText = 'PLACE PICKUP ORDER';
        }
        btn.textContent = btnText;
    }
    $('coPayNote').textContent = isDelivery
        ? 'Pay cash or UPI to the rider when your order arrives.'
        : 'Pay at the counter (cash, UPI or card) when you collect your order.';
    renderRewardChips();
    renderClaimedCouponChips();
}

function setLocStatus(msg, bad = false) {
    const el = $('coLocStatus'); if (!el) return;
    el.textContent = msg; el.classList.toggle('co-error', bad);
}

/** Has the location explainer been shown for this outlet? */
function locExplainerSeen() {
    try { return localStorage.getItem(LOC_STORAGE_KEY + '_seen') === '1'; } catch (e) { return false; }
}
function markLocExplainerSeen() {
    try { localStorage.setItem(LOC_STORAGE_KEY + '_seen', '1'); } catch (e) { /* ignore */ }
}

function showLocExplainer() {
    const overlay = $('locDialogOverlay');
    if (!overlay) return;
    overlay.classList.remove('hidden');
    document.body.classList.add('loc-dialog-open');
}

function hideLocExplainer() {
    const overlay = $('locDialogOverlay');
    if (!overlay) return;
    overlay.classList.add('hidden');
    document.body.classList.remove('loc-dialog-open');
}

function requestLocation() {
    if (!navigator.geolocation) {
        S.locPerm = 'unsupported';
        setLocStatus('Location is not supported on this device.', true);
        render();
        return;
    }

    // First time: show explainer dialog, then request on "Share Location".
    if (!locExplainerSeen()) {
        showLocExplainer();
        $('btnLocAllow')?.addEventListener('click', () => {
            hideLocExplainer();
            markLocExplainerSeen();
            doRequestLocation();
        }, { once: true });
        $('btnLocSkip')?.addEventListener('click', () => {
            hideLocExplainer();
            markLocExplainerSeen();
            S.locPerm = 'denied';
            setLocStatus('Location skipped — enter your address manually for delivery.', true);
            render();
        }, { once: true });
        return;
    }

    doRequestLocation();
}

function doRequestLocation() {
    setLocStatus('Finding your location…');
    navigator.geolocation.getCurrentPosition((pos) => {
        S.location = { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy || null };
        S.locPerm = 'granted';
        S.locAccuracy = pos.coords.accuracy || null;
        // Persist for reuse across refreshes.
        try {
            localStorage.setItem(LOC_STORAGE_KEY, JSON.stringify({
                lat: S.location.lat, lng: S.location.lng, accuracy: S.locAccuracy,
            }));
        } catch (e) { /* storage unavailable */ }
        setLocStatus('Location shared ✓ (' + Math.round(S.locAccuracy || 0) + 'm accuracy)');
        render();
    }, (err) => {
        S.locPerm = err.code === 1 ? 'denied' : 'error';
        if (err.code === 1) {
            setLocStatus('Location permission denied. Enter your address manually, or tap Share my location to retry.', true);
        } else {
            setLocStatus('Could not get your location. Try again.', true);
        }
        render();
    }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
}

async function applyCode() {
    const input = $('coDiscountInput'); if (!input) return;
    const msg = $('coDiscountMsg');
    const show = (t, bad) => { msg.textContent = t; msg.classList.remove('hidden'); msg.classList.toggle('co-error', !!bad); };
    if (S.discount) { S.discount = null; input.value = ''; input.disabled = false; msg.classList.add('hidden'); $('btnCoApply').textContent = 'Apply'; render(); return; }
    const code = input.value.trim();
    if (!code) { show('Enter a code', true); return; }
    // Coupons only: loyalty rewards are applied with the chips above, so the
    // app never asks the customer to type a reward code.
    const hit = await validateCoupon(code, cartSubtotal());
    if (!hit) { show('Invalid or expired code', true); return; }
    S.discount = hit; input.disabled = true; $('btnCoApply').textContent = 'Remove';
    render(); show(`${hit.name || hit.couponCode} applied: -${UI.fmtMoney(hit.amount)}`);
}

// ── place order ───────────────────────────────────────────────────
async function placeOrder() {
    if (S.placing) return;
    if (cartIsEmpty()) { UI.showToast('Your cart is empty', 'error'); return; }
    const name = ($('coName').value || '').trim();
    const phone = ($('coPhone').value || '').replace(/\D/g, '').slice(-10);
    const address = ($('coAddress').value || '').trim();
    const note = ($('coNote').value || '').trim();
    if (!name) { UI.showToast('Please enter your name', 'error'); return; }
    if (!/^[6-9]\d{9}$/.test(phone)) { UI.showToast('Please enter a valid 10-digit mobile number', 'error'); return; }
    if (S.mode === 'delivery') {
        if (!S.location) {
            if (S.locPerm === 'denied' || S.locPerm === 'unsupported') {
                // Manual address fallback: user denied location or browser doesn't support it.
                // Address is still required.
                if (!address) { UI.showToast('Please enter your delivery address', 'error'); return; }
            } else {
                // User hasn't decided yet — ask for location.
                requestLocation(); return;
            }
        } else {
            const { inRange } = currentFee();
            if (!inRange) {
                UI.showToast('Delivery is not available at your location (outside delivery area).', 'error');
                return;
            }
        }
        if (!address) { UI.showToast('Please enter your delivery address', 'error'); return; }
    }
    S.placing = true;
    const btn = $('btnCoPlace'); btn.disabled = true; btn.textContent = 'Placing your order…';
    try {
        await assertOutletEnabled();
        // Same wallet gate as the QR menu: an empty prepaid wallet pauses online
        // ordering (browsing the menu and history keep working).
        await assertWalletGate();
        const user = await ensureAnonAuth();
        const orderId = await generateOrderId();
        const { distanceKm } = currentFee();
        const totals = currentTotals();
        const order = buildAppOrder({
            orderId, mode: S.mode, cartLines: Object.values(Cart.lines), name, phone, address,
            location: S.location, distanceKm, note, totals, discount: S.discount, reward: S.reward,
            appUid: user.uid, business: BUSINESS_ID, outlet: OUTLET,
        });
        // Activated outlets require a private billing intent in RTDB Rules.
        // A temporary endpoint outage must not block legacy outlets.
        await fetch('https://us-central1-foodhubbie-10.cloudfunctions.net/prepareAppCheckoutBilling', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await user.getIdToken() },
            body: JSON.stringify({ businessId: BUSINESS_ID, outletId: OUTLET, orderId }),
            signal: AbortSignal.timeout(5000),
        }).catch(() => null);
        await set(outletRef(`orders/${orderId}`), order);
        rememberIdentity(name, phone);
        // History entry for the Orders / Payments tabs (the bot keeps it in sync afterwards).
        await writeCustomerOrder({
            orderId, outlet: OUTLET, business: BUSINESS_ID, customerPhone: phone, customerName: name,
            status: 'Placed', total: totals.total, createdAt: Date.now(), source: 'APP', paymentStatus: 'Pending',
            itemCount: order.items.length,
            itemsSummary: order.items.slice(0, 6).map(i => ({ name: i.name, qty: i.quantity })),
            orderMode: order.orderMode,
        });
        clearCart();
        S.discount = null; S.reward = null;
        UI.showToast(`Order placed! Total ${UI.fmtMoney(totals.total)}`, 'success');
        if (S.onPlaced) S.onPlaced(orderId);
    } catch (e) {
        console.error('[AppCheckout] failed', e);
        UI.showToast(e && e.code === 'OUTLET_DISABLED' ? 'This restaurant is not taking orders right now.' : e && e.code === 'WALLET_CLOSED' ? 'Ordering is temporarily unavailable. Please try again later or call the restaurant.' : 'Could not place your order — please try again.', 'error');
    } finally {
        S.placing = false;
        render();
    }
}

// ── cancel (customer) ─────────────────────────────────────────────
// Allowed by the rules only for the same device's anonymous uid and only while
// the order is still 'Placed' (before the restaurant confirms it).
export async function cancelAppOrder(orderId) {
    const id = String(orderId || '');
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) return false;
    await ensureAnonAuth();
    await set(outletRef(`orders/${id}/status`), 'Cancelled');
    const p = getProfile();
    if (p && p.phone) await set(outletRef(`customers/${p.phone}/orders/${id}/status`), 'Cancelled').catch(() => {});
    return true;
}

// ── wiring ────────────────────────────────────────────────────────
let _wired = false;
export async function openCheckout() {
    const p = getProfile();
    if (p) {
        if (!$('coName').value) $('coName').value = p.name && p.name !== 'Guest' ? p.name : '';
        if (!$('coPhone').value) $('coPhone').value = p.phone || '';
    }
    if (!S.ready) { try { await loadSettings(); } catch (e) { console.warn('[AppCheckout] settings failed', e); } }
    S.discount = null; S.reward = null;
    const inp = $('coDiscountInput'); if (inp) { inp.value = ''; inp.disabled = false; }
    $('btnCoApply').textContent = 'Apply'; $('coDiscountMsg')?.classList.add('hidden');
    // Loyalty config first: the tender preview must use the same caps the bot
    // applies, even when the customer never opened the Account tab.
    await loadLoyaltyConfig();
    await loadRewards();
    await loadClaimedCouponsForCheckout();
    // Restore last-known location from localStorage (per outlet).
    try {
        const raw = localStorage.getItem(LOC_STORAGE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            const loc = parsed && parsed.lat != null && parsed.lng != null ? { lat: Number(parsed.lat), lng: Number(parsed.lng), accuracy: parsed.accuracy || null } : null;
            if (loc) S.location = loc;
        }
    } catch (e) { /* storage unavailable — skip restore */ }
    render();
    UI.showScreen('screenCheckout');
}

export function initAppCheckout({ onPlaced, onBack } = {}) {
    S.onPlaced = onPlaced || null;
    if (_wired) return; _wired = true;
    document.querySelectorAll('[data-co-mode]').forEach(b => b.addEventListener('click', () => { S.mode = b.dataset.coMode === 'pickup' ? 'pickup' : 'delivery'; render(); }));
    $('btnCoLocate')?.addEventListener('click', requestLocation);
    $('btnCoApply')?.addEventListener('click', () => applyCode().catch(() => UI.showToast('Could not check that code', 'error')));
    $('coRewardChips')?.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-reward-key]');
        if (chip) toggleReward(chip.dataset.rewardKey);
    });
    $('coClaimedCouponChips')?.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-coupon-id]');
        if (chip) toggleClaimedCoupon(chip.dataset.couponId);
    });
    // Rewards belong to the phone: refresh the chips when it changes.
    $('coPhone')?.addEventListener('change', () => {
        loadRewards().then(() => { if (S.ready) render(); }).catch(() => {});
        loadClaimedCouponsForCheckout().then(() => { if (S.ready) render(); }).catch(() => {});
    });
    $('btnCoPlace')?.addEventListener('click', placeOrder);
    $('btnCoBack')?.addEventListener('click', () => { if (onBack) onBack(); });
}
