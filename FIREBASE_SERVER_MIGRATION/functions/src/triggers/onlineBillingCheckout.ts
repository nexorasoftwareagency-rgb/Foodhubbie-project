import { onValueCreated } from 'firebase-functions/v2/database';
import { onRequest } from 'firebase-functions/v2/https';
import { getAuth, getDB, initializeAdmin } from '../shared/firebase/admin';
import { isCheckoutId, prepareAppBillingCheckout, recordOnlineBillingCheckout } from '../shared/billing-v2/online-checkout';
import { DEMO_BID } from '../shared/wallet/gate';

const options = { region: 'us-central1', secrets: ['FIREBASE_DATABASE_URL'] };

export const prepareAppCheckoutBilling = onRequest({
  ...options, cors: [/^https:\/\/(menu\.foodhubbie\.in|foodhubbie-qrmenu\.(web\.app|firebaseapp\.com))$/],
}, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.sendStatus(405); return; }
  const bearer = req.get('authorization')?.match(/^Bearer (\S+)$/);
  if (!bearer) { res.sendStatus(401); return; }
  const { businessId, outletId, orderId } = req.body || {};
  if (![businessId, outletId, orderId].every(isCheckoutId)) { res.sendStatus(400); return; }
  if (businessId === DEMO_BID) { res.json({ state: 'legacy' }); return; }
  await initializeAdmin();
  let uid: string;
  try {
    const user = await getAuth().verifyIdToken(bearer[1]);
    if (user.firebase.sign_in_provider !== 'anonymous') { res.sendStatus(403); return; }
    uid = user.uid;
  } catch { res.sendStatus(401); return; }
  const state = await prepareAppBillingCheckout(getDB(), { businessId, outletId, orderId }, uid, Date.now());
  res.json({ state });
});

export const onlineBillingCheckout = onValueCreated({
  ...options, ref: 'businesses/{bid}/outlets/{oid}/orders/{orderId}',
  timeoutSeconds: 60, memory: '256MiB',
}, async event => {
  if (event.params.bid === DEMO_BID) return;
  const order = event.data.val();
  if (order?.source !== 'APP' && order?.source !== 'webview_delivery') return;
  const acceptedAt = Date.parse(event.time || '');
  if (!Number.isSafeInteger(acceptedAt)) return;
  const { bid: businessId, oid: outletId, orderId } = event.params;
  await initializeAdmin();
  await recordOnlineBillingCheckout(getDB(), { businessId, outletId, orderId }, order, acceptedAt);
});
