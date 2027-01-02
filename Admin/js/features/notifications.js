import { state } from '../state.js';
import { escapeHtml, playNotificationSound, formatOrderId, stopContinuousSound, syncAppBadge } from '../utils.js';

// Only the active outlet's realtime listener owns foreground order alerts.
export function freshPlacedOrder(order, since, now = Date.now()) {
    if (order.status !== 'Placed' || order.training === true || order.source === 'TRAINING') return false;
    const created = Number(order.createdAt) || Date.parse(order.createdAt);
    return created > since - 5000 && now - created < 120000 && created <= now + 5000;
}

const inbox = new Map();

export function dismissOrderCard(key) {
    const first = inbox.keys().next().value;
    if (key != null && !inbox.has(key)) return;
    if (key == null) inbox.clear();
    else inbox.delete(key);
    if (key == null || key === first) renderNextOrder();
    else updateQueue();
}

function updateQueue() {
    const count = document.querySelector('#fh-order-card small');
    if (count) count.textContent = inbox.size > 1 ? '+' + (inbox.size - 1) + ' more' : '';
}

export function showOrderCard(order, key) {
    // Keep actionable new tickets ahead of informational updates.
    const notices = [...inbox].filter(([, entry]) => entry.notice);
    inbox.set(key, { order });
    for (const [id, entry] of notices) {
        inbox.delete(id);
        inbox.set(id, entry);
    }
    if (inbox.size === notices.length + 1) renderNextOrder();
    else updateQueue();
}

// '#' cannot occur in Firebase order keys.
export function showAttentionCard(key, notice) {
    inbox.set(key, { notice });
    if (inbox.size === 1) renderNextOrder();
    else updateQueue();
}

export function clearAttentionCards() {
    for (const key of inbox.keys()) if (key.startsWith('#')) dismissOrderCard(key);
}

