// Meta App Review readiness checker (READ-ONLY — it never writes to Meta).
//
// Answers one question: "can the owner submit the App Review request right now,
// and which gate is still red?" Re-run it before submitting and after any change.
//
//   node tools/check-app-review-gates.cjs            # human table
//   node tools/check-app-review-gates.cjs --json     # machine output
//
// It probes the live Graph API with the durable system-user token and the live
// public URLs Meta will ask the reviewer to open. It creates nothing.
//
// Two tokens are used, because they read DIFFERENT things:
//   - the system-user token  → the business, the WABA, the phone, the templates,
//                              and the app record's own fields;
//   - the app access token   → the app's own edges (/subscriptions, /roles,
//                              /permissions), which the system-user token is
//                              refused (code 15 / 104 / 190).
// The app token is optional: without it those three rows stay MANUAL.
//
// NOTE on unset fields: Graph returns {"id":"<app-id>"} for an app-record string
// field that has never been filled in. That object form means UNSET — a field is
// only set if it comes back as a non-empty string.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const GRAPH = 'https://graph.facebook.com/v21.0';

const APP_ID = '1894358871543574';
const BUSINESS_ID = '1544720177433286';
const WABA_ID = '2633598573747371';
const PHONE_ID = '1478242048708878';

// The URLs Meta asks for on the app record / in the review form. They must all
// answer 200 with real content before the request is submitted.
const PUBLIC_URLS = [
  ['privacy policy', 'https://foodhubbie.in/privacy'],
  ['terms of service', 'https://foodhubbie.in/terms'],
  ['data deletion', 'https://foodhubbie.in/data-deletion'],
  ['contact', 'https://foodhubbie.in/contact'],
  ['app site', 'https://foodhubbie.in/'],
  ['reviewer sandbox', 'https://app.foodhubbie.in/demo'],
];

// What the owner must paste into Settings → Basic. Kept here so the checker and
// the submission doc cannot drift apart.
const WANTED = {
  privacy_policy_url: 'https://foodhubbie.in/privacy',
  terms_of_service_url: 'https://foodhubbie.in/terms',
};

function readToken() {
  const candidates = [
    'Credentials/WA-TOKEN.txt',
    'Credentials/WA_PERMANENT_TOKEN_NEW.txt',
    'Credentials/System user Permanent token.txt',
  ];
  for (const c of candidates) {
    const p = path.join(ROOT, c);
    if (!fs.existsSync(p)) continue;
    const raw = fs.readFileSync(p, 'utf8');
    const m = raw.match(/EAA[A-Za-z0-9]{20,}/) || raw.match(/\b[A-Za-z0-9]{80,}\b/);
    if (m) return { token: m[0], from: c };
  }
  throw new Error('no Meta token file found (Credentials/WA-TOKEN.txt)');
}

// The APP access token (app id | app secret) reads the app's own edges. Optional:
// without it those rows stay MANUAL.
function readAppToken() {
  const p = path.join(ROOT, 'Credentials', 'Wa app secret.txt');
  if (!fs.existsSync(p)) return null;
  const m = fs.readFileSync(p, 'utf8').match(/([a-f0-9]{32})/i);
  return m ? `${APP_ID}|${m[1]}` : null;
}

/** A Graph string field is SET only when it comes back as a non-empty string. */
function isSet(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

async function graph(token, p, params = '') {
  const url = `${GRAPH}${p}${p.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}${params}`;
  const res = await fetch(url);
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 300) }; }
  return { status: res.status, json };
}

async function headOk(url) {
  try {
    const res = await fetch(url, { redirect: 'follow' });
    const body = res.status === 200 ? await res.text() : '';
    return { status: res.status, bytes: body.length };
  } catch (e) {
    return { status: 0, bytes: 0, error: String(e.message || e) };
  }
}

