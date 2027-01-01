/** Isolated Cashfree sandbox only. The provider, never the browser, verifies money. */
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { HttpError } from '../http/tenant';
const { purchaseQuote, applyVerifiedPurchase, planState } = require(join(__dirname, '../../vendor/shared/plan-access.js'));
export const orderIdPattern = /^fh_[a-f0-9]{32}$/;
const finalUnpaid = ['EXPIRED', 'TERMINATED'];
const quoteKeys = ['product', 'subscriptionPaise', 'growthPaise', 'whatsappPaise', 'amountPaise', 'createdAt', 'customerPhone'];
const conflict = () => new HttpError(409, 'Payment requires reconciliation. Do not pay again; contact FoodHubbie.');
export function sandboxConfig(env: NodeJS.ProcessEnv = process.env) {
  const project = env.GCLOUD_PROJECT || env.GOOGLE_CLOUD_PROJECT;
  if (!project || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project) || project === 'foodhubbie-10' ||
    [env.GCLOUD_PROJECT, env.GOOGLE_CLOUD_PROJECT].some(p => p && p !== project) ||
    project !== env.PLAN_BILLING_SANDBOX_PROJECT || env.CASHFREE_MODE !== 'sandbox') return null;
  const origin = env.PLAN_BILLING_SANDBOX_RETURN_ORIGIN;
  if (origin !== `https://${project}.web.app` && origin !== `https://${project}.firebaseapp.com`) return null;
  return { origin, notifyUrl: `https://us-central1-${project}.cloudfunctions.net/tenantPlanBilling/webhook` };
}
/** The sandbox must use an explicitly bound, exact isolated RTDB secret.
 * Reject before Admin initialization, which otherwise has a legacy secret fallback. */
export function sandboxDatabaseTarget(env: NodeJS.ProcessEnv = process.env): string | null {
  if (!sandboxConfig(env)) return null;
  const project = env.PLAN_BILLING_SANDBOX_PROJECT;
  const expected = env.PLAN_BILLING_SANDBOX_DATABASE_URL;
  const bound = env.FIREBASE_DATABASE_URL;
  if (!expected || !bound || bound !== expected) return null;
  try {
    const u = new URL(bound);
    const database = project + '-default-rtdb';
    const hosts = [database + '.firebaseio.com', database + '.asia-southeast1.firebasedatabase.app',
      database + '.europe-west1.firebasedatabase.app'];
    if (u.protocol !== 'https:' || !hosts.includes(u.hostname) || u.port || u.username || u.password ||
      u.pathname !== '/' || u.search || u.hash || (bound !== u.origin && bound !== u.origin + '/')) return null;
    return u.origin;
  } catch { return null; }
}
export function idempotencyKey(id: string): string {
  if (!orderIdPattern.test(id)) throw new HttpError(422, 'Invalid payment reference');
  const s = id.slice(3);
  return [s.slice(0,8),s.slice(8,12),s.slice(12,16),s.slice(16,20),s.slice(20)].join('-');
}
export function amountPaise(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const match = /^(0|[1-9][0-9]*)(?:\.([0-9]{1,2}))?$/.exec(String(value));
  if (!match) return null;
  const amount = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2,'0'));
  return Number.isSafeInteger(amount) ? amount : null;
}
const providerId = (value: unknown) => (typeof value === 'string' || (typeof value === 'number' && Number.isSafeInteger(value))) && /^[1-9][0-9]{0,39}$/.test(String(value));
function assertOrder(order: any, intent: any, id: string) {
  if (!intent || !Number.isSafeInteger(intent.amountPaise) || intent.amountPaise <= 0 ||
    order?.order_id !== id || order.order_currency !== 'INR' || amountPaise(order.order_amount) !== intent.amountPaise ||
    !providerId(order.cf_order_id)) throw conflict();
}
export function verifiedReceipt(order: any, payments: any, intent: any, id: string, now: number) {
  assertOrder(order, intent, id);
  if (order.order_status !== 'PAID' || !Array.isArray(payments)) throw conflict();
  const successful = payments.filter(p => p?.payment_status === 'SUCCESS');
  if (successful.length !== 1) throw conflict();
  const p = successful[0];
  if (p.order_id !== id || p.payment_currency !== 'INR' || amountPaise(p.payment_amount) !== intent.amountPaise ||
    p.is_captured !== true || !providerId(p.cf_payment_id) ||
    (p.order_amount != null && amountPaise(p.order_amount) !== intent.amountPaise) ||
    (p.cf_order_id != null && String(p.cf_order_id) !== String(order.cf_order_id))) throw conflict();
  return { provider: 'cashfree', mode: 'sandbox', cfOrderId: String(order.cf_order_id), cfPaymentId: String(p.cf_payment_id),
    amountPaise: intent.amountPaise, currency: 'INR', verifiedAt: now };
}
export function validWebhookSignature(stamp: unknown, signature: unknown, raw: unknown, secret: string) {
  if (typeof stamp !== 'string' || !/^\d{10,16}$/.test(stamp) ||
      typeof signature !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(signature) ||
      !Buffer.isBuffer(raw) || raw.length > 20000 || !secret) return false;
  const expected = createHmac('sha256', secret).update(stamp).update(raw).digest();
  return timingSafeEqual(Buffer.from(signature, 'base64'), expected);
}
export type CashfreeClient = { getOrder(id: string): Promise<any>; getPayments(id: string): Promise<any>; createOrder(id: string, body: any): Promise<any> };
export function cashfreeClient(clientId: string, secret: string, transport: typeof fetch = fetch): CashfreeClient {
  if (!clientId || !secret) throw new HttpError(503, 'Sandbox payment provider is not configured.');
  async function request(method: string, path: string, body?: any, key?: string) {
    try {
      const resp = await transport('https://sandbox.cashfree.com/pg' + path, { method, headers: {
        'x-api-version': '2025-01-01', 'x-client-id': clientId, 'x-client-secret': secret,
        'Content-Type': 'application/json', Accept: 'application/json', ...(key ? { 'x-idempotency-key': key } : {}),
      }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000) });
      if (resp.status === 404 && method === 'GET') return null;
      if (!resp.ok) throw new Error('Provider rejected request');
      return await resp.json();
    } catch { throw new HttpError(502, 'Payment provider unavailable; retry the same payment or check payment status.'); }
  }
  return {
    getOrder: id => { idempotencyKey(id); return request('GET', '/orders/' + id); },
    getPayments: id => { idempotencyKey(id); return request('GET', '/orders/' + id + '/payments'); },
    createOrder: (id, body) => request('POST', '/orders', body, idempotencyKey(id)),
  };
}
export function billingScope(bid: unknown, oid: unknown) {
  const valid = (s: unknown) => typeof s === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(s) &&
    !['__proto__','constructor','prototype','foodhubbie-demo'].includes(s);
  if (!valid(bid) || !valid(oid)) throw new HttpError(422, 'Invalid outlet');
  return { bid: bid as string, oid: oid as string };
}
function sameQuote(a: any, b: any) { return !!a && !!b && quoteKeys.every(k => a[k] === b[k]); }
function settled(intent: any) {
  if (!intent?.appliedAt) return false;
  if (intent.receipt?.provider !== 'cashfree' || intent.receipt?.mode !== 'sandbox' ||
      !providerId(intent.receipt.cfOrderId) || !providerId(intent.receipt.cfPaymentId) ||
      intent.receipt.amountPaise !== intent.amountPaise || intent.receipt.currency !== 'INR') throw conflict();
  return true;
}
/** Minimal, authenticated, tenant-scoped diagnostic view. No provider session,
 * phone, raw payment details or other tenants' data leave the server. */
