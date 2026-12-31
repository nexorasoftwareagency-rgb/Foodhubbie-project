import { auth } from '../firebase.js';
import { planState, purchaseQuote } from '../../shared/plan-access.js';
const endpoint = window.FOODHUBBIE_PLAN_BILLING_ENDPOINT || 'https://us-central1-foodhubbie-10.cloudfunctions.net/tenantPlanBilling';
const rupees = p => `₹${(p / 100).toLocaleString('en-IN')}`;
async function api(path, body) {
    const token = await auth.currentUser?.getIdToken();
    if (!token) throw new Error('Sign in to continue.');
    const response = await fetch(endpoint + path, { method:'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type':'application/json' }, body: JSON.stringify(body) });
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
    // Production provider payment is not yet released. Do not imply checkout
    // works or collect money while the authoritative usage ledger is disabled.
    // The server accepts isolated sandbox checkout only.
    const project = window.firebaseConfig?.projectId;
    const checkoutAvailable = access.ledgerEnabled === true && !!project && project !== 'foodhubbie-10' && !!window.FOODHUBBIE_PLAN_BILLING_ENDPOINT;
    const title = state.status === 'trial' ? `Free trial · ${state.daysRemaining} days remaining` : state.status === 'active' ? `${access.plan === 'growth' ? 'Growth' : 'Starter'} plan active` : 'Choose a plan to continue';
    const cards = [
        ['starter','Starter','POS billing, menu, kitchen display and core management. No QR ordering, Customer App or riders.','₹300/month'],
        ['growth','Growth','Everything in Starter, plus QR ordering, Customer App, restaurant website, riders and loyalty.','₹300/month + 1% on QR and App orders'],
        ['growth-credit','Growth credit top-up','Add ₹1,000 of QR and App usage credit without renewing the subscription.','₹1,000 advance credit'],
        ['whatsapp','WhatsApp ordering','Separate add-on. Requires ₹1,500 advance credit. Available independently of Starter and Growth.','2.5% of eligible orders'],
    ];
    host.innerHTML = `<section style="display:grid;gap:14px"><div class="mob-card" style="padding:18px"><h2>${title}</h2><p class="text-muted-small">${state.status === 'trial' ? 'Set up and explore now. Activating either base plan ends your free trial immediately. QR and App orders pause at trial expiry unless Growth is activated.' : (access.plan === 'trial' ? 'QR and Customer App ordering are paused. Activate Growth to resume. POS and existing orders remain available.' : 'Manage your subscription and independently funded ordering channels.')}</p>${checkoutAvailable ? '' : '<p role="status" class="text-muted-small">Online payment activation is not available yet. Contact FoodHubbie for plan activation assistance. No payment will be collected here until checkout is enabled.</p>'}${access.paidUntil && state.status === 'active' ? `<p>Paid until ${new Date(access.paidUntil).toLocaleDateString('en-IN')}</p>` : ''}</div><h3>Monthly plans</h3><div class="fh-products">${cards.map(([id,name,description,rate]) => {
        let quote; try { quote = purchaseQuote(billing, id); } catch { /* not eligible */ }
        const current = access.plan === id && state.status === 'active';
        const label = current ? 'Your current plan' : id === 'starter' ? 'For counter service' : id === 'growth' ? 'For QR and delivery' : '';
        const divider = id === 'growth-credit' ? '</div><h3>Optional credit and add-ons</h3><div class="fh-products">' : '';
        return `${divider}<article class="mob-card${current ? ' fh-current' : ''}" style="padding:16px;display:flex;flex-direction:column;gap:10px">${label ? '<small>'+label+'</small>' : ''}<h3>${name}</h3><strong>${rate}</strong><p>${description}</p>${id === 'growth' ? `<p>Usage credit: ${rupees(planCredits.growthPaise || 0)}</p>` : id === 'whatsapp' ? `<p>Usage credit: ${rupees(planCredits.whatsappPaise || 0)}</p>` : ''}<button type="button" class="${id === 'growth-credit' || id === 'whatsapp' ? 'btn-secondary' : 'btn-primary'}" data-plan-buy="${id}" ${quote && checkoutAvailable ? '' : 'disabled'}>${quote ? (checkoutAvailable ? `Pay ${rupees(quote.amountPaise)}` : `Estimate ${rupees(quote.amountPaise)} · checkout unavailable`) : 'Not available for this plan'}</button></article>`;
    }).join('')}</div><div class="mob-card" style="padding:16px"><h3>Verified usage ledger</h3><p>Growth fees: ${rupees(planUsage.totals?.growthFeesPaise || 0)} · WhatsApp fees: ${rupees(planUsage.totals?.whatsappFeesPaise || 0)}</p><p class="text-muted-small">Includes confirmed eligible order charges and refunds. Subscription payments are separate.</p>${legacyPlanSnapshot ? `<p>Legacy balance retained at renewal: ${rupees(legacyPlanSnapshot.remainingLegacyBalancePaise)}</p>` : ''}${Object.values(planNoticeOutbox).some(n => n.type === 'whatsapp_credit_exhausted') && access.whatsappActive && !access.whatsappFunded ? '<p role="alert" style="color:#b91c1c">WhatsApp ordering is paused — advance credit exhausted. Recharge to resume unless FoodHubbie has manually stopped the channel.</p>' : ''}</div><p class="text-muted-small" role="status" data-plan-status></p></section>`;
    const status = host.querySelector('[data-plan-status]');
    const buttons = [...host.querySelectorAll('[data-plan-buy]')];
    buttons.forEach(button => button.addEventListener('click', async () => {
        if (button.disabled) return;
        buttons.forEach(b => b.disabled = true);
        status.textContent = 'Preparing secure checkout…';
        try {
            const result = await api('/create', { product: button.dataset.planBuy });
            if (result.status === 'PAID') { status.textContent = 'Payment confirmed. Refreshing plan…'; return; }
            const Cashfree = await loadCheckout();
            await Cashfree({ mode: result.mode }).checkout({ paymentSessionId: result.paymentSessionId, redirectTarget: '_self' });
        } catch (e) { status.textContent = e.message; }
        finally { buttons.forEach(b => { try { purchaseQuote(billing, b.dataset.planBuy); b.disabled = false; } catch { b.disabled = true; } }); }
    }));
    const payment = new URLSearchParams(location.search).get('planPayment');
    if (checkoutAvailable && payment && /^fh_[a-f0-9]{32}$/.test(payment)) {
        host.firstElementChild.prepend(status);
        async function verify(){
            buttons.forEach(b=>b.disabled=true);
            status.textContent='Verifying payment. Do not pay again.';
            try {
                const result=await api('/confirm',{orderId:payment});
                if(!host.contains(status))return;
                if(result.status==='PAID'){
                    status.textContent='Payment confirmed. Refreshing plan…';
                    history.replaceState({},'',location.pathname+location.hash);
                    buttons.forEach(b=>{try{purchaseQuote(billing,b.dataset.planBuy);b.disabled=false;}catch{b.disabled=true;}});
                    return;
                }
                if(['FAILED','EXPIRED','TERMINATED'].includes(result.status)){
                    status.textContent='Payment '+result.status.toLowerCase()+'. Check your payment history before retrying.';
                    history.replaceState({},'',location.pathname+location.hash);
                    buttons.forEach(b=>{try{purchaseQuote(billing,b.dataset.planBuy);b.disabled=false;}catch{b.disabled=true;}});
                    return;
                }
                status.textContent='Payment pending. Do not pay again. ';
            } catch {
                status.textContent='Unable to verify payment. Check your connection before retrying verification. ';
            }
            const retry=document.createElement('button');
            retry.type='button';retry.textContent='Check payment';retry.onclick=verify;
            status.append(retry);
        }
        verify();
    }
    return true;
}