(async () => {
  const asJson = process.argv.includes('--json');
  const { token, from } = readToken();
  const appToken = readAppToken();
  const rows = [];
  const push = (label, ok, detail, manual) => rows.push({ label, ok, detail, manual: !!manual });

  // ── the token itself ──────────────────────────────────────────────────────
  {
    const { json } = await graph(token, '/me', '&fields=id,name');
    push('token identity', !!json.id, json.id ? `${json.id} "${json.name}"` : JSON.stringify(json).slice(0, 200));
  }
  {
    // `debug_token` scopes/target lists are NOT a grant indicator — Meta filters
    // them for a system-user token. The real gate is the object probe: the token
    // must read the WABA and the phone (both 200 below). So this row is
    // informational, never a FAIL.
    const { json } = await graph(token, '/debug_token', `&input_token=${encodeURIComponent(token)}`);
    const s = json.scopes || [];
    const need = ['whatsapp_business_messaging', 'whatsapp_business_management', 'business_management'];
    const have = need.filter((n) => s.includes(n));
    push('token scopes (info only)', true,
      `debug_token lists ${have.length ? have.join(',') : 'none'} — NOT a grant indicator; the object probe below is`);
    if (json.expiration_time) {
      const exp = new Date(Number(json.expiration_time) * 1000).toISOString();
      push('token expiry', Number(json.expiration_time) > Date.now() / 1000, `${exp} (${json.type})`);
    }
  }
  {
    // The real grant test.
    const w = await graph(token, `/${WABA_ID}`, '&fields=id,name');
    const p = await graph(token, `/${PHONE_ID}`, '&fields=id,display_phone_number');
    push('token grant (object probe)', w.status === 200 && p.status === 200,
      `GET /{WABA} → ${w.status} · GET /{phone} → ${p.status}`);
  }

  // ── the business / WABA / number ──────────────────────────────────────────
  {
    const { json } = await graph(token, `/${BUSINESS_ID}`, '&fields=verification_status,name');
    push('business verified', json.verification_status === 'verified',
      `${json.verification_status || JSON.stringify(json).slice(0, 160)}`);
  }
  {
    const { json } = await graph(token, `/${WABA_ID}`, '&fields=name,account_review_status,ownership_type,message_template_namespace');
    push('WABA approved', json.account_review_status === 'APPROVED',
      `${json.account_review_status} / ${json.ownership_type} / ${json.name || ''}`);
  }
  {
    const { json } = await graph(token, `/${PHONE_ID}`,
      '&fields=display_phone_number,verified_name,code_verification_status,quality_rating,messaging_limit_tier,status,account_mode,name_status');
    push('phone live', json.status === 'CONNECTED' && json.quality_rating === 'GREEN',
      `${json.display_phone_number} ${json.code_verification_status} ${json.quality_rating} ${json.messaging_limit_tier} ${json.status} ${json.account_mode} name=${json.verified_name || json.name_status}`);
  }
  {
    const { json } = await graph(token, `/${WABA_ID}/message_templates`, '&limit=100');
    const t = json.data || [];
    const by = {};
    for (const x of t) by[x.status] = (by[x.status] || 0) + 1;
    push('templates', t.length > 0, `${t.length} total ${JSON.stringify(by)}`);
  }
  {
    const { json } = await graph(token, `/${WABA_ID}/subscribed_apps`);
    push('WABA subscribed to app', !json.error, json.error ? JSON.stringify(json.error).slice(0, 140) : 'ok');
  }

  // ── the app record ────────────────────────────────────────────────────────
  // Both tokens can read these fields; prefer the app token, fall back to the
  // system-user token.
  {
    const recToken = appToken || token;
    const { status, json } = await graph(recToken, `/${APP_ID}`,
      '&fields=name,category,link,privacy_policy_url,terms_of_service_url,description,icon_url');
    const readable = status === 200 && !!json.name;
    push('app record readable', readable,
      readable ? `name=${json.name} link=${json.link}` : `HTTP ${status} ${JSON.stringify(json).slice(0, 140)}`);
    if (readable) {
      push('app icon set', isSet(json.icon_url), isSet(json.icon_url) ? 'icon_url present' : 'NO icon_url (icon likely unset)');
      push('privacy policy URL', json.privacy_policy_url === WANTED.privacy_policy_url,
        isSet(json.privacy_policy_url) ? json.privacy_policy_url : `MISSING — paste ${WANTED.privacy_policy_url}`);
      // Terms of Service is a GO-LIVE gate — Graph says it is unset today.
      push('terms of service URL set', json.terms_of_service_url === WANTED.terms_of_service_url,
        isSet(json.terms_of_service_url) ? json.terms_of_service_url : `UNSET on the app record — paste ${WANTED.terms_of_service_url} in Settings → Basic`);
      // App Category is a GO-LIVE gate too.
      const cat = typeof json.category === 'string' ? json.category : '';
      push('app category set', isSet(cat),
        isSet(cat) ? cat : 'UNSET on the app record — set "Business" in Settings → Basic');
      // Description is recommended (reviewers read it), not a go-live gate.
      push('app description set', true,
        isSet(json.description) ? 'set' : 'UNSET — recommended, not a go-live gate; paste 2–3 lines in Settings → Basic', !isSet(json.description));
      // The app name must not contain Facebook / FB / WhatsApp / Instagram.
      const bad = /facebook|\bfb\b|whatsapp|instagram/i.test(json.name || '');
      push('app name is clean', !bad, bad ? `"${json.name}" contains a restricted word` : `"${json.name}"`);
    }
  }

  // ── app-only edges (need the app access token) ────────────────────────────
  if (appToken) {
    {
      // The WhatsApp subscription of our app. `smb_message_echoes` is MANDATORY
      // for coexistence — without it a Business App reply never reaches the
      // dashboard and the client can be offboarded.
      const { status, json } = await graph(appToken, `/${APP_ID}/subscriptions`);
      const subs = json.data || [];
      const wa = subs.find((s) => s.object === 'whatsapp_business_account');
      const fields = (wa && wa.fields || []).map((f) => f.name);
      push('app webhook subscription', !!wa && wa.active === true,
        wa ? `active=${wa.active} callback=${wa.callback_url} fields=${fields.join(',') || 'none'}` : `HTTP ${status} ${JSON.stringify(json).slice(0, 140)}`);
      push('coexistence echo field', fields.includes('smb_message_echoes'),
        fields.includes('smb_message_echoes')
          ? 'smb_message_echoes IS subscribed (coexistence requirement met)'
          : `smb_message_echoes MISSING — subscribe it before onboarding any restaurant (fields: ${fields.join(',') || 'none'})`);
    }
    {
      const { status, json } = await graph(appToken, `/${APP_ID}/permissions`);
      const list = json.data || [];
      push('app permissions listed', true,
        list.length
          ? list.map((p) => `${p.permission}:${p.status}`).join(' | ')
          : `HTTP ${status}, empty — the WhatsApp permissions live under the WhatsApp product in the dashboard, not on this edge`,
        list.length === 0);
    }
    {
      const { status, json } = await graph(appToken, `/${APP_ID}/roles`);
      const roles = json.data || [];
      push('app administrators', true,
        roles.length ? `${roles.length} administrators (${roles.map((r) => r.user).join(', ')})` : `HTTP ${status} none returned`);
    }
  } else {
    push('app webhook subscription', true, 'no app access token found — read /subscriptions in the dashboard', true);
    push('coexistence echo field', true, 'no app access token found — confirm smb_message_echoes in the dashboard', true);
    push('app permissions listed', true, 'no app access token found — read the permissions in the dashboard', true);
    push('app administrators', true, 'no app access token found — read the roles in the dashboard', true);
  }

  // ── the public URLs Meta asks the reviewer to open ────────────────────────
  for (const [label, url] of PUBLIC_URLS) {
    const r = await headOk(url);
    push(`URL ${label}`, r.status === 200 && r.bytes > 500, `${r.status} · ${r.bytes} B · ${url}`);
  }

  // ── gates only the dashboard can show ─────────────────────────────────────
  push('app purpose = Clients', false, 'DASHBOARD: Use cases → Customize → WhatsApp → Tech Provider onboarding', true);
  push('contact email', false, 'DASHBOARD: Settings → Basic → Contact email (must be a monitored mailbox)', true);
  push('app domains', false, 'DASHBOARD: Settings → Basic → App Domains (foodhubbie.in, app.foodhubbie.in, menu.foodhubbie.in, the .web.app hosts)', true);
  push('tech provider terms accepted', false, 'DASHBOARD: WhatsApp → Tech Provider → accept the ToS (BEFORE any client onboards)', true);
  push('embedded signup config is v5', false, 'DASHBOARD: WhatsApp → Embedded Signup → config 1089451087291012 is the v5/coexistence config', true);
  push('API call in last 30 days', false, 'DASHBOARD: one successful call per permission in the last 30 days, or the request button stays grey', true);
  push('advanced access submitted', false, 'DASHBOARD: App Review → Permissions and Features', true);
  push('app mode', false, 'DASHBOARD: the app stays in DEVELOPMENT mode until the review is approved', true);

  if (asJson) {
    console.log(JSON.stringify({
      tokenFile: from,
      appToken: appToken ? 'available' : 'missing',
      rows,
      pass: rows.filter((r) => r.ok).length,
      total: rows.length,
      manual: rows.filter((r) => r.manual).length,
    }, null, 2));
  } else {
    console.log(`token file: ${from}  ·  app token: ${appToken ? 'available' : 'missing'}`);
    console.log('=== META APP REVIEW READINESS ===');
    for (const r of rows) {
      const mark = r.manual ? 'MANUAL' : (r.ok ? 'PASS  ' : 'FAIL  ');
      console.log(`${mark} ${r.label.padEnd(28)} ${r.detail}`);
    }
    const failed = rows.filter((r) => !r.ok && !r.manual).length;
    const manual = rows.filter((r) => r.manual).length;
    console.log(`\n${rows.length - failed - manual} pass · ${failed} fail · ${manual} dashboard-only (manual)`);
  }
  process.exit(0);
})().catch((e) => {
  console.error('checker failed:', e.message || e);
  process.exit(1);
});
