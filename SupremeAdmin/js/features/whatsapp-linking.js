/**
 * Wraps Meta's Embedded Signup popup flow for WhatsApp Cloud API.
 * Meta Cloud API only — this dashboard never references Baileys or a
 * QR-login flow.
 *
 * v5 flow (v5 released 2026-10-20; v2/v3 were retired 2026-10-15):
 *   1. FB.login opens the Embedded Signup popup (config_id = META_CONFIG_ID)
 *      with `extras: { version: 'v5', setup: {} }`. In v5 the products come
 *      from the Facebook Login for Business configuration and WhatsApp
 *      Business app onboarding (coexistence) is ON by default, so the old
 *      `featureType` / `sessionInfoVersion` inputs are gone.
 *   2. Meta posts ONE session-info message to this window:
 *      { type:'WA_EMBEDDED_SIGNUP',
 *        event:'FINISH' | 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING' | 'CANCEL' | 'ERROR',
 *        data:{ messaging_account_ids, phone_number_id, is_on_biz_app, … } }
 *      It may arrive as a JSON **string**, and **before or after** the
 *      FB.login callback — so the capture is awaited, not polled.
 *   3. The code from response.authResponse is exchanged server-side via
 *      /api/whatsapp/exchange along with the captured ids + is_on_biz_app.
 *   4. The server writes `whatsapp` + `phoneNumberIndex` + `wabaIndex`.
 *
 * The envelope parsing lives in `shared/embedded-signup.js` (pure, node
 * self-check) so the same rules are testable without a browser.
 *
 * The dashboard's job ends there. The Orchestrator (server-side, watching
 * Firebase from the EC2 box) is what actually starts the PM2 bot worker —
 * this module must never attempt that itself.
 *
 * Requires the Facebook JS SDK to be loaded (see loadFacebookSdk below)
 * and a configured Meta app / WhatsApp Embedded Signup config ID.
 */

import { showToast } from '/js/utils.js';
import { loadFacebookSdk } from '/shared/facebook-sdk.js';
import { META_CONFIG_ID } from '/shared/whatsapp-config.js';
import { parseSignupEnvelope, signupExtras, isFinishEvent } from '/shared/embedded-signup.js';

/**
 * How long to wait for Meta's session-info message after the login callback
 * fires. The two arrive from the same completion event, so a missing message
 * within this window means the popup never delivered one.
 */
const CAPTURE_TIMEOUT_MS = 15000;

/**
 * Meta's session-info capture. Populated asynchronously — the message may
 * arrive before or after the FB.login callback, so the callback resolves this
 * promise rather than reading a field that may not be there yet.
 * @type {null | {settled:boolean, cancelled:boolean, result:any, promise:Promise<any>, resolve:Function}}
 */
let signupCapture = null;

function handleEmbeddedSignupMessage(event) {
  // Only accept messages from Facebook's domain.
  if (!event.origin || !event.origin.includes('facebook.com')) return;
  if (!signupCapture || signupCapture.settled) return;

  const parsed = parseSignupEnvelope(event.data);
  if (!parsed) return;

  if (parsed.event === 'CANCEL' || parsed.event === 'ERROR') {
    signupCapture.cancelled = parsed.event === 'CANCEL';
    signupCapture.result = parsed;
    signupCapture.settled = true;
    signupCapture.resolve(parsed);
    return;
  }
  if (isFinishEvent(parsed.event)) {
    signupCapture.result = parsed;
    signupCapture.settled = true;
    signupCapture.resolve(parsed);
  }
}

function cleanupSignupCapture() {
  window.removeEventListener('message', handleEmbeddedSignupMessage);
  signupCapture = null;
}

/** Resolve with the captured session info, or null if Meta never sent one. */
function waitForCapture(timeoutMs) {
  if (!signupCapture) return Promise.resolve(null);
  if (signupCapture.settled) return Promise.resolve(signupCapture.result);
  return Promise.race([
    signupCapture.promise,
    new Promise((resolve) => setTimeout(() => resolve(null), timeoutMs)),
  ]);
}

