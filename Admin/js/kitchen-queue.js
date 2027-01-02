// Hide stale tickets from production counts without completing or cancelling a sale.
const KITCHEN_WINDOW = 12 * 60 * 60 * 1000;
// Only the reviewed version of a ticket is hidden. Never hide an active order.
export function kitchenReviewKey(o) {
    return JSON.stringify([o.status,o.createdAt,o.timestamp,o.confirmedAt,o.readyAt,o.statusUpdatedAt,o.sessionId,o.tableId]);
}

export function kitchenQueue(_orders, _tables = {}, _sessions = {}, now = Date.now(), cleared = {}) {
    const active = [], review = [];
    const millis = value => typeof value === "number" ? value : new Date(value || 0).getTime();
    const time = v => {
        const n = millis(typeof v === 'string' && /^\d{10,13}$/.test(v) ? Number(v) : v);
        return n > 0 && n < 1e11 ? n * 1000 : n;
    };
    for (const [id, o] of Object.entries(_orders)) {
        if (!o || !['Placed','Confirmed','Ready'].includes(o.status)) continue;
        const created = time(o.createdAt) || time(o.timestamp);
        const latest = Math.max(...[created, time(o.confirmedAt), time(o.readyAt), time(o.statusUpdatedAt)]
            .filter(t => Number.isFinite(t) && t > 0 && t <= now + 300000), 0);
        const session = o.tableId && _sessions[o.sessionId || _tables[o.tableId]?.currentSession];
        const open = session && ['active','billing'].includes(session.status) &&
            (!session.expiresAt || session.expiresAt > now) &&
            (o.sessionId || Object.values(session.orders || {}).includes(id) || Object.values(session.orderGroups || {}).some(g => g.orders?.includes(id)));
        const ticket = { ...o, id, createdAt: created || latest || null };
        if (open || (latest && now - latest < KITCHEN_WINDOW)) active.push(ticket);
        else if (cleared[id] !== kitchenReviewKey(ticket)) review.push(ticket);
    }
    const newest = (a,b) => b.createdAt - a.createdAt;
    return { active: active.sort(newest), review: review.sort(newest) };
}
