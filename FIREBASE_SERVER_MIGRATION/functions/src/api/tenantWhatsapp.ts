/**
 * WhatsApp provisioning routes (batch 23s) — the `/api/whatsapp/*` group that
 * used to live only in `bot-control-api/server.js` on the (dead) EC2 box.
 *
 *   GET  /api/whatsapp/accounts/:bid/:oid                          list WABAs
 *   GET  /api/whatsapp/numbers/:bid/:oid                           list numbers
 *   POST /api/whatsapp/numbers/:bid/:oid                           add a number
 *   POST /api/whatsapp/numbers/:bid/:oid/:pnid/request-code        SMS/voice code
 *   POST /api/whatsapp/numbers/:bid/:oid/:pnid/verify-code         submit the code
 *   POST /api/whatsapp/numbers/:bid/:oid/:pnid/register            register (2FA pin)
 *   POST /api/whatsapp/numbers/:bid/:oid/:pnid/deregister          stop Cloud API use
 *   POST /api/whatsapp/exchange                                    Embedded Signup (v5)
 *   GET  /api/whatsapp/templates/:bid/:oid                         list templates
 *   POST /api/whatsapp/templates/:bid/:oid                         create a template
 *   GET  /api/whatsapp/quota/:bid/:oid                             tier + used today
 *
 * Contract is byte-compatible with `bot-control-api/server.js`: same paths, same
 * bodies, same status codes, same error strings (the Supreme cards print
 * `body.error` straight to the operator). Auth mirrors the old middleware stack
 * (`app.use('/api', requireAuth)` + `requireSuperOnly` on mutations):
 *   - `accounts` is platform-level, so it needs a Supreme/support token;
 *   - outlet-scoped READS (`numbers`, `templates`, `quota`) accept a Supreme or
 *     support token for any outlet, or a tenant admin token for its OWN outlet —
 *     the Admin dashboard's promo-shell picker is a tenant admin;
 *   - every mutation is `isSuper` only (`requireSuperRole`), so a view-only
 *     account can read a number but never link, deregister or create a template.
 *
 * The Graph wrapper is the repo's one implementation, vendored byte-for-byte by
 * `scripts/copy-vendor.cjs`, so the cloud and the old box resolve WABAs, numbers
 * and templates identically (including the `status`/`category` lowercase
 * contract the Admin promo-shell picker depends on).
 *
 * Wiring: `config/whatsappUrl` points the Supreme dashboard here. Call sites fall
 * back to `config/tunnelUrl` when it is absent, so deleting this function changes
 * nothing.
 */

import { onRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import admin from 'firebase-admin';
import path from 'path';
import { initializeAdmin, getDB } from '../shared/firebase/admin';
import { HttpError, readJsonBody, routeOf, requireSuperRole, supremeFromToken, tenantFromToken } from '../shared/http/tenant';

const MAX_BODY_BYTES = 64 * 1024;

// Public ids, not secrets. `/me/businesses` answers `data: []` for this
// system-user token, so `listWabas()` must enumerate the portfolio it owns.
// Env wins so a second portfolio needs no code change.
if (!process.env.META_BUSINESS_ID) process.env.META_BUSINESS_ID = '1544720177433286';
if (!process.env.META_APP_ID) process.env.META_APP_ID = '1894358871543574';

/* eslint-disable @typescript-eslint/no-var-requires */
// `../vendor`, not `../../vendor`: this file compiles to `lib/api/`.
const waGraph = require(path.join(__dirname, '../vendor/bot-control-api/whatsapp-graph.js'));
/* eslint-enable @typescript-eslint/no-var-requires */

const DASHBOARD_ORIGINS: Array<string | RegExp> = [
  'https://foodhubbie-admins.web.app',
  'https://foodhubbie-supremeadmin.web.app',
  'https://app.foodhubbie.in',
  'https://control.foodhubbie.in',
  'https://rider.foodhubbie.in',
  /^https?:\/\/localhost(:\d+)?$/,
  /^https?:\/\/127\.0\.0\.1(:\d+)?$/,
];

const GRAPH = 'https://graph.facebook.com/v21.0';

function metaTokenSet(): boolean {
  return Boolean(process.env.META_SYSTEM_USER_TOKEN);
}

function requireMetaToken(): void {
  if (!metaTokenSet()) throw new HttpError(501, 'META_SYSTEM_USER_TOKEN not configured');
}

/** Shared post-link write: outlet record, webhook index, transport, subscribe. */
async function waLinkSuccess(bid: string, oid: string, {
  phoneNumberId, wabaId, displayPhoneNumber, verifiedName,
  isOnBizApp = false, registration = 'registered', tokenOwner = 'platform', token,
}: {
  phoneNumberId: string;
  wabaId?: string;
  displayPhoneNumber?: string;
  verifiedName?: string;
  /** True when the business onboarded a WhatsApp Business app number (coexistence). */
  isOnBizApp?: boolean;
  /** `not_required` (coexistence) | `registered` | `already_registered` | `failed`. */
  registration?: string;
  /** `tenant` = the outlet's own token is in `waAuth`; `platform` = ours. */
  tokenOwner?: string;
  /** The tenant's own token — used to subscribe ITS WABA to our app. */
  token?: string;
}) {
  const db = getDB();
  const base = `businesses/${bid}/outlets/${oid}`;
  await db.ref(`${base}/whatsapp`).set({
    phoneNumberId,
    wabaId,
    displayPhoneNumber: displayPhoneNumber || null,
    verifiedName: verifiedName || null,
    status: 'active',
    // Coexistence facts the dashboard and the bot both need.
    isOnBizApp: isOnBizApp === true,
    registration,
    tokenOwner,
    connectedAt: admin.database.ServerValue.TIMESTAMP,
  });
  await db.ref(`phoneNumberIndex/${phoneNumberId}`).set({ businessId: bid, outletId: oid });
  if (wabaId) await db.ref(`wabaIndex/${wabaId}`).set({ businessId: bid, outletId: oid });
  await db.ref(`${base}/bot`).update({ transport: 'meta', phoneNumberId });
  try {
    // A tenant's own WABA is subscribed with the TENANT's token — the
    // platform system-user token cannot subscribe someone else's account.
    await waGraph.subscribeApps(wabaId, token ? { token } : {});
  } catch (err: any) {
    // Non-fatal: the app-level subscription may already exist.
    logger.warn('[WA-PROV] subscribeApps failed', { bid, oid, wabaId, error: err.message });
  }
  return { phoneNumberId, wabaId, displayPhoneNumber, verifiedName, isOnBizApp, registration, tokenOwner };
}

async function outletWabaId(bid: string, oid: string): Promise<string | null> {
  const snap = await getDB().ref(`businesses/${bid}/outlets/${oid}/whatsapp`).get();
  let wabaId = (snap.val() || {}).wabaId;
  if (!wabaId) {
    const wabas = await waGraph.listWabas();
    wabaId = wabas[0]?.id;
  }
  return wabaId || null;
}

// The tier cap changes on Meta's side; the profile page loads this on every
// render, so a short per-instance cache keeps the Graph call rate sane.
const quotaCache = new Map<string, { at: number; body: any }>();
const QUOTA_CACHE_MS = 60 * 1000;
const TIER_LIMITS: Record<string, number> = {
  TIER_250: 250,
  TIER_1K: 1000,
  TIER_10K: 10000,
  TIER_100K: 100000,
  TIER_UNLIMITED: 1000000,
};

async function handleQuota(bid: string, oid: string, res: any): Promise<void> {
  requireMetaToken();
  const cacheKey = `${bid}/${oid}`;
  const cached = quotaCache.get(cacheKey);
  if (cached && Date.now() - cached.at < QUOTA_CACHE_MS) {
    res.json(cached.body);
    return;
  }

  const snap = await getDB().ref(`businesses/${bid}/outlets/${oid}/whatsapp`).get();
  const wa = snap.val();
  if (!wa || !wa.phoneNumberId) throw new HttpError(404, 'No WhatsApp phone number linked yet');

  // Same IST day the bot keys by (UTC+5:30, date split at midnight IST).
  const day = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().split('T')[0];
  const usageSnap = await getDB().ref(`businesses/${bid}/outlets/${oid}/whatsapp/usage/${day}`).get();
  const rawUsage = usageSnap.val();
  // The bot writes a plain number (atomic increment); legacy rows can be an
  // object of category counters — fall back to its `total` so the gauge never
  // renders "[object Object]".
  const used = typeof rawUsage === 'number'
    ? rawUsage
    : (rawUsage && typeof rawUsage === 'object' ? Number(rawUsage.total) || 0 : 0);

  // `messaging_limit_tier` is the CAP, not current usage — Meta exposes no
  // running "sent today" count on this field.
  let tier: string | null = null;
  let limit: number | null = null;
  let reason: string | null = null;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10000);
    const graphRes = await fetch(
      `${GRAPH}/${encodeURIComponent(wa.phoneNumberId)}?fields=messaging_limit_tier`,
      { headers: { Authorization: `Bearer ${process.env.META_SYSTEM_USER_TOKEN}` }, signal: ctrl.signal },
    );
    clearTimeout(timer);
    if (graphRes.ok) {
      const data: any = await graphRes.json();
      tier = data.messaging_limit_tier || null;
      limit = tier != null ? TIER_LIMITS[tier] ?? null : null;
      if (!tier) reason = 'Meta returned no messaging_limit_tier for this number';
      else if (limit == null) reason = `Unmapped messaging_limit_tier "${tier}"`;
    } else {
      const text = await graphRes.text().catch(() => '');
      reason = `Graph API ${graphRes.status}${text ? ` — ${String(text).slice(0, 160)}` : ''}`;
    }
  } catch (err: any) {
    reason = err.name === 'AbortError' ? 'Graph API timed out' : `Graph API unreachable — ${err.message}`;
  }

  const available = tier != null;
  const quota: any = { tier, used, limit, available };
  if (reason) quota.reason = reason;
  const body = { quota, ...quota }; // top-level copies for pre-`quota` clients
  if (!available) logger.warn('[WA-PROV] quota unavailable', { bid, oid, reason });
  quotaCache.set(cacheKey, { at: Date.now(), body });
  res.json(body);
}

