/**
 * FoodHubbie Demo — live-dashboard mode for www.foodhubbie.in/demo.
 *
 * `/demo` serves this same Admin app, but:
 *   1. it signs the visitor into the synthetic `foodhubbie-demo` tenant
 *      (`demo@foodhubbie.in`, profile name "Demo Dashboard"), and
 *   2. it lets them actually use the product: every write lands in the demo
 *      tenant, which is reseeded nightly.
 *
 * Only actions with a side effect OUTSIDE that tenant stay blocked — creating
 * real Firebase Auth users, sending WhatsApp/reset messages, changing the demo
 * account password, or disabling the outlet itself.
 *
 * The old static marketing replica (/demo/tour) was removed on 2026-10-29:
 * every demo link now points at this live sandbox.
 */

import { auth, signInWithEmailAndPassword, signOut, setPersistence, browserSessionPersistence } from './firebase.js';
import { restrict, initRestrictDelegation } from './demo/restrict.js';

export const DEMO_EMAIL = 'demo@foodhubbie.in';
export const DEMO_PASSWORD = 'Demo@Foodhubbie2026';
export const DEMO_PROFILE_NAME = 'Demo Dashboard';

const DEMO_PATH = '/demo';

/** True when this page load is the live demo dashboard. */
export function isDemoLocation() {
    const path = location.pathname.replace(/\/+$/, '');
    if (path === DEMO_PATH) return true;
    // Local/E2E escape hatch: /Admin/index.html?demo=1
    return new URLSearchParams(location.search).get('demo') === '1';
}

// ---------------------------------------------------------------------------
// The demo is a full sandbox: everything below writes only inside
// businesses/foodhubbie-demo, which the nightly reseed replaces. What stays
// blocked is anything with a side effect OUTSIDE that tenant.
// ---------------------------------------------------------------------------
const BLOCKED_ACTIONS = new Set([
    // Creates a real Firebase Auth user (staff + rider logins).
    'saveRiderAccount', 'staffSubmitBtn',
    // Sends a real password-reset email.
    'resetRiderPassword',
    // Deletes riders/{uid} AND root riderIndex/{uid}; root writes are denied,
    // so the flow would half-succeed.
    'deleteRider',
    // WhatsApp send command; the demo outlet has no bot worker, so it can only
    // end in a "no response" timeout.
    'sendTestPromo',
]);

// Buttons that persist/send but carry no data-action.
const BLOCKED_IDS = new Set([
    'btnChangePassword',   // would break the public demo account for everyone
    'btnConfirmReauth',
    'forgotPasswordBtn',   // password-reset email for the demo account
    'btnQuickToggleOutlet',// outlets/{oid}/disabled is denied by rules
]);

