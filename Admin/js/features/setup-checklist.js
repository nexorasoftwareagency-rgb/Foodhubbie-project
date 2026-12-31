import { planState } from '../../shared/plan-access.js';
/**
 * FoodHubbie ERP | SETUP CHECKLIST  (Admin/js/features/setup-checklist.js)
 *
 * Dashboard panel shown while the outlet is LOCKED ("setup mode").
 * It leads with the ONE step that unblocks go-live and links straight to the
 * control that performs it — no dead ends, no buttons that only open a paywall.
 *
 * Progress is derived from the owner email, store profile, menu and wallet.
 * It resumes correctly after refresh or re-login.
 * Read-only: it never writes.
 *
 */
import { state } from '../state.js';
import { auth, Outlet, billingRef, get, query, limitToLast } from '../firebase.js';
import { canAccessTab, switchTab, supportWaFor } from '../ui.js';
import { computeWallet, MIN_TOPUP } from '../../shared/cost-math.js';

const PANEL_ID = 'setupChecklist';
// Published minimum: ₹1,000, or ₹1,500 once the outlet has a WhatsApp bot. Recomputed
// per load from the bot node, so the copy and the pay request always agree.
let WALLET_AMOUNT = `\u20B9${MIN_TOPUP.toLocaleString('en-IN')}`;

async function exists(path) {
    try {
        const snap = await get(query(Outlet.ref(path), limitToLast(1)));
        return snap.exists();
    } catch (_) {
        return null; // unknown (offline / no permission) — never claim done or not done
    }
}

async function collectTasks() {
    const [storeSnap, hasCategories, hasDishes, billingSnap, botSnap, requestedBot] = await Promise.all([
        get(Outlet.ref('settings/Store')).catch(() => null),
        exists('categories'),
        exists('dishes'),
        get(billingRef()).catch(() => null),
        get(Outlet.ref('bot/transport')).catch(() => null),
        get(Outlet.ref('whatsapp/requestedConnect')).catch(() => null),
    ]);
    // A brand-new outlet simply has no Store node yet — that is "not done", not "unknown".
    // `null` is reserved for a read that actually failed.
    const store = storeSnap ? (storeSnap.exists() ? storeSnap.val() : {}) : null;
    // null = could not read billing (never claim done / not done)
    const hasWhatsApp = Boolean(botSnap?.exists() || requestedBot?.val() === 'meta');
    const wallet = billingSnap ? computeWallet({ billing: billingSnap.val() || {}, hasWhatsApp }) : null;
    const topUpDone = wallet ? wallet.topUpDone : null;
    WALLET_AMOUNT = `\u20B9${(wallet ? wallet.minTopUp : MIN_TOPUP).toLocaleString('en-IN')}`;
    const user = auth.currentUser;

    const version2 = billingSnap?.val()?.planAccess?.version === 2;
    const access = planState(billingSnap?.val()?.planAccess);
    const tasks = [
        { id: 'profile', required: true, done: store ? !!(store.storeName && store.address) : null,
          title: 'Confirm your restaurant details',
          hint: 'Check the restaurant name and add the address shown on bills and your menu.',
          cta: { label: 'Open restaurant details', tab: 'settings', subtab: 'general', focus: '#settingStoreAddress' } },

        { id: 'category', required: true, done: hasCategories,
          title: 'Create a menu category',
          hint: 'Every dish lives inside a category — start with one like "Pizza" or "Starters".',
          cta: { label: 'Add a category', tab: 'categories', open: '#btnOpenCatDrawer' } },

        { id: 'menu', required: true, done: hasDishes,
          title: 'Add your first dish',
          hint: 'Customers cannot order until your menu has at least one dish.',
          cta: { label: 'Add a dish', tab: 'menu', open: '#btnAddDishChoice' } },

        ...(user?.email ? [{ id: 'verify', required: true, done: user.emailVerified === true,
          title: 'Verify your sign-in email',
          hint: 'Open the verification email, then use Check again in this dashboard.',
          cta: { label: 'Open email verification', verify: true } }] : []),

        ...(version2 ? [{ id: 'plan', required: false, done: access.status === 'active',
          title: 'Choose and activate your plan', hint: 'Use the first five days to set up. Activate Growth to keep QR and App ordering after the trial. Paying for a base plan ends the trial.',
          cta: { label: 'Compare plans', tab: 'costs' } }] : [{ id: 'topup', required: true, done: topUpDone,
          title: `Add ${WALLET_AMOUNT} to your wallet`,
          hint: topUpDone
              ? 'Wallet funding is recorded.'
              : "This is your order balance, not a fee: it pays for the orders you take. Pay by UPI or bank transfer and we'll add it.",
          cta: { label: 'Contact us to top up', support: 'topup' },
          secondary: { label: 'See wallet', tab: 'costs' } }]),

    ];
    return { tasks, outletLabel: (store && store.storeName) || 'my restaurant' };
}

