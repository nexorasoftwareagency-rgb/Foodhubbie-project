/**
 * Batch 23m — the Functions-side WhatsApp runtime.
 *
 * The product logic is NOT here. It lives in three socket-free bot modules,
 * copied byte-for-byte into `lib/vendor/` by `scripts/copy-vendor.cjs`:
 *
 *   bot/inbound-flow.js   the inbound state machine (START -> AWAITING_ORDER_INTENT
 *                         -> WEBVIEW), opt-out/opt-in, auto-rejection, strikes +
 *                         freeze, rate limit, dedupe, webview token minting.
 *   bot/whatsapp-send.js  the pure `fetch` Graph senders.
 *   bot/meta-cost.js      the send-cost recorder + spend guard.
 *   bot/chat-log-core.js  the Admin Chat tab writer.
 *
 * This file only supplies what a request-scoped runtime must add:
 *
 *   - a sock-shaped transport (the flow calls `sendMessage`/`sendButton`/`user`)
 *     built over `whatsapp-send.js`, because `bot/transport.js` hard-requires
 *     `./firebase`, `./whatsapp-send` and `./helpers/outlet-resolution` and its
 *     `start()` attaches an RTDB listener + a Redis subscriber;
 *   - the tenant, pinned from the AVENUE PATH (`businesses/{bid}/outlets/{oid}`
 *     of the message being handled), never from a reverse-index guess — the e2e
 *     business holds an outlet literally named `pizza`;
 *   - the per-tenant credentials: the outlet's own `whatsapp` node plus either
 *     its `waAuth/{bid}/{oid}` token (Embedded Signup) or the platform
 *     system-user token, resolved by `tenantCredentials` (§3.3 of the
 *     self-connect plan).
 *
 * `WA_PERMANENT_TOKEN` is bound as an env var by the function's `secrets` list,
 * so no Secret Manager round-trip happens per message.
 */

import * as path from 'path';
import { getDB } from '../firebase/admin';

/* eslint-disable @typescript-eslint/no-var-requires */
const VENDOR = path.join(__dirname, '../../vendor');
const { createInboundFlow } = require(path.join(VENDOR, 'bot/inbound-flow.js'));
const { createMetaCost } = require(path.join(VENDOR, 'bot/meta-cost.js'));
const { createChatLog } = require(path.join(VENDOR, 'bot/chat-log-core.js'));
const waSend = require(path.join(VENDOR, 'bot/whatsapp-send.js'));
/* eslint-enable @typescript-eslint/no-var-requires */

/** The customer app / delivery webview host. Same default the bot ships. */
const WEBVIEW_HOST = 'https://menu.foodhubbie.in';
/** The platform developer number — never struck, exempt from the promo freeze. */
const DEVELOPER_NUMBER = '9724649971';

type Log = (...args: any[]) => void;

export interface MetaTransportOptions {
  bid: string;
  oid: string;
  phoneNumberId: string;
  accessToken: string;
  log?: Log;
  /**
   * Mirror every successful outbound send into the Admin Chat tab, exactly like
   * the `bot/index.js` sock patch (`logChatMessage({ jid, msgId, from:'bot', text })`).
   * Without it the dashboard renders the customer's half of the conversation and
   * none of the bot's replies — the thread looks like the bot never answered.
   */
  logChat?: (msg: { jid: any; msgId: string; from: 'bot'; text: string }) => void | Promise<void>;
}

/**
 * A `sock`-shaped object over the Cloud API. Only the members the inbound flow
 * (and the future promo scheduler) actually call are implemented; `ev.on` is a
 * collector because nothing on Functions pushes into it.
 *
 * Send behaviour is deliberately identical to `bot/transport.js`:
 *   - text loses nothing, image falls back to text when the URL is not http(s);
 *   - a URL button falls back to `body + url` text so a Meta rejection never
 *     leaves the customer with silence;
 *   - a template maps `body` to the single `{{1}}` BODY parameter and bills
 *     MARKETING by name.
 */