/**
 * Read gate for outlet-scoped routes. A Supreme/support token may read any
 * outlet; a tenant admin only its own (mirrors the old `requireAuth` +
 * per-route `requireTenantAdmin` shape). Mutations never come here — they are
 * `isSuper` only.
 */
async function authorizeOutletRead(req: any, bid: string, oid: string): Promise<void> {
  try {
    await supremeFromToken(req); // 401 for a bad token, 403 for a non-Supreme admin
    return;
  } catch (err: any) {
    if (!(err instanceof HttpError) || err.status !== 403) throw err;
  }
  const tenant = await tenantFromToken(req); // 401/403 of its own
  if (tenant.bid !== bid || tenant.oid !== oid) {
    throw new HttpError(403, 'Not your outlet');
  }
}

type Ctx = { bid: string; oid: string; parts: string[]; req: any; res: any };

async function handleAccounts(ctx: Ctx): Promise<void> {
  if (ctx.req.method !== 'GET') throw new HttpError(405, 'Method not allowed');
  requireMetaToken();
  try {
    const wabas = await waGraph.listWabas();
    ctx.res.json({ wabas });
  } catch (err: any) {
    logger.error('[WA-PROV] list WABAs failed', { error: err.message });
    throw new HttpError(500, `Could not list WhatsApp accounts — ${err.message}`);
  }
}

