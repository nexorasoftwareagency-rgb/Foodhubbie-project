const assert = require('node:assert/strict');
const test = require('node:test');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getDatabase } = require('firebase-admin/database');
const { prepareAppBillingCheckout, recordOnlineBillingCheckout } = require('../../lib/shared/billing-v2/online-checkout.js');
const { readVerifiedCheckout } = require('../../lib/shared/billing-v2/checkout-record.js');
const { projectActivatedWallet } = require('../../lib/shared/billing-v2/wallet-projection.js');

test('authenticated App intent and single-use bot link produce distinct verified order fees', {
  skip: !process.env.FIREBASE_DATABASE_EMULATOR_HOST,
}, async () => {
  const host = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
  assert.match(host, /^127\.0\.0\.1:\d+$/);
  const projectId = 'demo-foodhubbie-billing';
  const app = initializeApp({
    projectId, databaseURL: 'http://' + host + '?ns=' + projectId + '-default-rtdb',
  }, 'online-checkout-test');
  const db = getDatabase(app);
  const outlet = { businessId: 'online-test', outletId: 'one' };
  const appScope = { ...outlet, orderId: 'app-order' };
  const waScope = { ...outlet, orderId: 'wa-order' };
  const acceptedAt = Date.now() - 500;
  const effectiveAt = acceptedAt - 200;
  const enrollment = { policyVersion: 'india-v2', effectiveAt };
  const phone = '9000000001';
  const items = [{ dishId: 'd1', name: 'Dinner', unitPrice: 1, quantity: 1 }];
  const appOrder = { source: 'APP', status: 'Placed', phone, appUid: 'customer-one', items };
  const waOrder = { source: 'webview_delivery', status: 'Placed', phone, webviewToken: 'wa-token', items };
  const collection = { verifier: 'cod_collection', reference: 'receipt-one' };
  try {
    assert.equal(await prepareAppBillingCheckout(db, appScope, appOrder.appUid, effectiveAt), 'legacy');
    await db.ref('billingV2Wallet/online-test/one').set({ enrollment, legacyCapturedAt: effectiveAt });
    await db.ref('businesses/online-test/outlets/one/dishes/d1').set({ name: 'Dinner', price: 350 });
    assert.equal(await prepareAppBillingCheckout(db, appScope, appOrder.appUid, effectiveAt), 'prepared');
    assert.equal(await recordOnlineBillingCheckout(db, appScope, { ...appOrder, appUid: 'wrong-user' }, acceptedAt), 'skipped');
    assert.equal(await recordOnlineBillingCheckout(db, appScope, appOrder, acceptedAt), 'recorded');
    assert.equal(await recordOnlineBillingCheckout(db, waScope, waOrder, acceptedAt), 'skipped');
    await db.ref('billingWhatsAppIntents/online-test/one/wa-token').set({ phone, issuedAt: effectiveAt });
    assert.equal(await recordOnlineBillingCheckout(db, waScope, waOrder, acceptedAt), 'recorded');
    assert.equal(await recordOnlineBillingCheckout(db, { ...waScope, orderId: 'reuse' }, waOrder, acceptedAt), 'skipped');
    const appEvidence = await readVerifiedCheckout(db, appScope);
    const waEvidence = await readVerifiedCheckout(db, waScope);
    assert.equal(appEvidence.eligibleItemsPaise, 35000);
    assert.equal(waEvidence.eligibleItemsPaise, 35000);
    assert.deepEqual(projectActivatedWallet(outlet, {
      enrollment,
      legacyCharges: { old: { amountPaise: 100 } },
      settledCheckouts: { 'app-order': { collection }, 'wa-order': { collection } },
    }, { 'app-order': appEvidence, 'wa-order': waEvidence }), { orderFeesPaise: 1325, orders: 3 });
  } finally {
    await deleteApp(app);
  }
});