const CSS = `
#demoModeBanner{position:fixed;left:16px;bottom:16px;z-index:9000;display:flex;align-items:center;gap:10px;
  max-width:min(430px,calc(100vw - 32px));padding:9px 10px 9px 13px;border-radius:14px;
  background:rgba(15,23,42,.93);color:#f8fafc;box-shadow:0 18px 44px -22px rgba(15,23,42,.95);
  font-family:inherit;font-size:12px;line-height:1.35;-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px)}
#demoModeBanner .dmb-dot{width:7px;height:7px;border-radius:50%;background:#34d399;
  box-shadow:0 0 0 3px rgba(52,211,153,.22);flex:0 0 auto}
#demoModeBanner .dmb-text{flex:1 1 auto;min-width:0}
#demoModeBanner .dmb-text b{display:block;font-size:12px;font-weight:700;letter-spacing:.01em}
#demoModeBanner .dmb-text span{display:block;color:#94a3b8;font-size: 12px;white-space:nowrap;
  overflow:hidden;text-overflow:ellipsis}
#demoModeBanner .dmb-exit{flex:0 0 auto;border:1px solid rgba(248,250,252,.22);
  background:rgba(248,250,252,.08);color:#f8fafc;font:inherit;font-size: 12px;font-weight:600;
  padding:6px 10px;border-radius:9px;cursor:pointer}
#demoModeBanner .dmb-exit:hover{background:rgba(248,250,252,.18)}
#demoModeBanner .dmb-exit:focus-visible{outline:2px solid #f8fafc;outline-offset:2px}
@media (max-width:768px){
  /* On a phone the banner is IN THE FLOW (renderBanner puts it at the top of
     <main>), not floating over the app shell. A fixed overlay covers
     whatever sits under it: a dashboard card, the Promotions search field,
     the Settings GSTIN box and the live-tracker link could not be tapped at
     all, and the Exit button swallowed taps aimed at a control. In the flow
     it scrolls with the page and can never cover anything. */
  #demoModeBanner{position:static;left:auto;right:auto;bottom:auto;z-index:auto;
    margin:0 0 10px;max-width:none;width:auto;
    padding:6px 8px 6px 10px;gap:8px;border-radius:12px;
    pointer-events:none}
  #demoModeBanner .dmb-text span{display:none}
  #demoModeBanner .dmb-text b{font-size: 12px;line-height:1.2}
  #demoModeBanner .dmb-exit{padding:4px 9px;font-size: 12px;pointer-events:auto;white-space:nowrap}}
/* The POS item sheet owns the screen: the banner must not sit on top of its
   price / "Add to Cart" footer (it is painted over the whole app shell). */
body.pos-selection-mode #demoModeBanner{display:none !important}
/* Same story in the Customers tab: the contextual action bar (selection ->
   "Send notification" / "Send WhatsApp") pins to the bottom of a phone
   screen, and the banner would sit on top of it. */
body.cust-batch-open #demoModeBanner{display:none !important}
/* Same story for the Customers filter sheet: it is a modal that owns the
   screen, and the banner is painted over the whole app shell. */
body.cust-sheet-open #demoModeBanner{display:none !important}
/* Same story in the Chat tab: with a conversation open on a phone the reply
   composer sits exactly where the banner floats, and the banner would cover
   the message field (and the Send button next to it). */
body.chat-conv-open #demoModeBanner{display:none !important}
`;

function injectStyles() {
    if (document.getElementById('demoModeStyles')) return;
    const style = document.createElement('style');
    style.id = 'demoModeStyles';
    style.textContent = CSS;
    document.head.appendChild(style);
}

function renderBanner() {
    if (document.getElementById('demoModeBanner')) return;
    const el = document.createElement('div');
    el.id = 'demoModeBanner';
    el.setAttribute('role', 'status');
    el.innerHTML = `
        <span class="dmb-dot" aria-hidden="true"></span>
        <div class="dmb-text">
            <b>Demo mode</b>
            <span>Demo Dashboard · full sandbox · reseeded nightly</span>
        </div>
        <button type="button" class="dmb-exit" id="demoExitBtn" data-demo-allow="1">Exit demo</button>`;
    // On a phone the banner must not float over the app: a fixed overlay
    // covers whatever sits under it, so a dashboard card, a search field or
    // a settings box could not be tapped at all. On a phone it goes IN THE
    // FLOW at the top of the CONTENT PANE instead - it scrolls with the page
    // and can never cover a control. A desktop keeps the floating corner chip.
    // NOTE: there are two <main> elements - the outer one is the layout
    // wrapper (no padding), the content pane is <main class="main"> and it
    // carries the phone padding-top that clears the fixed mobile header.
    // A banner in the outer <main> would sit UNDER that header.
    const phone = window.matchMedia('(max-width:768px)').matches;
    const contentPane = document.querySelector('main.main') || document.querySelector('.main');
    const host = phone ? (contentPane || document.body) : document.body;
    host.insertBefore(el, host.firstChild);
    document.getElementById('demoExitBtn').addEventListener('click', async () => {
        try { await signOut(auth); } catch (_) { /* already gone */ }
        location.href = '/';
    });
}

/** Human label for the modal's "Blocked: …" line. */
function labelFor(el) {
    const raw = el.getAttribute('aria-label') || el.textContent || el.getAttribute('title') || '';
    return raw.replace(/\s+/g, ' ').trim().slice(0, 48);
}

