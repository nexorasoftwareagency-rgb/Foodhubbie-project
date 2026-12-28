const assert = require('node:assert/strict');
const test = require('node:test');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getDatabase } = require('firebase-admin/database');
const { selectBillingEnrollment } = require('../../lib/shared/billing-v2/enrollment.js');
const { previewOrderCharge } = require('../../lib/shared/billing-v2/quote.js');
const { recordVerifiedCheckout, readVerifiedCheckout } = require('../../lib/shared/billing-v2/checkout-record.js');

const host = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
const projectId = 'demo-foodhubbie-billing';
const namespace = projectId + '-default-rtdb';
const scope = { businessId: 'checkout-test', outletId: 'one', orderId: 'order-one' };
const proof = {
  acceptedAt: Date.parse('2026-12-01T00:00:00Z'),
  eligibleItemsPaise: 34999,
  origin: { channel: 'whatsapp', verifier: 'bot_checkout_link', reference: 'claim-one' },
};

test('invalid scope and inconsistent origin are rejected before storage', async () => {
  const db = { ref() { throw Error('Unexpected database access'); } };
  await assert.rejects(recordVerifiedCheckout(db, { ...scope, orderId: 'invalid/path' }, proof), /scope/);
  await assert.rejects(recordVerifiedCheckout(db, scope, { ...proof, origin: { ...proof.origin, channel: 'qr' } }), /checkout record/);
});

test('checkout evidence is immutable, tenant-scoped and atomic against RTDB', { skip: !host }, async () => {
  assert.match(host, /^127\.0\.0\.1:\d+$/);
  const app = initializeApp({ projectId, databaseURL: 'http://' + host + '?ns=' + namespace }, 'checkout-record-test');
  const db = getDatabase(app);
  try {
    await db.ref('billingCheckoutRecords/checkout-test').remove();
    assert.deepEqual((await Promise.all([
      recordVerifiedCheckout(db, scope, proof),
      recordVerifiedCheckout(db, scope, proof),
    ])).sort(), ['recorded', 'replayed']);
    await assert.rejects(recordVerifiedCheckout(db, scope, { ...proof, eligibleItemsPaise: 1 }), /Conflicting/);
    const stored = await readVerifiedCheckout(db, scope);
    assert.deepEqual(stored, proof);
    const preCutover = selectBillingEnrollment({ policyVersion: 'india-rates', effectiveAt: stored.acceptedAt + 1 }, stored.acceptedAt);
    assert.equal(preCutover.kind, 'legacy');
    const active = selectBillingEnrollment({ policyVersion: 'india-rates', effectiveAt: stored.acceptedAt }, stored.acceptedAt);
    assert.equal(active.kind, 'new_rates');
    const charge = previewOrderCharge({
      ...stored,
      policy: active.policy,
      acceptedPolicyVersion: active.policy.version,
      outlet: { businessId: scope.businessId, outletId: scope.outletId },
      orderId: scope.orderId,
      environment: 'sandbox_fixture',
      fulfillment: 'fulfilled',
      payment: { status: 'confirmed', verifier: 'cod_collection', reference: 'receipt-one' },
    });
    assert.equal(charge.entry.amountPaise, 875);
    const clientUrl = 'http://' + host + '/billingCheckoutRecords/checkout-test/one/order-one.json?ns=' + namespace;
    const response = await fetch(clientUrl, { signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, 401);
    assert.equal(await readVerifiedCheckout(db, { ...scope, outletId: 'another' }), null);
  } finally {
    await deleteApp(app);
  }
});
