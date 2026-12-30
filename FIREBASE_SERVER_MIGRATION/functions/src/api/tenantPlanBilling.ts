/** FoodHubbie collects its own subscription/usage advances, never guest restaurant payments. */
import { onRequest } from 'firebase-functions/v2/https';
import { defineSecret } from 'firebase-functions/params';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { isolatedPlanDatabase } from '../shared/billing-v2/pilot';
import { getDB, initializeAdmin } from '../shared/firebase/admin';
import { HttpError, loyaltyTenantFromToken, requireTenantManager, readJsonBody } from '../shared/http/tenant';
const { purchaseQuote, applyVerifiedPurchase } = require(join(__dirname, '../vendor/shared/plan-access.js'));
const clientId = defineSecret('CASHFREE_CLIENT_ID');
const clientSecret = defineSecret('CASHFREE_CLIENT_SECRET');
const ID = /^fh_[a-f0-9]{32}$/;
const API_VERSION = '2025-01-01';
const base = () => process.env.CASHFREE_MODE === 'production' ? 'https://api.cashfree.com/pg' : 'https://sandbox.cashfree.com/pg';
async function cashfree(method: string, endpoint: string, body?: any) {
  const resp = await fetch(base() + endpoint, { method, headers: {
    'x-api-version': API_VERSION, 'x-client-id': clientId.value(), 'x-client-secret': clientSecret.value(),
    'Content-Type': 'application/json', Accept: 'application/json',
  }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000) });
  if (resp.status === 404 && method === 'GET') return null;
  if (!resp.ok) throw new HttpError(502, 'Payment provider unavailable; retry or check payment status.');
  return resp.json() as Promise<any>;
}
async function enabled() {
  const db = getDB();
  if ((await db.ref('config/planBilling/checkoutEnabled').get()).val() !== true)
    throw new HttpError(503, 'Online plan payment is not enabled yet.');
  // Sandbox money must never unlock a production tenant. Production is hard-disabled pending ledger/release validation.
  const prodProject = process.env.GCLOUD_PROJECT === 'foodhubbie-10' || process.env.GOOGLE_CLOUD_PROJECT === 'foodhubbie-10';
  const project = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
  if (!project || project !== process.env.PLAN_BILLING_SANDBOX_PROJECT || prodProject || !isolatedPlanDatabase(db) || process.env.CASHFREE_MODE !== 'sandbox') throw new HttpError(503, 'Production checkout is not released; usage ledger and renewal migration require verification.');
}
async function confirm(bid: string, oid: string, id: string) {
  if (!ID.test(id)) throw new HttpError(422, 'Invalid payment reference');
  const ref = getDB().ref(`walletBilling/${bid}/${oid}`);
  const saved = (await ref.child(`planPurchases/${id}`).get()).val();
  if (!saved) throw new HttpError(404, 'Payment not found');
  if (saved.appliedAt) return { status: 'PAID' };
  const order = await cashfree('GET', `/orders/${id}`);
  if (!order) return { status: 'PENDING' };
  if (order.order_status !== 'PAID') return { status: String(order.order_status || 'PENDING') };
  // A single transaction holds the intent, payment receipt, credits and access.
  // Cashfree callbacks and browser retries cannot grant the purchase twice.
  const seed = (await ref.get()).val();
  const result = await ref.transaction((current: any) => {
    const row = current || seed;
    if (!row?.planPurchases?.[id]) return;
    return applyVerifiedPurchase(row, id, order, Date.now());
  });
  if (!result.committed) throw new HttpError(409, 'Payment is pending reconciliation');
  return { status: 'PAID' };
}
function validSignature(req: any) {
  const stamp = String(req.headers['x-webhook-timestamp'] || '');
  const signature = String(req.headers['x-webhook-signature'] || '');
  if (!stamp || !signature || !Buffer.isBuffer(req.rawBody)) return false;
  const expected = createHmac('sha256', clientSecret.value()).update(stamp).update(req.rawBody).digest();
  const received = Buffer.from(signature, 'base64');
  return received.length === expected.length && timingSafeEqual(received, expected);
}
export const tenantPlanBilling = onRequest({ region: 'us-central1', secrets: [clientId, clientSecret, 'FIREBASE_DATABASE_URL'],
  cors: ['https://app.foodhubbie.in', 'https://foodhubbie-admins.web.app'], timeoutSeconds: 60 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    if (req.method !== 'POST') throw new HttpError(405, 'Use POST');
    await initializeAdmin(); await enabled();
    const body = await readJsonBody(req, 20000, 'Request too large');
    const db = getDB();
    if (req.path === '/webhook') {
      if (!validSignature(req)) throw new HttpError(401, 'Invalid webhook signature');
      const id = String(body?.data?.order?.order_id || '');
      if (!ID.test(id)) { res.json({ ignored: true }); return; }
      const scope = (await db.ref(`planPaymentIndex/${id}`).get()).val();
      if (!scope) { res.json({ ignored: true }); return; }
      res.json(await confirm(scope.bid, scope.oid, id)); return;
    }
    const who = await loyaltyTenantFromToken(req); requireTenantManager(who);
    if (who.isDemo) throw new HttpError(403, 'Demo accounts cannot pay');
    const { bid, oid } = who;
    if ((await db.ref(`businesses/${bid}/outlets/${oid}/disabled`).get()).val() === true) throw new HttpError(403, 'Outlet disabled');
    if (req.path === '/confirm') { res.json(await confirm(bid, oid, String(body?.orderId || ''))); return; }
    if (req.path !== '/create') throw new HttpError(404, 'Unknown billing route');
    const ref = db.ref(`walletBilling/${bid}/${oid}`);
    const seed = (await ref.get()).val();
    if (seed?.planAccess?.version !== 2) throw new HttpError(409, 'This outlet uses legacy billing');
    let id = 'fh_' + randomUUID().replace(/-/g, '');
    const product = String(body?.product || '');
    // Check previous open purchase first; do not open a second order until its
    // terminal status is known. Retrying the same product reuses the same id.
    let prior = seed.pendingPlanOrder;
    if (prior && ID.test(prior) && !seed.planPurchases?.[prior]?.appliedAt) {
      const existing = await cashfree('GET', `/orders/${prior}`);
      if (existing?.order_status === 'PAID') { res.json({ ...(await confirm(bid, oid, prior)), orderId: prior }); return; }
      if (['EXPIRED','TERMINATED'].includes(existing?.order_status)) {
        await ref.child('pendingPlanOrder').transaction((cur: any) => cur === prior ? null : cur);
        prior = null;
      } else {
        if (seed.planPurchases?.[prior]?.product !== product) throw new HttpError(409, 'Finish the existing payment first');
        id = prior;
      }
    }
    let quote: any;
    try { quote = purchaseQuote(seed, product); } catch (e: any) { throw new HttpError(422, e.message); }
    const pending = await ref.transaction((current: any) => {
      const row = current || seed;
      if (row.planPurchases?.[id]) return row;
      if (row.pendingPlanOrder && !row.planPurchases?.[row.pendingPlanOrder]?.appliedAt) return;
      return { ...row, pendingPlanOrder: id, planPurchases: { ...row.planPurchases, [id]: { ...quote, createdAt: Date.now() } } };
    });
    if (!pending.committed) throw new HttpError(409, 'Another payment is pending; retry.');
    const intent = pending.snapshot.val().planPurchases[id];
    if (intent.appliedAt) { res.json({ status: 'PAID', orderId: id }); return; }
    await db.ref(`planPaymentIndex/${id}`).set({ bid, oid });
    const outlet = `businesses/${bid}/outlets/${oid}`;
    const phone = String((await db.ref(`${outlet}/contactPhone`).get()).val() || '').replace(/\D/g, '').slice(-10);
    if (!/^\d{10}$/.test(phone)) throw new HttpError(422, 'Add a valid restaurant contact phone before paying.');
    const order = (await cashfree('GET', `/orders/${id}`)) || await cashfree('POST', '/orders', { order_id: id, order_amount: intent.amountPaise / 100, order_currency: 'INR',
      customer_details: { customer_id: who.uid, customer_phone: phone },
      order_meta: { return_url: `${process.env.PLAN_BILLING_SANDBOX_RETURN_ORIGIN}/index.html?planPayment=${id}#costs` } });
    if (!order.payment_session_id || order.order_id !== id) throw new HttpError(502, 'Could not create checkout');
    res.json({ orderId: id, paymentSessionId: order.payment_session_id, mode: process.env.CASHFREE_MODE === 'production' ? 'production' : 'sandbox', amountPaise: intent.amountPaise });
  } catch (e: any) {
    res.status(e instanceof HttpError ? e.status : 500).json({ error: e instanceof HttpError ? e.message : 'Could not complete billing request' });
  }
});
