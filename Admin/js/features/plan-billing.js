import { auth } from '../firebase.js';
import { planState, purchaseQuote } from '../../shared/plan-access.js';
const validOrder = id => /^fh_[a-f0-9]{32}$/.test(id || '');
function billingConnection() {
    const project = window.firebaseConfig?.projectId;
    if (project === 'foodhubbie-10') return {
        endpoint: 'https://us-central1-foodhubbie-10.cloudfunctions.net/tenantPlanBilling', mode: 'production'
    };
    if (!/^foodhubbie-payment-sandbox(?:-[a-z0-9]{1,4})?$/.test(project || '')) return null;
    const endpoint = 'https://us-central1-' + project + '.cloudfunctions.net/tenantPlanBilling';
    // Never forward a Firebase ID token to an arbitrary configured origin.
    return window.FOODHUBBIE_PLAN_BILLING_ENDPOINT === endpoint ? { endpoint, mode: 'sandbox' } : null;
}
const rupees = p => `₹${(p / 100).toLocaleString('en-IN')}`;
async function api(connection, path, body = {}) {
    if (!connection) throw new Error('Payment service is not configured.');
    const token = await auth.currentUser?.getIdToken();
    if (!token) throw new Error('Sign in to continue.');
    const response = await fetch(connection.endpoint + path, { method:'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type':'application/json' }, body: JSON.stringify(body), cache: 'no-store' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Payment request failed.');
    return data;
}
let sdk;
function loadCheckout() {
    if (window.Cashfree) return Promise.resolve(window.Cashfree);
    if (!sdk) sdk = new Promise((resolve, reject) => {
        const script = document.createElement('script'); script.src = 'https://sdk.cashfree.com/js/v3/cashfree.js';
        script.onload = () => resolve(window.Cashfree); script.onerror = () => { sdk = null; reject(new Error('Could not load checkout. Try again.')); }; document.head.append(script);
    });
    return sdk;
}
export function renderPlanBilling(host, billing) {
    if (!host || billing?.planAccess?.version !== 2) return false;
    const { planAccess: access, planCredits = {}, planUsage = {}, legacyPlanSnapshot, planNoticeOutbox = {} } = billing;
    const state = planState(access);
    // The server, not a local Firebase flag or an estimate, authorizes checkout.
    // Production's billing routes remain disabled until the separate release gate.
    const connection = access.ledgerEnabled === true ? billingConnection() : null;
    let checkoutAvailable = false;
    const title = state.status === 'trial' ? `Free trial · ${state.daysRemaining} days remaining` : state.status === 'active' ? `${access.plan === 'growth' ? 'Growth' : 'Starter'} plan active` : 'Choose a plan to continue';
    const cards = [
        ['starter','Starter','POS billing, menu, kitchen display and core management. No QR ordering, Customer App or riders.','₹300/month'],
        ['growth','Growth','Everything in Starter, plus QR ordering, Customer App, restaurant website, riders and loyalty.','₹300/month + 1% on QR and App orders'],
        ['growth-credit','Growth credit top-up','Add ₹1,000 of QR and App usage credit without renewing the subscription.','₹1,000 advance credit'],
        ['whatsapp','WhatsApp ordering','Separate add-on. Requires ₹1,500 advance credit. Available independently of Starter and Growth.','2.5% of eligible orders'],
    ];
    host.innerHTML = `<section style="display:grid;gap:14px"><div class="mob-card" style="padding:18px"><h2>${title}</h2><p class="text-muted-small">${state.status === 'trial' ? 'Set up and explore now. Activating either base plan ends your free trial immediately. QR and App orders pause at trial expiry unless Growth is activated.' : (access.plan === 'trial' ? 'QR and Customer App ordering are paused. Activate Growth to resume. POS and existing orders remain available.' : 'Manage your subscription and independently funded ordering channels.')}</p><p data-plan-checkout-notice role="status" class="text-muted-small">${connection ? 'Checking secure payment availability…' : 'Online payment activation is not available yet. Contact FoodHubbie for plan activation assistance.'}</p>${access.paidUntil && state.status === 'active' ? `<p>Paid until ${new Date(access.paidUntil).toLocaleDateString('en-IN')}</p>` : ''}</div><h3>Monthly plans</h3><div class="fh-products">${cards.map(([id,name,description,rate]) => {
        let quote; try { quote = purchaseQuote(billing, id); } catch { /* not eligible */ }
        const current = access.plan === id && state.status === 'active';
        const label = current ? 'Your current plan' : id === 'starter' ? 'For counter service' : id === 'growth' ? 'For QR and delivery' : '';
        const divider = id === 'growth-credit' ? '</div><h3>Optional credit and add-ons</h3><div class="fh-products">' : '';
        return `${divider}<article class="mob-card${current ? ' fh-current' : ''}" style="padding:16px;display:flex;flex-direction:column;gap:10px">${label ? '<small>'+label+'</small>' : ''}<h3>${name}</h3><strong>${rate}</strong><p>${description}</p>${id === 'growth' ? `<p>Usage credit: ${rupees(planCredits.growthPaise || 0)}</p>` : id === 'whatsapp' ? `<p>Usage credit: ${rupees(planCredits.whatsappPaise || 0)}</p>` : ''}<button type="button" class="${id === 'growth-credit' || id === 'whatsapp' ? 'btn-secondary' : 'btn-primary'}" data-plan-buy="${id}" disabled>${quote ? `Estimate ${rupees(quote.amountPaise)} · checkout unavailable` : 'Not available for this plan'}</button></article>`;
    }).join('')}</div><div class="mob-card" style="padding:16px"><h3>Verified usage ledger</h3><p>Growth fees: ${rupees(planUsage.totals?.growthFeesPaise || 0)} · WhatsApp fees: ${rupees(planUsage.totals?.whatsappFeesPaise || 0)}</p><p class="text-muted-small">Includes confirmed eligible order charges and refunds. Subscription payments are separate.</p>${legacyPlanSnapshot ? `<p>Legacy balance retained at renewal: ${rupees(legacyPlanSnapshot.remainingLegacyBalancePaise)}</p>` : ''}${Object.values(planNoticeOutbox).some(n => n.type === 'whatsapp_credit_exhausted') && access.whatsappActive && !access.whatsappFunded ? '<p role="alert" style="color:#b91c1c">WhatsApp ordering is paused — advance credit exhausted. Recharge to resume unless FoodHubbie has manually stopped the channel.</p>' : ''}</div><p class="text-muted-small" role="status" data-plan-status></p></section>`;
    const status = host.querySelector('[data-plan-status]');
    const notice = host.querySelector('[data-plan-checkout-notice]');
    const buttons = [...host.querySelectorAll('[data-plan-buy]')];
    const quoteMap = new Map();
    const stillMounted = () => host.contains(status);
    const url = new URLSearchParams(window.location?.search || '');
    let payment = validOrder(url.get('planPayment')) ? url.get('planPayment') : null;
    let busy = false;
    let pending = null;

    function syncButtons() {
        if (!stillMounted()) return;
        buttons.forEach(b => {
            const amount = quoteMap.get(b.dataset.planBuy);
            const eligible = Number.isSafeInteger(amount) && amount > 0;
            b.disabled = !checkoutAvailable || !eligible || busy || !!payment || (!!pending && pending.product !== b.dataset.planBuy);
            if (checkoutAvailable) b.textContent = pending && pending.product !== b.dataset.planBuy ? 'Finish existing payment first' : eligible ? `${pending?.product === b.dataset.planBuy ? 'Resume' : 'Pay'} ${rupees(amount)}` : 'Not available for this plan';
            else {
                try { b.textContent = 'Estimate ' + rupees(purchaseQuote(billing, b.dataset.planBuy).amountPaise) + ' · checkout unavailable'; }
                catch { b.textContent = 'Not available for this plan'; }
            }
        });
    }
    async function refreshStatus() {
        checkoutAvailable = false;
        quoteMap.clear();
        pending = null;
        syncButtons();
        if (!connection || !auth.currentUser) return;
        try {
            const data = await api(connection, '/status');
            if (!stillMounted()) return;
            // Do not offer a quote if the RTDB snapshot is older than the server.
            if (data.plan !== access.plan || data.checkoutEnabled !== true) {
                notice.textContent = 'Online payment activation is currently unavailable. Existing payments can still be checked.';
                return;
            }
            for (const q of data.quotes || []) {
                if (cards.some(c => c[0] === q.product) && Number.isSafeInteger(q.amountPaise) && q.amountPaise > 0) quoteMap.set(q.product, q.amountPaise);
            }
            if (data.pendingOrderId) {
                const p = (data.purchases || []).find(x => x.orderId === data.pendingOrderId);
                if (!p || !validOrder(p.orderId) || !cards.some(c => c[0] === p.product) ||
                    !Number.isSafeInteger(p.amountPaise) || p.amountPaise <= 0) {
                    notice.textContent = 'A payment is pending reconciliation. Contact FoodHubbie before paying again.';
                    return;
                }
                pending = p;
                quoteMap.set(p.product, p.amountPaise);
            }
            checkoutAvailable = true;
            notice.textContent = pending ? 'An existing payment is pending. Resume only that payment.' : 'Secure checkout is available. FoodHubbie bears the gateway charges.';
        } catch {
            if (stillMounted()) notice.textContent = 'Online payment activation is currently unavailable. Contact FoodHubbie if you need assistance.';
        } finally { syncButtons(); }
    }
    buttons.forEach(button => button.addEventListener('click', async () => {
        if (button.disabled || busy || !checkoutAvailable || payment) return;
        const amount = quoteMap.get(button.dataset.planBuy);
        if (!Number.isSafeInteger(amount) || amount <= 0) return;
        busy = true; syncButtons();
        status.textContent = 'Preparing secure checkout…';
        try {
            const result = await api(connection, '/create', { product: button.dataset.planBuy });
            if (!stillMounted()) return;
            if (result.status === 'PAID') {
                status.textContent = 'Payment confirmed. Refreshing plan…';
                return;
            }
            if (result.status !== 'ACTIVE' || result.mode !== connection.mode ||
                result.amountPaise !== amount || !validOrder(result.orderId) ||
                typeof result.paymentSessionId !== 'string' || !result.paymentSessionId) {
                throw new Error('Payment details changed. Do not pay again until billing status is refreshed.');
            }
            const Cashfree = await loadCheckout();
            if (!stillMounted()) return;
            await Cashfree({ mode: connection.mode }).checkout({ paymentSessionId: result.paymentSessionId, redirectTarget: '_self' });
        } catch (e) {
            if (stillMounted()) status.textContent = e.message;
        } finally {
            if (stillMounted()) { await refreshStatus(); busy = false; syncButtons(); }
        }
    }));
    async function verify() {
        if (!payment || busy || !connection) return;
        busy = true; syncButtons();
        status.textContent = 'Verifying payment. Do not pay again.';
        try {
            const result = await api(connection, '/confirm', { orderId:payment });
            if (!stillMounted()) return;
            if (result.status === 'PAID' || ['FAILED','EXPIRED','TERMINATED'].includes(result.status)) {
                status.textContent = result.status === 'PAID' ? 'Payment confirmed. Refreshing plan…' : 'Payment ' + result.status.toLowerCase() + '. Check payment history before retrying.';
                payment = null;
                url.delete('planPayment');
                history.replaceState({}, '', window.location.pathname + (url.size ? '?' + url.toString() : '') + window.location.hash);
                return;
            }
            status.textContent = 'Payment pending. Do not pay again. ';
        } catch {
            if (!stillMounted()) return;
            status.textContent = 'Unable to verify payment. Try checking again. ';
        } finally {
            if (stillMounted()) { await refreshStatus(); busy = false; syncButtons(); }
        }
        if (!stillMounted() || !payment) return;
        const retry = document.createElement('button');
        retry.type='button'; retry.textContent='Check payment'; retry.onclick=verify;
        status.append(retry);
    }
    // A paid return must reconcile even when new checkout has been paused.
    if (connection && payment) verify();
    else if (connection) refreshStatus();
    return true;
}