async function handleNumbers(ctx: Ctx): Promise<void> {
  const { bid, oid, parts, req, res } = ctx;
  requireMetaToken();

  // /numbers/:bid/:oid  (list | add)
  if (parts.length === 5) {
    if (req.method === 'GET') {
      try {
        const wabaId = await outletWabaId(bid, oid);
        if (!wabaId) throw new HttpError(404, 'No WABA available — configure WABA_ID or link one first');
        const data = await waGraph.listNumbers(wabaId);
        res.json({ wabaId, numbers: data.data || [] });
      } catch (err: any) {
        if (err instanceof HttpError) throw err;
        logger.error('[WA-PROV] list numbers failed', { bid, oid, error: err.message });
        throw new HttpError(500, `Could not list phone numbers — ${err.message}`);
      }
      return;
    }
    if (req.method === 'POST') {
      requireSuperRole(await supremeFromToken(req));
      const body = await readJsonBody(req, MAX_BODY_BYTES, 'Request body is too large');
      const { verified_name, display_phone_number, cc, wabaId } = body || {};
      if (!verified_name || !display_phone_number) {
        throw new HttpError(400, 'verified_name and display_phone_number are required');
      }
      try {
        let target = wabaId || await outletWabaId(bid, oid);
        if (!target) throw new HttpError(404, 'No WABA available — set WABA_ID env or link one first');
        const data = await waGraph.addNumber(target, { verified_name, display_phone_number, cc });
        res.json({ wabaId: target, phoneNumberId: data.id });
      } catch (err: any) {
        if (err instanceof HttpError) throw err;
        logger.error('[WA-PROV] add number failed', { bid, oid, error: err.message });
        throw new HttpError(500, `Could not add phone number — ${err.message}`);
      }
      return;
    }
    throw new HttpError(405, 'Method not allowed');
  }

  // /numbers/:bid/:oid/:pnid/:action
  if (parts.length !== 7) throw new HttpError(404, `Unknown route /${parts.join('/')}`);
  if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed');
  requireSuperRole(await supremeFromToken(req));

  const phoneNumberId = parts[5];
  const action = parts[6];
  const body = await readJsonBody(req, MAX_BODY_BYTES, 'Request body is too large');

  try {
    if (action === 'request-code') {
      const { method = 'sms', language = 'en' } = body || {};
      await waGraph.requestCode(phoneNumberId, { method, language });
      res.json({ ok: true });
      return;
    }
    if (action === 'verify-code') {
      if (!body?.code) throw new HttpError(400, 'code is required');
      await waGraph.verifyCode(phoneNumberId, body.code);
      res.json({ ok: true });
      return;
    }
    if (action === 'register') {
      if (!body?.pin || !/^\d{6}$/.test(String(body.pin))) {
        throw new HttpError(400, 'A 6-digit 2FA pin is required');
      }
      await waGraph.registerNumber(phoneNumberId, String(body.pin));
      const result = await waLinkSuccess(bid, oid, {
        phoneNumberId,
        wabaId: body.wabaId,
        displayPhoneNumber: body.displayPhoneNumber,
        verifiedName: body.verifiedName,
      });
      res.json(result);
      return;
    }
    if (action === 'deregister') {
      await waGraph.deregisterNumber(phoneNumberId);
      const db = getDB();
      await db.ref(`businesses/${bid}/outlets/${oid}/whatsapp`).set(null);
      await db.ref(`phoneNumberIndex/${phoneNumberId}`).set(null);
      res.json({ ok: true });
      return;
    }
  } catch (err: any) {
    if (err instanceof HttpError) throw err;
    const label = action === 'request-code' ? 'Could not send verification code'
      : action === 'verify-code' ? 'Could not verify code'
        : action === 'register' ? 'Could not register number'
          : 'Could not deregister number';
    logger.error(`[WA-PROV] ${action} failed`, { bid, oid, phoneNumberId, error: err.message });
    throw new HttpError(500, `${label} — ${err.message}`);
  }
  throw new HttpError(404, `Unknown route /${parts.join('/')}`);
}

/**
 * Path A — Embedded Signup (v5). Kept server-side because it needs the Meta
 * app secret. The client sends `{ bid, oid, code, wabaId, phoneNumberId,
 * isOnBizApp }` from the signup session-info message; we exchange the code for
 * the business's own non-expiring token, register the number for Cloud API
 * unless it came from a WhatsApp Business app (already registered), store the
 * token in the server-only `waAuth` node, then write every record.
 *
 * v5 notes (Meta, 2026-10-20):
 *   - `messaging_account_ids[0]` replaces `waba_id` — existing WABA ids ARE
 *     Messaging account ids, so the stored `wabaId` stays the same value.
 *   - `is_on_biz_app:true` means the number is already registered for the
 *     Cloud API: the registration step MUST be skipped (calling it breaks the
 *     WhatsApp Business app pairing).
 */
