import { auth } from '../firebase.js';
import { ensurePlanExperienceStyles } from '../plan-experience.js';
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
    ensurePlanExperienceStyles();
    const title = state.status === 'trial' ? 'Your free setup trial' : state.status === 'active' ? (access.plan === 'growth' ? 'Growth is active' : 'Starter is active') : 'Choose a plan to continue';
    const paidStarter=access.plan==='starter' && state.status==='active';
    const paidGrowth=access.plan==='growth' && state.status==='active';
    const date=value=>Number.isSafeInteger(value)&&value>0?new Date(value).toLocaleDateString('en-IN',{day:'numeric',month:'short',year:'numeric',timeZone:'Asia/Kolkata'}):'—';
    const cards = [
        ['starter','Starter','Counter service and core restaurant management','₹300/month'],
        ['growth','Growth','Direct online ordering and more advanced restaurant tools','₹300/month + 1% on QR and App orders'],
        ['growth-credit','Growth credit top-up','Add ₹1,000 of QR and App usage credit without renewing the subscription.','₹1,000 advance credit'],
        ['whatsapp','WhatsApp ordering','Separate add-on. Requires ₹1,500 advance credit. Available independently of Starter and Growth.','2.5% of eligible orders'],
    ];
    const list=items=>'<ul class="fh-plan-feature-list">'+items.map(item=>'<li>'+item+'</li>').join('')+'</ul>';
    const button=(id,outline=false)=>{
        let quote;try{quote=purchaseQuote(billing,id)}catch{}
        return '<button type="button" class="fh-plan-cta'+(outline?' fh-plan-outline':'')+'" data-plan-buy="'+id+'" disabled>'+(quote?'Estimate '+rupees(quote.amountPaise)+' · checkout unavailable':'Not available for this plan')+'</button>';
    };
    const desc=state.status==='trial'?'Explore all available setup features during your five-day trial. A paid plan starts immediately after a verified payment.':paidStarter?'Your POS subscription is paid. Upgrade to Growth by funding your initial usage credit — your existing subscription month is not charged twice.':paidGrowth?'Your QR and Customer App features are active. Renew your monthly subscription or recharge usage credit separately.':access.plan==='trial'?'Your trial has ended. POS and existing orders remain available; activate Growth to resume online ordering.':'Manage your subscription and ordering credits. Review the payment quote before checkout.';
    let growthQuote;try{growthQuote=purchaseQuote(billing,'growth')}catch{}
    const growthCost=growthQuote?(growthQuote.subscriptionPaise?rupees(growthQuote.subscriptionPaise)+' subscription':'No extra monthly fee')+(growthQuote.growthPaise?' + '+rupees(growthQuote.growthPaise)+' initial usage credit':' · existing credit retained'):'No upgrade or renewal quote currently available.';
    const planName=access.plan==='growth'?'Growth':access.plan==='starter'?'Starter':'Free trial';
    const receiptProducts=Object.fromEntries(cards.map(c=>[c[0],c[1]]));
    const receiptRows=Object.entries(billing.planPurchases||{}).filter(([id,p])=>validOrder(id)&&p?.receipt&&Number.isSafeInteger(p.appliedAt)&&Number.isSafeInteger(p.receipt.amountPaise)).sort((a,b)=>b[1].appliedAt-a[1].appliedAt).slice(0,10);
    const receiptHistory=receiptRows.length?receiptRows.map(([id,p])=>'<div class="fh-plan-row"><div><strong>'+(receiptProducts[p.product]||'Plan payment')+'</strong><p>'+date(p.appliedAt)+' · Verified payment</p></div><strong>'+rupees(p.receipt.amountPaise)+'</strong></div>').join(''):'<p>No verified payments yet. Your first receipt will appear here.</p>';
    host.innerHTML='<section class="fh-plan-experience fh-plan-frame">'+
        '<div class="fh-plan-hero"><span class="fh-plan-kicker">Plans &amp; billing</span><h2>'+title+'</h2><p>'+desc+'</p><div class="fh-plan-summary"><div class="fh-plan-stat"><small>Current plan</small><strong>'+planName+'</strong></div><div class="fh-plan-stat"><small>'+(access.plan==='trial'?'Trial ends':'Paid until')+'</small><strong>'+date(access.plan==='trial'?access.trialEndsAt:access.paidUntil)+'</strong></div><div class="fh-plan-stat"><small>Growth credit</small><strong>'+rupees(planCredits.growthPaise||0)+'</strong></div></div></div>'+
        '<p data-plan-checkout-notice role="status" class="fh-plan-status">'+(connection?'Checking secure payment availability…':'Online payment activation is not available yet. Contact FoodHubbie for plan activation assistance.')+'</p>'+
        '<p class="fh-plan-status" role="status" aria-live="polite" data-plan-status></p><div class="fh-plan-section-title"><h3>Choose your monthly plan</h3><span class="fh-plan-muted">Pay only for the features you need</span></div>'+
        '<div class="fh-plan-grid"><article class="fh-plan-panel"><span class="fh-plan-chip">'+(paidStarter?'Current plan':'Core restaurant tools')+'</span><h3>Starter</h3><div class="fh-plan-price">₹300 <small>/ month</small></div><p>Run your restaurant’s core operations.</p>'+list(['POS billing and KDS','Menu, inventory and staff management','Reports and payment records'])+'<div class="fh-plan-quote">₹300 monthly subscription</div>'+button('starter',true)+'</article>'+
        '<article class="fh-plan-panel fh-plan-highlight"><span class="fh-plan-chip">'+(paidGrowth?'Current plan':'Direct online ordering')+'</span><h3>Growth</h3><div class="fh-plan-price">₹300 <small>/ month</small></div><p>Everything in Starter, plus 1% usage on eligible QR and Customer App orders.</p>'+list(['QR table ordering','Customer App and branded restaurant website','Riders, loyalty and feedback','Promotional campaigns (separate messaging credits)'])+'<div class="fh-plan-quote">'+growthCost+'</div>'+button('growth')+'</article></div>'+
        '<div class="fh-plan-section-title"><h3>Usage credit &amp; add-ons</h3><span class="fh-plan-muted">Separate from your monthly subscription</span></div><div class="fh-plan-grid"><article class="fh-plan-panel"><h3>Growth recharge</h3><div class="fh-plan-price">'+rupees(planCredits.growthPaise||0)+'</div><p>Available usage credit. Add ₹1,000 when needed; unused credit carries forward.</p>'+button('growth-credit',true)+'</article><article class="fh-plan-panel"><h3>WhatsApp ordering</h3><div class="fh-plan-price">'+rupees(planCredits.whatsappPaise||0)+'</div><p>Separate ₹1,500 initial credit; 2.5% of eligible orders. Activation is subject to availability.</p>'+button('whatsapp',true)+'</article></div>'+
        '<div class="fh-plan-grid"><article class="fh-plan-panel"><h3>Verified usage</h3><div class="fh-plan-row"><span>Growth fees</span><strong>'+rupees(planUsage.totals?.growthFeesPaise||0)+'</strong></div><div class="fh-plan-row"><span>WhatsApp fees</span><strong>'+rupees(planUsage.totals?.whatsappFeesPaise||0)+'</strong></div><p>Only confirmed eligible orders and refunds appear in usage totals.</p>'+(legacyPlanSnapshot?'<p>Legacy balance retained: '+rupees(legacyPlanSnapshot.remainingLegacyBalancePaise)+'</p>':'')+(Object.values(planNoticeOutbox).some(n=>n.type==='whatsapp_credit_exhausted')&&access.whatsappActive&&!access.whatsappFunded?'<p role="alert">WhatsApp ordering is paused — usage credit exhausted.</p>':'')+'</article><article class="fh-plan-panel"><h3>Payment history</h3>'+receiptHistory+'</article></div>'+
        '</section>';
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
