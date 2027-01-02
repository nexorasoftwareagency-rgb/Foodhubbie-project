import { syncAttention, orderAttention } from './dashboard-attention.js';
import { kitchenQueue } from '../kitchen-queue.js';
/**
 * FoodHubbie ERP | ORDERS FEATURE
 * Handles real-time order synchronization, rendering, and status updates.
 */

import { auth, db, Outlet, tenantRef, serverTimestamp, ref, get, set, update, query, orderByChild, orderByKey, equalTo, limitToLast, startAt, endAt, endBefore, onValue, onChildAdded, onChildChanged } from '../firebase.js';
import { confirmPlanUsage } from './plan-usage.js';
import { state } from '../state.js';
import { escapeHtml, showToast, playNotificationSound, startContinuousSound, stopContinuousSound, syncAppBadge, logAudit, calculateDistance, getFeeFromSlabs, addRiderNotification, getISTDateString, getSkeletonRows, formatOrderId } from '../utils.js';
import { freshPlacedOrder, showOrderCard, dismissOrderCard, addNotification, highlightOrder } from './notifications.js';
import { showPaymentPicker } from '../ui-utils.js';
import { autoDeductStock } from './inventory.js';
import { logger } from '../utils/logger.js';
import { renderPayments } from './payments.js';
import { loadLucide } from '../ui.js';

const RIDER_STALE_MS = 5 * 60 * 1000;

function _normalizeItems(o) {
    if (o.normalizedItems) return o.normalizedItems;
    if (Array.isArray(o.cart)) return o.cart;
    if (o.items) return Array.isArray(o.items) ? o.items : Object.values(o.items);
    if (o.item) return [{ name: o.item, size: o.size || 'Regular', addon: o.addon || 'None', qty: o.quantity || 1, price: o.price || o.total || 0 }];
    return [];
}

function isRiderFresh(r) {
    if (!r) return false;
    if (r.status === "On Delivery") return true;
    if (r.status !== "Online") return false;
    const ts = r.lastSeen || r.location?.ts || 0;
    return ts && (Date.now() - ts) < RIDER_STALE_MS;
}


/**
 * STATUS WORKFLOW CONFIGURATION
 */
export const STATUS_SEQUENCES = {
    'Online': ["Placed", "Confirmed", "Ready", "Arriving at Restaurant", "Arrived at Restaurant", "Picked Up", "Out for Delivery", "Reached Drop Location", "Delivered"],
    'Dine-in': ["Placed", "Confirmed", "Ready", "Served"],
    // Restaurant-app pickup: no rider. "Served" = handed over to the customer (payment collected then).
    'Pickup': ["Placed", "Confirmed", "Ready", "Served"],
    'Default': ["Placed", "Confirmed", "Ready", "Arriving at Restaurant", "Arrived at Restaurant", "Picked Up", "Out for Delivery", "Reached Drop Location", "Delivered"]
};
// Order callback storage for safe detachment
let _ordersUnsub = null;
let _ordersChildUnsub = null;
let _ordersChangedUnsub = null;

export function initRealtimeListeners() {
    syncAttention();
    if (_ordersUnsub) { _ordersUnsub(); _ordersUnsub = null; }
    if (_ordersChildUnsub) { _ordersChildUnsub(); _ordersChildUnsub = null; }
    if (_ordersChangedUnsub) { _ordersChangedUnsub(); _ordersChangedUnsub = null; }

    // Show skeleton while data loads
    ['ordersTable','ordersTableFull','payDataTableBody'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.innerHTML = getSkeletonRows(5, 7);
    });

    let firstLoad = true;
    const loadTime = Date.now();
    const currentOrdersRef = Outlet.ref("orders");

    _ordersChildUnsub = onChildAdded(currentOrdersRef, snap => {
        const order = snap.val();
        if (!order) return;
        state.orderStatusSeen.set(snap.key, order.status || '');
        if (firstLoad) return;
        if (freshPlacedOrder(order, loadTime)) {
            showOrderCard(order, snap.key);
            addNotification(`New Order #${formatOrderId(order.orderId || snap.key)}`, `Order for ₹${order.total} is placed.`, 'new', state.currentOutlet, snap.key);
            state.unacknowledgedOrders.add(snap.key);
            syncAppBadge();
            // Update live badge count to match KDS-visible orders
            updateLiveBadge();
            startContinuousSound();
            setTimeout(() => { highlightOrder(snap.key); }, 1000);
        }
    });

    _ordersChangedUnsub = onChildChanged(currentOrdersRef, snap => {
        const order = snap.val();
        if (order) {
            const prevStatus = state.orderStatusSeen.get(snap.key);
            state.orderStatusSeen.set(snap.key, order.status || '');
            // Notify only on a real transition INTO Placed (not edits to an existing Placed order)
            if (!firstLoad && freshPlacedOrder(order, loadTime) && prevStatus !== "Placed" && !state.unacknowledgedOrders.has(snap.key)) {
                showOrderCard(order, snap.key);
                addNotification(`New Order #${formatOrderId(order.orderId || snap.key)}`, `Order for ₹${order.total} is placed.`, 'new', state.currentOutlet, snap.key);
                state.unacknowledgedOrders.add(snap.key);
                syncAppBadge();
                // Update live badge count to match KDS-visible orders
                updateLiveBadge();
                startContinuousSound();
                setTimeout(() => { highlightOrder(snap.key); }, 1000);
            }
            // Stop continuous sound when order is no longer "Placed"
            if (order.status !== "Placed") {
                dismissOrderCard(snap.key);
                state.unacknowledgedOrders.delete(snap.key);
                syncAppBadge();
                if (state.unacknowledgedOrders.size === 0) {
                    stopContinuousSound();
                }
            }
            if (!firstLoad) orderAttention(snap.key, order, prevStatus);
            // Notify only on a real transition INTO Delivered (not edits to an existing Delivered order)
            if (order.status === "Delivered" && prevStatus !== "Delivered") {
                addNotification(`Order Delivered (#${formatOrderId(order.orderId || snap.key)})`, `Customer: ${order.customerName || 'Walk-in'} • ₹${order.total}`, 'delivered', state.currentOutlet, snap.key);
            }
        }
    });

    const fromDate = document.getElementById("orderFrom")?.value;
    const toDate = document.getElementById("orderTo")?.value;

    let ordersRef;
    try {
        ordersRef = Outlet.ref("orders");
        if (!ordersRef) throw new Error("Could not resolve orders reference");
    } catch (err) {
        console.error("[Orders] Fatal: Failed to initialize orders reference:", err);
        return;
    }

    console.log(`[Orders] Initializing listeners for: ${ordersRef} (Filter: ${fromDate || 'ALL'} to ${toDate || 'ALL'})`);

    _ordersUnsub = onValue(buildOrdersQuery(ordersRef, fromDate, toDate, 500), snap => {
        firstLoad = false;
        console.log(`[Orders] Received snapshot: ${Object.keys(snap.val() || {}).length} orders at ${ordersRef}`);
        state.lastOrdersSnap = snap;
        if (window._renderDebounce) clearTimeout(window._renderDebounce);
        window._renderDebounce = setTimeout(() => {
            renderOrders(snap);
        }, 120);
    }, err => {
        console.error("[Orders] Firebase Read Error:", err);
        showToast("Error loading orders: " + err.message, "error");
        ['ordersTable','ordersTableFull'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.innerHTML = '<tr><td colspan="7" class="empty-state-cell"><div class="empty-state"><i data-lucide="alert-circle"></i><p>Failed to load</p><span>Check Firebase rules or network connection</span></div></td></tr>';
        });
        if (window.lucide) window.lucide.createIcons();
    });

    // Live orders are populated from the main _ordersUnsub listener
    // by filtering for live statuses in renderOrders(). No separate listener needed.
}

function buildOrdersQuery(ordersRef, fromDate, toDate, limit) {
    if (fromDate && toDate) {
        const d1 = new Date(fromDate);
        const d2 = new Date(toDate);
        if (isNaN(d1.getTime()) || isNaN(d2.getTime())) {
            return query(ordersRef, orderByChild("createdAt"), limitToLast(limit));
        }
        const qStart = new Date(d1); qStart.setDate(qStart.getDate() - 1);
        const qEnd = new Date(d2); qEnd.setDate(qEnd.getDate() + 1);
        return query(ordersRef, orderByChild("createdAt"),
            startAt(`${qStart.toISOString().split('T')[0]}T00:00:00.000Z`),
            endAt(`${qEnd.toISOString().split('T')[0]}T23:59:59.999Z`),
            limitToLast(limit));
    }
    return query(ordersRef, orderByChild("createdAt"), limitToLast(limit));
}

export function cleanupOrders() {
    syncAttention(true);
    console.log("[Orders] Detaching listeners...");
    if (_ordersUnsub) { _ordersUnsub(); _ordersUnsub = null; }
    if (_ordersChildUnsub) { _ordersChildUnsub(); _ordersChildUnsub = null; }
    if (_ordersChangedUnsub) { _ordersChangedUnsub(); _ordersChangedUnsub = null; }
}

/**
 * LOAD MORE ORDERS (Cursor-Based Pagination)
 * Fetches the next page of older orders using endBefore cursor.
 */
export function loadMoreOrders() {
    if (state.ordersPageLoading || !state.hasMoreOrders) return;
    loadOrdersPage(false);
}

