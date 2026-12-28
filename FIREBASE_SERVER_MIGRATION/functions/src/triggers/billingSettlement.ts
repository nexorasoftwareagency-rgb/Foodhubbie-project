import { onValueWritten } from 'firebase-functions/v2/database';
import { onRequest } from 'firebase-functions/v2/https';
import { getAuth, getDB, initializeAdmin } from '../shared/firebase/admin';
import { isCheckoutBillingActive, isCheckoutId } from '../shared/billing-v2/online-checkout';
import { readVerifiedCheckout } from '../shared/billing-v2/checkout-record';
import { postVerifiedCollection, postVerifiedRefund } from '../shared/billing-v2/settlement';
import { HttpError, tenantFromToken } from '../shared/http/tenant';
import { publishGate } from '../shared/wallet/gate';
import { confirmAssignedRiderCash, confirmTableCash } from '../shared/billing-v2/fulfillment-settlements';

const options = { region: 'us-central1', secrets: ['FIREBASE_DATABASE_URL'] };
const staffRoles = new Set(['owner', 'admin', 'super admin', 'manager', 'cashier']);
const refundRoles = new Set(['owner', 'admin', 'super admin', 'manager']);

export const confirmBillingSettlement = onRequest({
  ...options,
  cors: ['https://app.foodhubbie.in', 'https://foodhubbie-admins.web.app', 'https://foodhubbie-admins.firebaseapp.com', 'https://rider.foodhubbie.in', 'https://foodhubbie-riderapp.web.app', 'https://foodhubbie-riderapp.firebaseapp.com'],
}, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.sendStatus(405); return; }
  try {
    await initializeAdmin();
    if (req.body?.action === 'rider-cod') {
      const token = req.get('authorization')?.match(/^Bearer (\S+)$/);
      if (!token) throw new HttpError(401, 'Sign in to confirm delivery');
      let uid: string;
      try { uid = (await getAuth().verifyIdToken(token[1])).uid; }
      catch { throw new HttpError(401, 'Invalid rider session'); }
      const state = await confirmAssignedRiderCash(getDB(), uid, req.body.orderId);
      res.json({ state }); return;
    }
    const who = await tenantFromToken(req);
    if (req.body?.action === 'table-cash') {
      if (who.isDemo) { res.json({ state: 'legacy' }); return; }
      if (!who.isSuper && !who.isSupreme && !staffRoles.has(who.role)) throw new HttpError(403, 'Billing permission required');
      const state = await confirmTableCash(getDB(), who.bid, who.oid, req.body.sessionId, req.body.groupId);
      res.json({ state }); return;
    }
    const { orderId, action, method } = req.body || {};
    if (!isCheckoutId(orderId) || (action !== 'collect' && action !== 'refund')) {
      throw new HttpError(400, 'Invalid order or action');
    }
    if (who.isDemo || (!who.isSuper && !who.isSupreme
      && !(action === 'refund' ? refundRoles : staffRoles).has(who.role))) {
      throw new HttpError(403, 'Billing permission required');
    }
    const db = getDB();
    if (!await isCheckoutBillingActive(db, who.bid, who.oid, Date.now())) {
      res.json({ state: 'legacy' }); return;
    }
    const scope = { businessId: who.bid, outletId: who.oid, orderId };
    const orderRef = db.ref(`businesses/${who.bid}/outlets/${who.oid}/orders/${orderId}`);
    const [orderSnap, checkout] = await Promise.all([orderRef.get(), readVerifiedCheckout(db, scope)]);
    const order = orderSnap.val();
    if (!order || !checkout) throw new HttpError(409, 'Verified checkout is required');
    if (action === 'collect') {
      if (!['Delivered', 'Served'].includes(order.status)) throw new HttpError(409, 'Order must be fulfilled');
      if (method !== 'Cash' && method !== 'COD') throw new HttpError(400, 'Only confirmed cash or COD is supported');
      const state = await postVerifiedCollection(db, scope, {
        verifier: method === 'COD' ? 'cod_collection' : 'cash_collection', reference: 'staff:' + who.uid + ':' + orderId,
      });
      if (state !== 'skipped') await orderRef.update({ paymentStatus: 'Paid', paymentMethod: method });
      res.json({ state });
      return;
    }
    if (order.paymentStatus !== 'Paid' && order.paymentStatus !== 'Refunded') throw new HttpError(409, 'Order is unpaid');
    const settled = (await db.ref(`billingV2Wallet/${who.bid}/${who.oid}/settledCheckouts/${orderId}/collection`).get()).val();
    if (!settled || !['cash_collection', 'cod_collection'].includes(settled.verifier)) {
      throw new HttpError(409, 'Recorded cash settlement required');
    }
    const state = await postVerifiedRefund(db, scope, {
      refundId: 'full-cash-refund', eligibleRefundPaise: checkout.eligibleItemsPaise,
      verifier: 'cash_refund', reference: 'staff:' + who.uid + ':' + orderId,
    });
    if (state !== 'skipped') await orderRef.update({ paymentStatus: 'Refunded', status: 'Refunded' });
    res.json({ state });
  } catch (error) {
    if (error instanceof HttpError) { res.status(error.status).json({ error: error.message }); return; }
    res.status(500).json({ error: 'Billing confirmation could not be recorded' });
  }
});

export const onVerifiedBillingSettlement = onValueWritten({
  ...options, ref: 'billingV2Wallet/{bid}/{oid}/settledCheckouts/{orderId}', retry: true,
}, async event => {
  await initializeAdmin();
  await publishGate(event.params.bid, event.params.oid);
});