// A step is actionable when it still needs doing AND this role can reach its target.
// `needsLive` steps (take your first order) stay disabled until the outlet is unlocked.
const canGo = (t) => t.done !== true && !(t.needsLive && state.locked) && !!t.cta
    && (!!t.cta.verify || !!t.cta.support || (!!t.cta.tab && canAccessTab(t.cta.tab)));

function openSupport(kind, outletLabel) {
    // The prefilled message carries the tenant ids + the admin email so Supreme
    // Admin can open the exact outlet profile instead of guessing by name.
    window.open(supportWaFor(kind, { storeName: outletLabel, amount: WALLET_AMOUNT }), '_blank', 'noopener');
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function waitFor(selector, ms = 2000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        const el = document.querySelector(selector);
        if (el) return el;
        await sleep(100);
    }
    return null;
}

function flash(el) {
    if (!el) return;
    try { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (_) { el.scrollIntoView(); }
    el.classList.add('setup-flash');
    setTimeout(() => el.classList.remove('setup-flash'), 2200);
}

// Deep-link: switch tab, land on the right subtab, then open or focus the exact control.
async function gotoStep(task, outletLabel) {
    const c = task.cta;
    if (!c) return;
    if (c.verify) {
        const button = await waitFor('#emailVerifyBanner [data-ev-check]');
        if (button) { flash(button); button.focus(); }
        return;
    }
    if (c.support) return openSupport(c.support, outletLabel);
    if (!c.tab || !canAccessTab(c.tab)) return;
    await switchTab(c.tab);
    if (c.subtab) {
        document.querySelector(`[data-subtab="${c.subtab}"]`)?.click();
        await sleep(120);
    }
    if (c.open) {
        const el = await waitFor(c.open);
        if (el) { flash(el); el.click(); }
    } else if (c.focus) {
        const el = await waitFor(c.focus);
        if (el) { flash(el); el.focus(); }
    }
}

function heroActions(task) {
    const out = [];
    if (canGo(task)) {
        out.push(`<button type="button" class="btn btn-primary btn-sm" data-setup-goto="${task.id}">${task.cta.label}</button>`);
    }
    const s = task.secondary;
    if (s && s.tab && canAccessTab(s.tab)) {
        out.push(`<button type="button" class="btn btn-secondary btn-sm" data-setup-goto="${task.id}" data-setup-secondary="1">${s.label}</button>`);
    }
    return out.join('');
}

function render(el, tasks, outletLabel) {
    const done = tasks.filter(t => t.done === true).length;
    // Only a REQUIRED step can be "the one thing blocking go-live". Optional steps stay in
    // the list but never take over the hero, otherwise "Everything is set up" and a
    // highlighted "next step" appear at the same time.
    const next = tasks.find(t => t.required && t.done === false) || null;
    const allRequiredDone = tasks.every(t => !t.required || t.done === true);
    // Goal met = full bar, even when optional extras are still open.
    const pct = allRequiredDone ? 100 : Math.round((done / tasks.length) * 100);
    const progressLabel = allRequiredDone && done < tasks.length
        ? 'All required steps done'
        : `${done} of ${tasks.length} done`;

    const hero = next
        ? `<div class="setup-hero">
               <div class="setup-hero__eyebrow">Next step</div>
               <div class="setup-hero__title">${next.title}</div>
               <p class="setup-hero__hint">${next.hint}</p>
               <div class="setup-hero__actions">${heroActions(next)}</div>
               ${canGo(next) ? '' : '<p class="setup-hero__blocked">Ask the restaurant owner to complete this step.</p>'}
           </div>`
        : allRequiredDone
            ? `<div class="setup-hero setup-hero--done">
                   <div class="setup-hero__title">${state.planAccess?.version === 2 ? 'Setup complete' : 'Ready for activation'}</div>
                   <p class="setup-hero__hint">${state.planAccess?.version === 2 ? 'Explore your dashboard during the trial or choose a paid plan.' : 'Your setup is complete. The dashboard will open for orders as soon as FoodHubbie activates the outlet.'}</p>
               </div>`
            : `<div class="setup-hero">
                   <div class="setup-hero__title">Some steps could not be checked</div>
                   <p class="setup-hero__hint">Your connection dropped while loading the checklist. Tap any step below, or refresh the page.</p>
               </div>`;

    const rows = tasks.map(t => {
        const mark = t.done === true ? 'done' : t.done === false ? 'todo' : 'unknown';
        const locked = t.needsLive === true && t.done !== true && state.locked;
        const tag = locked ? ' <span class="setup-step__tag">after go-live</span>'
            : (!t.required && t.done !== true) ? ' <span class="setup-step__tag">optional</span>'
                : '';
        const disabled = canGo(t) ? '' : ' disabled';
        const isNext = next && next.id === t.id ? ' aria-current="step"' : '';
        const cls = `setup-step${t.done === true ? ' is-done' : ''}${locked ? ' is-locked' : ''}`;
        return `<li><button type="button" class="${cls}" data-setup-goto="${t.id}"${disabled}${isNext}>
            <span class="setup-step__mark" data-state="${mark}" aria-hidden="true"></span>
            <span class="setup-step__body">
                <span class="setup-step__title">${t.title}${tag}</span>
                <span class="setup-step__hint">${t.hint}</span>
            </span>
        </button></li>`;
    }).join('');

    el.innerHTML = `
        ${hero}
        <div class="setup-progress">
            <span class="setup-progress__label">${progressLabel}</span>
            <span class="setup-progress__bar" role="progressbar" aria-label="Setup progress"
                  aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">
                <span class="setup-progress__fill" style="width:${pct}%"></span>
            </span>
        </div>
        <details class="fh-setup-all" ${el.querySelector?.('.fh-setup-all')?.open ? 'open' : ''}><summary>All setup steps (${tasks.length})</summary>
        <ul class="setup-steps">${rows}</ul></details>`;

    const byId = Object.fromEntries(tasks.map(t => [t.id, t]));
    el.querySelectorAll('[data-setup-goto]').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const task = byId[btn.dataset.setupGoto];
            if (!task) return;
            if (e.currentTarget.dataset.setupSecondary && task.secondary) {
                const s = task.secondary;
                if (s.tab && canAccessTab(s.tab)) switchTab(s.tab);
                return;
            }
            gotoStep(task, outletLabel);
        });
    });
}

export async function loadSetupChecklist() {
    const el = document.getElementById(PANEL_ID);
    if (!el) return;
    // Setup mode only. On a live outlet the wallet alert owns balance messaging —
    // a "add ₹1,000" prompt on a restaurant that is already taking orders is wrong.
    if (!state.locked && planState(state.planAccess).status !== 'trial') { el.style.display = 'none'; return; }
    // Whoever can edit the menu sets the restaurant up; cashiers and waiters never see it.
    if (!canAccessTab('menu')) { el.style.display = 'none'; return; }
    try {
        const { tasks, outletLabel } = await collectTasks();
        render(el, tasks, outletLabel);
        el.style.display = '';
    } catch (e) {
        console.warn('[SetupChecklist] failed:', e);
        el.style.display = 'none';
    }
}

window.addEventListener('fh:email-verified', () => void loadSetupChecklist());
