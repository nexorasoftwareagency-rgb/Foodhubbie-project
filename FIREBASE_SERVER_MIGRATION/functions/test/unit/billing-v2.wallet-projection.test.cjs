const assert = require('node:assert/strict');
const test = require('node:test');
const { projectActivatedWallet } = require('../../lib/shared/billing-v2/wallet-projection.js');
const outlet = { businessId: 'restaurant', outletId: 'outlet-one' };
const effectiveAt = Date.parse('2027-03-01T00:00:00+05:30');
const enrollment = { policyVersion: 'in-2027-03', effectiveAt };
const collection = { verifier: 'cash_collection', reference: 'pos-receipt' };
function settled(channel, verifier, acceptedAt = effectiveAt) {
  return {
    checkout: { acceptedAt, eligibleItemsPaise: 35000, origin: { channel, verifier, reference: 'checkout' } },
    collection,
  };
}
test('activated wallet combines historical fees and verified channel fees once per order', () => {
  const billing = {
    enrollment,
    legacyCharges: { historical: { amountPaise: 1200 } },
    settledCheckouts: {
      historical: settled('app', 'app_checkout'),
      qr: settled('qr', 'table_session'),
      app: settled('app', 'app_checkout'),
      wa: settled('whatsapp', 'bot_checkout_link'),
      pos: settled('pos', 'staff_pos'),
    },
  };
  const checkouts = Object.fromEntries(Object.entries(billing.settledCheckouts).map(([id, item]) => [id, item.checkout]));
  assert.deepEqual(projectActivatedWallet(outlet, billing, checkouts), { orderFeesPaise: 2775, orders: 4 });
  assert.deepEqual(projectActivatedWallet(outlet, billing, checkouts), projectActivatedWallet(outlet, billing, checkouts));
  assert.throws(() => projectActivatedWallet(outlet, billing, {}), /Missing verified checkout/);
});
test('wallet rejects a pre-activation checkout that has no frozen legacy charge', () => {
  assert.throws(() => projectActivatedWallet(outlet, {
    enrollment,
    settledCheckouts: { pending: settled('qr', 'table_session', effectiveAt - 1) },
  }, { pending: settled('qr', 'table_session', effectiveAt - 1).checkout }), /Invalid activation/);
});

test('wallet writer retains legacy rates until a private cutover, then uses verified settlements', {
  skip: !process.env.FIREBASE_DATABASE_EMULATOR_HOST,
}, async () => {
  const host = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
  assert.match(host, /^127\.0\.0\.1:\d+$/);
  const projectId = 'demo-foodhubbie-billing';
  const { initializeApp, deleteApp } = require('firebase-admin/app');
  const { initializeAdmin, getDB } = require('../../lib/shared/firebase/admin.js');
  const databaseURL = 'http://' + host + '?ns=' + projectId + '-default-rtdb';
  const previousDbUrl = process.env.FIREBASE_DATABASE_URL;
  process.env.FIREBASE_DATABASE_URL = databaseURL;
  const app = initializeApp({ projectId, databaseURL });
  try {
    await initializeAdmin();
    const db = getDB();
    const { publishGate, recomputeFeeIndex } = require('../../lib/shared/wallet/gate.js');
    const bid = 'wallet-test';
    const oid = 'one';
    const billing = { wallet: { enforce: true }, payments: { topup: { amount: 1500 } } };
    await db.ref('businesses/' + bid + '/outlets/' + oid + '/orders/historical')
      .set({ source: 'POS', status: 'Delivered', total: 1200 });
    const before = await publishGate(bid, oid, { billing });
    assert.equal(before.orderFeesPaise, 1200);
    const cutover = Date.now() - 1000;
    const { recordVerifiedCheckout } = require('../../lib/shared/billing-v2/checkout-record.js');
    const wa = settled('whatsapp', 'bot_checkout_link', cutover);
    await recordVerifiedCheckout(db, { businessId: bid, outletId: oid, orderId: 'wa' }, wa.checkout);
    const scope = { businessId: bid, outletId: oid, orderId: 'wa' };
    const { postVerifiedCollection, postVerifiedRefund } = require('../../lib/shared/billing-v2/settlement.js');
    const { issueCurrentPosInvoice } = require('../../lib/shared/billing-v2/pos-invoices.js');
    assert.equal(await postVerifiedCollection(db, scope, wa.collection), 'skipped');
    assert.equal(await issueCurrentPosInvoice(db, bid, oid, Date.now()), 'skipped');
    await db.ref('billingV2Wallet/' + bid + '/' + oid).set({
      enrollment: { policyVersion: enrollment.policyVersion, effectiveAt: cutover, posEnabledAt: cutover },
      legacyCapturedAt: cutover,
      legacyCharges: { historical: { amountPaise: 1200 } },
    });
    assert.deepEqual((await Promise.all([
      postVerifiedCollection(db, scope, wa.collection),
      postVerifiedCollection(db, scope, wa.collection),
    ])).sort(), ['posted', 'replayed']);
    const after = await publishGate(bid, oid, { billing });
    assert.equal(after.orderFeesPaise, 2075);
    assert.equal(after.balance, 1479.25);
    assert.equal((await recomputeFeeIndex(bid, oid, billing)).orderFeesPaise, 2075);
    const partial = { refundId: 'partial', eligibleRefundPaise: 10000, verifier: 'cash_refund', reference: 'partial-slip' };
    const remainder = { refundId: 'remainder', eligibleRefundPaise: 25000, verifier: 'cash_refund', reference: 'final-slip' };
    assert.equal(await postVerifiedRefund(db, scope, partial), 'posted');
    assert.equal((await publishGate(bid, oid, { billing })).orderFeesPaise, 1825);
    assert.deepEqual((await Promise.all([
      postVerifiedRefund(db, scope, remainder), postVerifiedRefund(db, scope, remainder),
    ])).sort(), ['posted', 'replayed']);
    assert.equal((await publishGate(bid, oid, { billing })).orderFeesPaise, 1200);
    assert.equal(await postVerifiedCollection(db, scope, wa.collection), 'replayed');
    assert.equal((await publishGate(bid, oid, { billing })).orderFeesPaise, 1200);
    assert.equal(await issueCurrentPosInvoice(db, bid, oid, Date.now()), 'issued');
    assert.equal(await issueCurrentPosInvoice(db, bid, oid, Date.now()), 'existing');
  } finally {
    if (previousDbUrl === undefined) delete process.env.FIREBASE_DATABASE_URL;
    else process.env.FIREBASE_DATABASE_URL = previousDbUrl;
    await deleteApp(app);
  }
});
