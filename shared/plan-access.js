/** Versioned subscription and advance-credit contract. Legacy rows remain unchanged. */
export const TRIAL_MS = 5 * 24 * 60 * 60 * 1000;
export const POS_MONTHLY_PAISE = 30000;
export const GROWTH_ADVANCE_PAISE = 100000;
export const WHATSAPP_ADVANCE_PAISE = 150000;
export const ORDER_RATE_BPS = Object.freeze({ POS: 0, QR: 100, APP: 100, WA: 250, webview_delivery: 250 });
export function createTrial(now) {
    if (!Number.isSafeInteger(now) || now <= 0) throw new TypeError('Server time required');
    return { version: 2, cutoverAt: now, trialStartedAt: now, trialEndsAt: now + TRIAL_MS, plan: 'trial' };
}
export function planState(access, now = Date.now()) {
    if (access?.version !== 2) return { status: 'legacy', pos: true, growth: true, whatsapp: true };
    const trial = access.plan === 'trial' && Number.isSafeInteger(access.trialEndsAt) && now < access.trialEndsAt;
    const paid = ['starter', 'growth'].includes(access.plan) && Number.isSafeInteger(access.paidUntil) && now < access.paidUntil;
    // An unconverted trial loses QR/App at its exact deadline. Expired paid
    // subscriptions and depleted Growth credit remain advisory per owner policy.
    const scope = access.plan === 'trial' || access.plan === 'growth';
    const onlineOrdering = trial || access.plan === 'growth';
    const stops = access.stoppedChannels || {};
    return { status: trial ? 'trial' : paid ? 'active' : 'expired', pos: stops.pos !== true,
        growth: scope, qr: onlineOrdering && stops.qr !== true, app: onlineOrdering && stops.app !== true,
        riders: scope && stops.riders !== true,
        whatsapp: access.whatsappActive === true && access.whatsappFunded === true && stops.whatsapp !== true,
        daysRemaining: trial ? Math.ceil((access.trialEndsAt - now) / 86400000) : 0 };
}
// Prices are calculated server-side. Never accept a client-supplied amount.
export function purchaseQuote(billing, product, now = Date.now()) {
    const a = billing?.planAccess;
    if (a?.version !== 2) throw new Error('Legacy billing must migrate at renewal');
    if (product === 'whatsapp' && a.stoppedChannels?.whatsapp === true) throw new Error('Contact FoodHubbie about the suspended WhatsApp channel');
    if (product === 'starter' && a.plan === 'growth' && planState(a, now).status === 'active') throw new Error('Switch to Starter at renewal');
    if (product === 'starter') return { product, subscriptionPaise: POS_MONTHLY_PAISE, growthPaise: 0, whatsappPaise: 0, amountPaise: POS_MONTHLY_PAISE };
    if (product === 'growth') {
        const growthPaise = a.growthActivatedAt ? 0 : GROWTH_ADVANCE_PAISE;
        const subscriptionPaise = a.plan === 'starter' && planState(a, now).status === 'active' ? 0 : POS_MONTHLY_PAISE;
        const amountPaise = subscriptionPaise + growthPaise;
        if (!amountPaise) throw new Error('Contact support to switch back to Growth');
        return { product, subscriptionPaise, growthPaise, whatsappPaise: 0, amountPaise };
    }
    if (product === 'growth-credit' && a.plan === 'growth') return { product, subscriptionPaise: 0, growthPaise: GROWTH_ADVANCE_PAISE, whatsappPaise: 0, amountPaise: GROWTH_ADVANCE_PAISE };
    if (product === 'whatsapp') return { product, subscriptionPaise: 0, growthPaise: 0, whatsappPaise: WHATSAPP_ADVANCE_PAISE, amountPaise: WHATSAPP_ADVANCE_PAISE };
    throw new Error('Unknown or unavailable purchase');
}
// A paid month starts on verified success; end-of-month clamps instead of overflowing.
export function addMonth(ts) {
    const d = new Date(ts);
    const day = d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + 1);
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, last)); return d.getTime();
}
/** Pure transaction reducer. A server-held quote and independently verified Cashfree order are required. */
export function applyVerifiedPurchase(billing, orderId, providerOrder, now) {
    const intent = billing?.planPurchases?.[orderId];
    if (!intent || providerOrder?.order_id !== orderId || providerOrder.order_status !== 'PAID' || providerOrder.order_currency !== 'INR' ||
        Math.round(Number(providerOrder.order_amount) * 100) !== intent.amountPaise) throw new Error('Payment not verified');
    if (intent.appliedAt) return billing;
    const { planAccess: a } = billing;
    if (a?.version !== 2) throw new Error('Invalid billing version');
    const next = { ...a };
    if (intent.product === 'starter' || intent.product === 'growth') {
        next.plan = intent.product;
        next.activatedAt = a.activatedAt || now;
        if (intent.subscriptionPaise) next.paidUntil = addMonth(Math.max(now, a.paidUntil || 0));
        if (intent.product === 'growth') next.growthActivatedAt = a.growthActivatedAt || now;
    }
    if (intent.whatsappPaise) { next.whatsappActive = true; next.whatsappFunded = ((billing.planCredits?.whatsappPaise || 0) + intent.whatsappPaise) > 0; next.whatsappActivatedAt = a.whatsappActivatedAt || now; }
    return { ...billing, planAccess: next,
        planCredits: { growthPaise: (billing.planCredits?.growthPaise || 0) + intent.growthPaise, whatsappPaise: (billing.planCredits?.whatsappPaise || 0) + intent.whatsappPaise },
        planPurchases: { ...billing.planPurchases, [orderId]: { ...intent, appliedAt: now } } };
}

// Advisory monitoring only; no credit warning implicitly suspends a base channel.
export function planAlerts(billing, now = Date.now()) {
    const a = billing?.planAccess;
    if (a?.version !== 2) return [];
    const alerts = [];
    const until = a.plan === 'trial' ? a.trialEndsAt : a.paidUntil;
    const days = Math.ceil((Number(until) - now) / 86400000);
    if (!Number.isFinite(days) || days <= 0) alerts.push({ priority: 3, text: a.plan === 'trial' ? 'Trial expired — QR and Customer App ordering paused; activate Growth' : 'Subscription renewal overdue' });
    else if (days <= 2) alerts.push({ priority: 2, text: (a.plan === 'trial' ? 'Trial ends' : 'Renewal due') + ' in ' + days + ' day(s)' });
    const credits = billing.planCredits || {};
    if (a.plan === 'growth' && (credits.growthPaise || 0) <= GROWTH_ADVANCE_PAISE / 4)
        alerts.push({ priority: (credits.growthPaise || 0) <= 0 ? 3 : 2, text: 'Growth usage credit low or exhausted — contact restaurant' });
    if (a.whatsappActive && ((credits.whatsappPaise || 0) <= WHATSAPP_ADVANCE_PAISE / 4 || !a.whatsappFunded))
        alerts.push({ priority: (credits.whatsappPaise || 0) <= 0 || !a.whatsappFunded ? 3 : 2, text: 'WhatsApp usage credit low or exhausted' });
    for (const channel of ['pos','qr','app','riders','whatsapp'])
        if (a.stoppedChannels?.[channel]) alerts.push({ priority: 3, text: channel.toUpperCase() + ' manually suspended' });
    return alerts.sort((a,b) => b.priority - a.priority);
}