export function makeMetaTransport(o: MetaTransportOptions) {
  const { bid, oid, phoneNumberId, accessToken } = o;
  const log: Log = o.log || ((...a: any[]) => console.warn(...a));
  const db = getDB();
  const cost = createMetaCost({ db, bid, oid, log });
  const events: Record<string, Function> = {};

  /** `9197...@s.whatsapp.net` -> `9197...`; the Graph API takes digits only. */
  const toPlainPhone = (jid: any) => String(jid || '').split('@')[0] || null;

  /**
   * Chat-tab parity with `bot/index.js` `_logOutboundChat`: only a real 1:1 send
   * that Graph acknowledged. A cost-guard "blocked" result carries no message
   * id and must never appear as a delivered bubble, and groups/broadcasts are
   * skipped like the bot skips them.
   */
  const logOutbound = async (jid: any, result: any, text: string) => {
    if (!o.logChat) return;
    const target = String(jid || '');
    if (!target || /@(g\.us|broadcast|newsletter)$/.test(target)) return;
    const msgId = result && result.messages && result.messages[0] && result.messages[0].id;
    if (!msgId) return;
    try {
      // Awaited on purpose: a Function instance can freeze the moment the
      // response returns, and a floating promise would lose the bubble.
      await o.logChat({ jid: target, msgId: String(msgId), from: 'bot', text: text || '' });
    } catch (e: any) {
      log('[CHAT-LOG] outbound hook error:', (e && e.message) || e);
    }
  };

  const sock = {
    // meta:<id> is an id, not a phone number — `bot/inbound-flow.js` regexes a
    // Baileys `<phone>:<device>@s.whatsapp.net` and falls back to the configured
    // bot number, which is what "Back to WhatsApp" in the webview needs.
    user: { id: `meta:${phoneNumberId}` },
    ws: { isOpen: true, isClosed: false, isClosing: false },
    ev: {
      on(event: string, cb: Function) {
        events[event] = cb;
      },
    },

    async sendMessage(jid: any, content: any = {}) {
      const to = toPlainPhone(jid);
      if (!to) throw new Error(`Invalid JID: ${jid}`);
      const text = content.text ?? content.caption ?? '';
      if (await cost.guard(to)) return { key: { id: 'blocked' }, blocked: true };
      const imageUrl =
        typeof content.image === 'string' && content.image.startsWith('http')
          ? content.image
          : content.image && content.image.url;
      if (imageUrl) {
        const result = await waSend.sendWhatsAppImage(phoneNumberId, accessToken, to, imageUrl, text);
        cost.record('utility').catch(() => {});
        await logOutbound(jid, result, text);
        return result;
      }
      if (content.image) {
        // Raw buffer/base64 cannot be sent over the Cloud API (it needs a hosted
        // URL). Since batch 15 every live image IS a Storage URL, so this is a
        // degraded-input path only — say the words instead of dropping them.
        log('[META] image skipped (not a URL); sending text fallback');
      }
      const result = await waSend.sendWhatsAppMessage(phoneNumberId, accessToken, to, text);
      cost.record('utility').catch(() => {});
      await logOutbound(jid, result, text);
      return result;
    },

    async sendButton(jid: any, opts: any) {
      const to = toPlainPhone(jid);
      if (!to) throw new Error(`Invalid JID: ${jid}`);
      if (await cost.guard(to)) return { key: { id: 'blocked' }, blocked: true };
      try {
        const result = await waSend.sendWhatsAppUrlButton(phoneNumberId, accessToken, to, opts);
        cost.record('utility').catch(() => {});
        await logOutbound(jid, result, opts && opts.body ? opts.body : '');
        return result;
      } catch (e: any) {
        log(`[META] button send failed (${e && e.message}); text fallback`);
        const fallback = `${opts.body}\n------------------------\n${opts.url}`;
        const result = await waSend.sendWhatsAppMessage(phoneNumberId, accessToken, to, fallback);
        cost.record('utility').catch(() => {});
        await logOutbound(jid, result, fallback);
        return result;
      }
    },

    async sendTemplate(jid: any, opts: any = {}) {
      const to = toPlainPhone(jid);
      if (!to) throw new Error(`Invalid JID: ${jid}`);
      let components = opts.components;
      if ((!components || !components.length) && opts.body) {
        components = [{ type: 'BODY', parameters: [{ type: 'text', text: String(opts.body) }] }];
      }
      const category = cost.categoryForTemplate(opts.name, opts.templateCategory);
      if (await cost.guard(to, category)) return { key: { id: 'blocked' }, blocked: true };
      const result = await waSend.sendWhatsAppTemplate(phoneNumberId, accessToken, to, {
        name: opts.name,
        language: opts.language || 'en',
        components,
      });
      cost.record(category).catch(() => {});
      // Same text choice as the bot: `body` (promo/generic) or the component
      // parameter texts (order-status templates pass no body).
      const compText = Array.isArray(components)
        ? components.flatMap((c: any) => (c && c.parameters) || []).map((p: any) => p && p.text).filter(Boolean).join('\n')
        : '';
      await logOutbound(jid, result, opts.body || compText || '');
      return result;
    },

    /* The Cloud API has no read receipts and no typing indicator. */
    async readMessages() {},
    async sendPresenceUpdate() {},
  };

  return sock;
}