function onBlockedClick(e) {
    const el = e.target.closest('button, a, [role="button"], [data-action], input[type="checkbox"], input[type="radio"]');
    if (!el) return;
    if (el.closest('#demoRestrictModal') || el.closest('#demoModeBanner')) return;
    if (el.hasAttribute('data-demo-allow')) return;

    // The login form itself is allowed (that is how a visitor with a foreign
    // session deliberately switches into the demo); its Forgot-password action
    // is not.
    if (el.closest('#loginForm') && el.id !== 'forgotPasswordBtn') return;

    const actionEl = el.closest('[data-action]');
    const action = actionEl ? actionEl.getAttribute('data-action') : '';
    if (action && !BLOCKED_ACTIONS.has(action)) return;
    if (!action && el.id && !BLOCKED_IDS.has(el.id)) return;
    if (!action && !el.id) return;                               // plain UI button

    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    restrict(labelFor(el), el);
}

/**
 * The sidebar identity block is static HTML ("Store Admin" / "Superuser") for
 * every role; in the demo it must read as the demo profile.
 */
function applyDemoIdentity() {
    const nameEl = document.querySelector('.user-info .user-name');
    const roleEl = document.querySelector('.user-info .user-role');
    const initials = document.getElementById('sidebarAvatarInitials');
    if (nameEl) nameEl.textContent = DEMO_PROFILE_NAME;
    if (roleEl) roleEl.textContent = 'Admin';
    if (initials) initials.textContent = 'DD';
}

/**
 * Turn demo mode on for this page load.
 * @returns {Promise<boolean>} true when the live demo is active
 */
export async function initDemoMode() {
    if (!isDemoLocation()) return false;
    window.__demoMode = true;
    document.documentElement.classList.add('demo-mode');

    // The tenant is fixed and known before sign-in. Several modules (bot status,
    // branding) read these at import time, i.e. before auth.js resolves the
    // admin node, so set them now or they would query the default tenant.
    window.currentBusinessId = 'foodhubbie-demo';
    window.currentOutlet = 'demo';

    // A stale outlet from another tenant would point the whole app at the wrong
    // business (auth.js prefers it over adminData.outlet).
    try { sessionStorage.removeItem('adminSelectedOutlet'); } catch (_) {}

    injectStyles();
    renderBanner();
    applyDemoIdentity();
    initRestrictDelegation();
    document.addEventListener('click', onBlockedClick, true);

    const emailEl = document.getElementById('loginEmail');
    const passEl = document.getElementById('loginPassword');
    if (emailEl) emailEl.value = DEMO_EMAIL;
    if (passEl) passEl.value = DEMO_PASSWORD;

    // Wait for Firebase to restore any persisted session before deciding.
    try { await auth.authStateReady(); } catch (_) {}

    if (auth.currentUser && auth.currentUser.email !== DEMO_EMAIL) {
        // Never silently swap a real admin's session for the demo one — make it
        // a deliberate click on the (already prefilled) login form instead.
        showDemoNotice();
        return true;
    }

    if (!auth.currentUser) {
        try {
            // Session persistence, not local: the public demo should not leave a
            // signed-in demo session behind on a shared machine.
            await setPersistence(auth, browserSessionPersistence).catch(() => {});
            await signInWithEmailAndPassword(auth, DEMO_EMAIL, DEMO_PASSWORD);
            // Listeners that attached before sign-in (bot status) are still on a
            // permission-denied ref — tell them to re-read now that we are authed.
            document.dispatchEvent(new CustomEvent('switchOutlet', { detail: { outlet: 'demo' } }));
        } catch (err) {
            console.error('[Demo] sign-in failed:', err?.code || err);
            const errEl = document.getElementById('loginError');
            const errMsg = errEl?.querySelector('.error-msg');
            if (errEl && errMsg) {
                errMsg.textContent = 'Demo sign-in is unavailable right now. Please try again.';
                errEl.classList.remove('hidden');
            }
        }
    }
    return true;
}

function showDemoNotice() {
    const form = document.getElementById('loginForm');
    if (!form || document.getElementById('demoLoginNotice')) return;
    const note = document.createElement('div');
    note.id = 'demoLoginNotice';
    note.style.cssText = 'margin:0 0 14px;padding:10px 12px;border-radius:12px;background:#fff7ed;' +
        'border:1px solid #fed7aa;color:#9a3412;font-size:12px;line-height:1.5;text-align:left';
    note.innerHTML = 'Another account is signed in on this browser. Click <strong>Access Dashboard</strong> ' +
        'to enter the demo — this replaces that session on this device.';
    form.insertBefore(note, form.firstChild);
}
