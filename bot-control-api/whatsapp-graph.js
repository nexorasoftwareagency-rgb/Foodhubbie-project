/**
 * whatsapp-graph.js — thin wrapper around the Meta Graph API for WhatsApp
 * Cloud API number + template management (plan G1/G2/C3).
 *
 * Default token is META_SYSTEM_USER_TOKEN (a long-lived system user token that
 * reaches every number under the WABAs Foodhubbie's business owns). A per-tenant
 * link (Embedded Signup) stores the restaurant's own token at
 * `waAuth/{bid}/{oid}`; tenant routes pass it as `{ token }` so a WABA that our
 * system user cannot see is still reachable.
 */

const GRAPH = 'https://graph.facebook.com/v20.0';

function token() {
  return process.env.META_SYSTEM_USER_TOKEN;
}

async function graphOk(res, action) {
  if (!res.ok) {
    let detail = '';
    try {
      const data = await res.json();
      const e = data?.error;
      detail = e?.error_user_msg || e?.message || JSON.stringify(data);
      if (e?.error_subcode) detail += ` (${e.error_subcode})`;
      const dd = e?.error_data?.details;
      if (dd) detail += ` — ${dd}`;
    } catch { /* body not json */ }
    const err = new Error(`${action} failed — Graph API ${res.status}${detail ? `: ${detail}` : ''}`);
    err.status = res.status;
    throw err;
  }
  return res;
}

/**
 * `token: explicit` uses the tenant's token; omitted = the platform token, so
 * every pre-existing caller is byte-for-byte unchanged.
 */
async function gql(path, { method = 'GET', body, token: explicit } = {}) {
  const bearer = explicit || token();
  if (!bearer) throw new Error('No Meta access token available');
  const opts = { method, headers: { Authorization: `Bearer ${bearer}` } };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(`${GRAPH}/${path}`, opts);
  return res;
}

/** List WABAs the system user token can see (fallback: a configured WABA_ID). */
async function listWabas() {
  if (process.env.WABA_ID) return [{ id: process.env.WABA_ID, name: process.env.WABA_NAME || 'Default WABA' }];
  // /me/businesses → owned_whatsapp_business_accounts. Keep it permissive —
  // if we can't enumerate, the caller can supply WABA_ID.
  const res = await gql('me/businesses?fields=id,name,owned_whatsapp_business_accounts{id,name}');
  if (res.ok) {
    const data = await res.json();
    const wabas = [];
    for (const biz of data.data || []) {
      for (const waba of biz.owned_whatsapp_business_accounts?.data || []) {
        wabas.push({ id: waba.id, name: waba.name || biz.name });
      }
    }
    if (wabas.length) return wabas;
  }
  // ponytail: system-user tokens get data:[] from /me/businesses — enumerate
  // via the known business portfolio instead (needs business_management scope).
  if (process.env.META_BUSINESS_ID) {
    const r2 = await gql(`${process.env.META_BUSINESS_ID}/owned_whatsapp_business_accounts?fields=id,name`);
    if (r2.ok) {
      const d2 = await r2.json();
      return (d2.data || []).map((w) => ({ id: w.id, name: w.name }));
    }
  }
  return [];
}

/** List phone numbers on a WABA. */
async function listNumbers(wabaId, opts = {}) {
  const res = await gql(`${wabaId}/phone_numbers?fields=id,display_phone_number,verified_name,quality_rating,messaging_limit_tier,code_verification_status`, { token: opts.token });
  return graphOk(res, 'List phone numbers').then((r) => r.json());
}

/** Add an owned number to the WABA (pre-verification). */
async function addNumber(wabaId, { verified_name, display_phone_number, cc }, opts = {}) {
  const res = await gql(`${wabaId}/phone_numbers`, {
    method: 'POST',
    body: { verified_name, display_phone_number, cc },
    token: opts.token,
  });
  return graphOk(res, 'Add phone number').then((r) => r.json());
}

/** Send an SMS/voice verification code to prove ownership. */
async function requestCode(phoneNumberId, { method = 'sms', language = 'en' } = {}, opts = {}) {
  const res = await gql(`${phoneNumberId}/request_code`, {
    method: 'POST',
    body: { code_method: method, language },
    token: opts.token,
  });
  return graphOk(res, 'Request verification code').then((r) => r.json());
}