const PAGE_SIZE = 50;

/**
 * Load a page of orders for the Orders tab using cursor-based pagination.
 * @param {boolean} reset - If true, clears pagination state and loads the first page.
 */
export function loadOrdersPage(reset = false) {
    if (state.ordersPageLoading && !reset) return;
    state.ordersPageLoading = true;
    logger.info('ORDERS', `Loading orders page (reset=${reset})`);

    if (reset) {
        state.ordersPageData = [];
        state.ordersPageCursor = null;
        state.ordersLoadedKeys = new Set();
        state.hasMoreOrders = true;
    }

    const fromDate = document.getElementById("orderFrom")?.value;
    const toDate = document.getElementById("orderTo")?.value;
    const ordersRef = Outlet.ref("orders");

    const DATERANGE_LIMIT = 200;

    let queryRef;
    if (fromDate && toDate) {
        // Date-filtered: use createdAt ordering with a limit for safety
        const d1 = new Date(fromDate);
        const d2 = new Date(toDate);
        if (!isNaN(d1.getTime()) && !isNaN(d2.getTime())) {
            const qStart = new Date(d1); qStart.setDate(qStart.getDate() - 1);
            const qEnd = new Date(d2); qEnd.setDate(qEnd.getDate() + 1);
            queryRef = query(ordersRef, orderByChild("createdAt"),
                startAt(`${qStart.toISOString().split('T')[0]}T00:00:00.000Z`),
                endAt(`${qEnd.toISOString().split('T')[0]}T23:59:59.999Z`),
                limitToLast(DATERANGE_LIMIT));
        } else {
            queryRef = query(ordersRef, orderByKey(), limitToLast(PAGE_SIZE));
        }
    } else {
        // No date filter: cursor-based pagination via push keys
        if (reset) {
            queryRef = query(ordersRef, orderByKey(), limitToLast(PAGE_SIZE));
        } else if (state.ordersPageCursor) {
            queryRef = query(ordersRef, orderByKey(), endBefore(state.ordersPageCursor), limitToLast(PAGE_SIZE));
        } else {
            queryRef = query(ordersRef, orderByKey(), limitToLast(PAGE_SIZE));
        }
    }

    const loadLabel = reset ? 'Initial' : 'Next';
    console.log(`[Orders] ${loadLabel} page load (cursor: ${state.ordersPageCursor || 'none'})`);

    get(queryRef).then(snap => {
        if (!snap.exists() || !snap.val()) {
            state.hasMoreOrders = false;
            state.ordersPageLoading = false;
            renderOrders(null);
            return;
        }

        const entries = [];
        snap.forEach(child => {
            const key = child.key;
            if (!state.ordersLoadedKeys.has(key)) {
                state.ordersLoadedKeys.add(key);
                entries.push({ id: key, ...child.val() });
            }
        });

        if (entries.length === 0 && !reset) {
            state.hasMoreOrders = false;
            state.ordersPageLoading = false;
            renderOrders(null);
            return;
        }

        // For date-filtered queries, store all results (capped at DATERANGE_LIMIT)
        if (fromDate && toDate) {
            const seen = new Map();
            // Keep existing entries first
            state.ordersPageData.forEach(o => seen.set(o.id, o));
            // Merge new entries (newer ones overwrite on conflict)
            entries.forEach(o => seen.set(o.id, o));
            state.ordersPageData = Array.from(seen.values());
            // No more server-side pages — all data loaded within the range+limit
            state.ordersPageCursor = null;
            state.hasMoreOrders = false;
        } else {
            // Cursor-based: update cursor to the earliest (first) key in this batch
            // Firebase returns entries in ascending key order with limitToLast,
            // so the first entry is the oldest in this batch
            const keys = entries.map(e => e.id);
            state.ordersPageCursor = keys[0]; // oldest key = cursor for next page

            // Append to existing data (newest entries are appended at end after sort)
            state.ordersPageData = [...state.ordersPageData, ...entries];

            // If fewer than PAGE_SIZE results, no more on server
            if (entries.length < PAGE_SIZE) {
                state.hasMoreOrders = false;
            } else {
                state.hasMoreOrders = true;
            }
        }

        state.ordersPageLoading = false;
        renderOrders(null);
    }).catch(err => {
        console.error("[Orders] Page load error:", err);
        state.ordersPageLoading = false;
        showToast("Error loading more orders: " + err.message, "error");
    });
}

/**
 * GET STATUS OPTIONS
 * Filters available status transitions based on current status
 */
function getStatusOptions(currentStatus, type = 'Online') {
    if (['Delivered', 'Served', 'Cancelled', 'Refunded'].includes(currentStatus)) {
        return [];
    }
    const sequence = STATUS_SEQUENCES[type] || STATUS_SEQUENCES['Default'];
    const currentLevel = sequence.indexOf(currentStatus);
    const options = [];

    const nextStep = (currentLevel !== -1) ? sequence[currentLevel + 1] : sequence[0];
    if (nextStep && nextStep !== currentStatus) {
        options.push({ value: nextStep, label: nextStep });
    }

    options.push({ value: "Cancelled", label: "Cancel" });

    return options;
}

// Orders with a line the menu could not verify (bot sets order.priceReview) get a
// visible chip so staff check the price before preparing.
function priceReviewChip(order) {
    const r = order && order.priceReview;
    if (!r || !Array.isArray(r.lines) || !r.lines.length) return '';
    const names = r.lines.map(n => String(n)).join(', ');
    return `<span class="status-badge status-pending-payment" title="${escapeHtml('Not on the menu / unverified: ' + names + ' (customer price Rs ' + (Number(r.unverifiedAmount) || 0) + ')')}">⚠ Check prices</span> `;
}

function renderStatusDropdown(currentStatus, type, orderId, order) {
    return priceReviewChip(order) + renderStatusDropdownCore(currentStatus, type, orderId, order);
}

function renderStatusDropdownCore(currentStatus, type, orderId, order) {
    const options = getStatusOptions(currentStatus, type);
    if (options.length === 0) {
        const badge = `<span class="status-badge status-${(currentStatus||'').toLowerCase()}">${currentStatus}</span>`;
        if (currentStatus === 'Served' && order) {
            const isPaid = order.paymentStatus === 'Paid' || order.paidAt;
            const payBadge = isPaid
                ? `<span class="status-badge status-paid"><i data-lucide="check-circle" style="width:11px;height:11px;vertical-align:-2px;"></i> Paid</span>`
                : `<span class="status-badge status-pending-payment">Pending Payment <i data-lucide="clock" style="width:11px;height:11px;vertical-align:-2px;"></i></span>`;
            return `${badge} ${payBadge}`;
        }
        return badge;
    }
    const optionsHtml = options.map(o => {
        const cls = o.value === 'Cancelled' ? 'status-opt-cancel' : 'status-opt-next';
        return `<div class="status-opt ${cls}" data-val="${o.value}" data-action="pickStatus" data-id="${orderId}">${o.label}</div>`;
    }).join('');
    return `<div class="status-dropdown" data-order-id="${orderId}">
        <button class="status-dropdown-trigger" data-action="toggleStatus" data-id="${orderId}">${currentStatus} ▾</button>
        <div class="status-dropdown-menu">${optionsHtml}</div>
    </div>`;
}

/**
 * OPTIMISTIC APPLY
 * Flip an order's row instantly (before the write round-trip) by patching
 * every local copy and re-rendering without the listener snapshot. The
 * server echo (renderOrders with snap) is the source of truth; callers get
 * a revert() to run in their catch.
 * ponytail: an unrelated snapshot landing mid-write can flash the old value
 * for one frame — settle-flagging until ack if that ever shows in practice.
 */
function optimisticApply(id, fields) {
    const copies = [state.ordersMap.get(id),
        state.ordersPageData.find(o => o.id === id)].filter(Boolean);
    const prev = copies.map(o => ({ o, snap: { ...o } }));
    copies.forEach(o => Object.assign(o, fields));
    renderOrders(null);
    return () => {
        prev.forEach(({ o, snap }) => {
            Object.keys(fields).forEach(k => { if (!(k in snap)) delete o[k]; });
            Object.assign(o, snap);
        });
        renderOrders(null);
    };
}

/**
 * RENDER ORDERS
 */
