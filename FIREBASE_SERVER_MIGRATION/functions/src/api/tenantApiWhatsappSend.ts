/**
 * tenantApiWhatsappSend — direct outbound WhatsApp send from Cloud Functions.
 *
 * `POST /tenant-api/whatsapp/send` lets the Admin dashboard (or any authenticated
 * caller) send a WhatsApp message through the outlet's own Cloud API number,
 * without the EC2 socket worker and without the RTDB `bot/commands` command
 * queue round-trip. The tenant always comes from the VERIFIED ID token — a
 * caller can only message from their own outlet's number.
 *
 * Payload:
 *   { to: "919724649971", message: "Hello", type?: "text"|"template"|"button"|"image",
 *     templateName?: "...", templateParams?: ["a","b"], url?: "...", buttonTitle?: "..." }
 *
 * Config flag: `config/whatsappRelay/enabled === true` (absent = no-op, the bot
 * keeps its own send paths). Demo tenant hard-skipped.
 *
 * Response: { ok: true, messageId: "<wamid>", sent: true, via: "text"|"template"|... }
 */

import { onRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import path from 'path';
import { initializeAdmin, getDB } from '../shared/firebase/admin';
import { HttpError, readJsonBody, routeOf, tenantFromToken } from '../shared/http/tenant';
import { makeTenantTransport, makeTenantChatLog } from '../shared/whatsapp/factory';

/* eslint-disable @typescript-eslint/no-var-requires */
// `../vendor`, not `../../vendor`: this file compiles to `lib/api/`, so the parent
// is `lib/` where `copy-vendor.cjs` writes `vendor/`. One jid definition, no drift.
const { formatJid } = require(path.join(__dirname, '../vendor/bot/utils.js'));
/* eslint-enable @typescript-eslint/no-var-requires */

const MAX_BODY_BYTES = 64 * 1024;
const DEMO_BUSINESS_ID = 'foodhubbie-demo';
const RELAY_FLAG = 'config/whatsappRelay/enabled';

const DASHBOARD_ORIGINS: Array<string | RegExp> = [
  'https://foodhubbie-admins.web.app',
  'https://foodhubbie-supremeadmin.web.app',
  'https://app.foodhubbie.in',
  'https://control.foodhubbie.in',
  'https://rider.foodhubbie.in',
  /^https?:\/\/localhost(:\d+)?$/,
  /^https?:\/\/127\.0\.0\.1(:\d+)?$/,
];

function maskPhone(v: any): string {
  const d = String(v || '').replace(/\D/g, '');
  if (d.length < 6) return '***';
  return `${d.slice(0, 2)}****${d.slice(-4)}`;
}

/**
 * Indian phone in any shape a dashboard sends (`9724649971`, `09724649971`,
 * `919724649971`, `+91 97246 49971`) -> the 10-digit local number, or null.
 * Anything else is refused, never sliced into a DIFFERENT number.
 */
function normalizeWaPhone(v: any): string | null {
  const digits = String(v || '').replace(/\D/g, '');
  const local = digits.length === 12 && digits.startsWith('91')
    ? digits.slice(2)
    : digits.length === 11 && digits.startsWith('0')
      ? digits.slice(1)
      : digits;
  return /^[6-9]\d{9}$/.test(local) ? local : null;
}

async function handleSend(req: any, res: any): Promise<void> {
  const { bid, oid } = await tenantFromToken(req);
  if (bid === DEMO_BUSINESS_ID) {
    res.status(403).json({ ok: false, error: 'demo tenant not allowed' });
    return;
  }
  const body = await readJsonBody(req, MAX_BODY_BYTES, 'Payload too large (max 64 KB)');

  const local = normalizeWaPhone(body.to);
  if (!local) throw new HttpError(400, 'A valid Indian phone number is required');
  const jid = formatJid(local);
  if (!jid) throw new HttpError(400, 'A valid Indian phone number is required');
  const message = String(body.message || '').trim();
  if (!message) throw new HttpError(400, 'message is required');
  if (message.length > 4096) throw new HttpError(400, 'message is too long');

  const type = String(body.type || 'text');
  const validTypes = new Set(['text', 'template', 'button', 'image']);
  if (!validTypes.has(type)) throw new HttpError(400, `type must be one of ${[...validTypes].join(', ')}`);

  const db = getDB();

  // Config flag gate — unreadable means "stay off" (the bot keeps the job).
  try {
    const flagSnap = await db.ref(RELAY_FLAG).once('value');
    if (flagSnap.val() !== true) {
      res.status(403).json({ ok: false, error: 'whatsapp relay not enabled on this outlet' });
      return;
    }
  } catch {
    res.status(403).json({ ok: false, error: 'whatsapp relay not enabled on this outlet' });
    return;
  }

  // Resolve tenant credentials from the outlet's own `whatsapp` node.
  // Throws when the outlet has no number connected — never send from another's number.
  let transport: any;
  try {
    ({ transport } = await makeTenantTransport(bid, oid, {
      log: (...a: any[]) => logger.warn('[WA-SEND]', ...a),
    }));
  } catch (e: any) {
    logger.warn('[WA-SEND] no transport', { bid, oid, error: (e as Error).message });
    res.status(403).json({ ok: false, error: 'no WhatsApp number connected for this outlet' });
    return;
  }

  let result: any = null;
  let via = type;

  try {
    if (type === 'template') {
      const templateName = String(body.templateName || 'proactive_promo');
      const components = body.templateParams && Array.isArray(body.templateParams)
        ? [{ type: 'BODY', parameters: body.templateParams.map((p: any) => ({ type: 'text', text: String(p) })) }]
        : [{ type: 'BODY', parameters: [{ type: 'text', text: message }] }];
      result = await transport.sendTemplate(jid, {
        name: templateName,
        language: 'en',
        components,
      });
      via = 'template';
    } else if (type === 'button') {
      result = await transport.sendButton(jid, {
        body: message,
        url: String(body.url || ''),
        title: String(body.buttonTitle || 'Order Now'),
      });
      via = 'button';
    } else if (type === 'image') {
      const imageUrl = String(body.url || '').startsWith('http') ? String(body.url || '') : null;
      if (!imageUrl) throw new HttpError(400, 'image type requires a url');
      // The sock's sendMessage already routes `{ image: { url } }` to
      // sendWhatsAppImage, and degrades to a text fallback when the URL is not http(s).
      result = await transport.sendMessage(jid, { image: { url: imageUrl }, caption: message });
      via = 'image';
    } else {
      result = await transport.sendMessage(jid, { text: message });
      via = 'text';
    }
  } catch (e: any) {
    logger.warn('[WA-SEND] send failed', { bid, oid, to: maskPhone(local), error: (e as Error).message });
    res.status(502).json({
      ok: false,
      error: 'send failed',
      code: (e as any)?.code,
      subcode: (e as any)?.subcode,
    });
    return;
  }

  // Meta cost guard returns (never throws) when blocked — nothing left the building.
  if (result && result.blocked === true) {
    res.status(403).json({ ok: false, error: 'blocked by the Meta cost guard' });
    return;
  }

  const msgId =
    (result && result.messages && result.messages[0] && result.messages[0].id) ||
    `wa-${Date.now()}`;

  // Best-effort chat log write so the Admin Chat tab shows the sent message.
  // Never fail the send for it.
  try {
    await makeTenantChatLog(bid, oid).logChatMessage({
      jid,
      msgId,
      from: 'bot',
      text: message,
    });
  } catch (e) {
    logger.warn('[WA-SEND] chat log write failed', { error: (e as Error).message });
  }

  logger.info('[WA-SEND] sent', { bid, oid, to: maskPhone(local), via, msgId });
  res.json({ ok: true, sent: true, messageId: msgId, via });
}

export const tenantApiWhatsappSend = onRequest(
  {
    region: 'us-central1',
    memory: '256MiB',
    cpu: 1,
    timeoutSeconds: 30,
    minInstances: 0,
    maxInstances: 10,
    concurrency: 20,
    ingressSettings: 'ALLOW_ALL',
    cors: DASHBOARD_ORIGINS,
    secrets: ['FIREBASE_DATABASE_URL', 'WA_PERMANENT_TOKEN'],
    labels: { 'critical-path': 'true' },
  },
  async (req, res) => {
    const route = routeOf(req, 'tenantApiWhatsappSend');
    res.set('Cache-Control', 'no-store');
    try {
      if (route === '/health' && req.method === 'GET') {
        res.json({ ok: true, service: 'tenant-api-whatsapp-send' });
        return;
      }
      if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed');
      await initializeAdmin();
      if (route === '/tenant-api/whatsapp/send') {
        await handleSend(req, res);
        return;
      }
      throw new HttpError(404, `Unknown route ${route}`);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status >= 500) {
        logger.error('[WA-SEND] request failed', {
          route, method: req.method, error: (err as Error).message,
        });
        res.status(500).json({ error: `WhatsApp send failed - ${(err as Error).message}` });
        return;
      }
      res.status(status).json({ error: (err as Error).message });
    }
  },
);
