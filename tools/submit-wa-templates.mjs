#!/usr/bin/env node
/**
 * Submit the Foodhubbie WhatsApp template catalog to a WhatsApp Business Account.
 *
 * Two families, one catalog:
 *
 *   1. CORE (13) — the transactional + marketing bodies that were APPROVED on
 *      the previous WABA `2589174454849821` (deleted 2026-12-02), re-created
 *      verbatim: same names, same bodies, same categories, same language (`en`),
 *      same variable counts. BODY-only components — that is all the old
 *      generator (tools/gen-wa-templates.cjs) ever recorded, and every sender
 *      builds exactly one BODY component (bot/transport.js `sendTemplate`,
 *      functions/src/shared/whatsapp/factory.ts `makeMetaTransport.sendTemplate`).
 *      Bodies come from docs/whatsapp-templates.md (Meta was the source of truth).
 *      `example` values are review samples — Graph requires them for any body
 *      that carries variables; they are not part of the sent message.
 *
 *   2. PROMO CTA (6) — `promo_cta_*` shells with an in-built Order Now URL
 *      button + Unsubscribe quick reply.
 *
 * Why static URL buttons: Meta allows only ONE variable in a URL button and it
 * must sit at the very end of the string, so `?b={{1}}&o={{2}}` is invalid.
 * Each restaurant owns its own WABA (Key Decision 2026-11-01), so the tenant's
 * own app link is baked in statically at submission time instead.
 *
 * Usage:
 *   node tools/submit-wa-templates.mjs --bid roshani-pizza --oid pizza --waba 2633598573747371
 *   node tools/submit-wa-templates.mjs --bid roshani-pizza --oid pizza --waba 2633598573747371 --apply
 *   node tools/submit-wa-templates.mjs ... --apply --replace      # resubmit REJECTED only
 *   node tools/submit-wa-templates.mjs ... --only order_placed,order_ready_v3
 *
 * Token: WA_PERMANENT_TOKEN from the environment (preferred), or repo-root .env.
 * The repo-root .env copy is the blind `foodhubbiebot` token — pull the working
 * one from Secret Manager instead (never paste it anywhere):
 *   gcloud secrets versions access latest --secret=WA_PERMANENT_TOKEN --project foodhubbie-10
 *
 * Dry-run by default — nothing is created without --apply. Existing names are
 * skipped (their live body/footer/buttons are compared and reported). `--replace`
 * deletes a REJECTED template and resubmits it; APPROVED templates are never
 * touched (they may be in use).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GRAPH = 'https://graph.facebook.com/v21.0';

// ── Args ────────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const arg = (name, fallback = '') => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const APPLY = args.includes('--apply');
const REPLACE = args.includes('--replace');
const BID = arg('bid');
const OID = arg('oid');
const WABA = arg('waba');
const APP_HOST = arg('host', 'https://menu.foodhubbie.in');
const ONLY = arg('only')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

if (!BID || !OID || !WABA) {
  console.error('Missing --bid / --oid / --waba');
  process.exit(1);
}

function readToken() {
  if (process.env.WA_PERMANENT_TOKEN) {
    return { token: process.env.WA_PERMANENT_TOKEN.trim(), source: 'env' };
  }
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) return { token: '', source: 'none' };
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*WA_PERMANENT_TOKEN\s*=\s*(.+)$/);
    if (m) return { token: m[1].trim(), source: '.env' };
  }
  return { token: '', source: 'none' };
}
const { token: TOKEN, source: TOKEN_SOURCE } = readToken();
if (!TOKEN) {
  console.error('No WA_PERMANENT_TOKEN (env or .env). Pull it from Secret Manager:');
  console.error('  gcloud secrets versions access latest --secret=WA_PERMANENT_TOKEN --project foodhubbie-10');
  process.exit(1);
}

// ── Catalog: CORE (13, verbatim) ────────────────────────────────────────────
const CORE = [
  {
    name: "order_placed",
    category: "UTILITY",
    job: "order-placed notice to the customer (bot/index.js \"placed\")",
    body: "🎉 *ORDER PLACED!* 🍕\n━━━━━━━━━━━━━━━━━━━━\n{{1}}\nWe've received your order and our team is reviewing it now. ⏳\nYou'll get an update as soon as it's confirmed! ❤️",
    example: ["🧾 ORDER SUMMARY · #RP-031226-14 · Rahul Sharma · Delivery · 2 × Margherita (Medium) = ₹398 · Shipping ₹20 · TOTAL ₹418"],
  },
  {
    name: "order_confirmed_dinein",
    category: "UTILITY",
    job: "dine-in confirmation (bot/index.js \"confirmed\" + isDineIn)",
    body: "🏪 *WELCOME TO {{1}}!* ✨\n━━━━━━━━━━━━━━━━━━━━━━━━\nYour counter order has been *CONFIRMED*! 🎊\n🆔 *Order ID:* #{{2}}\n👤 *Customer:* {{3}}\n{{4}}━━━━━━━━━━━━━━━━━━━━━━━━━━\nYour delicious meal is being prepared right now! 👨‍🍳🔥\n_Thank you for dining with us!_ 🙏",
    example: ["ROSHANI PIZZA", "RP-031226-07", "Rahul Sharma", "🪑 *Table No:* 03"],
  },
  {
    name: "order_confirmed_delivery_v2",
    category: "UTILITY",
    job: "delivery confirmation (bot/index.js \"confirmed\")",
    body: "✅ *ORDER CONFIRMED!* 🎊\n━━━━━━━━━━━━━━━━━━━━\n{{1}}\nYour order is being prepared with love! ❤️\n{{2}} ❤️",
    example: ["🧾 ORDER SUMMARY · #RP-031226-14 · Rahul Sharma · Delivery · 2 × Margherita (Medium) = ₹398 · Shipping ₹20 · TOTAL ₹418", "Progress: ✅⬜⬜⬜⬜"],
  },
  {
    name: "order_ready_v3",
    category: "UTILITY",
    job: "ready / packed (bot/index.js \"ready\" | \"packed\")",
    body: "📦 *PACKED & READY!* 🚀\n━━━━━━━━━━━━━━━━━━━━\nYour delicious order #{{1}} is ready and packed! 🍱\n{{2}}\n{{3}} ❤️",
    example: ["RP-031226-14", "Waiting for the rider to pick it up. 🛵", "Progress: ✅👨‍🍳🔥📦"],
  },
  {
    name: "order_delivered_v3",
    category: "UTILITY",
    job: "delivered / served (bot/index.js \"delivered\" | \"served\")",
    body: "✅ *{{1}} SUCCESSFULLY!* 🏪❤️\n━━━━━━━━━━━━━━━━━━━━\n🆔 *Order ID:* #{{2}}\n🤝 *Payment:* {{3}}\n💵 *Total Paid:* ₹{{4}}\n━━━━━━━━━━━━━━━━━\n*Enjoy your meal!* 😋\n{{5}} ❤️",
    example: ["DELIVERED", "RP-031226-14", "COD", "418", "Why did the pizza go to the doctor? It was feeling a bit 'cheesy'! 🍕"],
  },
  {
    name: "order_cancelled",
    category: "UTILITY",
    job: "cancellation notice (bot/index.js \"cancelled\")",
    body: "❌ *ORDER CANCELLED* ❌\n━━━━━━━━━━━━━━━━━━━━\nAapka order #{{1}} cancel ho gaya hai. 😔\nReason: {{2}}\nKoi sawaal ho toh humse baat karein. 🙏",
    example: ["RP-031226-14", "Store Busy / Technical Issue"],
  },
  {
    name: "rider_assigned",
    category: "UTILITY",
    job: "rider assigned — meta transport only (bot/index.js isRiderChanged)",
    body: "🛵 *RIDER ASSIGNED!* 🎯\n━━━━━━━━━━━━━━━━━━━━\nYour order #{{1}} has been assigned to a rider.\n📞 *Rider:* {{2}} ({{3}})\nTrack your order live from the app!",
    example: ["RP-031226-14", "Nilesh", "9876543210"],
  },
  {
    name: "greeting_welcome",
    category: "MARKETING",
    job: "greeting shell — unwired by design (see docs §1)",
    body: "Namaste *{{1}}* ji! 👋\n════════════════════════\n✨ *{{2}} mein aapka swagat hai!* 🍕\n════════════════════════\nMazedar khana, fatafat aapke darwaze tak! 🚀",
    example: ["Rahul", "Roshani Pizza"],
  },
  {
    name: "proactive_promo",
    category: "MARKETING",
    job: "default promo shell (bot/promotions.js PROACTIVE_TEMPLATE)",
    body: "🍕 *Special Offer!*\n\n{{1}}\n\n_Order ke liye yahin reply karein ya QR scan karein! 🍕_",
    example: ["Aaj raat 10 baje tak 20% off on orders above ₹499. Code FLASH20."],
  },
  {
    name: "promo_hinglish_offer",
    category: "MARKETING",
    job: "Hinglish offer shell (Admin promoWaTemplate select)",
    body: "🍕 *Khaas Offer!* 🍕\n\n{{1}}\n\n_Order ke liye yahin reply karein ya QR scan karein! 🍕_",
    example: ["Buy 1 Get 1 free on all medium pizzas — aaj hi!"],
  },
  {
    name: "promo_hinglish_discount",
    category: "MARKETING",
    job: "Hinglish discount shell (Admin promoWaTemplate select)",
    body: "🎉 *Sirf Aapke Liye!* 🎉\n\n{{1}}\n\n_Yeh offer limited time ke liye hai — jaldi order karein! 🍕_",
    example: ["Sabhi pizzas par 25% off — code SAVE25."],
  },
  {
    name: "promo_hinglish_festive",
    category: "MARKETING",
    job: "Hinglish festive shell (Admin promoWaTemplate select)",
    body: "✨ *Tyohaar Special!* ✨\n\n{{1}}\n\n_Is tyohaar ko tasty banayein — order abhi karein! 🍕_",
    example: ["Diwali Dhamaka: ₹100 off on orders above ₹599. Code DIWALI100."],
  },
  {
    name: "promo_hinglish_winback",
    category: "MARKETING",
    job: "Hinglish win-back shell (Admin promoWaTemplate select)",
    body: "💚 *Aapko Miss Kar Rahe Hain!* 💚\n\n{{1}}\n\n_Wapas aa jao — aapke liye ek special surprise ready hai! 🍕_",
    example: ["Aapke liye 20% off — code WELCOME20."],
  },
];

// ── Catalog: PROMO CTA (6) ──────────────────────────────────────────────────
// One body variable only — the pattern already proven to pass review on this
// WABA (promo_hinglish_offer / _discount / _festive / _winback). `{{1}}` carries
// the whole offer sentence, so the existing bot `body → {{1}}` mapping works
// unchanged. Hinglish (romanised) matches the approved shells and the audience.
const ORDER_URL = `${APP_HOST}/?b=${encodeURIComponent(BID)}&o=${encodeURIComponent(OID)}`;
const ORDER_BUTTON = { type: 'URL', text: 'Order Now', url: ORDER_URL };
// "Unsubscribe" is matched by the bot's existing opt-out regex
// /^(stop|unsubscribe|opt[\s-]?out)$/i — no code change needed.
const OPT_OUT_BUTTON = { type: 'QUICK_REPLY', text: 'Unsubscribe' };
const FOOTER = 'Reply STOP to unsubscribe.';

const PROMO_CTA = [
  {
    name: 'promo_cta_flash',
    category: 'MARKETING',
    language: 'en',
    job: 'Flash sale / urgency — highest same-day ROI',
    body:
      '⚡ *FLASH SALE — Sirf Aaj!* ⚡\n\n{{1}}\n\n' +
      '_Yeh offer sirf thodi der ke liye hai — abhi order karein! 🍕_',
    example: ['Aaj raat 10 baje tak 20% off on orders above ₹499. Code FLASH20.'],
  },
  {
    name: 'promo_cta_cart',
    category: 'MARKETING',
    language: 'en',
    job: 'Abandoned cart recovery — highest intent',
    body:
      '🛒 *Aapka Order Ruk Gaya!* 🛒\n\n{{1}}\n\n' +
      '_Aapka khana abhi bhi wait kar raha hai — ek click mein complete karein! 🍕_',
    example: ['Aapke cart mein Margherita + Garlic Bread hai. Aaj complete karein toh 10% off.'],
  },
  {
    name: 'promo_cta_winback',
    category: 'MARKETING',
    language: 'en',
    job: 'Dormant customer reactivation (30+ days)',
    body:
      '💚 *Aapko Miss Kar Rahe Hain!* 💚\n\n{{1}}\n\n' +
      '_Wapas aa jao — aapke favourites abhi bhi menu par hain! 🍕_',
    example: ['Bahut din ho gaye! Laut ke aao toh 25% off. Code WELCOME25.'],
  },
  {
    name: 'promo_cta_birthday',
    category: 'MARKETING',
    language: 'en',
    job: 'Birthday — highest open rate, emotional',
    body:
      '🎂 *Happy Birthday!* 🎂\n\n{{1}}\n\n' +
      '_Aapke liye ek special treat — valid 3 din tak! 🎁_',
    example: ['Aaj aapke birthday par ₹200 off on orders above ₹599. Code BDAY200.'],
  },
  {
    name: 'promo_cta_weekend',
    category: 'MARKETING',
    language: 'en',
    job: 'Weekend volume — Fri 4 PM send',
    body:
      '🎉 *Weekend Special!* 🎉\n\n{{1}}\n\n' +
      '_Sirf Saturday & Sunday — is weekend ka maza lo! 🍕_',
    example: ['Is weekend flat ₹100 off on orders above ₹499. Code WEEKEND100.'],
  },
  {
    name: 'promo_cta_newitem',
    category: 'MARKETING',
    language: 'en',
    job: 'New item launch — drive trial',
    body:
      '🆕 *Naya Item Menu Par!* 🆕\n\n{{1}}\n\n' +
      '_Sabse pehle try karein — limited stock! 🍕_',
    example: ['Paneer Tikka Wrap launch ho gaya hai! Pehle order par ₹50 off. Code NEW50.'],
  },
].map((t) => ({ ...t, footer: FOOTER, buttons: [ORDER_BUTTON, OPT_OUT_BUTTON] }));

const TEMPLATES = [...CORE, ...PROMO_CTA];

// ── Payload + local validation (catch limits before Meta does) ───────────────
function buildPayload(t) {
  const components = [
    {
      type: 'BODY',
      text: t.body,
      ...(t.example && t.example.length ? { example: { body_text: [t.example] } } : {}),
    },
  ];
  if (t.footer) components.push({ type: 'FOOTER', text: t.footer });
  if (t.buttons && t.buttons.length) components.push({ type: 'BUTTONS', buttons: t.buttons });
  return { name: t.name, category: t.category, language: t.language || 'en', components };
}

function varNumbers(body) {
  return [...new Set([...body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
}

function validate(t) {
  const problems = [];
  if (!/^[a-z0-9_]{1,512}$/.test(t.name)) problems.push('name must be lowercase letters/digits/underscore');
  if (!['MARKETING', 'UTILITY'].includes(t.category)) problems.push(`category ${t.category}`);
  if ((t.language || 'en') !== 'en') problems.push(`language ${t.language} (catalog is en)`);
  if (!t.body || t.body.length > 1024) problems.push(`body length ${t.body ? t.body.length : 0} (1..1024)`);
  if (t.body && t.body.includes('\r')) problems.push('body contains CR');
  if (/^\s*\{\{\d+\}\}/.test(t.body || '')) problems.push('body starts with a variable (Graph 100/2388299)');
  if (/\{\{\d+\}\}\s*$/.test(t.body || '')) problems.push('body ends with a variable (Graph 100/2388299)');
  const vars = varNumbers(t.body || '');
  const expected = Array.from({ length: vars.length }, (_, i) => i + 1);
  if (vars.join(',') !== expected.join(',')) {
    problems.push(`variables must be sequential 1..n, got ${vars.join(',') || 'none'}`);
  }
  if ((t.body || '').replace(/\{\{\d+\}\}/g, '').includes('{{')) problems.push('malformed {{ in body');
  const examples = t.example || [];
  if (vars.length !== examples.length) problems.push(`${vars.length} var(s) but ${examples.length} example value(s)`);
  examples.forEach((v, i) => {
    if (typeof v !== 'string' || !v.trim()) problems.push(`example ${i + 1} is empty`);
    else if (v.includes('{{')) problems.push(`example ${i + 1} contains {{`);
  });
  if (t.footer && t.footer.length > 60) problems.push(`footer ${t.footer.length} > 60`);
  const buttons = t.buttons || [];
  if (buttons.length > 10) problems.push(`>10 buttons (${buttons.length})`);
  for (const b of buttons) {
    if (!b.text || b.text.length > 25) problems.push(`button text "${b.text}" must be 1..25`);
    if (b.type === 'URL') {
      if (!/^https:\/\//.test(b.url || '')) problems.push('URL button must be https');
      if (String(b.url || '').length > 2000) problems.push('URL > 2000');
    } else if (b.type !== 'QUICK_REPLY') {
      problems.push(`unsupported button type ${b.type}`);
    }
  }
  return problems;
}

// ── Graph helpers ───────────────────────────────────────────────────────────
async function graph(method, pathname, body) {
  const res = await fetch(`${GRAPH}/${pathname}`, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, json };
}

async function existingTemplates() {
  const map = new Map();
  let url = `${GRAPH}/${WABA}/message_templates?fields=name,status,category,language,components&limit=100`;
  while (url) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${TOKEN}` } });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`list failed ${res.status}: ${JSON.stringify(json)}`);
    for (const t of json.data || []) map.set(t.name, t);
    url = json.paging?.next || null;
  }
  return map;
}

const componentOf = (t, type) => (t.components || []).find((c) => c.type === type) || {};
const liveBody = (t) => componentOf(t, 'BODY').text || '';
const liveFooter = (t) => componentOf(t, 'FOOTER').text || '';
const liveButtons = (t) => (componentOf(t, 'BUTTONS').buttons || []).map((b) => `${b.type}:${b.text}`);

// Report how the live template differs from the catalog, so "unchanged" is
// proven rather than assumed on every re-run.
function driftNotes(t, prior) {
  const notes = [];
  notes.push(liveBody(prior).trim() === t.body.trim() ? 'body identical' : 'body DIFFERS');
  if (t.footer || liveFooter(prior)) {
    notes.push(liveFooter(prior).trim() === (t.footer || '').trim() ? 'footer identical' : 'footer DIFFERS');
  }
  const want = (t.buttons || []).map((b) => `${b.type}:${b.text}`);
  const got = liveButtons(prior);
  if (want.length || got.length) notes.push(want.join('|') === got.join('|') ? 'buttons identical' : 'buttons DIFFER');
  return notes.join(' · ');
}

// ── Main ────────────────────────────────────────────────────────────────────
const selected = ONLY.length ? TEMPLATES.filter((t) => ONLY.includes(t.name)) : TEMPLATES;
if (ONLY.length) {
  const unknown = ONLY.filter((n) => !TEMPLATES.some((t) => t.name === n));
  if (unknown.length) {
    console.error(`Unknown --only name(s): ${unknown.join(', ')}`);
    process.exit(1);
  }
}
const dupes = TEMPLATES.map((t) => t.name).filter((n, i, all) => all.indexOf(n) !== i);
if (dupes.length) {
  console.error(`Duplicate template names in the catalog: ${dupes.join(', ')}`);
  process.exit(1);
}

const problems = selected.flatMap((t) => validate(t).map((p) => `${t.name}: ${p}`));
if (problems.length) {
  console.error('Local validation failed:\n  ' + problems.join('\n  '));
  process.exit(1);
}

const coreCount = selected.filter((t) => CORE.includes(t)).length;
const ctaCount = selected.length - coreCount;

console.log(`WABA ${WABA}  ·  outlet ${BID}/${OID}`);
console.log(`mode     ${APPLY ? 'APPLY' : 'DRY-RUN (pass --apply to create)'}`);
console.log(`catalog  ${selected.length} template(s) — ${coreCount} core + ${ctaCount} promo CTA`);
console.log(`token    ${TOKEN_SOURCE} (${TOKEN.length} chars)`);
if (ctaCount) console.log(`CTA URL  ${ORDER_URL}`);
console.log('');

const existing = await existingTemplates();
console.log(`WABA currently holds ${existing.size} template(s).\n`);

const results = [];
for (const t of selected) {
  const prior = existing.get(t.name);
  if (prior) {
    const rejected = String(prior.status).toUpperCase() === 'REJECTED';
    if (!(REPLACE && rejected)) {
      const why = REPLACE ? ' (only REJECTED is replaced)' : ' (use --replace to resubmit a rejected one)';
      console.log(`SKIP   ${t.name} — exists (status=${prior.status}, id=${prior.id}) ${driftNotes(t, prior)}${why}`);
      results.push({ name: t.name, action: 'skip', status: prior.status, id: prior.id, drift: driftNotes(t, prior) });
      continue;
    }
    if (!APPLY) {
      console.log(`REPLACE ${t.name} — would delete rejected id=${prior.id} and resubmit`);
      results.push({ name: t.name, action: 'plan-replace', id: prior.id });
      continue;
    }
    const del = await graph('DELETE', `${WABA}/message_templates?name=${encodeURIComponent(t.name)}`);
    if (!del.ok || del.json.success === false) {
      console.log(`FAIL   ${t.name} — could not delete rejected template: HTTP ${del.status} ${JSON.stringify(del.json)}`);
      results.push({ name: t.name, action: 'fail-delete', status: del.status, error: del.json });
      continue;
    }
    console.log(`DELETE ${t.name} — removed rejected id=${prior.id}`);
  }
  if (!APPLY) {
    console.log(`PLAN   ${t.name} — ${t.category} ${t.language || 'en'} · ${varNumbers(t.body).length} var · ${t.job}`);
    results.push({ name: t.name, action: 'plan', category: t.category });
    continue;
  }
  const { ok, status, json } = await graph('POST', `${WABA}/message_templates`, buildPayload(t));
  if (ok && json.id) {
    console.log(`CREATE ${t.name} — status=${json.status || 'PENDING'} id=${json.id}`);
    results.push({ name: t.name, action: 'create', status: json.status || 'PENDING', id: json.id, category: t.category });
  } else {
    console.log(`FAIL   ${t.name} — HTTP ${status} ${JSON.stringify(json)}`);
    results.push({ name: t.name, action: 'fail', status, error: json });
  }
}

const failed = results.filter((r) => String(r.action).startsWith('fail'));
const created = results.filter((r) => r.action === 'create');
const skipped = results.filter((r) => r.action === 'skip');
console.log(
  `\n${APPLY ? 'Applied' : 'Planned'}: ${created.length} created, ${skipped.length} skipped, ${failed.length} failed.`
);

const out = path.join(ROOT, 'docs', `wa-template-submission-${BID}.json`);
if (!APPLY) {
  console.log('Dry run — audit report unchanged.');
} else {
  // Merge by name and never downgrade a recorded `create` to `skip`, so a
  // later --replace run keeps the history of what this tool actually created.
  let prior = [];
  try {
    prior = JSON.parse(fs.readFileSync(out, 'utf8')).results || [];
  } catch {
    /* first run */
  }
  const byName = new Map(prior.map((r) => [r.name, r]));
  for (const r of results) {
    if (byName.get(r.name)?.action === 'create' && r.action === 'skip') continue;
    byName.set(r.name, r);
  }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(
    out,
    JSON.stringify(
      {
        waba: WABA,
        bid: BID,
        oid: OID,
        orderUrl: ORDER_URL,
        catalogSize: TEMPLATES.length,
        appliedAt: new Date().toISOString(),
        results: [...byName.values()],
      },
      null,
      2
    )
  );
  console.log(`Report → ${path.relative(ROOT, out)}`);
  if (created.length) {
    console.log('New templates stay PENDING until Meta reviews them — check with:');
    console.log(`  GET ${GRAPH}/${WABA}/message_templates?fields=name,status,category,language`);
  }
}

if (failed.length) process.exit(1);