export async function renderOrders(snap) {
    const activeTab = state.currentActiveTab || 'dashboard';
    const containers = {
        'dashboard': document.getElementById('ordersTable'),
        'orders': document.getElementById('ordersTableFull'),
        'payments': document.getElementById('payDataTableBody')
    };

    console.log(`[Orders] Rendering started for tab: ${activeTab}. Snap: ${snap ? 'Yes' : 'No'}. Map: ${state.ordersMap.size}`);

    // Update global maps
    if (snap) {
        const fromDate = document.getElementById("orderFrom")?.value;
        const toDate = document.getElementById("orderTo")?.value;

        state.ordersMap.clear();
        const _seen = new Set();
        snap.forEach(child => {
            const o = child.val();
            if (!o) return;

            // Strict IST Date filtering for History/Payments tabs
            if (activeTab === 'orders' || activeTab === 'payments') {
                if (fromDate && toDate) {
                    const dateStr = getISTDateString(o.createdAt);
                    if (dateStr < fromDate || dateStr > toDate) return;
                }
            }

            state.ordersMap.set(child.key, o);
            _seen.add(child.key);
        });

        // Keep paginated data in sync with live snap — merge updates into ordersPageData
        if (activeTab === 'orders' && state.ordersPageData.length > 0) {
            state.ordersPageData.forEach((o, i) => { if (_seen.has(o.id) && state.ordersMap.has(o.id)) state.ordersPageData[i] = { id: o.id, ...state.ordersMap.get(o.id) }; });
            const existing = new Set(state.ordersPageData.map(o => o.id));
            state.ordersMap.forEach((o, key) => { if (!existing.has(key)) state.ordersPageData.unshift({ id: key, ...o }); });
        }

        // Boot seed: ordersMap now reflects the server snapshot — refresh the
        // app-icon badge so Placed orders surviving a reload count too.
        syncAppBadge();
    }

    // Decide which data source to use
    let ordersToProcess = [];
    if (activeTab === 'orders') {
        // Use paginated data for orders tab (now live-merged)
        ordersToProcess = state.ordersPageData;
    } else {
        // Kitchen tab (id 'live') shows the KDS, so its orders feed nothing
        // here — ordersMap is still handed over and the row loop returns
        // immediately for it.
        ordersToProcess = Array.from(state.ordersMap.entries()).map(([id, o]) => ({ ...o, id }));
    }

    const allOrders = ordersToProcess;

    const fromDate = document.getElementById('orderFrom')?.value;
    const toDate = document.getElementById('orderTo')?.value;

    const sortedOrders = [...allOrders].filter(o => {
        // Live tab should ALWAYS show its orders regardless of date range
        if (activeTab === 'live') return true;
        
        if (!fromDate || !toDate) return true;
        const d = o.createdAt ? new Date(o.createdAt) : null;
        const oDate = (d && !isNaN(d.getTime())) ? getISTDateString(o.createdAt) : null;
        return oDate && oDate >= fromDate && oDate <= toDate;
    }).sort((a, b) => {
        const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        return timeB - timeA;
    });

    // Update Dashboard Elements using snapshot data (not paginated).
    // Use ordersMap which is populated from the latest onValue snapshot.
    if (activeTab === 'dashboard') {
        const snapshotOrders = Array.from(state.ordersMap.entries()).map(([id, o]) => ({ ...o, id }));
        updateDashboardStats(snapshotOrders);
        renderPriorityOrders(snapshotOrders);
        renderTopItems(snapshotOrders);
        renderTopCustomers(snapshotOrders);
    }

    // PAYMENTS TAB: Delegate to payments module
    if (activeTab === 'payments') {
        renderPayments(sortedOrders);
        return;
    }

    // Clear active container only
    if (containers[activeTab]) containers[activeTab].innerHTML = "";

    // Performance Optimization: Cleanup listeners once, not per item
    if (state._activeListeners) {
        state._activeListeners.forEach(l => {
            if (typeof l === 'function') l();
            else if (l && l.off) l.off();
        });
        state._activeListeners = [];
    }

    // Create fragments for each container to avoid reflows
    const fragments = {
        'dashboard': document.createDocumentFragment(),
        'orders': document.createDocumentFragment(),
        'payments': document.createDocumentFragment()
    };

    // For orders tab with no rows to show (nothing loaded, or date filter excluded all), show loading/empty state
    if (activeTab === 'orders' && sortedOrders.length === 0 && containers['orders']) {
        if (state.ordersPageLoading) {
            containers['orders'].innerHTML = '<tr><td colspan="7"><div class="flex-center p-20"><div class="spinner"></div><span class="text-muted ml-10">Loading orders...</span></div></td></tr>';
        } else {
            const _from = document.getElementById('orderFrom')?.value;
            const _to = document.getElementById('orderTo')?.value;
            const _emptyMsg = (_from && _to)
                ? `<p>No orders in date range</p><span>${_from} to ${_to}</span>`
                : '<p>No orders yet</p><span>New orders will appear here in real-time</span>';
            containers['orders'].innerHTML = `<tr><td colspan="7" class="empty-state-cell"><div class="empty-state"><i data-lucide="inbox"></i>${_emptyMsg}</div></td></tr>`;
            await loadLucide();
            window.lucide.createIcons();
        }
    }

    // Empty state for dashboard tab
    if (activeTab === 'dashboard' && sortedOrders.length === 0 && containers['dashboard']) {
        containers['dashboard'].innerHTML = '<tr><td colspan="8" class="empty-state-cell"><div class="empty-state"><i data-lucide="layout-dashboard"></i><p>No orders yet</p><span>Orders will appear here in real-time</span></div></td></tr>';
        await loadLucide();
        window.lucide.createIcons();
    }

    sortedOrders.forEach(o => {
        // Kitchen tab (id 'live') shows the KDS — the live-orders table it used
        // to render into was removed (e4f0b0b), so no table rows are built.
        if (activeTab === 'live') return;
        const id = o.id;
        let items = _normalizeItems(o);
        o.normalizedItems = items;

        const tr = document.createElement('tr');
        tr.id = `row-${id}`;
        tr.className = "premium-row-v4";
        tr.tabIndex = 0;
        tr.onclick = (e) => {
            if (!e.target.closest('button, select, a, [data-action]')) {
                openOrderDrawer(id);
            }
        };
        
        const safeOrderId = escapeHtml(formatOrderId(o.orderId || id));
        const safeCustomerName = escapeHtml(o.customerName || "Customer");
        const safeStatus = escapeHtml(o.status || "Unknown");
        const safeStatusClass = safeStatus.replace(/ /g, '');
        const truncatedAddress = o.address ? (o.address.length > 30 ? o.address.substring(0, 30) + "..." : o.address) : (o.type || 'Walk-in');

        if (activeTab === 'dashboard') {
            const itemSummary = items.length > 0 ? `${items.length} Items` : "No Items";
            const onlineRiders = (state.ridersList || []).filter(r => isRiderFresh(r));
            const riderOptions = onlineRiders.map(r => `
                <option value="${r.id}" ${o.riderId === r.id ? 'selected' : ''}>${escapeHtml(r.name)}</option>
            `).join('');

            tr.innerHTML = `
                <td data-label="Order">
                    <div class="identity-chip-v4">
                        <div class="kpi-icon-box ${o.type === 'Online' ? 'blue' : 'orange'}" style="width:32px; height:32px; font-size:14px;">
                            <i data-lucide="${o.type === 'Online' ? 'globe' : 'store'}"></i>
                        </div>
                        <div class="identity-info-v4">
                            <span class="name">#${safeOrderId}</span>
                            <span class="sub">${escapeHtml(o.type || 'Online')}</span>
                        </div>
                    </div>
                </td>
                <td data-label="Customer">
                    <div class="identity-info-v4">
                        <span class="name">${safeCustomerName}</span>
                        <span class="sub">${escapeHtml(o.phone || 'Guest')}</span>
                    </div>
                </td>
                <td data-label="Details">
                    <div class="flex-row flex-center flex-gap-6">
                        <span class="font-600 fs-13">${itemSummary}</span>
                        <span class="text-muted-small">·</span>
                        <span class="text-muted-small">${escapeHtml(truncatedAddress)}</span>
                    </div>
                </td>
                <td data-label="Total">
                    <span class="font-bold color-primary fs-15">₹${escapeHtml(o.total || '0')}</span>
                </td>
                <td data-label="Payment">
                    <div class="badge-payment-v4" data-method="${escapeHtml((o.paymentMethod || '---').toLowerCase())}">
                        <i data-lucide="${(o.paymentMethod || '').toLowerCase() === 'cash' ? 'banknote' : (o.paymentMethod || '').toLowerCase() === 'upi' ? 'smartphone' : 'credit-card'}" style="width:12px;height:12px;"></i>
                        <span>${escapeHtml(o.paymentMethod || '---')}</span>
                    </div>
                </td>
                <td data-label="Status">
                    <span class="status ${safeStatusClass}">${safeStatus}</span>
                </td>
                <td data-label="Rider">
                    <div class="flex-row flex-center flex-gap-8">
                        <i data-lucide="bike" style="width:14px;" class="text-muted"></i>
                        <select data-action="assignRider" data-id="${id}" class="status-select-mini" aria-label="Assign rider" ${(o.type === 'Dine-in' || o.type === 'Pickup') ? 'disabled' : ''}>
                            <option value="">Assign</option>
                            ${riderOptions}
                        </select>
                    </div>
                </td>
                <td data-label="Actions">
                    <div class="action-group-v4">
                        ${renderStatusDropdown(o.status || 'Placed', o.type || 'Online', id, o)}
                        <button data-action="printReceiptById" data-id="${o.orderId || id}" class="btn-action-v4" title="Print Receipt" aria-label="Print Receipt">
                            <i data-lucide="printer"></i>
                        </button>
                    </div>
                </td>
            `;
        } else {
            tr.innerHTML = `

                <td data-label="Order">
                    <div class="identity-chip-v4">
                        <div class="kpi-icon-box" style="width:32px; height:32px; font-size:14px;">
                            <i data-lucide="package"></i>
                        </div>
                        <div class="identity-info-v4">
                            <span class="name">#${safeOrderId}</span>
                            <span class="sub">${new Date(o.createdAt).toLocaleDateString()}</span>
                        </div>
                    </div>
                </td>
                <td data-label="Customer">
                    <div class="identity-info-v4">
                        <span class="name">${safeCustomerName}</span>
                        <div class="action-group-v4 mt-5">
                            <span class="sub">${escapeHtml(o.phone || 'Guest')}</span>
                            ${o.phone ? `<button data-action="chatOnWhatsapp" data-phone="${o.phone}" class="btn-action-v4 success" style="width:20px;height:20px;font-size: 12px;" aria-label="Chat on WhatsApp"><i data-lucide="message-square" style="width:10px;"></i></button>` : ''}
                        </div>
                    </div>
                </td>
                <td data-label="Address">
                    <div class="identity-info-v4">
                        <span class="sub" title="${escapeHtml(o.address || '')}">${escapeHtml(truncatedAddress)}</span>
                        ${(o.locationLink || (o.lat && o.lng)) ? 
                            `<a href="${escapeHtml(o.locationLink || `https://www.google.com/maps?q=${o.lat},${o.lng}`)}" target="_blank" rel="noopener noreferrer" class="link-premium fs-10 font-bold">📍 VIEW MAP</a>` 
                            : ""
                        }
                    </div>
                </td>
                <td data-label="Total">
                    <span class="font-bold color-primary">₹${escapeHtml(o.total || '0')}</span>
                </td>
                <td data-label="Payment">
                    <div class="badge-payment-v4" data-method="${escapeHtml((o.paymentMethod || '---').toLowerCase())}">
                        <i data-lucide="${(o.paymentMethod || '').toLowerCase() === 'cash' ? 'banknote' : (o.paymentMethod || '').toLowerCase() === 'upi' ? 'smartphone' : 'credit-card'}" style="width:12px;height:12px;"></i>
                        <span>${escapeHtml(o.paymentMethod || '---')}</span>
                    </div>
                </td>
                <td data-label="Status">
                    <span class="status ${safeStatusClass}">${safeStatus}</span>
                </td>
                <td data-label="Actions">
                    <div class="action-group-v4">
                        ${renderStatusDropdown(o.status || 'Placed', o.type || 'Online', id, o)}
                        <button data-action="printReceiptById" data-id="${o.orderId || id}" class="btn-action-v4" aria-label="Print Receipt">
                            <i data-lucide="printer"></i>
                        </button>
                    </div>
                </td>
            `;
        }

        if (fragments[activeTab]) fragments[activeTab].appendChild(tr);
    });

    // Bulk append fragments to containers
    Object.keys(containers).forEach(key => {
        if (containers[key] && fragments[key]) {
            containers[key].appendChild(fragments[key]);
        }
    });

    // Add Load More Button for cursor-based pagination
    if (activeTab === 'orders') {
        if (state.hasMoreOrders && state.ordersPageData.length > 0) {
            const fullTable = containers['orders'];
            let footer = document.getElementById('loadMoreContainer');
            if (!footer && fullTable) {
                footer = document.createElement('div');
                footer.id = 'loadMoreContainer';
                footer.className = 'flex-center p-20';
                footer.innerHTML = `<button id="loadMoreOrdersBtn" class="btn-secondary" data-action="loadMoreOrders">Load more orders <span id="loadMoreCount">(${state.ordersPageData.length} loaded)</span></button>`;
                fullTable.parentNode.appendChild(footer);
            }
            const countEl = document.getElementById('loadMoreCount');
            if (countEl) countEl.textContent = `${state.ordersPageData.length} loaded`;
        } else {
            const existingContainer = document.getElementById('loadMoreContainer');
            if (existingContainer) existingContainer.remove();
            const fullTable = containers['orders'];
            let hint = document.getElementById('allOrdersLoadedHint');
            if (state.ordersPageData.length > 0) {
                // Show "all loaded" hint once at the bottom
                if (fullTable && !hint) {
                    hint = document.createElement('div');
                    hint.id = 'allOrdersLoadedHint';
                    hint.className = 'flex-center p-10';
                    fullTable.parentNode.appendChild(hint);
                }
                if (hint) hint.innerHTML = `<span class="text-muted-small">All ${state.ordersPageData.length} orders loaded</span>`;
            } else if (hint) {
                hint.remove();
            }
        }
    }

    const liveBadge = document.getElementById('badge-live');
    if (liveBadge) {
        updateLiveBadge();
    }

    // Refresh icons only for the active container to reduce lag
    await loadLucide();
    if (containers[activeTab]) {
        window.lucide.createIcons({
            nameAttr: 'data-lucide',
            root: containers[activeTab]
        });
    }
}