function renderNextOrder() {

    document.getElementById('fh-order-card')?.remove();
    if (!inbox.size) return;
    const [key, { order = {}, notice }] = inbox.entries().next().value;
    const list = Object.values(order.cart || order.items || {}).filter(Boolean);
    const qty = item => Number(item.qty || item.quantity) || 1;
    const units = list.reduce((sum, item) => sum + qty(item), 0);
    const summary = list.slice(0, 2).map(item => qty(item) + ' × ' + (item.name || item.item || 'Item')).join(' · ');
    const mode = order.tableNo ? 'Table ' + order.tableNo : order.type || 'Order';
    const price = Number(order.total || 0).toLocaleString('en-IN', {style:'currency', currency:'INR'});
    const card = document.createElement('aside');
    card.id = 'fh-order-card';
    card.setAttribute('aria-label', notice?.title || 'Incoming orders');
    card.innerHTML = `
        <style>
        #fh-order-card{position:fixed;right:14px;top:max(72px,env(safe-area-inset-top));z-index:9990;
          box-sizing:border-box;width:min(350px,calc(100vw - 28px));max-height:calc(100dvh - 90px);overflow:auto;
          border:1px solid #e7ddd6;border-top:4px solid #e6530b;border-radius:16px;padding:12px 16px 16px;
          background:white;color:#192334;box-shadow:0 10px 36px #18203029;font:500 14px/1.45 system-ui;text-align:left}
        #fh-order-card .row-fh{display:flex;align-items:center;gap:10px;margin:0}
        #fh-order-card span{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;flex:1}
        #fh-order-card strong{font-size:18px;font-variant-numeric:tabular-nums}
        #fh-order-card b{color:#ac3906;background:#fff0e5;padding:4px 9px;border-radius:8px;font-size:12px}
        #fh-order-card .info-fh{color:#536174;font-size:13px;margin:4px 0 14px;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
        #fh-order-card button{border:1px solid #d9dfe6;border-radius:10px;background:white;color:#243349;min-height:42px;padding:0 14px;font:600 14px system-ui;cursor:pointer}
        #fh-order-card button:hover{filter:brightness(.94)}
        #fh-order-card button:first-of-type[data-action]{background:#be4107;border-color:#be4107;color:white;flex:1}
        #fh-order-card button[aria-label]{margin-left:auto;border:0;font-size:22px;padding:0 10px;min-height:36px}
        @media(max-width:600px){#fh-order-card{top:auto;bottom:calc(74px + env(safe-area-inset-bottom))}}
        </style>
        <div role="status" aria-atomic="true">
          <div class="row-fh"><b>New order</b><small></small><button type="button" aria-label="Acknowledge notification">×</button></div>
          ${notice ? `<strong>${escapeHtml(notice.subject)}</strong>
          <div class="info-fh">${escapeHtml(notice.detail)}</div>
        </div>
        <div class="row-fh"><button type="button" data-action="switchTab" data-tab="${notice.tab}">${notice.action}</button></div>` : `
          <div class="row-fh"><span>#${escapeHtml(formatOrderId(order.orderId || key))}</span><strong>${price}</strong></div>
          <div class="row-fh"><span>${escapeHtml(mode)} · ${escapeHtml(order.customerName || 'Walk-in guest')}</span></div>
          <div class="info-fh">${units ? units + (units === 1 ? ' item' : ' items') + ' · ' : ''}${escapeHtml(summary || order.item || 'See order details')}${list.length > 2 ? ' …' : ''}</div>
        </div>
        <div class="row-fh">
          <button type="button" data-action="openOrderDrawer">View order</button>
          <button type="button" data-action="printReceiptById">Print</button>
        </div>`}`;
    if (notice) card.querySelector('b').textContent = notice.title;
    else card.querySelectorAll('[data-action]').forEach(button => { button.dataset.id = key; });
    card.onclick = event => {
        if (!event.target.closest('button')) return;
        // Acknowledging only silences this ticket. Order status is unchanged.
        if (!notice && typeof state !== 'undefined' && state.unacknowledgedOrders?.delete(key)) {
            syncAppBadge();
            if (!state.unacknowledgedOrders.size) stopContinuousSound();
        }
        setTimeout(() => { if (card.isConnected) dismissOrderCard(key); }, 0);
    };
    document.body.appendChild(card);
    updateQueue();

}
/**
 * ADD NOTIFICATION
 * Adds a notification to the in-app notification list and triggers sound/OS alerts.
 */
export function addNotification(title, sub, type = 'info', outlet = null, orderKey = null) {
    const notif = {
        id: Date.now(),
        title,
        sub,
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        type,
        outlet: outlet || state.currentOutlet
    };

    state.notifications.unshift(notif);
    if (state.notifications.length > 50) state.notifications.pop();

    if (state.currentActiveTab !== 'notifications') {
        state.isNotificationPending = true;
    }

    updateNotificationUI();

    if (type === 'new' || type === 'delivered') {
        playNotificationSound();
        // Map in-app type vocabulary (new/delivered) to the SW's color keys
        if (type !== 'new' || document.hidden) showNativeNotification(title, sub, orderKey, { type: type === 'new' ? 'new_order' : 'delivered' });
    }
}

/**
 * UPDATE NOTIFICATION UI
 */
export function updateNotificationUI() {
    const badge = document.getElementById('notifBadge');
    const sideBadge = document.getElementById('sidebar-notif-count');
    const list = document.getElementById('notificationList');
    const fullList = document.getElementById('fullNotificationList');

    if (state.notifications.length > 0) {
        if (badge) {
            badge.classList.remove('hidden');
            badge.innerText = `+${state.notifications.length > 9 ? '9' : state.notifications.length}`;
            badge.classList.toggle('pending', state.isNotificationPending);
        }
        if (sideBadge) {
            sideBadge.classList.toggle('hidden', !state.isNotificationPending);
            sideBadge.innerText = state.notifications.length;
        }
    } else {
        if (badge) badge.classList.add('hidden');
        if (sideBadge) sideBadge.classList.add('hidden');
    }

    const emptyHtml = `
        <div class="notif-empty-state">
            <div class="notif-empty-icon">🔔</div>
            <h3>No notifications</h3>
            <p>All caught up — no new alerts.</p>
        </div>
    `;

    if (list) {
        list.innerHTML = state.notifications.length === 0 ? emptyHtml : state.notifications.slice(0, 10).map(n => renderNotifItem(n)).join('');
    }

    if (fullList) {
        fullList.innerHTML = state.notifications.length === 0 ? emptyHtml : state.notifications.map(n => renderNotifItem(n, true)).join('');
    }
}

