import { getMessaging, getToken, onMessage, deleteToken } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-messaging.js";
import { app, auth, db, ref, set, remove, onAuthStateChanged } from './firebase.js';
import { showToast } from '../../shared/dom/modal.js';
import { VAPID_PUBLIC_KEY } from '../../shared/config/vapid.js';
import { isPushSupported } from '../../shared/fcm-support.js';

let messaging = null;
let fcmInitDone = false;

// Chrome 153+ rejects tokens minted without this key: getToken() still returns
// one, but every send answers `messaging/registration-token-not-registered`
// (A/B verified 2026-11-07 — same browser, same page, only the key differs).
// Every admin subscription made before this shipped is such a token, so the
// first run after the upgrade drops the stale endpoint once per browser.
const VAPID_RESET_KEY = 'fh:fcmVapidReset';

// Promise that resolves when auth state is ready (user or null)
let _authReadyPromise = null;
function getAuthReady() {
  if (_authReadyPromise) return _authReadyPromise;
  _authReadyPromise = new Promise((resolve) => {
    const unsub = onAuthStateChanged(auth, (user) => {
      unsub();
      resolve(user);
    });
  });
  return _authReadyPromise;
}

function getMessagingInstance() {
  if (typeof Capacitor !== 'undefined') return null;
  // A browser that cannot push must never reach the SDK: getMessaging()
  // succeeds there and the SDK's own support check then rejects as an
  // UNHANDLED promise ("messaging/unsupported-browser") - an uncaught error
  // on every page load (iOS Safari in a tab, in-app webviews, WebKit).
  // Found by a mobile-agent run on 2026-11-30.
  if (!isPushSupported()) {
    console.warn('[FCM] This browser cannot use web push (no PushManager/Notification) - push alerts are off here.');
    return null;
  }
  if (!messaging) {
    try {
      messaging = getMessaging(app);
    } catch (e) {
      console.warn('[FCM] Messaging init failed:', e);
    }
  }
  return messaging;
}

async function storeToken(userId, token) {
  try {
    if (userId) {
      await set(ref(db, `admins/${userId}/fcmToken`), token);
      // A token minted now is NOT the token that died: the dead-token stamp
      // belongs to the previous one. Leaving it in place muted the owner's
      // outage alerts for 24 h (live 2026-11-19: platformHealth reported
      // `tokens: 0` for 12.6 h after a single failed send).
      await remove(ref(db, `admins/${userId}/fcmTokenInvalidAt`)).catch(() => undefined);
    }
  } catch (e) {
    console.error('[FCM] Failed to store token:', e);
  }
}

function initFCM() {
  if (fcmInitDone) return;
  const msg = getMessagingInstance();
  if (!msg) return;
  fcmInitDone = true;

  onMessage(msg, (payload) => {
    const data = payload.data || {};
    // Active outlet listener handles these after checking time and status.
    if (data.type === 'new_order') return;
    const title = data.title || payload.notification?.title || 'New Alert';
    const body = data.body || payload.notification?.body || '';
    showToast(`${title}: ${body}`, 'info');
  });
}

initFCM();

// When a new SW takes over, refresh FCM token for the current admin
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('controllerchange', async () => {
    console.log('[FCM] New SW activated, waiting for auth then refreshing token...');
    try {
      const user = await getAuthReady();
      if (user) {
        await refreshFCMToken(user.uid);
        console.log('[FCM] Token refreshed after SW controllerchange');
      } else {
        console.log('[FCM] No authenticated user, skipping token refresh');
      }
    } catch (e) {
      console.warn('[FCM] Token refresh failed:', e?.message || e);
    }
  });
}

let _swReg = null;
let _subscribeInFlight = null;
// Two callers can ask for a token at once on a cold load: setupAdminFCM after
// auth, and the controllerchange handler when the app shell takes over. Both
// then run the one-time legacy reset, so the second deleteToken() kills the
// subscription the first getToken() just created and the first token is
// stored already dead (live-proven 2026-11-07: first token ->
// messaging/registration-token-not-registered, second -> VALID; an order
// alert in that window made the bot delete the admin's token).
// One in-flight promise = one reset + one getToken per page.
function subscribeAndStore(userId) {
  if (_subscribeInFlight) return _subscribeInFlight;
  _subscribeInFlight = _subscribeAndStore(userId).finally(() => { _subscribeInFlight = null; });
  return _subscribeInFlight;
}

async function _subscribeAndStore(userId) {
  const m = getMessagingInstance();
  if (!m || !userId) return false;
  if (!VAPID_PUBLIC_KEY || VAPID_PUBLIC_KEY === 'PASTE_VAPID_PUBLIC_KEY_HERE') {
    console.warn('[FCM] VAPID_PUBLIC_KEY is missing — push cannot work until it is set (shared/config/vapid.js).');
    return false;
  }
  try {
    const reg = 'serviceWorker' in navigator
      ? (_swReg || await navigator.serviceWorker.ready)
      : null;
    if (reg) _swReg = reg;
    if (!localStorage.getItem(VAPID_RESET_KEY)) {
      try { await deleteToken(m); } catch (e) { /* no subscription yet */ }
    }
    const token = reg
      ? await getToken(m, { vapidKey: VAPID_PUBLIC_KEY, serviceWorkerRegistration: reg })
      : await getToken(m, { vapidKey: VAPID_PUBLIC_KEY });
    if (token) {
      localStorage.setItem(VAPID_RESET_KEY, 'done');
      await storeToken(userId, token);
      return true;
    }
  } catch (e) {
    console.warn('[FCM] getToken error:', e?.code, e?.message, e);
  }
  return false;
}

export async function setupAdminFCM(userId) {
  if (!('Notification' in window) || !userId) return;
  // Pre-cache SW registration
  if ('serviceWorker' in navigator && !_swReg) {
    navigator.serviceWorker.ready.then(r => { _swReg = r; });
  }
  try {
    const gotToken = await subscribeAndStore(userId);
    if (gotToken) return;
    // register click handler for gesture
    const onClick = () => {
      document.removeEventListener('click', onClick);
      const doSubscribe = () => { subscribeAndStore(userId); };
      if (Notification.permission === 'default') {
        Notification.requestPermission().then(p => {
          if (p === 'granted') doSubscribe();
        });
      } else {
        doSubscribe();
      }
    };
    document.addEventListener('click', onClick, { once: true });
  } catch (e) {
    console.error('[FCM] Setup error:', e);
  }
}

export async function refreshFCMToken(userId) {
  await subscribeAndStore(userId);
}
