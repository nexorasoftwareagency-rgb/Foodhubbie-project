const assert = require('node:assert/strict');
const test = require('node:test');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getDatabase } = require('firebase-admin/database');
const { issueCurrentPosInvoice } = require('../../lib/shared/billing-v2/pos-invoices.js');

test('POS activation issues one prorated invoice and the next month renews at full price', {
  skip: !process.env.FIREBASE_DATABASE_EMULATOR_HOST,
}, async () => {
  const host = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
  assert.match(host, /^127\.0\.0\.1:\d+$/);
  const projectId = 'demo-foodhubbie-billing';
  const app = initializeApp({
    projectId,
    databaseURL: 'http://' + host + '?ns=' + projectId + '-default-rtdb',
  }, 'pos-invoice-test');
  const db = getDatabase(app);
  const activation = Date.parse('2028-02-15T23:59:59+05:30');
  const march = Date.parse('2028-03-01T00:00:00+05:30');
  const outlet = db.ref('billingV2Wallet/invoice-test/first');
  const invoices = db.ref('billingPosInvoices/invoice-test/first');
  const issue = asOf => issueCurrentPosInvoice(db, 'invoice-test', 'first', asOf);
  try {
    assert.equal(await issue(activation), 'skipped');
    await outlet.child('enrollment').set({
      policyVersion: 'india-v2', effectiveAt: activation, posEnabledAt: activation,
    });
    assert.equal(await issue(activation), 'skipped');
    await outlet.child('legacyCapturedAt').set(activation);
    assert.equal(await issue(activation - 1), 'skipped');
    assert.deepEqual((await Promise.all([issue(activation), issue(activation + 500)])).sort(), ['existing', 'issued']);
    assert.equal((await invoices.child('2028-02/amountPaise').get()).val(), 15517);
    assert.equal(await issue(march), 'issued');
    assert.equal((await invoices.child('2028-03/amountPaise').get()).val(), 30000);
    assert.equal(await issue(march + 500), 'existing');
    assert.equal((await invoices.get()).numChildren(), 2);
  } finally {
    await deleteApp(app);
  }
});