export function updateNotificationSettingsUI() {
    const statusText = document.getElementById('notifPermissionText');
    const btn = document.getElementById('btnEnableNotif');
    if (!statusText || !btn) return;

    if (!("Notification" in window)) {
        statusText.innerText = "Unsupported Browser";
        btn.disabled = true;
        return;
    }

    if (Notification.permission === "granted") {
        statusText.innerText = "Permission: Active ✔️ ";
        btn.innerHTML = '<span>Enabled</span>';
        btn.classList.replace('btn-primary', 'btn-secondary');
        btn.disabled = true;
    } else if (Notification.permission === "denied") {
        statusText.innerText = "Permission: Blocked ❌";
        btn.innerText = "Blocked in Settings";
        btn.disabled = true;
    } else {
        statusText.innerText = "Permission: Required 🔔";
    }
}

export function testNotification() {
    playNotificationSound();
    if (!('Notification' in window) || Notification.permission !== "granted") {
        requestNotificationPermission();
    } else {
        showNativeNotification("Test Alert Successful", "New orders will appear exactly like this!");
    }
}

export function clearAllNotifications() {
    state.notifications = [];
    state.isNotificationPending = false;
    state.unacknowledgedOrders.clear();
    dismissOrderCard();
    syncAppBadge();
    stopContinuousSound();
    updateNotificationUI();
}

export function toggleNotificationSheet(show) {
    const sheet = document.getElementById('notificationSheet');
    const overlay = document.getElementById('notificationOverlay');
    if (!sheet || !overlay) return;

    if (show === false || sheet.classList.contains('active')) {
        sheet.classList.remove('active');
        overlay.classList.remove('active');
    } else {
        sheet.classList.add('active');
        overlay.classList.add('active');
        // Don't auto-clear pending — sound continues until order is confirmed
        updateNotificationUI();
        
        // Push state so back button closes the sheet
        history.pushState({ action: 'closeUI', target: 'notifications' }, "", window.location.hash);
    }
}

// Listen for browser back button to close notification sheet
window.addEventListener('popstate', (e) => {
    if (e.state?.action === 'closeUI' && e.state?.target === 'notifications') {
        toggleNotificationSheet(false);
    }
});

const NOTIF_ICONS = {
    new_order: '🛒',
    delivered: '✅',
    served: '🍽️',
    ready: '📦',
    info: 'ℹ️',
    promo: '🎁',
    cancelled: '❌',
    refunded: '💰',
};

function notifIcon(type) {
    return NOTIF_ICONS[type] || NOTIF_ICONS.info;
}

function notifColorClass(type) {
    const map = {
        new_order: 'new',
        delivered: 'delivered',
        served: 'delivered',
        ready: 'ready',
        info: 'info',
        promo: 'promo',
        cancelled: 'cancelled',
        refunded: 'refunded',
    };
    return map[type] || 'info';
}