export function sandboxBillingView(row: any, enabled: boolean, now = Date.now()) {
  if (row?.planAccess?.version !== 2 || row.planAccess.ledgerEnabled !== true)
    throw new HttpError(409, 'Outlet is not enrolled in the sandbox billing pilot.');
  const a = row.planAccess;
  const quotes = ['starter','growth','growth-credit','whatsapp'].flatMap(product => {
    try { const quote = purchaseQuote(row, product, now); return [{ product, amountPaise: quote.amountPaise }]; }
    catch { return []; }
  });
  const purchases = Object.entries(row.planPurchases || {}).filter(([id]) => orderIdPattern.test(id))
    .map(([orderId, p]: [string, any]) => ({ orderId, product: p.product, amountPaise: p.amountPaise,
      createdAt: p.createdAt || 0, status: p.appliedAt && p.receipt ? 'PAID' : p.terminalStatus || 'PENDING' }))
    .sort((x,y) => y.createdAt-x.createdAt).slice(0,20);
  return { plan: a.plan, access: planState(a, now), trialEndsAt: a.trialEndsAt || null, paidUntil: a.paidUntil || null,
    credits: { growthPaise: row.planCredits?.growthPaise || 0, whatsappPaise: row.planCredits?.whatsappPaise || 0 },
    checkoutEnabled: enabled, quotes, purchases,
    pendingOrderId: orderIdPattern.test(row.pendingPlanOrder || '') ? row.pendingPlanOrder : null };
}