async function handleExchange(req: any, res: any): Promise<void> {
  requireSuperRole(await supremeFromToken(req));
  const body = await readJsonBody(req, MAX_BODY_BYTES, 'Request body is too large');
  const { bid, oid, code, wabaId, phoneNumberId, isOnBizApp } = body || {};
  if (!bid || !oid || !code) throw new HttpError(400, 'bid, oid, and code are required');
  if (!wabaId || !phoneNumberId) {
    throw new HttpError(400, 'Embedded Signup did not return a WhatsApp number (messaging_account_ids / phone_number_id) — relaunch the popup');
  }
  const appId = process.env.META_APP_ID;
  const appSecret = process.env.META_APP_SECRET;
  if (!appId || !appSecret) throw new HttpError(501, 'META_APP_ID / META_APP_SECRET not configured');

  try {
    const tokenRes = await fetch(
      `${GRAPH}/oauth/access_token?client_id=${appId}&client_secret=${appSecret}&code=${encodeURIComponent(code)}`,
    );
    if (!tokenRes.ok) throw new Error(`oauth exchange failed — Graph API ${tokenRes.status}`);
    const { access_token: userToken, expires_at } = await tokenRes.json() as any;
    if (!userToken) throw new Error('oauth exchange returned no access token');

    // Embedded Signup returns a business token (expires_at 0). A short-lived
    // token cannot be the long-lived sender token for the worker.
    if (expires_at !== 0 && expires_at !== '0') {
      throw new Error(`Token expires at ${expires_at} — Embedded Signup must return a non-expiring token (expires_at: 0)`);
    }

    let displayPhoneNumber: string | null = null;
    let verifiedName: string | null = null;
    try {
      const numRes = await fetch(
        `${GRAPH}/${phoneNumberId}?fields=display_phone_number,verified_name`,
        { headers: { Authorization: `Bearer ${userToken}` } },
      );
      if (numRes.ok) {
        const num: any = await numRes.json();
        displayPhoneNumber = num.display_phone_number || null;
        verifiedName = num.verified_name || null;
      }
    } catch {
      // Non-fatal — the number may not be readable with a user token yet.
    }

    // Cloud API registration. A WhatsApp Business app number is ALREADY
    // registered by Meta (coexistence) — registering it again breaks the
    // Business App pairing, so that step is skipped entirely.
    let registration = 'not_required';
    if (!isOnBizApp) {
      const pin = String(Math.floor(100000 + Math.random() * 900000));
      try {
        await waGraph.registerNumber(phoneNumberId, pin, { token: userToken });
        registration = 'registered';
      } catch (err: any) {
        if (/133005|already registered/i.test(String(err?.message || ''))) {
          registration = 'already_registered';
        } else {
          registration = 'failed';
          logger.warn('[WA-PROV] register failed', { bid, oid, phoneNumberId, error: err.message });
        }
      }
    }

    // The tenant's OWN token lives in `waAuth` — a ROOT node with no rules
    // block, so only the Admin SDK can read it (a token inside `businesses`
    // would be readable by every staff member). The senders prefer it over
    // the platform token (plan §3.3), so the restaurant's number is sent
    // from with the restaurant's own credential.
    await getDB().ref(`waAuth/${bid}/${oid}`).set({
      accessToken: userToken,
      tokenOwner: 'tenant',
      isOnBizApp: isOnBizApp === true,
      connectedAt: admin.database.ServerValue.TIMESTAMP,
    });

    res.json(await waLinkSuccess(bid, oid, {
      phoneNumberId,
      wabaId,
      displayPhoneNumber,
      verifiedName,
      isOnBizApp: isOnBizApp === true,
      registration,
      tokenOwner: 'tenant',
      token: userToken,
    }));
  } catch (err: any) {
    logger.error('[WA-PROV] exchange failed', { bid, oid, error: err.message });
    throw new HttpError(500, `WhatsApp link exchange failed — ${err.message}`);
  }
}

