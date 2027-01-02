// Feature-specific plan gates and the shared responsive billing visual language.
// UI only: checkout authorization, public order acceptance and usage accounting
// remain enforced by the existing server and database rules.
const features = {
    'promotions': ['Promotional campaigns','Reach returning customers with targeted WhatsApp campaigns.', ['Compose and schedule promotional messages','Share restaurant offers and menus with customers','Monitor campaign delivery; separate messaging credits and connection requirements still apply']],
    'tables': ['Table and QR ordering','Let guests order at the table without waiting for staff.', ['Publish unique QR codes for each table','Receive table orders and customer requests in one place','Track live table sessions and service progress']],
    'customer-app': ['Customer App','Give returning guests a direct way to order from your restaurant.', ['Share your own online menu and ordering link','Accept takeaway and delivery orders directly','Build a repeat customer base']],
    'riders': ['Rider management','Organize your own delivery team from the dashboard.', ['Assign delivery orders to riders','Manage rider profiles and availability','Track deliveries in one place']],
    'riderAnalytics': ['Rider analytics','Understand how your delivery operation performs.', ['Review rider delivery activity','Compare performance over time','Identify service delays']],
    'liveTracker': ['Live delivery tracker','See the progress of your delivery team.', ['Follow active rider locations where available','Coordinate dispatch and delivery status','Respond to delays faster']],
    'loyalty': ['Loyalty program','Encourage guests to come back with rewards.', ['Configure points and rewards','Recognize repeat customers','Manage redemptions and reward history']],
    'feedback': ['Customer feedback','Learn what guests think about their experience.', ['Review feedback in one dashboard','Identify recurring service issues','Improve the guest experience']],
    'website': ['Restaurant website','Give your restaurant a branded digital presence.', ['Customize your website and public menu','Share your restaurant link with customers','Make it easier to discover and order']],
    'qr-menu-offer': ['QR menu and offers','Make your dine-in digital menu more useful.', ['Customize the QR menu experience','Manage offers shown to guests','Connect guests to direct ordering']],
    'delivery-fee': ['Delivery configuration','Control how you charge for delivery orders.', ['Configure delivery fee rules','Set transparent charges for customers','Manage your delivery ordering experience']],
    'chat': ['WhatsApp ordering','Connect customer conversations and orders with FoodHubbie.', ['Handle customer messages','Receive WhatsApp orders when enabled','Manage conversations and ordering in one place']]
};
export const planGateTabs = Object.keys(features);
export const settingsPlanGateTabs = ['website','loyalty','qr-menu-offer','delivery-fee','whatsapp-bot'];
export function gateFeature(tab, access, policy) {
    if (access?.version !== 2 || !policy) return null;
    const key = tab === 'whatsapp-bot' ? 'chat' : tab;
    if (!features[key]) return null;
    const growth = access.plan === 'growth' || policy.status === 'trial';
    const channel = ({tables:'qr','qr-menu-offer':'qr','customer-app':'app',riders:'riders',riderAnalytics:'riders',liveTracker:'riders',chat:'whatsapp'})[key];
    if (channel && access.stoppedChannels?.[channel] === true) return { key, feature:features[key], suspended:true };
    if (key === 'chat') return policy.whatsapp ? null : { key, feature:features[key], whatsapp:true };
    if (!growth || (channel && !policy[channel])) return {key, feature:features[key]};
    return null;
}
// Keep the upgrade destination discoverable even when the underlying loyalty feature is off.
export function loyaltyNavVisible(access, policy, enabled) {
    return enabled === true || !!gateFeature('loyalty', access, policy);
}
const css = [
'.fh-plan-locked > :not([data-plan-gate]){display:none!important}',
'.fh-plan-experience{--fh-ink:var(--text-primary,#172b26);--fh-muted:var(--text-secondary,#596b65);--fh-line:var(--border,#dce4df);--fh-surface:var(--surface,#fff);color:var(--fh-ink);font:inherit;min-width:0;line-height:1.5}',
'.fh-plan-experience *{box-sizing:border-box}',
'.fh-plan-experience h2,.fh-plan-experience h3,.fh-plan-experience p{margin:0}',
'.fh-plan-experience h2{font-size:clamp(23px,3vw,32px);font-weight:750;letter-spacing:-.035em;line-height:1.15}',
'.fh-plan-experience h3{font-size:19px;letter-spacing:-.015em;line-height:1.25}',
'.fh-plan-experience p,.fh-plan-muted{color:var(--fh-muted);font-size:14px}',
'.fh-plan-kicker{font-size:12px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:#17674f;display:block}',
'.fh-plan-frame{display:grid;gap:20px;max-width:1100px;margin:0 auto;padding:clamp(12px,2.5vw,28px) 0}',
'.fh-plan-hero{padding:clamp(22px,4vw,40px);background:#eaf5ef;color:#153e30;border:1px solid #c9e3d4;border-radius:20px;display:grid;gap:14px;align-items:start}',
'.fh-plan-hero p{color:#3f6656;max-width:65ch}',
'.fh-plan-hero .fh-plan-kicker{color:#17674f}',
'.fh-plan-feature-list{display:grid;gap:11px;list-style:none;padding:0;margin:0}',
'.fh-plan-feature-list li{display:flex;gap:10px;align-items:flex-start;font-size:14px;line-height:1.4}',
'.fh-plan-feature-list li:before{content:"✓";color:#178454;font-weight:800;flex:none}',
'.fh-plan-cta{border:0;border-radius:10px;min-height:46px;padding:12px 18px;background:#17674f;color:white;font-weight:700;font-size:14px;cursor:pointer;line-height:1.35;white-space:normal;text-align:center}',
'.fh-plan-cta:hover:not(:disabled){background:#10543e}',
'.fh-plan-cta:focus-visible{outline:3px solid #56ad91;outline-offset:3px}',
'.fh-plan-cta:disabled{background:#e5eae7;color:#586a62;cursor:not-allowed}',
'.fh-plan-outline{background:transparent;color:var(--fh-ink);border:1px solid var(--fh-line)}',
'.fh-plan-outline:hover:not(:disabled){background:#eaf5ef;color:#153e30}',
'.fh-plan-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}',
'.fh-plan-panel{border:1px solid var(--fh-line);background:var(--fh-surface);border-radius:16px;padding:clamp(16px,2.4vw,24px);display:grid;gap:13px;min-width:0;align-content:start}',
'.fh-plan-panel.fh-plan-highlight{border:2px solid #329778;padding:calc(clamp(16px,2.4vw,24px) - 1px)}',
'.fh-plan-price{font-size:34px;font-weight:750;letter-spacing:-.04em;line-height:1.15}',
'.fh-plan-price small{font-size:14px;font-weight:500;letter-spacing:normal;color:var(--fh-muted)}',
'.fh-plan-chip{display:inline-flex;width:max-content;max-width:100%;padding:5px 10px;font-size:12px;font-weight:700;border-radius:100px;background:#d8efe2;color:#15543c}',
'.fh-plan-section-title{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:center}',
'.fh-plan-summary{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}',
'.fh-plan-stat{padding:14px;border:1px solid var(--fh-line);border-radius:12px;display:grid;gap:5px;min-width:0}',
'.fh-plan-stat strong{font-size:19px;overflow-wrap:anywhere}',
'.fh-plan-status{font-size:13px;padding:12px;border-radius:10px;border:1px solid var(--fh-line);background:var(--fh-surface);color:var(--fh-muted)}',
'.fh-plan-status:empty{display:none}',
'.fh-plan-quote{font-size:14px;font-weight:700;padding:10px 12px;border-radius:9px;background:#eff5f1;color:#264d3d}',
'.fh-plan-row{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;border-top:1px solid var(--fh-line);padding:12px 0}',
'.fh-plan-row:last-child{padding-bottom:0}',
'.fh-plan-gate-actions{display:flex;gap:12px;align-items:center;flex-wrap:wrap}',
'@media(max-width:680px){.fh-plan-grid,.fh-plan-summary{grid-template-columns:1fr}.fh-plan-hero{padding:20px}.fh-plan-frame{gap:14px}.fh-plan-cta{width:100%}.fh-plan-price{font-size:30px}}'
].join('\n');
export function ensurePlanExperienceStyles() {
    if (document.getElementById('fh-plan-experience-css')) return;
    const style=document.createElement('style');
    style.id='fh-plan-experience-css';style.textContent=css;
    document.head.append(style);
}
export function renderPlanGate(host, gate, {canManage, onActivate, activeStarter} = {}) {
    if (!host) return false;
    host.querySelector(':scope > [data-plan-gate]')?.remove();
    host.classList.toggle('fh-plan-locked', !!gate);
    if (!gate) return false;
    ensurePlanExperienceStyles();
    const [title,subtitle,benefits]=gate.feature;
    const panel=document.createElement('section');
    panel.dataset.planGate=gate.key;
    panel.className='fh-plan-experience fh-plan-frame';
    const heading=gate.suspended?'Feature paused':gate.whatsapp?'WhatsApp add-on required':'Available with Growth';
    const detail=gate.suspended?'FoodHubbie has suspended this channel. Contact support to restore access.':gate.whatsapp?'WhatsApp is a separately funded add-on. Growth alone does not activate it.':'Activate Growth to unlock this feature. Your Starter POS and saved orders remain available.';
    panel.innerHTML='<div class="fh-plan-hero"><span class="fh-plan-kicker">'+heading+'</span><h2>'+title+'</h2><p>'+subtitle+'</p><p>'+detail+'</p></div><div class="fh-plan-grid"><article class="fh-plan-panel"><h3>What you can do</h3><ul class="fh-plan-feature-list">'+benefits.map(b=>'<li>'+b+'</li>').join('')+'</ul></article><article class="fh-plan-panel"><h3>'+(gate.suspended?'Need assistance?':gate.whatsapp?'Separate add-on':'Unlock with Growth')+'</h3><p>'+(gate.suspended?'Contact FoodHubbie support.':gate.whatsapp?'₹1,500 initial credit · 2.5% per eligible order. Live activation is subject to availability.':activeStarter?'Your paid Starter month is retained. Initial Growth usage credit is ₹1,000; no second monthly fee for this upgrade.':'₹300/month for POS plus ₹1,000 initial Growth usage credit. QR and App usage is charged at 1% of eligible orders.')+'</p><div class="fh-plan-gate-actions"></div></article></div>';
    const actions=panel.querySelector('.fh-plan-gate-actions');
    if (!gate.suspended && canManage) {
        const btn=document.createElement('button');btn.type='button';btn.className='fh-plan-cta';btn.textContent=gate.whatsapp?'View plans and add-ons':'Activate Growth';btn.onclick=()=>onActivate?.(gate.whatsapp?'whatsapp':'growth');actions.append(btn);
    } else if (!gate.suspended) {
        const hint=document.createElement('p');hint.textContent='Ask your restaurant owner to manage the plan.';actions.append(hint);
    }
    host.prepend(panel);
    return true;
}