/**
 * Update the live badge (#badge-live / #badge-live-mobile) from the full
 * orders map, refreshed on every realtime child_added / child_changed so the
 * badge matches the KDS exactly: orders the kitchen can still act on
 * (Placed / Confirmed / Ready) across every channel (Dine-in + WhatsApp /
 * webview / delivery). Served / Delivered / Cancelled / Pending / Walkout
 * never reach the kitchen, so they must not inflate this count. Hoisted to
 * module scope so onChildAdded / onChildChanged can call it without a
 * ReferenceError.
 */
function updateLiveBadge() {
    const liveBadge = document.getElementById('badge-live');
    const liveBadgeMobile = document.getElementById('badge-live-mobile');
    if (!liveBadge && !liveBadgeMobile) return;
    // KDS-visible only: kitchen-active orders across all channels.
    const tickets = Object.fromEntries(state.ordersMap);
    const count = window.__tables?.kitchenCount?.(tickets) ?? kitchenQueue(tickets).active.length;
    [liveBadge, liveBadgeMobile].forEach(el => {
        if (!el) return;
        el.innerText = count;
        if (count > 0) {
            el.classList.remove('hidden');
        } else {
            el.classList.add('hidden');
        }
    });
}

/**
 * DASHBOARD CALCULATIONS
 */

function updateDashboardStats(orders) {
    const today = getISTDateString();
    
    const todayOrders = orders.filter(o => {
        if (!o.createdAt) return false;
        const d = new Date(o.createdAt);
        if (isNaN(d.getTime())) return false;
        const date = getISTDateString(d);
        return date === today;
    });

    const revenue = todayOrders
        .filter(o => ['Delivered', 'Served'].includes(o.status))
        .reduce((sum, o) => sum + (Number(o.total) || 0), 0);

    const activeToday = todayOrders.filter(o => !['Delivered', 'Served', 'Cancelled', 'Refunded'].includes(o.status)).length;
    const pending = todayOrders.filter(o => ["Placed", "Confirmed"].includes(o.status)).length;

    const riders = state.ridersList || [];
    const ridersOnline = riders.filter(r => isRiderFresh(r)).length;

    // Update UI
    const els = {
        'statOrders': activeToday,
        'statPending': pending,
        'statRevenue': `₹${revenue.toLocaleString()}`,
        'statRidersActive': ridersOnline,
        'badgeRevenue': todayOrders.length ? `${todayOrders.length} order${todayOrders.length === 1 ? '' : 's'} today` : 'No orders yet',
        'badgeOrders': 'today',
        'badgePending': pending ? 'awaiting action' : 'clear',
        'badgeRiders': `of ${riders.length}`
    };

    Object.entries(els).forEach(([id, val]) => {
        const el = document.getElementById(id);
        if (el) el.innerText = val;
    });
}