async function handleTemplates(ctx: Ctx): Promise<void> {
  const { bid, oid, req, res } = ctx;
  requireMetaToken();
  if (req.method === 'GET') {
    try {
      const wabaId = await outletWabaId(bid, oid);
      if (!wabaId) throw new HttpError(404, 'No WABA available for this outlet');
      const data = await waGraph.listTemplates(wabaId);
      res.json({ wabaId, templates: data.data || [] });
    } catch (err: any) {
      if (err instanceof HttpError) throw err;
      logger.error('[WA-PROV] list templates failed', { bid, oid, error: err.message });
      throw new HttpError(500, `Could not list message templates — ${err.message}`);
    }
    return;
  }
  if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed');
  requireSuperRole(await supremeFromToken(req));

  const body = await readJsonBody(req, MAX_BODY_BYTES, 'Request body is too large');
  const { name, category, language, variables } = body || {};
  if (!name || !category || !body?.body) {
    throw new HttpError(400, 'name, category, and body are required');
  }
  try {
    const wabaId = await outletWabaId(bid, oid);
    if (!wabaId) throw new HttpError(404, 'No WABA available for this outlet');
    await waGraph.createTemplate(wabaId, {
      name, category, language: language || 'en', body: body.body, variables: variables || {},
    });
    res.json({ ok: true, name });
  } catch (err: any) {
    if (err instanceof HttpError) throw err;
    // Idempotent install: a same-name template in the same language is rejected
    // with 2388024 — treat that as success so the card is re-runnable.
    if (/already exists|2388024|Content in this language/i.test(err.message)) {
      res.json({ ok: true, name, alreadyExists: true });
      return;
    }
    logger.error('[WA-PROV] create template failed', { bid, oid, name, error: err.message });
    throw new HttpError(500, `Could not create message template — ${err.message}`);
  }
}

export const tenantWhatsapp = onRequest(
  {
    region: 'us-central1',
    memory: '256MiB',
    cpu: 1,
    // A template create can be slow: the instance scales from zero AND Meta
    // validates the template synchronously. 60 s was tight enough that the
    // FIRST request after a deploy could be cut off after the template was
    // already created (the write lands, the response is lost).
    timeoutSeconds: 180,
    minInstances: 0,
    maxInstances: 10,
    concurrency: 20,
    ingressSettings: 'ALLOW_ALL',
    cors: DASHBOARD_ORIGINS,
    secrets: ['FIREBASE_DATABASE_URL', 'META_SYSTEM_USER_TOKEN', 'META_APP_SECRET'],
    labels: { 'critical-path': 'true' },
  },
  async (req, res) => {
    const route = routeOf(req, 'tenantWhatsapp');
    res.set('Cache-Control', 'no-store');
    try {
      if (route === '/health' && req.method === 'GET') {
        res.json({ ok: true, service: 'tenant-whatsapp', metaToken: metaTokenSet() });
        return;
      }
      await initializeAdmin();

      const parts = route.split('/').filter(Boolean);
      if (parts.length < 3 || parts[0] !== 'api' || parts[1] !== 'whatsapp') {
        throw new HttpError(404, `Unknown route ${route}`);
      }
      const resource = parts[2];

      if (resource === 'exchange') {
        if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed');
        await handleExchange(req, res);
        return;
      }

      if (parts.length < 5) throw new HttpError(404, `Unknown route ${route}`);
      const bid = decodeURIComponent(parts[3]);
      const oid = decodeURIComponent(parts[4]);

      // Auth mirrors the old control API's middleware stack:
      //   `accounts` is platform-level (any WABA of the business) → Supreme only;
      //   GET on an outlet-scoped resource → Supreme, or the tenant admin of that
      //   outlet (the Admin promo picker is a tenant admin);
      //   anything else is a mutation → Supreme, and the handler re-checks isSuper.
      if (resource === 'accounts' || req.method !== 'GET') {
        await supremeFromToken(req);
      } else {
        await authorizeOutletRead(req, bid, oid);
      }

      const ctx: Ctx = { bid, oid, parts, req, res };

      // `return await`, not `return` — a returned promise's rejection is not
      // caught by this try/catch (the try has already completed), so a 404/405
      // from a handler would escape to Express as a bare 500.
      if (resource === 'accounts') { await handleAccounts(ctx); return; }
      if (resource === 'numbers') { await handleNumbers(ctx); return; }
      if (resource === 'templates') { await handleTemplates(ctx); return; }
      if (resource === 'quota') {
        if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed');
        await handleQuota(bid, oid, res);
        return;
      }
      throw new HttpError(404, `Unknown route ${route}`);
    } catch (err: any) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status >= 500) {
        logger.error('[WA-PROV] request failed', { route, method: req.method, error: err.message });
        res.status(500).json({ error: err.message });
        return;
      }
      res.status(status).json({ error: err.message });
    }
  },
);
