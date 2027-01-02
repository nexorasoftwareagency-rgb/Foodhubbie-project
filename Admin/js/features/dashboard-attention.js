import { Outlet, onValue } from '../firebase.js';
import { state } from '../state.js';
import { canAccessTab } from '../ui.js';
import { formatOrderId, playNotificationSound } from '../utils.js';
import { clearAttentionCards, dismissOrderCard, showAttentionCard } from './notifications.js';

let stopRequests;
let scope;
const onDashboard = () => state.adminData && state.currentActiveTab === 'dashboard' && !state.locked;

export function orderAttention(id, order, previous) {
    const key = '#accepted:' + id;
    if (order.status !== 'Confirmed') {
        dismissOrderCard(key);
        return;
    }
    if (previous !== 'Placed' || !onDashboard() || !canAccessTab('live') ||
        order.training === true || order.source === 'TRAINING') return;
    const table = order.tableNo || order.tableNumber || order.table;
    showAttentionCard(key, {
        title: 'Order accepted', subject: '#' + formatOrderId(order.orderId || id),
        detail: (table ? 'Table ' + table : order.type || 'Order') + ' · In preparation',
        tab: 'live', action: 'Open kitchen'
    });
    playNotificationSound();
}

const labels = new Map([['water','Water requested'], ['bill','Bill requested'],
    ['waiter','Call waiter'], ['clean','Clean table']]);
const subject = r => 'Table ' + (r.tableNumber || r.tableId || '—');
const detail = r => labels.get(r.type) || 'Service requested';

// Dashboard owns only a request listener. Opening Tables would also start
// session maintenance and duplicate the kitchen subscriptions.
export function syncAttention(reset = false) {
    const next = !reset && onDashboard() && canAccessTab('tables')
        ? String(Outlet.ref('tableRequests')) : null;
    if (!reset && next && scope === next) return;
    stopRequests?.();
    stopRequests = null;
    scope = next;
    clearAttentionCards();
    const banner = document.getElementById('fhPendingRequests');
    if (banner) { banner.hidden = true; banner.textContent = ''; }
    if (!next) return;

    let pending;
    stopRequests = onValue(Outlet.ref('tableRequests'), snap => {
        if (scope !== next || !onDashboard() || !canAccessTab('tables')) return;
        const rows = Object.entries(snap.val() || {}).filter(([, r]) => r?.status === 'pending')
            .sort((a,b) => a[1].createdAt - b[1].createdAt);
        const ids = new Set(rows.map(([id]) => id));
        for (const id of pending || []) if (!ids.has(id)) dismissOrderCard('#request:' + id);
        if (banner) {
            banner.hidden = !rows.length;
            const first = rows[0]?.[1];
            banner.textContent = first ? subject(first) + ' · ' + detail(first) +
                (rows.length > 1 ? '  +' + (rows.length - 1) + ' more' : '') + '  → View requests' : '';
        }
        // Keep the backlog visible without replaying old calls on each tab visit.
        let sound = false;
        for (const [id, r] of rows) {
            if (pending?.has(id) || (!pending && !(Math.abs(Date.now() - r.createdAt) < 120000))) continue;
            showAttentionCard('#request:' + id, {
                title: 'Customer request', subject: subject(r), detail: detail(r),
                tab: 'tables', action: 'View requests'
            });
            if (pending) sound = true;
        }
        if (sound) playNotificationSound();
        pending = ids;
    }, error => {
        console.warn('[Dashboard] Customer requests unavailable', error);
        if (scope === next) syncAttention(true);
    });
}