export type TokenOwner = 'tenant' | 'platform';

export interface TenantCredentials {
  wa: any;
  phoneNumberId: string;
  accessToken: string;
  /**
   * `tenant` = the outlet's own Meta token from `waAuth/{bid}/{oid}` (set by
   * Embedded Signup); `platform` = Foodhubbie's system-user token. Stored on
   * the `whatsapp` node by P1 so the dashboard can say "test number, not yours".
   */
  tokenOwner: TokenOwner;
}

const CRED_CACHE_MS = 5 * 60_000;
const credCache = new Map<string, { at: number; value: TenantCredentials }>();

/**
 * Resolve ONE tenant's Cloud API credentials.
 *
 * Precedence (plan §3.3): the outlet's own `waAuth/{bid}/{oid}.accessToken`
 * first, then the platform `WA_PERMANENT_TOKEN`. `waAuth` is a ROOT node with
 * no rules entry, so only the Admin SDK can read it — a tenant token inside
 * `businesses` would be readable by every staff member (rules are OR'd; a
 * deeper deny cannot override the parent grant).
 *
 * Throws when the outlet has no number connected or neither token exists — a
 * half-configured tenant must never send from another's number.
 */
export async function tenantCredentials(
  bid: string,
  oid: string,
  opts: { fresh?: boolean } = {},
): Promise<TenantCredentials> {
  const key = `${bid}/${oid}`;
  const hit = credCache.get(key);
  if (!opts.fresh && hit && Date.now() - hit.at < CRED_CACHE_MS) return hit.value;

  const db = getDB();
  const [waSnap, authSnap] = await Promise.all([
    db.ref(`businesses/${bid}/outlets/${oid}/whatsapp`).once('value'),
    // A missing waAuth is the normal platform-linked case, not an error.
    db.ref(`waAuth/${bid}/${oid}`).once('value').catch(() => null),
  ]);
  const wa = (waSnap && waSnap.val()) || {};
  const auth = (authSnap && authSnap.val()) || {};
  const phoneNumberId = String(wa.phoneNumberId || '').trim();
  const tenantToken = String(auth.accessToken || '').trim();
  const accessToken = tenantToken || String(process.env.WA_PERMANENT_TOKEN || '').trim();
  if (!phoneNumberId) throw new Error(`whatsapp number not connected for ${bid}/${oid}`);
  if (!accessToken) throw new Error('No Meta access token available (waAuth and WA_PERMANENT_TOKEN are both empty)');

  const value: TenantCredentials = {
    wa,
    phoneNumberId,
    accessToken,
    tokenOwner: tenantToken ? 'tenant' : 'platform',
  };
  credCache.set(key, { at: Date.now(), value });
  return value;
}

/**
 * Drop the 5-minute credential cache for one outlet. P1 calls this after a
 * link, a token rotation or a disconnect so the very next send uses the new
 * state instead of waiting out the TTL.
 */
export function invalidateTenantCredentials(bid: string, oid: string): void {
  credCache.delete(`${bid}/${oid}`);
}

export interface TenantTransportOptions {
  log?: Log;
  /** Bypass the 5-minute credential cache (P1 calls this right after a link). */
  freshCredentials?: boolean;
}

/**
 * The tenant's Cloud API transport for OUTBOUND-ONLY callers (the admin
 * "new order" alert and the daily report). Same validation as the inbound
 * path, no state machine.
 */
export async function makeTenantTransport(bid: string, oid: string, opts: TenantTransportOptions = {}) {
  const log: Log = opts.log || ((...a: any[]) => console.log(...a));
  const { wa, phoneNumberId, accessToken, tokenOwner } = await tenantCredentials(bid, oid, {
    fresh: opts.freshCredentials,
  });
  // Order alerts and daily reports are outbound WhatsApp messages; the bot's own
  // sock patch logs them into the Chat tab, so the cloud must too or an operator
  // sees a customer thread with none of the alerts that were actually sent.
  const chatLog = createChatLog({ db: getDB(), resolvePath: tenantPathResolver(bid, oid), log });
  return {
    transport: makeMetaTransport({
      bid,
      oid,
      phoneNumberId,
      accessToken,
      log,
      logChat: chatLog.logChatMessage,
    }),
    whatsapp: wa,
    tokenOwner,
  };
}

/**
 * Who a platform WhatsApp alert goes to, in the bot's own order
 * (`bot/index.js getReportRecipients`): the developer number first, then the
 * outlet's own report contact — `settings/Delivery/reportPhone`, falling back
 * to `settings/Store.phone` (live pizza has neither `phone`; it keeps the
 * number in `whatsappNumber`). Digits only, deduped, and the developer entry
 * survives even when the store has no contact on file.
 */
