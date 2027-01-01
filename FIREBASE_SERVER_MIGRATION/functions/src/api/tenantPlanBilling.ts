/** FoodHubbie collects its own subscription/usage advances, never guest restaurant payments. */
import { onRequest } from 'firebase-functions/v2/https';
import { defineSecret } from 'firebase-functions/params';
import { isolatedPlanDatabase, planUsagePilotEnabled, productionDatabaseTarget, productionPlanDatabase, productionCheckoutAllowed } from '../shared/billing-v2/pilot';
import { getDB, initializeAdmin } from '../shared/firebase/admin';
import { HttpError, loyaltyTenantFromToken, requireTenantManager, readJsonBody } from '../shared/http/tenant';
import { sandboxConfig, sandboxDatabaseTarget, productionConfig, cashfreeClient, validWebhookSignature, orderIdPattern, billingScope,
  createPurchase, confirmPurchase, sandboxBillingView } from '../shared/billing-v2/cashfree-checkout';

const clientId = defineSecret('CASHFREE_CLIENT_ID');
const clientSecret = defineSecret('CASHFREE_CLIENT_SECRET');

export const tenantPlanBilling = onRequest({ region: 'us-central1', secrets: [clientId, clientSecret, 'FIREBASE_DATABASE_URL'],
  cors: false, minInstances: 0, maxInstances: 2, timeoutSeconds: 60 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const config = sandboxConfig() || productionConfig();
    if (!config) throw new HttpError(503, 'Checkout is not released on this environment.');
    const live = config.mode === 'production';
    const origin = req.get('origin');
    if (origin && origin !== config.origin) throw new HttpError(403, 'Checkout origin not allowed.');
    if (origin) {
      res.set('Access-Control-Allow-Origin', config.origin);
      res.set('Vary', 'Origin');
      res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    }
    if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
    if (req.method !== 'POST') throw new HttpError(405, 'Use POST');
    // Never let the shared Admin SDK fall back to the legacy production secret.
    if (!(live ? productionDatabaseTarget() : sandboxDatabaseTarget())) throw new HttpError(503, 'Checkout database binding is not verified.');
    await initializeAdmin();
    const db = getDB();
    if (!(live ? productionPlanDatabase(db) : isolatedPlanDatabase(db))) throw new HttpError(503, 'Checkout database target is not verified.');
    const body = await readJsonBody(req, 20000, 'Request too large');
    const client = cashfreeClient(clientId.value(), clientSecret.value(), fetch, config.mode);
    if (req.path === '/webhook') {
      if (!validWebhookSignature(req.get('x-webhook-timestamp'), req.get('x-webhook-signature'), req.rawBody, clientSecret.value()))
        throw new HttpError(401, 'Invalid webhook signature');
      // Failed, dropped, refund and unrelated events never activate a purchase.
      if (body?.type !== 'PAYMENT_SUCCESS_WEBHOOK' || body?.data?.payment?.payment_status !== 'SUCCESS') { res.json({ ignored: true }); return; }
      const id = String(body?.data?.order?.order_id || '');
      if (!orderIdPattern.test(id)) { res.json({ ignored: true }); return; }
      const scope = (await db.ref(`planPaymentIndex/${id}`).get()).val();
      if (!scope) { res.json({ ignored: true }); return; }
      const { bid, oid } = billingScope(scope.bid, scope.oid);
      const result = await confirmPurchase(db, client, bid, oid, id);
      if (result.status !== 'PAID') throw new HttpError(409, 'Verified payment not yet available; retry.');
      res.json(result); return;
    }
    const who = await loyaltyTenantFromToken(req); requireTenantManager(who);
    if (who.isDemo) throw new HttpError(403, 'Shared demo accounts cannot pay');
    const { bid, oid } = billingScope(who.bid, who.oid);
    const mayCreate = async () => live ? await productionCheckoutAllowed(db, bid, oid) :
      await planUsagePilotEnabled(db) && (await db.ref('config/planBilling/checkoutEnabled').get()).val() === true;
    if (req.path === '/status') {
      const enabled = await mayCreate();
      const row = (await db.ref(`walletBilling/${bid}/${oid}`).get()).val();
      res.json(sandboxBillingView(row, enabled, Date.now(), config.mode)); return;
    }
    // Reconciliation stays available for an existing purchase when new checkout is paused.
    if (req.path === '/confirm') { res.json(await confirmPurchase(db, client, bid, oid, String(body?.orderId || ''))); return; }
    if (req.path !== '/create') throw new HttpError(404, 'Unknown billing route');
    if (!await mayCreate())
      throw new HttpError(503, 'Online plan payment is not enabled yet.');
    if ((await db.ref(`businesses/${bid}/outlets/${oid}/disabled`).get()).val() === true) throw new HttpError(403, 'Outlet disabled');
    const phone = String((await db.ref(`businesses/${bid}/outlets/${oid}/contactPhone`).get()).val() || '').replace(/\D/g, '').slice(-10);
    res.json(await createPurchase(db, client, { bid, oid, uid: who.uid }, String(body?.product || ''), phone, config));
  } catch (e: any) {
    res.status(e instanceof HttpError ? e.status : 500).json({ error: e instanceof HttpError ? e.message : 'Could not complete billing request' });
  }
});