/** Submit the verification code received on the number. */
async function verifyCode(phoneNumberId, code, opts = {}) {
  const res = await gql(`${phoneNumberId}/verify_code`, {
    method: 'POST',
    body: { code },
    token: opts.token,
  });
  return graphOk(res, 'Verify code').then((r) => r.json());
}

/** Register the number with the Cloud API and set 2FA pin (required within
 * 14 days of Embedded Signup). Returns { success, wabaId } when the number
 * was provisioned by a signup. **Never call this for a coexistence number** —
 * it has no PIN and registering breaks the Business App pairing. */
async function registerNumber(phoneNumberId, pin, opts = {}) {
  const res = await gql(`${phoneNumberId}/register`, {
    method: 'POST',
    body: { messaging_product: 'whatsapp', pin },
    token: opts.token,
  });
  return graphOk(res, 'Register number').then((r) => r.json());
}

/** Deregister the number from the Cloud API (stop Cloud API usage). A
 * coexistence number has no API deregister — the customer disconnects in the
 * WhatsApp Business App (`PARTNER_REMOVED` webhook). */
async function deregisterNumber(phoneNumberId, opts = {}) {
  const res = await gql(`${phoneNumberId}/deregister`, {
    method: 'POST',
    body: { messaging_product: 'whatsapp' },
    token: opts.token,
  });
  return graphOk(res, 'Deregister number').then((r) => r.json());
}

/** Subscribe this app's webhooks to the WABA so inbound messages route. */
async function subscribeApps(wabaId, opts = {}) {
  const res = await gql(`${wabaId}/subscribed_apps`, { method: 'POST', token: opts.token });
  return graphOk(res, 'Subscribe WABA').then((r) => r.json());
}

/** List message templates on the WABA.
 *  Contract: `status` and `category` are returned LOWERCASE. Graph sends them
 *  uppercase ("APPROVED"/"MARKETING") and callers compare lowercase — the
 *  Admin promo-shell picker filtered `status === 'approved'`, never matched,
 *  and silently fell back to its hardcoded options (found 2026-11-08).
 *  `components` is included so a caller can count body variables. */
async function listTemplates(wabaId, opts = {}) {
  const res = await gql(`${wabaId}/message_templates?fields=name,status,category,language,components`, { token: opts.token });
  const json = await graphOk(res, 'List templates').then((r) => r.json());
  const lower = (v) => String(v || '').toLowerCase();
  return {
    ...json,
    data: (json.data || []).map((t) => ({ ...t, status: lower(t.status), category: lower(t.category) })),
  };
}

/** Create a message template on the WABA. Sample values for each variable
 * come from the `variables` map ({'{{1}}': 'Customer name', ...}) — Meta
 * requires example text for every variable or the template is rejected.
 *
 * The map's VALUE is either a known label ('Customer name' → 'Priya') or the
 * literal example text; anything the label table does not know is used as-is.
 * The keys are sorted NUMERICALLY: Meta matches body_text positionally to
 * {{1}}, {{2}}, ... so `{{10}}` must come after `{{9}}`, not before `{{2}}`
 * (a lexicographic sort silently reorders the examples and Meta rejects). */
async function createTemplate(wabaId, { name, category, language, body, components = [], variables = {} }, opts = {}) {
  const sampleFor = (label) => ({
    'Customer name': 'Priya',
    'Restaurant name': 'My Restaurant',
    'Order number': 'PZ-1234',
    'Discount amount': '20%',
    'Promo code': 'PIZZA20',
    'Offer expiry': '30 Sep',
    'Estimated delivery time': '30 mins',
  }[label] || label);
  let comps = components.length ? components : [{ type: 'BODY', text: body }];
  const varLabels = Object.entries(variables).sort(([a], [b]) => {
    const na = Number(String(a).replace(/\D/g, ''));
    const nb = Number(String(b).replace(/\D/g, ''));
    if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
    return String(a).localeCompare(String(b));
  });
  if (varLabels.length && !comps[0].example) {
    comps = comps.map((c) => c.type === 'BODY'
      ? { ...c, example: { body_text: [varLabels.map(([, l]) => sampleFor(l))] } }
      : c);
  }
  const res = await gql(`${wabaId}/message_templates`, {
    method: 'POST',
    body: { name, category, language, components: comps },
    token: opts.token,
  });
  return graphOk(res, 'Create template').then((r) => r.json());
}

module.exports = {
  token,
  listWabas,
  listNumbers,
  addNumber,
  requestCode,
  verifyCode,
  registerNumber,
  deregisterNumber,
  subscribeApps,
  listTemplates,
  createTemplate,
};