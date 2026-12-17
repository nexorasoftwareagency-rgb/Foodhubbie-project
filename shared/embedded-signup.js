/**
 * FoodHubbie ERP | EMBEDDED SIGNUP v5 ENVELOPE (pure - no imports beyond the config)
 *
 * Meta's Embedded Signup v5 (released 2026-10-20) posts ONE session-info
 * message to the window that launched the popup:
 *
 *   { data: { phone_number_id, is_on_biz_app, messaging_account_ids,
 *             primary_waac_ids, business_id, ... },
 *     type: 'WA_EMBEDDED_SIGNUP',
 *     event: 'FINISH' | 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING' | 'CANCEL' | 'ERROR' }
 *
 * Three things bite, and all three shipped broken in the old client:
 *
 *   1. The envelope key is `type` + `event`, NOT `wa_embedded_signup` + a
 *      top-level `status`. The old listener looked for a key Meta never
 *      sends, so it silently captured nothing and the exchange route 400'd.
 *   2. v5 has no `waba_id` in the session info - the Messaging account id is
 *      `messaging_account_ids[0]`. `waba_id` is only the legacy alias.
 *   3. The payload may arrive as a JSON **string**, and may arrive BEFORE or
 *      AFTER the `FB.login` callback. Both are handled here, so the caller
 *      only has to hold the result.
 *
 * `is_on_biz_app` is the coexistence signal: `true` means the business
 * onboarded a WhatsApp Business app number, which Meta has ALREADY registered
 * for Cloud API - so the phone-number registration step must be SKIPPED.
 *
 * Runnable self-check: node shared/embedded-signup.js
 */

import { ES_VERSION } from './whatsapp-config.js';

/** Events Meta sends when the flow ends (cancel/error are unchanged since v3). */
export const SIGNUP_EVENTS = Object.freeze({
  FINISH: 'FINISH',
  COEXISTENCE_FINISH: 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING',
  CANCEL: 'CANCEL',
  ERROR: 'ERROR',
});

/** True when the event means the business finished onboarding. */
export function isFinishEvent(event) {
  return event === SIGNUP_EVENTS.FINISH || event === SIGNUP_EVENTS.COEXISTENCE_FINISH;
}