export async function tenantAlertRecipients(bid: string, oid: string): Promise<string[]> {
  const db = getDB();
  const [storeSnap, deliverySnap] = await Promise.all([
    db.ref(`businesses/${bid}/outlets/${oid}/settings/Store`).once('value').catch(() => null),
    db.ref(`businesses/${bid}/outlets/${oid}/settings/Delivery`).once('value').catch(() => null),
  ]);
  const store = (storeSnap && storeSnap.val()) || {};
  const delivery = (deliverySnap && deliverySnap.val()) || {};
  const digits = (v: any) => {
    const d = String(v || '').replace(/\D/g, '');
    return d.length >= 10 && d.length <= 15 ? d : '';
  };
  const out: string[] = [];
  const push = (v: any) => {
    const d = digits(v);
    if (d && !out.includes(d)) out.push(d);
  };
  push(DEVELOPER_NUMBER);
  push(delivery.reportPhone);
  push(store.phone);
  push(store.whatsappNumber);
  return out;
}

/**
 * The ONE tenant path rule - identical to `bot/firebase.js resolvePath`: the
 * four platform-level nodes stay at the root, everything else is tenant-scoped.
 * Get this wrong and a greeting reads a profile that does not exist (or writes
 * a webview token to a phantom node) while every other check still passes, so
 * it lives in exactly one place and every caller shares it.
 */
export function tenantPathResolver(bid: string, oid: string) {
  const ROOT_NODES = ['admins', 'migrationStatus', 'logs', 'phoneNumberIndex'];
  return (p: string) => {
    const clean = String(p || '');
    const root = clean.split('/')[0];
    if (root === 'businesses' || ROOT_NODES.includes(root)) return clean;
    return `businesses/${bid}/outlets/${oid}/${clean}`;
  };
}

/**
 * The Admin Chat tab writer for ONE tenant. Same bytes the bot writes from
 * `bot/chat-log.js`: `chats/{customerId}/{meta,messages}` plus the flat
 * `chatMeta` mirror the list queries. Best-effort by construction (the core
 * never throws), so a caller may await it without risking the send.
 */
export function makeTenantChatLog(bid: string, oid: string, opts: { now?: () => number; log?: Log } = {}) {
  return createChatLog({
    db: getDB(),
    resolvePath: tenantPathResolver(bid, oid),
    now: opts.now,
    log: opts.log || ((...a: any[]) => console.warn(...a)),
  });
}

export interface InboundFlowOptions {
  log?: Log;
  now?: () => number;
  /** Bypass the 5-minute credential cache (P1 calls this right after a link). */
  freshCredentials?: boolean;
}

/**
 * Build the inbound flow for ONE tenant. Throws when the outlet has no WhatsApp
 * number connected (`whatsapp` node absent/incomplete) or neither the outlet's
 * own token nor the platform token exists — the caller drops the message and
 * logs; a half-configured tenant must never send from the wrong number.
 */
export async function makeInboundFlow(bid: string, oid: string, opts: InboundFlowOptions = {}) {
  const db = getDB();
  const log: Log = opts.log || ((...a: any[]) => console.log(...a));
  const resolvePath = tenantPathResolver(bid, oid);

  const [creds, storeSnap] = await Promise.all([
    tenantCredentials(bid, oid, { fresh: opts.freshCredentials }),
    db.ref(resolvePath('settings/Store')).once('value').catch(() => null),
  ]);
  const { wa, phoneNumberId, accessToken, tokenOwner } = creds;
  const store = (storeSnap && storeSnap.val()) || {};

  const chatLog = createChatLog({ db, resolvePath, now: opts.now, log });
  const transport = makeMetaTransport({
    bid,
    oid,
    phoneNumberId,
    accessToken,
    log,
    // The flow only logs the customer's messages (bot/inbound-flow.js chatLog
    // hook); every bot reply is logged by the transport hook, which is where the
    // live bot logs it too.
    logChat: chatLog.logChatMessage,
  });

  const flow = createInboundFlow({
    db,
    resolvePath,
    outlet: oid,
    businessId: bid,
    transport,
    outletName: String(store.storeName || store.name || ''),
    webviewHost: WEBVIEW_HOST,
    // `displayPhoneNumber` is `+91 74850 95436`; the flow strips non-digits.
    botPhone: String(wa.displayPhoneNumber || ''),
    developerNumber: DEVELOPER_NUMBER,
    chatLog: chatLog.logChatMessage,
    now: opts.now,
    log,
  });

  return { flow, transport, chatLog, whatsapp: wa, tokenOwner };
}
