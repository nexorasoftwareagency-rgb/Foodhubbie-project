const assert = require('node:assert/strict');
const test = require('node:test');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getDatabase } = require('firebase-admin/database');
const { recordPlacedQrCheckout } = require('../../lib/shared/billing-v2/qr-checkout.js');
const { readVerifiedCheckout } = require('../../lib/shared/billing-v2/checkout-record.js');
const { projectActivatedWallet } = require('../../lib/shared/billing-v2/wallet-projection.js');

test('linked QR checkout verifies catalog value and projects the activated wallet fee', {
  skip: !process.env.FIREBASE_DATABASE_EMULATOR_HOST,
}, async () => {
  const host = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
  assert.match(host, /^127\.0\.0\.1:\d+$/);
  const projectId = 'demo-foodhubbie-billing';
  const app = initializeApp({
    projectId, databaseURL: 'http://' + host + '?ns=' + projectId + '-default-rtdb',
  }, 'qr-checkout-test');
  const db = getDatabase(app);
  const scope = { businessId: 'qr-test', outletId: 'counter-one', orderId: 'order-one' };
  const at = Date.now() - 1000;
  const effectiveAt = at - 1;
  const enrollment = { effectiveAt, policyVersion: 'india-v2' };
  const before = {
    source: 'QR', status: 'Pending', tableId: 'table-one', sessionId: 'session-one',
    orderGroupId: 'group-one',
    items: [{ dishId: 'dish-one', name: 'Margherita', unitPrice: 1, quantity: 2 }],
  };
  const after = { ...before, status: 'Placed' };
  const outlet = db.ref('businesses/qr-test/outlets/counter-one');
  const record = timestamp => recordPlacedQrCheckout(db, scope, before, after, timestamp);
  try {
    await outlet.set({
      tables: { 'table-one': { active: true, currentSession: 'session-one' } },
      tableSessions: { 'session-one': { tableId: 'table-one', orders: ['order-one'] } },
      dishes: { 'dish-one': { name: 'Margherita', price: 199 } },
    });
    assert.equal(await record(at), 'skipped');
    await db.ref('billingV2Wallet/qr-test/counter-one').set({ enrollment, legacyCapturedAt: effectiveAt });
    assert.equal(await record(effectiveAt - 1), 'skipped');
    assert.equal(await record(at), 'skipped');
    await outlet.child('tableSessions/session-one/orderGroups/group-one/orders').set(['order-one']);
    assert.equal(await record(at), 'recorded');
    await outlet.child('dishes/dish-one/price').set(240);
    assert.equal(await record(at), 'replayed');
    const evidence = await readVerifiedCheckout(db, scope);
    assert.equal(evidence.acceptedAt, at);
    assert.equal(evidence.eligibleItemsPaise, 39800);
    assert.deepEqual(projectActivatedWallet(scope, {
      enrollment,
      legacyCharges: { historical: { amountPaise: 500 } },
      settledCheckouts: { 'order-one': { collection: { verifier: 'cash_collection', reference: 'receipt-one' } } },
    }, { 'order-one': evidence }), { orderFeesPaise: 898, orders: 2 });
  } finally {
    await deleteApp(app);
  }
});
