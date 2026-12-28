import { onValueWritten } from 'firebase-functions/v2/database';
import { getDB, initializeAdmin } from '../shared/firebase/admin';
import { recordPlacedQrCheckout } from '../shared/billing-v2/qr-checkout';
import { DEMO_BID } from '../shared/wallet/gate';

export const qrBillingCheckout = onValueWritten({
  ref: 'businesses/{bid}/outlets/{oid}/orders/{orderId}',
  region: 'us-central1',
  memory: '256MiB',
  timeoutSeconds: 60,
  secrets: ['FIREBASE_DATABASE_URL'],
}, async event => {
  if (event.params.bid === DEMO_BID) return;
  const before = event.data.before.val();
  const after = event.data.after.val();
  const acceptedAt = Date.parse(event.time || '');
  if (before?.source !== 'QR' || before.status !== 'Pending' || after?.status !== 'Placed'
    || !Number.isSafeInteger(acceptedAt)) return;
  const { bid: businessId, oid: outletId, orderId } = event.params;
  await initializeAdmin();
  await recordPlacedQrCheckout(getDB(), { businessId, outletId, orderId }, before, after, acceptedAt);
});