export async function launchWhatsAppSignup(bid, oid, { onComplete } = {}) {
  if (META_CONFIG_ID === 'REPLACE_ME') {
    showToast('WhatsApp Embedded Signup is not set up. To use it: enable "WhatsApp Embedded Signup" for the Foodhubbie app (App Dashboard → WhatsApp) and paste its config ID into META_CONFIG_ID in whatsapp-linking.js. Until then, use "Connect a number" (Path B) — it already works for your linked number.', 'error');
    return;
  }
  try {
    await loadFacebookSdk();
  } catch (err) {
    console.error('Facebook SDK failed to load', err);
    showToast('Could not load WhatsApp signup — check your network and Meta App ID.', 'error');
    return;
  }

  // Listen for Meta's session-info message BEFORE opening the popup, so we
  // don't miss it whether it arrives before or after the FB.login callback.
  signupCapture = { settled: false, cancelled: false, result: null, resolve: null, promise: null };
  signupCapture.promise = new Promise((resolve) => { signupCapture.resolve = resolve; });
  window.addEventListener('message', handleEmbeddedSignupMessage);

  window.FB.login(
    (response) => handleFbResponse(response, bid, oid, onComplete),
    {
      config_id: META_CONFIG_ID,
      response_type: 'code',
      override_default_response_type: true,
      extras: signupExtras(),
    }
  );
}

async function handleFbResponse(response, bid, oid, onComplete) {
  try {
    if (!response || response.status !== 'connected' || !response.authResponse) {
      const captured = await waitForCapture(CAPTURE_TIMEOUT_MS);
      if (captured?.event === 'CANCEL' || signupCapture?.cancelled) {
        showToast('WhatsApp signup was cancelled.', 'info');
      } else {
        showToast('WhatsApp connection was cancelled or did not complete.', 'error');
      }
      return;
    }

    // Meta's session-info message carries the ids the server needs
    // (`messaging_account_ids[0]` is the WABA/Messaging-account id in v5).
    // It may still be in flight, so await it.
    const captured = await waitForCapture(CAPTURE_TIMEOUT_MS);
    if (!captured || !isFinishEvent(captured.event)) {
      showToast('Meta did not return the WhatsApp number details — please try connecting again.', 'error');
      return;
    }
    const { wabaId, phoneNumberId, isOnBizApp } = captured;
    if (!phoneNumberId || !wabaId) {
      showToast('Meta returned the signup but not the number id — please try connecting again.', 'error');
      return;
    }

    // In production, the authorization `code` in response.authResponse should
    // be exchanged server-side (Bot Control API) for the phoneNumberId /
    // wabaId — never do a client-side token exchange with app secrets.
    try {
      const token = await firebase.auth().currentUser.getIdToken();
      // Batch 23s: the exchange runs in the `tenantWhatsapp` Cloud Function.
      if (window.TUNNEL_READY) await window.TUNNEL_READY;
      const base = window.WHATSAPP_API_URL || window.TUNNEL_URL;
      const res = await fetch(`${base}/api/whatsapp/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          bid,
          oid,
          code: response.authResponse.code,
          wabaId,
          phoneNumberId,
          // A WhatsApp Business app number is already registered for the Cloud
          // API by Meta — the server must NOT call /register on that path.
          isOnBizApp: isOnBizApp === true,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Exchange failed with ${res.status}`);
      }
      const { phoneNumberId: savedPhone, wabaId: savedWaba } = await res.json();

      // The exchange endpoint writes `whatsapp` + `phoneNumberIndex` + `wabaIndex`
      // server-side (waLinkSuccess). The client must never write these nodes —
      // they're a super/supreme-only secret boundary on Path B.
      if (isOnBizApp) {
        showToast('WhatsApp connected — the restaurant can keep using the WhatsApp Business App on the same number.', 'success');
      } else {
        showToast('WhatsApp connected. The bot worker should come online within ~5s.', 'success');
      }
      if (onComplete) onComplete(savedPhone || phoneNumberId, savedWaba || wabaId);
    } catch (err) {
      console.error('WhatsApp linking exchange failed', err);
      showToast('Connected to Meta, but saving the WhatsApp link failed — check the Bot Control API logs.', 'error');
    }
  } finally {
    cleanupSignupCapture();
  }
}