function renderNotifItem(n, isFull = false) {
    const type = n.type || 'info';
    const colorClass = notifColorClass(type);
    const icon = notifIcon(type);
    const readClass = n.read ? 'notif-read' : 'notif-unread';
    
    return `
        <div class="notification-item-v4 ${colorClass} ${isFull ? 'notif-item-full' : ''} ${readClass} notification-card"
             data-notif-id="${escapeHtml(String(n.id || ''))}"
             data-notif-type="${escapeHtml(type)}"
             tabindex="0"
             role="button"
             aria-label="${escapeHtml(n.title)}. ${escapeHtml(n.sub || '')}"
             aria-checked="${n.read ? 'true' : 'false'}">
            <div class="notif-card-icon ${colorClass}">
                <span class="notif-card-icon-emoji">${icon}</span>
            </div>
            <div class="notif-card-body">
                <div class="notif-card-header flex justify-between items-baseline mb-6">
                    <h4 class="notif-card-title ${colorClass}">${escapeHtml(n.title)}</h4>
                    <span class="notif-card-time">${escapeHtml(n.time || '')}</span>
                </div>
                <div class="notif-card-text">${escapeHtml(n.sub || '')}</div>
            </div>
            ${!n.read ? `<div class="notif-card-dot"></div>` : ''}
        </div>
    `;
}

/**
 * NATIVE OS NOTIFICATIONS
 */
export function showNativeNotification(title, body, orderKey = null, meta = {}) {
    if (Notification.permission !== "granted") return;

    const NOTIF_COLORS = { new_order: '#d93025', delivered: '#188038', served: '#188038', ready: '#f9ab00', info: '#1a73e8', promo: '#7b1fa2' };
    const type = meta.type || 'info';
    const options = {
        body,
        icon: 'icon-erp-logo.jpeg',
        badge: 'badge.png',
        color: NOTIF_COLORS[type],
        vibrate: [200, 100, 200],
        // Stable per-order tag shared with sw.js onBackgroundMessage
        // (order-<RTDB key>): Chrome REPLACES the FCM popup with the app's
        // Placed/Delivered update for the same order instead of stacking
        // two popups, and repeated statuses never pile up in Action Center.
        // Promos use a fixed tag so blasts replace instead of piling up.
        tag: orderKey ? `order-${orderKey}` : (type === 'promo' ? 'promo-latest' : `alert-${Date.now()}`),
        requireInteraction: true,
        data: { url: orderKey ? `./index.html?order=${encodeURIComponent(orderKey)}` : './index.html', orderId: orderKey || '' }
    };
    if (meta.image) options.image = meta.image;
    if (orderKey) {
        options.actions = [
            { action: 'view', title: 'View Order' },
            { action: 'confirm', title: 'Mark Confirmed' }
        ];
    }

    if (navigator.serviceWorker && navigator.serviceWorker.controller) {
        navigator.serviceWorker.ready.then(reg => {
            reg.showNotification(title, options).catch(e => console.warn('Notification failed:', e));
        }).catch(e => console.warn('Notification failed:', e));
    } else {
        try {
            new Notification(title, options);
        } catch (e) {
            console.warn('Notification failed:', e);
        }
    }
}

export async function requestNotificationPermission() {
    if (!("Notification" in window)) return;
    const permission = await Notification.requestPermission();
    updateNotificationSettingsUI();
    if (permission === "granted") {
        showNativeNotification("Notifications Enabled", "You will now receive order alerts.");
    }
}

export function highlightOrder(orderId) {
    setTimeout(() => {
        let row = document.getElementById(`row-${orderId}`);
        if (!row) {
            const rows = document.querySelectorAll('tr');
            rows.forEach(r => { if (r.innerText.includes(formatOrderId(orderId))) row = r; });
        }
        if (row) {
            row.classList.add('highlight');
            row.scrollIntoView({ behavior: 'smooth', block: 'center' });
            setTimeout(() => row.classList.remove('highlight'), 5000);
        }
    }, 120);
}

/**
 * Bind click delegation for Admin notification cards.
 * Clicking a card marks it as read and refreshes the badge/sheet.
 */
function bindNotificationCardClicks() {
    document.body.addEventListener('click', (e) => {
        const card = e.target.closest('.notification-card');
        if (!card) return;
        const notifId = card.getAttribute('data-notif-id');
        if (!notifId) return;
        const notif = state.notifications.find(n => String(n.id) === notifId);
        if (notif && !notif.read) {
            notif.read = true;
            updateNotificationUI();
        }
    });
}

// Initialise click delegation once at module load.
bindNotificationCardClicks();
