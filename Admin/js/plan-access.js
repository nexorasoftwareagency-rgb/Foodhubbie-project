import { auth, billingRef, get } from './firebase.js';
import { state } from './state.js';

const growthSections = new Map([
    ['customer-app', 'Customer App'],
    ['website', 'Restaurant Website'],
    ['riders', 'Rider Dispatch'],
    ['riderAnalytics', 'Rider Analytics'],
    ['liveTracker', 'Live Rider Tracking'],
    ['loyalty', 'Loyalty'],
    ['chat', 'WhatsApp Chat'],
    ['promotions', 'WhatsApp Campaigns'],
]);

let knownStarterScope;
let primedScope;

function scope() {
    return auth.currentUser && `${auth.currentUser.uid}:${billingRef('planAccess').toString()}`;
}

export function isKnownStarter() {
    return Boolean(knownStarterScope && knownStarterScope === scope());
}

export function isGrowthSection(section) {
    return growthSections.has(section);
}

export function primePlanAccess() {
    const current = scope();
    if (!state.adminData || !current || current === primedScope) return;
    primedScope = current;
    void checkGrowthSection('loyalty');
}

export async function checkGrowthSection(section) {
    if (!isGrowthSection(section) || state.adminData?.isSuper || state.adminData?.isSupreme) return 'allow';
    const current = scope();
    if (!current) return 'unavailable';
    try {
        const snap = await get(billingRef('planAccess'));
        if (current !== scope()) return 'changed';
        const access = snap.val();
        if (!access) {
            if (knownStarterScope === current) knownStarterScope = undefined;
            return 'allow'; // Existing outlets have no managed plan record.
        }
        if (access.version !== 1 || !['starter', 'growth'].includes(access.plan)) return 'unavailable';
        knownStarterScope = access.plan === 'starter' ? current : undefined;
        return access.plan === 'starter' ? 'upgrade' : 'allow';
    } catch {
        return current === scope() ? 'unavailable' : 'changed';
    }
}

export function showGrowthComparison(section) {
    const previous = document.getElementById('growthPlanDialog');
    previous?.close();
    previous?.remove();
    const dialog = document.createElement('dialog');
    dialog.id = 'growthPlanDialog';
    dialog.setAttribute('aria-labelledby', 'growthPlanTitle');
    dialog.style.cssText = 'width:min(560px,calc(100% - 24px));max-height:calc(100dvh - 24px);margin:auto;border:1px solid var(--border-color,#cdd9cf);border-radius:16px;padding:clamp(14px,4vw,24px);background:var(--bg-card,#fff);color:var(--text-primary,#162b20);overflow:auto';
    dialog.innerHTML = `
        <h2 id="growthPlanTitle" style="margin:0 0 8px">Upgrade your plan to Growth</h2>
        <p><span id="growthSectionName"></span> is included in Growth.</p>
        <table style="width:100%;text-align:left;font-size:.9rem;margin:16px 0;border-collapse:separate;border-spacing:8px">
            <thead><tr><th scope="col">Feature</th><th scope="col">Starter</th><th scope="col">Growth</th></tr></thead>
            <tbody>
                <tr><th scope="row">Counter POS, table QR and kitchen display</th><td>Included</td><td>Included</td></tr>
                <tr><th scope="row">Menu, tables and core reports</th><td>Included</td><td>Included</td></tr>
                <tr><th scope="row">Restaurant Website and Customer App</th><td>Growth only</td><td>Included</td></tr>
                <tr><th scope="row">Delivery and rider dispatch</th><td>Growth only</td><td>Included</td></tr>
                <tr><th scope="row">Loyalty, WhatsApp ordering and campaigns</th><td>Growth only</td><td>Loyalty included. WhatsApp optional.</td></tr>
            </tbody>
        </table>
        <div style="display:flex;justify-content:flex-end;align-items:center;gap:12px;flex-wrap:wrap">
            <form method="dialog"><button class="btn" autofocus>Close</button></form>
            <a class="btn btn-primary" href="https://www.foodhubbie.in/contact" target="_blank" rel="noopener">Request a Growth upgrade</a>
        </div>`;
    dialog.querySelector('#growthSectionName').textContent = growthSections.get(section);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
}