function asObject(value) {
  if (!value) return null;
  if (typeof value === 'object') return value;
  if (typeof value === 'string') {
    const s = value.trim();
    if (!s.startsWith('{') && !s.startsWith('[')) return null;
    try {
      const parsed = JSON.parse(s);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

function str(value) {
  const s = typeof value === 'string' ? value.trim() : '';
  return s || null;
}

/**
 * Parse Meta's session-info message.
 *
 * @param {any} raw `event.data` - an object, or a JSON string of one.
 * @returns {null | {
 *   event: string,
 *   phoneNumberId: string|null,
 *   wabaId: string|null,
 *   messagingAccountIds: string[],
 *   isOnBizApp: boolean,
 *   businessId: string|null,
 *   error: string|null,
 * }}
 *   `null` when the message is not an Embedded Signup message at all.
 */
export function parseSignupEnvelope(raw) {
  const outer = asObject(raw);
  if (!outer) return null;

  let data = null;
  let event = null;

  if (outer.type === 'WA_EMBEDDED_SIGNUP') {
    event = str(outer.event);
    data = asObject(outer.data);
  } else if (outer.wa_embedded_signup) {
    // Legacy shape (the pre-v5 client looked for this). Kept so a popup that
    // still speaks it is understood rather than silently dropped.
    data = asObject(outer.wa_embedded_signup);
    event = str(outer.status) || str(outer.event);
  } else {
    return null;
  }

  if (!event) return null;
  if (!data) data = {};

  const ids = Array.isArray(data.messaging_account_ids)
    ? data.messaging_account_ids.map((v) => str(v)).filter(Boolean)
    : [];
  const wabaId = ids[0] || str(data.waba_id);
  const isOnBizApp = data.is_on_biz_app === true;

  return {
    event: isFinishEvent(event) ? event : event,
    phoneNumberId: str(data.phone_number_id),
    wabaId,
    messagingAccountIds: ids,
    // The coexistence event name is itself the signal, and so is the flag.
    isOnBizApp: isOnBizApp || event === SIGNUP_EVENTS.COEXISTENCE_FINISH,
    businessId: str(data.business_id),
    error: str(data.error) || (event === SIGNUP_EVENTS.ERROR ? 'Embedded Signup reported an error' : null),
  };
}

/**
 * The `extras` object for `FB.login`.
 *
 * v5 is selected with `extras.version`. `sessionInfoVersion` is IGNORED on v5
 * (the session-info object is fixed) and WhatsApp Business app onboarding is
 * ON by default, so the old `featureType: 'cloud_api'` + `sessionInfoVersion`
 * pair was both unnecessary and misleading.
 */
export function signupExtras() {
  return { version: ES_VERSION, setup: {} };
}

if (typeof process !== 'undefined' && process.argv?.[1]?.includes('embedded-signup')) {
    import('node:assert').then(({ default: assert }) => {
        // The documented v5 finish envelope.
        const fin = parseSignupEnvelope({
            type: 'WA_EMBEDDED_SIGNUP',
            event: 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING',
            data: {
                phone_number_id: '111',
                is_on_biz_app: true,
                messaging_account_ids: ['222'],
                primary_waac_ids: [],
                business_id: '333',
            },
        });
        assert.strictEqual(fin.event, 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING');
        assert.strictEqual(fin.phoneNumberId, '111');
        assert.strictEqual(fin.wabaId, '222', 'messaging_account_ids[0] is the waba id');
        assert.strictEqual(fin.isOnBizApp, true);
        assert.strictEqual(fin.businessId, '333');
        assert.deepStrictEqual(fin.messagingAccountIds, ['222']);

        // Standard finish (no Business App number).
        const std = parseSignupEnvelope({
            type: 'WA_EMBEDDED_SIGNUP',
            event: 'FINISH',
            data: { phone_number_id: '111', messaging_account_ids: ['222'], is_on_biz_app: false },
        });
        assert.strictEqual(std.isOnBizApp, false);
        assert.strictEqual(std.wabaId, '222');

        // The payload may arrive as a JSON string.
        const asString = parseSignupEnvelope(JSON.stringify({
            type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH',
            data: { phone_number_id: '111', messaging_account_ids: ['222'] },
        }));
        assert.strictEqual(asString.phoneNumberId, '111');
        assert.strictEqual(asString.wabaId, '222');

        // The legacy `waba_id` alias still resolves.
        const legacy = parseSignupEnvelope({
            type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH',
            data: { phone_number_id: '111', waba_id: '999' },
        });
        assert.strictEqual(legacy.wabaId, '999');

        // Not our message.
        assert.strictEqual(parseSignupEnvelope({ hello: 'world' }), null);
        assert.strictEqual(parseSignupEnvelope('not json'), null);
        assert.strictEqual(parseSignupEnvelope(null), null);

        // Cancel / error.
        const cancel = parseSignupEnvelope({ type: 'WA_EMBEDDED_SIGNUP', event: 'CANCEL', data: {} });
        assert.strictEqual(cancel.event, 'CANCEL');
        const err = parseSignupEnvelope({ type: 'WA_EMBEDDED_SIGNUP', event: 'ERROR', data: { error: 'boom' } });
        assert.strictEqual(err.error, 'boom');

        assert.strictEqual(signupExtras().version, 'v5');
        assert.ok(!('sessionInfoVersion' in signupExtras()), 'sessionInfoVersion is not an input on v5');
        console.log('embedded-signup self-check OK');
    }).catch((e) => { console.error(e); process.exit(1); });
}