async function renderPriorityOrders(orders) {
    const container = document.getElementById('priorityOrderList');
    if (!container) return;

    // Remove old listener if any and add delegation
    if (!container.dataset.hasListener) {
        container.addEventListener('click', (e) => {
            const card = e.target.closest('.priority-card-v4');
            if (card && card.dataset.orderId) {
                window.openOrderDrawer(card.dataset.orderId);
            }
        });
        container.addEventListener('keydown', e => {
            if (e.target.matches('.priority-card-v4') && ['Enter',' '].includes(e.key)) {
                e.preventDefault();
                e.target.click();
            }
        });
        container.dataset.hasListener = "true";
    }

    // Use the same service window and open-table exceptions as Kitchen.
    const tickets = Object.fromEntries(orders.map(o => [o.id, o]));
    const live = window.__tables?.activeTickets?.(tickets) ?? kitchenQueue(tickets).active;
    const rank = { Placed: 0, Ready: 1, Confirmed: 2 };
    const priority = live.filter(o => !o.training && o.source !== 'TRAINING')
        .sort((a,b) => rank[a.status] - rank[b.status] || a.createdAt - b.createdAt)
        .slice(0, 8);
    document.getElementById('tab-dashboard')?.classList.toggle('fh-service', priority.length > 0);

    if (priority.length === 0) {
        container.innerHTML = `<div class="empty-state-mini"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-3px;margin-right:6px;"><path d="M20 6 9 17l-5-5"/></svg>No active tickets. View all orders for history.</div>`;
        return;
    }

    container.innerHTML = priority.map((o, index) => {
        const id = o.id;
        const status = o.status || "Placed";
        const type = o.type || 'Online';
        const safeStatusClass = status.toLowerCase().replace(/ /g, '');
        const timeStr = o.createdAt ? new Date(o.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : 'Recently';
        
        // Extract items summary
        const items = _normalizeItems(o);
        const itemsSummary = items.length > 0 ? items.map(i => `${i.qty}x ${i.name || i.item}`).join(', ') : "No items";

        return `
            <div class="priority-card-v4 status-${safeStatusClass}" data-order-id="${escapeHtml(id)}" role="button" tabindex="0">
            ${index===0 ? '<strong class="fh-next-order">'+({Placed:'Review new order',Ready:'Check handoff',Confirmed:'Check preparation'})[status]+'</strong>' : ''}
                <div class="header">
                    <span class="order-id">#${formatOrderId(o.orderId || id)}</span>
                    <span class="time">${timeStr}</span>
                </div>
                <div class="cust-info">
                    <div class="identity-info-v4">
                        <span class="name">${escapeHtml(o.customerName || 'Walk-in')}</span>
                        <span class="sub">${escapeHtml(o.phone || 'No Phone')}</span>
                    </div>
                </div>
                <div class="items-summary">${escapeHtml(itemsSummary)}</div>
                <div class="footer">
                    <span class="status-badge-v4 status-${safeStatusClass}">${escapeHtml(status)}</span>
                    <span class="font-bold color-primary">₹${escapeHtml(o.total)}</span>
                </div>
            </div>
        `;
    }).join('');

    await loadLucide();
    window.lucide.createIcons({ root: container });
}

async function renderTopItems(orders) {
    const container = document.getElementById('topItemsList');
    if (!container) return;

    const itemCounts = {};
    orders.forEach(o => {
        const items = _normalizeItems(o);
        items.forEach(item => {
            const name = (item.name && String(item.name).trim()) || (item.item && String(item.item).trim()) || item.sku || item.id;
            if (name) {
                itemCounts[name] = (itemCounts[name] || 0) + (Number(item.qty) || 1);
            }
        });
    });

    const topItems = Object.entries(itemCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5);

    if (topItems.length === 0) {
        container.innerHTML = `<p class="text-muted-small">No sales data yet.</p>`;
        return;
    }

    container.innerHTML = topItems.map(([name, qty], i) => `
        <div class="premium-stat-row">
            <div class="flex-row flex-center">
                <div class="rank-box">#${i+1}</div>
                <div class="info-main">
                    <span class="title">${escapeHtml(name)}</span>
                    ${i === 0 ? '<span class="sub">Best seller</span>' : ''}
                </div>
            </div>
            <div class="value-chip">${qty} SOLD</div>
        </div>
    `).join('');

    await loadLucide();
    window.lucide.createIcons({ root: container });
}

async function renderTopCustomers(orders) {
    const container = document.getElementById('topCustomersList');
    if (!container) return;

    const custData = {};
    orders.forEach(o => {
        const name = o.customerName || "Walk-in";
        const key = name.trim().toLowerCase();
        if (!custData[key]) custData[key] = { name, total: 0, count: 0 };
        custData[key].total += Number(o.total) || 0;
        custData[key].count += 1;
    });

    const topCusts = Object.values(custData)
        .sort((a, b) => b.total - a.total)
        .slice(0, 5);

    if (topCusts.length === 0) {
        container.innerHTML = `<p class="text-muted-small">No customer data yet.</p>`;
        return;
    }

    container.innerHTML = topCusts.map((c, i) => `
        <div class="premium-stat-row">
            <div class="flex-row flex-center">
                <div class="rank-box" style="background: var(--info)">#${i+1}</div>
                <div class="identity-info-v4">
                    <span class="name">${escapeHtml(c.name)}</span>
                    <span class="sub">${c.count} Orders Placed</span>
                </div>
            </div>
            <div class="value-chip success">₹${c.total.toLocaleString()}</div>
        </div>
    `).join('');

    await loadLucide();
    window.lucide.createIcons({ root: container });
}


/**
 * ORDER MANAGEMENT ACTIONS
 */

export async function updateStatus(id, status) {
    if (!id || !status) {
        logger.warn('ORDERS', `updateStatus called with invalid args: id=${id}, status=${status}`);
        return;
    }

    logger.info('ORDERS', `updateStatus requested: ${id} → ${status}`);

    const order = state.ordersMap.get(id);
    if (!order) {
        logger.warn('ORDERS', `Order not found: ${id}`);
        return;
    }

    const currentStatus = order.status || "Placed";
    if (status === currentStatus || currentStatus==='Refunded') return;
    const type = order.type || 'Online';
    const sequence = STATUS_SEQUENCES[type] || STATUS_SEQUENCES['Default'];

    const currentLevel = sequence.indexOf(currentStatus);
    const nextLevel = sequence.indexOf(status);

    // Rule 1: Allow cancellation from any state EXCEPT Delivered or Served
    const isCancelling = status === "Cancelled";
    const canCancel = isCancelling && !["Delivered", "Served"].includes(currentStatus);

    // Release table on cancellation: free the table and close the session
    if (isCancelling && canCancel) {
        try {
            const { Outlet, get, update, set, ref, push } = await import('../firebase.js');
            const orderTableId = order.tableId;
            const orderTableNo = order.tableNo;

            // Find the table by ID or number
            let tableRef = null;
            let tableId = orderTableId;

            if (orderTableId) {
                const tSnap = await get(Outlet.ref(`tables/${orderTableId}`));
                if (tSnap.exists()) {
                    tableRef = Outlet.ref(`tables/${orderTableId}`);
                    tableId = orderTableId;
                }
            }

            // If not found by ID, search by table number
            if (!tableRef && orderTableNo) {
                const tablesSnap = await get(Outlet.ref("tables"));
                const tables = tablesSnap.val() || {};
                const found = Object.entries(tables).find(([id, t]) => t && String(t.number) === String(orderTableNo));
                if (found) {
                    tableId = found[0];
                    tableRef = Outlet.ref(`tables/${tableId}`);
                }
            }

            if (tableRef) {
                await update(tableRef, { status: 'free', currentSession: null, updatedAt: Date.now() });
                logger.firebase('ORDERS', `Table ${orderTableNo || orderTableId} freed on order cancellation`);
            }

            // Close the session if linked
            if (order.sessionId) {
                await set(Outlet.ref(`tableSessions/${order.sessionId}`), {
                    status: 'closed',
                    closedAt: Date.now()
                });
                logger.firebase('ORDERS', `Session ${order.sessionId} closed on order cancellation`);
            }
        } catch (e) {
            logger.warn('ORDERS', 'Table release on cancellation failed: ' + e.message);
            // Non-fatal: order cancellation proceeds
        }
    }

    // Rule 2: Allow ONLY the exact next step in the sequence
    const isNextStep = nextLevel === currentLevel + 1;

    // Rule 3: Allow "Resurrection" from Cancelled to Placed
    const isResurrecting = currentStatus === "Cancelled" && status === "Placed";

    if (!isNextStep && !canCancel && !isResurrecting && status !== currentStatus) {
        if (nextLevel <= currentLevel && nextLevel !== -1 && !isCancelling) {
            showToast(`⚠️ Status Reversal Blocked: Cannot go from ${currentStatus} to ${status}`, "error");
        } else if (isCancelling && ["Delivered", "Served"].includes(currentStatus)) {
            showToast(`⚠️ Cannot cancel an order that is already Served or Delivered`, "error");
        } else {
            const expectedNext = sequence[currentLevel + 1] || "None";
            showToast(`⚠️ Sequence Violation: Next step for ${type} order must be "${expectedNext}" (not "${status}")`, "error");
        }
        
        // Re-render to reset select dropdowns
        renderOrders(state.lastOrdersSnap);
        return;
    }

    // Enforce Rider Assignment for Out for Delivery
    if (status === "Out for Delivery") {
        const orderCheck = state.ordersMap.get(id);
        if (!orderCheck) {
            showToast("⚠️ Order data not found. Refreshing...", "error");
            renderOrders(state.lastOrdersSnap);
            return;
        }
        if (!orderCheck.riderId) {
            showToast("⚠️ Please assign a Rider before marking as Out for Delivery", "error");
            renderOrders(state.lastOrdersSnap);
            return;
        }
    }

    // Fulfilment is independent of collection. Preserve any concurrent payment.
    const paymentStatus = order.paymentStatus || 'Pending';
    let updates = { status };
    if (isResurrecting) {
        let lat = order.lat;
        let lng = order.lng;
        let address = order.address;

        // Fetch from customer if missing
        if ((!lat || !lng) && order.phone && order.phone.length >= 10) {
            try {
                let cleanPhone = String(order.phone).replace(/\D/g, '').slice(-10);
                const custSnap = await get(Outlet.ref(`customers/${cleanPhone}`));
                const c = custSnap.val();
                if (c && c.location && c.location.lat && c.location.lng) {
                    lat = c.location.lat;
                    lng = c.location.lng;
                    address = c.address || address;
                    updates.lat = lat;
                    updates.lng = lng;
                    updates.address = address;
                    showToast("Restored saved customer location.", "info");
                }
            } catch (err) {
                console.error("Failed to load customer loc:", err);
            }
        }

        if (lat && lng) {
            try {
                // Fall back to the CURRENT tenant, never a hardcoded outlet id:
                // a legacy order without `outlet` belongs to whichever outlet
                // this admin is signed into, or its fee math would read
                // another tenant's delivery settings.
                const outletKey = (order.outlet || Outlet.current).toLowerCase();
                const delSnap = await get(tenantRef(outletKey, 'settings/Delivery'));
                const storeSnap = await get(tenantRef(outletKey, 'settings/Store'));
                const delSettings = delSnap.val() || {};
                const storeSettings = storeSnap.val() || {};

                const outletCoords = {
                    lat: parseFloat(storeSettings.lat || 0),
                    lng: parseFloat(storeSettings.lng || 0)
                };

                const dist = outletCoords.lat && outletCoords.lng ? calculateDistance(lat, lng, outletCoords.lat, outletCoords.lng) : 0;
                const fee = dist > 0 ? getFeeFromSlabs(dist, delSettings.slabs || []) : 0;
                
                const subtotal = parseFloat(order.subtotal || order.itemTotal || 0);
                updates.deliveryFee = fee;
                updates.total = subtotal + fee - (order.discount || 0);
                showToast(`Re-calculated delivery fee: ₹${fee} for ${dist.toFixed(1)}km`, "info");
            } catch (err) {
                console.error("Resurrection recalc error:", err);
            }
        }
    }

    // Handle Stock Deduction on Delivered (POS already deducts at sale time; stockDeducted guard prevents double-deduction)
    if (status === "Delivered" && !order.stockDeducted) {
        const items = order.normalizedItems || order.cart || [];
        if (items.length > 0) {
            logger.info('ORDERS', `Auto-deducting stock on Delivered: ${items.length} items`);
            autoDeductStock(items);
            updates.stockDeducted = true;
        }
    }

    // The status transition owns the delivery timestamp: the rider performance
    // report (rider-analytics.js) reads order.deliveredAt to compute delivery
    // minutes. The rider app and the force-deliver path stamp it themselves,
    // so this path must too - serverTimestamp is a sentinel, so it goes to the
    // DB only and never into the optimistic paint (same rule as assignedAt).
    const dbUpdates = status === "Delivered"
        ? { ...updates, deliveredAt: serverTimestamp() }
        : updates;

    // Optimistic: flip the row now; listener echo confirms, catch reverts.
    const revertOptimistic = optimisticApply(id, updates);

    try {
        logger.firebase('ORDERS', `Saving status update: orders/${id} → ${status}`);
        await update(Outlet.ref(`orders/${id}`), dbUpdates);
        if (['Delivered','Served'].includes(status) && paymentStatus === 'Paid' && order.source !== 'POS') void confirmPlanUsage(id);
        logAudit("Orders", `Updated Status: #${formatOrderId(order.orderId || id)} -> ${status}`, id);
        showToast(`Order status updated to ${status}`, "success");
        logger.success('ORDERS', `Status updated: ${id} → ${status}`);
        closeOrderDrawer();

        // Announce status change to screen readers via aria-live region
        const announcer = document.getElementById('statusAnnouncer');
        if (announcer) {
            announcer.textContent = `Order ${escapeHtml(order.orderId || id)} status changed to ${status}`;
            setTimeout(() => { announcer.textContent = ''; }, 1000);
        }
    } catch (e) {
        revertOptimistic();
        logger.error('ORDERS', `Status update failed: ${e.message}`, e);
        showToast("Update failed: " + e.message, "error");
        renderOrders(state.lastOrdersSnap);
    }
}

export async function assignRider(id, riderId) {
    if (!id || !riderId) {
        logger.warn('ORDERS', `assignRider missing args: id=${id}, riderId=${riderId}`);
        return;
    }
    logger.info('ORDERS', `Assigning rider ${riderId} to order ${id}`);
    let revertOptimistic = () => {};
    try {
        const riderSnap = await get(ref(db, `riders/${riderId}`));
        const rider = riderSnap.val();
        if (!rider) throw new Error("Rider not found");

        const order = state.ordersMap.get(id);
        if (!order) {
            logger.warn('ORDERS', `Order data not found: ${id}`);
            showToast("⚠️ Order data not found. Please refresh.", "error");
            return;
        }

        const updateData = {
            riderId: riderId,
            assignedRider: rider.email.toLowerCase(),
            riderName: rider.name,
            riderPhone: rider.phone,
            assignedAt: serverTimestamp()
        };

        // Automate status transition on assignment
        const currentStatus = (order.status || "").toLowerCase();
        if (currentStatus === "placed") {
            updateData.status = "Confirmed";
            updateData.statusUpdatedAt = Date.now();
            
            // Handle Stock Deduction on Auto-Confirmation during Rider Assignment
            if (!order.stockDeducted) {
                const items = order.normalizedItems || order.cart || [];
                if (items.length > 0) {
                    autoDeductStock(items);
                    updateData.stockDeducted = true;
                }
            }
        }

        // Manual assignment only - Rider will handle status advancement via "PICKUP"
        logger.firebase('ORDERS', `Saving rider assignment: orders/${id}`);
        // Optimistic: flip the row now (assignedAt omitted — it's a server
        // timestamp sentinel, echo adds it); catch reverts.
        const { assignedAt: _a, ...optimistic } = updateData;
        revertOptimistic = optimisticApply(id, optimistic);
        await update(Outlet.ref(`orders/${id}`), updateData);
        showToast(`Rider ${rider.name} assigned. Status updated if needed.`, "success");
        
        // Notify Rider (in-app notification; FCM push handled by Cloud Function)
        await addRiderNotification(riderId, "New Order Assigned!", `Order #${formatOrderId(order.orderId || id)} for ₹${order.total} assigned to you.`, 'new');

        logAudit("Orders", `Assigned Rider: ${rider.name} to #${formatOrderId(order.orderId || id)}`, id);
        logger.success('ORDERS', `Rider ${rider.name} assigned to ${id}`);
    } catch (e) {
        revertOptimistic();
        logger.error('ORDERS', `Rider assignment failed: ${e.message}`, e);
        showToast("Assignment failed: " + e.message, "error");
    }
}

async function confirmCollection(order) {
    const gross = Math.round(Number(order.total)*100);
    const reward = Number(order.loyaltyTender?.amountPaise ?? Math.round(Number(order.loyaltyTender?.amount || 0)*100));
    const due = gross - reward;
    if (![gross,reward,due].every(n=>Number.isSafeInteger(n)&&n>=0) ||
        (order.totalDue != null && Math.round(Number(order.totalDue)*100)!==due) ||
        (order.sessionId && (order.tableId || order.source==='QR')) ||
        /cancel|refund|void|walkout/i.test([order.status,order.paymentStatus].join(' ')) ||
        Object.values(order.paymentEntries || {}).some(e=>e.amount>0) || order.paidAt || order.paymentCollected ||
        !['','pending','unpaid'].includes(String(order.paymentStatus||'').toLowerCase())) {
        showToast('Review the payment record or settle this bill in Tables.', 'warning');
        return null;
    }
    return due ? showPaymentPicker((due/100).toFixed(2)) : reward ? 'Loyalty' : 'Covered';
}

export async function markAsPaid(id) {
    const expectedOutlet = Outlet.ref('orders').toString();
    const order = state.ordersMap.get(id);
    if (!order) {
        showToast("Order not found!", "error");
        return;
    }
    if (order.paymentStatus === 'Paid') return;
    const method = await confirmCollection(order);
    if (!method) return;
    try {
        await (await import('./receipt-history.js')).recordOrderPayment(id,order,{ paymentMethod: method, paymentStatus:'Paid', paidAt:serverTimestamp() },expectedOutlet);
        if (['Delivered','Served'].includes(order.status) && order.source !== 'POS') void confirmPlanUsage(id);
        logAudit("Payments", `Marked Order Paid: #${formatOrderId(order.orderId || id)} via ${method}`, id);
        showToast(`Order marked as PAID via ${method}`, "success");
    } catch (e) {
        showToast("Update failed: " + e.message, "error");
    }
}

export async function saveDeliveredOrder(id) {
    const expectedOutlet = Outlet.ref('orders').toString();
    const order = state.ordersMap.get(id);
    if (!order) {
        showToast("Order not found!", "error");
        return;
    }
    if (['Delivered', 'Cancelled', 'Served', 'Refunded'].includes(order.status)) {
        showToast(`Cannot force-deliver: order is already ${order.status}`, "error");
        return;
    }
    const alreadyPaid = order.paymentStatus === 'Paid';
    const method = alreadyPaid ? null : await confirmCollection(order);
    if (!alreadyPaid && !method) return;
    try {
        const changes={status:'Delivered',deliveredAt:serverTimestamp()};
        if (expectedOutlet!==Outlet.ref('orders').toString()) throw Error('Outlet changed');
        if (alreadyPaid) await update(Outlet.ref(`orders/${id}`),changes);
        else await (await import('./receipt-history.js')).recordOrderPayment(id,order,{
            ...changes,paymentMethod:method,paymentStatus:'Paid',paidAt:serverTimestamp()
        },expectedOutlet);
        if (order.source !== 'POS') void confirmPlanUsage(id);
        closeOrderDrawer();
        logAudit("Orders", `Order Delivered: #${formatOrderId(order.orderId || id)}`, id);
        showToast("Order finalized and delivered!", "success");
    } catch (e) {
        showToast("Finalization failed: " + e.message, "error");
    }
}

/**
 * ORDER DRAWER (DETAILS)
 */
// ============================================================
// ORDER DRAWER v5 — status stepper + adaptive context helpers
// ============================================================

// Collapses the 7-step Online/Default sequence into digestible visual phases.
// Dine-in's shorter sequence is shown as direct nodes (see renderDrawerStepper).
const DRAWER_ONLINE_PHASES = [
    { label: 'Placed', statuses: ['Placed'] },
    { label: 'Preparing', statuses: ['Confirmed', 'Ready'] },
    { label: 'Arriving', statuses: ['Arriving at Restaurant', 'Arrived at Restaurant'] },
    { label: 'Picked Up', statuses: ['Picked Up'] },
    { label: 'On the way', statuses: ['Out for Delivery', 'Reached Drop Location'] },
    { label: 'Delivered', statuses: ['Delivered'] },
];

function getOrderAge(createdAt) {
    const t = createdAt ? (typeof createdAt === 'string' ? new Date(createdAt).getTime() : createdAt) : Date.now();
    const mins = Math.max(0, Math.floor((Date.now() - t) / 60000));
    let cls = 'fresh', icon = 'check-circle';
    if (mins >= 20) { cls = 'late'; icon = 'alert-triangle'; }
    else if (mins >= 10) { cls = 'warm'; icon = 'clock'; }
    return { mins, cls, icon };
}

function renderDrawerStepper(order, orderType, id) {
    const status = order.status || 'Placed';
    const isTerminal = ['Delivered', 'Cancelled', 'Served', 'Refunded'].includes(status);
    if (isTerminal) {
        const isPaid = order.paymentStatus === 'Paid';
        return `
        <div class="dw-completed-banner">
            <i data-lucide="${status === 'Cancelled' ? 'x-circle' : 'check-circle'}"></i>
            <div>
                <b>${status === 'Cancelled' ? 'Order Cancelled' : status==='Refunded' ? 'Refund recorded' : 'Order Completed'}</b>
                <span>${escapeHtml(status)}${!['Cancelled','Refunded'].includes(status) ? ` · ${isPaid ? 'Paid in full' : 'Payment pending'}` : ''}</span>
            </div>
        </div>`;
    }

    const options = getStatusOptions(status, orderType);
    const nextOption = options.find(o => o.value !== 'Cancelled');
    const canCancel = options.some(o => o.value === 'Cancelled');

    const isDineIn = orderType === 'Dine-in';
    const sequence = isDineIn ? STATUS_SEQUENCES['Dine-in'] : DRAWER_ONLINE_PHASES.map(p => p.statuses[0]);
    const idx = isDineIn
        ? sequence.indexOf(status)
        : DRAWER_ONLINE_PHASES.findIndex(p => p.statuses.includes(status));
    const nodeCount = isDineIn ? sequence.length : DRAWER_ONLINE_PHASES.length;

    const track = Array.from({ length: nodeCount }).map((_, i) => {
        const st = i < idx ? 'done' : (i === idx ? 'current' : '');
        const node = `<div class="dw-phase-node ${st}">${i < idx ? '<i data-lucide="check" style="width:10px;height:10px;"></i>' : i + 1}</div>`;
        const line = i < nodeCount - 1 ? `<div class="dw-phase-line ${i < idx ? 'done' : ''}"></div>` : '';
        return node + line;
    }).join('');

    const labels = (isDineIn ? sequence : DRAWER_ONLINE_PHASES.map(p => p.label))
        .map((label, i) => `<span class="${i === idx ? 'active' : ''}">${escapeHtml(label)}</span>`)
        .join('');

    return `
    <div class="dw-stepper-track">${track}</div>
    <div class="dw-stepper-labels">${labels}</div>
    <div class="dw-current-row">
        <div class="dw-current-text">Now: <b>${escapeHtml(status)}</b></div>
        ${nextOption ? `<button class="dw-btn-advance" data-action="pickStatus" data-val="${escapeHtml(nextOption.value)}" data-id="${id}"><i data-lucide="arrow-right" style="width:13px;height:13px;"></i> Mark ${escapeHtml(nextOption.label)}</button>` : ''}
    </div>
    ${canCancel ? `<div class="dw-cancel-link" data-action="pickStatus" data-val="Cancelled" data-id="${id}">Cancel order</div>` : ''}`;
}

function renderDrawerContext(order, orderType) {
    // type is literally "Dine-in" for BOTH real QR/table orders AND staff-entered POS
    // walk-in sales (see pos.js) — the only reliable signal between them is tableNo.
    if (orderType === 'Dine-in') {
        if (order.tableNo) {
            return `
            <div class="dw-section">
                <div class="dw-ctx-compact">
                    <div class="dw-ctx-table-badge"><i data-lucide="armchair" style="width:15px;height:15px;"></i> Table ${escapeHtml(order.tableNo)}</div>
                    <span style="font-size: 12px;color:#94a3b8;font-weight:600;">Dine-in${order.source === 'QR' ? ' · QR Order' : ''}</span>
                </div>
            </div>`;
        }
        return `
        <div class="dw-section">
            <div class="dw-ctx-simple"><i data-lucide="store" style="width:13px;height:13px;"></i> Counter sale${order.customerName ? ` — ${escapeHtml(order.customerName)}` : ' — walk-in customer'}</div>
        </div>`;
    }
    return `
    <div class="dw-section">
        <div class="dw-eyebrow"><i data-lucide="user"></i> Customer</div>
        <div class="dw-ctx-full">
            <div class="dw-ctx-row">
                <div class="dw-ctx-avatar"><i data-lucide="user" style="width:18px;height:18px;"></i></div>
                <div>
                    <div class="dw-ctx-name">${escapeHtml(order.customerName || 'Guest')}</div>
                    <div class="dw-ctx-phone">${escapeHtml(order.phone || 'No phone')}</div>
                </div>
            </div>
            <div class="dw-ctx-addr">
                <i data-lucide="map-pin" style="width:14px;height:14px;"></i>
                <div>
                    ${escapeHtml(order.address || 'No address provided')}
                    ${(order.locationLink || (order.lat && order.lng)) ?
                        `<a href="${escapeHtml(order.locationLink || `https://www.google.com/maps?q=${order.lat},${order.lng}`)}" target="_blank" rel="noopener noreferrer" class="dw-ctx-map-link">
                            <i data-lucide="external-link" style="width:9px;height:9px;"></i> Track on live map
                        </a>` : ''}
                </div>
            </div>
        </div>
    </div>`;
}

let drawerRequest = 0;
export async function openOrderDrawer(id) {
    if (!id || /[.#$\[\]\/]/.test(id)) return;
    const request = ++drawerRequest;
    const scope = Outlet.ref('orders').toString();
    const tab = state.currentActiveTab;
    logger.info('ORDERS', `Opening order drawer: ${id}`);
    // KDS includes earlier tickets outside the date-filtered Orders snapshot.
    let order = state.ordersMap.get(id);
    if (!order) {
        try {
            const snapshot = await get(Outlet.ref('orders/' + id));
            if (request !== drawerRequest || tab !== state.currentActiveTab || scope !== Outlet.ref('orders').toString()) return;
            order = snapshot.val();
        } catch (error) {
            if (request === drawerRequest && tab === state.currentActiveTab && scope === Outlet.ref('orders').toString())
                showToast('Could not load this ticket. Check your connection and order access.', 'error');
            return;
        }
    }
    if (!order) {
        logger.warn('ORDERS', `Order not found: ${id}`);
        showToast("Order not found. It may have been removed.", "error");
        return;
    }

    const drawer = document.getElementById('orderDrawer');
    if (!drawer) return;

    const content = document.getElementById('orderDrawerBody');
    if (!content) return;

    let items = [];
    if (Array.isArray(order.cart)) {
        items = order.cart;
    } else if (order.items || order.cart) {
        items = Object.values(order.items || order.cart).filter(Boolean);
    } else if (order.item) {
        items = [{
            name: order.item,
            size: order.size || 'Regular',
            addon: order.addon || 'None',
            qty: 1,
            price: order.total || 0
        }];
    }
    const orderType = order.type || 'Online';
    const isDelivery = orderType === 'Online' || orderType === 'WhatsApp';
    const createdAt = order.createdAt ? new Date(order.createdAt) : new Date();
    const timeStr = createdAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const dateStr = createdAt.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });

    const itemsHtml = items.map((item, idx) => {
        const addonChips = [];
        if (item.addon && item.addon !== 'None') addonChips.push(`<span class="dw-addon-chip">${escapeHtml(item.addon)}</span>`);
        if (item.addons && Array.isArray(item.addons)) {
            item.addons.forEach(a => { if (a.name) addonChips.push(`<span class="dw-addon-chip">${escapeHtml(a.name)}</span>`); });
        }
        return `
        <div class="dw-item-row">
            <div class="dw-item-qty">${item.qty || 1}</div>
            <div class="dw-item-info">
                <div class="dw-item-name">${escapeHtml(item.name || 'Item')}</div>
                <div class="dw-item-size">${escapeHtml(item.size || 'Regular')}</div>
                ${addonChips.length ? `<div class="dw-item-addons">${addonChips.join('')}</div>` : ''}
            </div>
            <div class="dw-item-price">
                <span>₹${item.price || item.total || 0}</span>
                ${item.qty > 1 ? `<br><span style="font-size: 12px;opacity:.65">₹${((item.price || item.total || 0) / (item.qty || 1)).toFixed(0)} each</span>` : ''}
            </div>
        </div>`;
    }).join('');

    const riderOptions = (state.ridersList || [])
        .filter(r => isRiderFresh(r) || r.id === order.riderId)
        .map(r => `<option value="${r.id}" ${order.riderId === r.id ? 'selected' : ''}>${escapeHtml(r.name)} (${r.status})</option>`)
        .join('');

    const age = getOrderAge(order.createdAt);
    let sellerName = '';
    if (order.counterStaffUid) {
        try { sellerName = (await get(Outlet.staff(order.counterStaffUid))).val()?.displayName || ''; } catch (_) { /* staff read failed → chip omitted */ }
    }
    const isTerminalForRider = ['Delivered', 'Cancelled', 'Refunded'].includes(order.status);
    const orderTypeIcon = orderType === 'Online' ? 'globe' : orderType === 'WhatsApp' ? 'message-circle' : 'utensils';

    content.innerHTML = `
        <div class="dw-header">
            <button class="dw-close" type="button" data-action="closeOrderDrawer" title="Close" aria-label="Close order detail">
                <i data-lucide="x" style="width:15px;height:15px;"></i>
            </button>
            <div class="dw-toprow">
                <span class="dw-type-badge"><i data-lucide="${orderTypeIcon}" style="width:9px;height:9px;"></i> ${escapeHtml(orderType)}</span>
                ${sellerName ? `<span class="dw-type-badge"><i data-lucide="user-check" style="width:9px;height:9px;"></i> ${escapeHtml(sellerName)}</span>` : ''}
            </div>
            <div class="dw-id">#${escapeHtml(formatOrderId(order.orderId || id))}</div>
            <div class="dw-meta-row">
                <span class="dw-time">${dateStr} at ${timeStr}</span>
                ${!['Delivered', 'Cancelled', 'Refunded'].includes(order.status) ? `<span class="dw-age-chip ${age.cls}" id="dwAgeChip"><i data-lucide="${age.icon}" style="width:9px;height:9px;"></i> ${age.mins}m ago</span>` : ''}
            </div>
        </div>

        <div class="dw-stepper-wrap">${renderDrawerStepper(order, orderType, id)}</div>

        <div class="dw-body">

            ${renderDrawerContext(order, orderType)}

            <div class="dw-section">
                <div class="dw-eyebrow"><i data-lucide="shopping-bag"></i> Items (${items.length})</div>
                ${itemsHtml || '<div class="empty-state"><i data-lucide="shopping-bag"></i><p>No items in this order</p><span>Items may have been removed or the order is empty</span></div>'}
            </div>

            <div class="dw-section">
                <div class="dw-money-panel">
                    <div class="dw-money-row"><span>Subtotal</span><span>₹${order.subtotal || 0}</span></div>
                    ${order.taxItems && Array.isArray(order.taxItems) && order.taxItems.length > 0 ? order.taxItems.map(t => `<div class="dw-money-row"><span>${escapeHtml(t.name)} (${t.rate}%)</span><span>₹${Number(t.amount).toFixed(2)}</span></div>`).join('') : ((order.tax && Number(order.tax) > 0) ? `<div class="dw-money-row"><span>${escapeHtml(order.taxName || 'Tax')}</span><span>₹${order.tax}</span></div>` : '')}
                    ${(order.serviceCharge && Number(order.serviceCharge) > 0) ? `<div class="dw-money-row"><span>${escapeHtml(order.serviceChargeName || 'Service Charge')}${order.serviceChargeRate ? ` (${escapeHtml(String(order.serviceChargeRate))}%)` : ''}</span><span>₹${order.serviceCharge}</span></div>` : ''}
                    ${(order.discount && Number(order.discount) > 0) ? `<div class="dw-money-row discount"><span>Discount${order.discountLabel ? ` (${escapeHtml(order.discountLabel)})` : ''}</span><span>-₹${order.discount}</span></div>` : ''}
                    ${(order.deliveryFee && Number(order.deliveryFee) > 0) ? `<div class="dw-money-row"><span>Delivery Fee</span><span>₹${order.deliveryFee}</span></div>` : ''}
                    <div class="dw-money-divider"></div>
                    <div class="dw-money-total"><span class="dw-label">Total</span><span class="dw-value">₹${order.total || 0}</span></div>
                    ${order.loyaltyTender?.amountPaise ? `<div class="dw-money-row">Loyalty ₹${(order.loyaltyTender.amountPaise/100).toFixed(2)} · ${order.paymentStatus==='Paid'?'Collected':'To collect'} ₹${Number(order.totalDue ?? (order.total-order.loyaltyTender.amountPaise/100)).toFixed(2)}</div>` : ''}
                    <div class="dw-pay-row">
                        <div class="dw-pay-method"><i data-lucide="${(order.paymentMethod || '').toLowerCase() === 'cash' ? 'banknote' : (order.paymentMethod || '').toLowerCase() === 'upi' ? 'smartphone' : 'credit-card'}" style="width:13px;height:13px;"></i> ${escapeHtml(order.paymentMethod || '---')}</div>
                        <div class="dw-pay-badge ${(order.paymentStatus || 'Pending') === 'Paid' ? 'paid' : 'pending'}">${escapeHtml(order.paymentCollected && order.paymentStatus !== "Paid" ? "Check collection" : order.paymentStatus || "Pending")}</div>
                    </div>
                    ${!order.paymentCollected && !order.paidAt && !/cancel|void|refund/i.test(order.status) && !(order.sessionId && (order.tableId || order.source==='QR')) && ['Pending','Unpaid'].includes(order.paymentStatus || 'Pending') ? `<button class="dw-btn-mark-paid" data-action="markAsPaid" data-id="${id}"><i data-lucide="check-circle" style="width:13px;height:13px;"></i> Record payment</button>` : ''}
                </div>
            </div>

            ${isDelivery ? `
            <div class="dw-section" style="margin-bottom:0;">
                <div class="dw-eyebrow"><i data-lucide="bike"></i> Rider</div>
                <div class="dw-rider-card">
                    <span class="dw-rider-name">${order.riderId ? (state.ridersList?.find(r => r.id === order.riderId)?.name || 'Assigned') : 'Not assigned yet'}</span>
                    <select class="dw-rider-select" data-action="assignRider" data-id="${id}" ${isTerminalForRider ? 'disabled' : ''}>
                        <option value="">${order.riderId ? 'Change Rider' : 'Assign Rider'}</option>
                        ${riderOptions}
                    </select>
                </div>
            </div>` : ''}

        </div>

        <div class="dw-actions">
            <button class="dw-act-btn primary" data-action="printReceiptById" data-id="${id}">
                <i data-lucide="printer"></i> Print
            </button>
            <button class="dw-act-btn" data-action="printKotById" data-id="${id}">
                <i data-lucide="clipboard-list"></i> KOT
            </button>
            ${order.phone ? `<a class="dw-act-btn whatsapp" href="https://wa.me/${escapeHtml(order.phone.replace(/[^0-9]/g, ''))}" target="_blank">
                <i data-lucide="message-circle"></i> WhatsApp
            </a>` : ''}
            ${isDelivery && !['Delivered', 'Cancelled', 'Refunded'].includes(order.status) ? `<button class="dw-act-btn" data-action="saveDeliveredOrder" data-id="${id}" title="Force-finalize as Delivered, bypassing the normal sequence — use for orders stuck outside the standard flow">
                <i data-lucide="check-check"></i> Force Delivered
            </button>` : ''}
        </div>
    `;

    await loadLucide();
    window.lucide.createIcons({ root: content });

    // Live-update the age chip every 30s so "Xm ago" stays accurate while the
    // drawer is left open — cleared in closeOrderDrawer() to avoid leaking timers.
    if (window._drawerAgeTicker) clearInterval(window._drawerAgeTicker);
    if (!['Delivered', 'Cancelled', 'Refunded'].includes(order.status)) {
        window._drawerAgeTicker = setInterval(() => {
            const chip = document.getElementById('dwAgeChip');
            if (!chip) { clearInterval(window._drawerAgeTicker); return; }
            const a = getOrderAge(order.createdAt);
            chip.className = `dw-age-chip ${a.cls}`;
            chip.innerHTML = `<i data-lucide="${a.icon}" style="width:9px;height:9px;"></i> ${a.mins}m ago`;
            window.lucide.createIcons({ root: chip });
        }, 30000);
    }

    const overlay = document.getElementById('orderDrawerOverlay');
    if (drawer) drawer.classList.add('active');
    if (overlay) overlay.classList.add('active');
    document.body.style.overflow = 'hidden';

    history.pushState({ action: 'closeDrawer', targetId: 'orderDrawer' }, "", window.location.hash);

    if (window._drawerPopstateHandler) {
        window.removeEventListener('popstate', window._drawerPopstateHandler);
    }
    window._drawerPopstateHandler = () => closeOrderDrawer();
    window.addEventListener('popstate', window._drawerPopstateHandler);
}

export function closeOrderDrawer() {
    logger.info('ORDERS', 'Closing order drawer');
    const drawer = document.getElementById('orderDrawer');
    const overlay = document.getElementById('orderDrawerOverlay');
    if (drawer) drawer.classList.remove('active');
    if (overlay) overlay.classList.remove('active');
    document.body.style.overflow = '';

    if (window._drawerAgeTicker) {
        clearInterval(window._drawerAgeTicker);
        window._drawerAgeTicker = null;
    }

    if (window._drawerPopstateHandler) {
        window.removeEventListener('popstate', window._drawerPopstateHandler);
        window._drawerPopstateHandler = null;
    }
}

window.openOrderDrawer = openOrderDrawer;

export function filterOrders(searchTerm) {
    const term = (searchTerm || '').toLowerCase().trim();
    const rows = document.querySelectorAll('#ordersTableFull tr');
    
    rows.forEach(row => {
        if (!term) {
            row.style.display = '';
            return;
        }
        const text = row.textContent.toLowerCase();
        row.style.display = text.includes(term) ? '' : 'none';
    });
}



