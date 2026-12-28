const assert = require('node:assert/strict');
const test = require('node:test');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getDatabase } = require('firebase-admin/database');
const { confirmTableCash, confirmAssignedRiderCash } = require('../../lib/shared/billing-v2/fulfillment-settlements.js');
const { recordVerifiedCheckout } = require('../../lib/shared/billing-v2/checkout-record.js');
const { projectActivatedWallet } = require('../../lib/shared/billing-v2/wallet-projection.js');

test('settled QR table and assigned cash rider post verified fees once, only after cutover', {
  skip: !process.env.FIREBASE_DATABASE_EMULATOR_HOST,
}, async () => {
  const host = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
  assert.match(host, /^127\.0\.0\.1:\d+$/);
  const projectId = 'demo-foodhubbie-billing';
  const app = initializeApp({ projectId, databaseURL: 'http://' + host + '?ns=' + projectId + '-default-rtdb' }, 'fulfillment-wallet-test');
  const db = getDatabase(app);
  const outlet = { businessId: 'fulfillment-test', outletId: 'one' };
  const checkoutAt = Date.now() - 500;
  const effectiveAt = checkoutAt - 500;
  const wallet = db.ref('billingV2Wallet/fulfillment-test/one');
  const outletRef = db.ref('businesses/fulfillment-test/outlets/one');
  const table = () => confirmTableCash(db, outlet.businessId, outlet.outletId, 'session-one', 'group-one');
  const rider = () => confirmAssignedRiderCash(db, 'rider-one', 'wa-order');
  const qr = { acceptedAt: checkoutAt, eligibleItemsPaise: 35000, origin: { channel: 'qr', verifier: 'table_session', reference: 'session-one' } };
  const wa = { acceptedAt: checkoutAt, eligibleItemsPaise: 35000, origin: { channel: 'whatsapp', verifier: 'bot_checkout_link', reference: 'link-one' } };
  try {
    await db.ref('riderIndex/rider-one').set({ bid: outlet.businessId, outlet: outlet.outletId });
    await db.ref('riderIndex/wrong-rider').set({ bid: outlet.businessId, outlet: outlet.outletId });
    assert.equal(await table(), 'legacy');
    assert.equal(await rider(), 'legacy');
    await wallet.set({ enrollment: { effectiveAt, policyVersion: 'india-v2' }, legacyCapturedAt: effectiveAt, legacyCharges: { old: { amountPaise: 100 } } });
    await recordVerifiedCheckout(db, { ...outlet, orderId: 'qr-order' }, qr);
    await recordVerifiedCheckout(db, { ...outlet, orderId: 'wa-order' }, wa);
    await outletRef.set({
      riders: { 'rider-one': { name: 'Assigned' }, 'wrong-rider': { name: 'Other' } },
      orders: {
        'qr-order': { source: 'QR', sessionId: 'session-one', orderGroupId: 'group-one', status: 'Served', paymentStatus: 'Paid' },
        'wa-order': { status: 'Delivered', paymentMethod: 'CASH', paymentCollected: true, riderId: 'rider-one' },
      },
      tableSessions: { 'session-one': { orderGroups: { 'group-one': {
        status: 'paid', paidAt: Date.now(), discount: 0, orders: ['qr-order'],
        paymentEntries: [{ method: 'Cash', amount: 350 }],
      } } } },
    });
    await assert.rejects(confirmAssignedRiderCash(db, 'wrong-rider', 'wa-order'), /Assigned rider/);
    assert.equal(await table(), 'confirmed');
    assert.equal(await table(), 'confirmed');
    assert.equal(await rider(), 'posted');
    assert.equal(await rider(), 'replayed');
    const projection = projectActivatedWallet(outlet, (await wallet.get()).val(), { 'qr-order': qr, 'wa-order': wa });
    assert.deepEqual(projection, { orderFeesPaise: 1325, orders: 3 });
  } finally {
    await deleteApp(app);
  }
});