export async function confirmPurchase(db: any, client: CashfreeClient, bid: string, oid: string, id: string, now = Date.now()) {
  billingScope(bid, oid); idempotencyKey(id);
  const ref = db.ref(`walletBilling/${bid}/${oid}`);
  const seed = (await ref.get()).val();
  const saved = seed?.planPurchases?.[id];
  if (!saved) throw new HttpError(404, 'Payment not found');
  if (settled(saved)) return { status: 'PAID' };
  const order = await client.getOrder(id);
  if (!order) return { status: 'PENDING' };
  assertOrder(order, saved, id);
  if (order.order_status !== 'PAID') return { status: ['ACTIVE', ...finalUnpaid].includes(order.order_status) ? order.order_status : 'PENDING' };
  const receipt = verifiedReceipt(order, await client.getPayments(id), saved, id, now);
  const result = await ref.transaction((row: any) => {
    // A null cache performs a null CAS: the server retries with the actual row
    // if it exists. A genuinely deleted row is never recreated from a seed.
    if (row == null) return null;
    const intent = row?.planPurchases?.[id];
    if (!sameQuote(intent, saved)) return;
    if (intent.appliedAt) return settled(intent) ? row : undefined;
    const next = applyVerifiedPurchase(row, id, order, now);
    next.planPurchases[id].receipt = receipt;
    if (next.pendingPlanOrder === id) delete next.pendingPlanOrder;
    return next;
  });
  if (!result.committed || !settled(result.snapshot.val()?.planPurchases?.[id])) throw conflict();
  return { status: 'PAID' };
}
export async function createPurchase(db: any, client: CashfreeClient, scope: {bid:string; oid:string; uid:string},
  product: string, phone: string, config: NonNullable<ReturnType<typeof sandboxConfig>>, now = Date.now()) {
  const { bid, oid } = billingScope(scope.bid, scope.oid);
  if (!/^\d{10}$/.test(phone)) throw new HttpError(422, 'Add a valid restaurant contact phone before paying.');
  const ref = db.ref(`walletBilling/${bid}/${oid}`);
  let seed = (await ref.get()).val();
  if (seed?.planAccess?.version !== 2 || seed.planAccess.ledgerEnabled !== true) throw new HttpError(409, 'Outlet is not enrolled in the sandbox billing pilot.');
  let id = 'fh_' + randomUUID().replace(/-/g, '');
  let prior = seed.pendingPlanOrder;
  if (prior) {
    if (!orderIdPattern.test(prior) || !seed.planPurchases?.[prior]) throw conflict();
    const intent = seed.planPurchases[prior];
    if (settled(intent)) throw conflict();
    const existing = await client.getOrder(prior);
    if (existing) assertOrder(existing, intent, prior);
    if (existing?.order_status === 'PAID') return { ...(await confirmPurchase(db, client, bid, oid, prior, now)), orderId: prior };
    if (finalUnpaid.includes(existing?.order_status)) {
      const expired = await ref.transaction((row: any) => {
        if (row == null) return null;
        if (!row || row.pendingPlanOrder !== prior || row.planPurchases?.[prior]?.appliedAt || !sameQuote(row.planPurchases?.[prior], intent)) return;
        const next = { ...row, planPurchases: { ...row.planPurchases, [prior]: { ...intent, terminalStatus: existing.order_status } } };
        delete next.pendingPlanOrder; return next;
      });
      if (!expired.committed || !expired.snapshot.val()?.planPurchases?.[prior]?.terminalStatus) throw conflict();
      seed = expired.snapshot.val();
    } else {
      if (existing && existing.order_status !== 'ACTIVE') throw conflict();
      if (intent.product !== product) throw new HttpError(409, 'Finish the existing payment first.');
      id = prior;
    }
  }
  let quoteError: string | undefined;
  const pending = await ref.transaction((row: any) => {
    if (row == null) return null;
    if (row?.planAccess?.version !== 2 || row.planAccess.ledgerEnabled !== true) return;
    if (row.pendingPlanOrder === id && row.planPurchases?.[id]?.product === product && !row.planPurchases[id].appliedAt) return row;
    if (id === prior || row.pendingPlanOrder || row.planPurchases?.[id]) return;
    let quote: any;
    try { quote = purchaseQuote(row, product, now); } catch (e: any) { quoteError = e.message; return; }
    return { ...row, pendingPlanOrder: id, planPurchases: { ...row.planPurchases, [id]: { ...quote, createdAt: now, customerPhone: phone } } };
  });
  if (!pending.committed || !pending.snapshot.val()?.planPurchases?.[id]) throw quoteError ? new HttpError(422, quoteError) : new HttpError(409, 'Another payment is pending; retry.');
  const intent = pending.snapshot.val().planPurchases[id];
  const index = await db.ref(`planPaymentIndex/${id}`).transaction((current: any) =>
    !current || (current.bid === bid && current.oid === oid) ? { bid, oid } : undefined);
  if (!index.committed) throw conflict();
  let order = await client.getOrder(id);
  if (!order) {
    // Freeze the full create payload on retry, including the contact number.
    if (!/^\d{10}$/.test(intent.customerPhone || '')) throw conflict();
    order = await client.createOrder(id, {
    order_id: id, order_amount: intent.amountPaise / 100, order_currency: 'INR',
    customer_details: { customer_id: id, customer_phone: intent.customerPhone },
    order_meta: { return_url: `${config.origin}/index.html?planPayment=${id}#costs`, notify_url: config.notifyUrl },
    });
  }
  assertOrder(order, intent, id);
  if (order.order_status === 'PAID') return { ...(await confirmPurchase(db, client, bid, oid, id, now)), orderId: id };
  if (order.order_status !== 'ACTIVE' || typeof order.payment_session_id !== 'string' || !order.payment_session_id) throw conflict();
  return { status: 'ACTIVE', orderId: id, paymentSessionId: order.payment_session_id, mode: 'sandbox', amountPaise: intent.amountPaise };
}
