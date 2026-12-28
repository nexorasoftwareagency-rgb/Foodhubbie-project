const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

// Load only this pure file. No Firebase Admin, vendor/build outputs or network.
const source = require('node:path').resolve(__dirname, '../../src/shared/billing-v2/quote.ts');
const { outputText } = ts.transpileModule(fs.readFileSync(source, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } });
const runtime = { exports: {} };
new Function('exports', outputText)(runtime.exports);
const { createBillingPolicy, previewOrderCharge, previewOrderRefund, previewPosMonth } = runtime.exports;
const cutover = Date.parse('2027-01-01T00:00:00+05:30');
const policy = createBillingPolicy('india-v2-draft', cutover);
const outlet = { businessId: 'restaurant1', outletId: 'outlet1' };
const verified = {
  qr: { channel: 'qr', verifier: 'table_session', reference: 'session' },
  app: { channel: 'app', verifier: 'app_checkout', reference: 'checkout' },
  whatsapp: { channel: 'whatsapp', verifier: 'bot_ingress', reference: 'ingress' },
  pos: { channel: 'pos', verifier: 'staff_pos', reference: 'staff' },
};
const defaultOrder = {
  policy, acceptedPolicyVersion: policy.version, acceptedAt: cutover, outlet, orderId: 'order1',
  origin: verified.whatsapp, fulfillment: 'fulfilled',
  payment: { status: 'confirmed', verifier: 'gateway_capture', reference: 'capture' },
  eligibleItemsPaise: 35000, environment: 'sandbox_fixture',
};
const charge = overrides => previewOrderCharge({ ...defaultOrder, ...overrides });
const pos = overrides => previewPosMonth({ policy, outlet, enabledAt: cutover, asOf: cutover, posEnabled: true, ...overrides });
const refund = (original, overrides = {}) => previewOrderRefund({
  original, status: 'confirmed', verifier: 'gateway_refund', reference: 'confirmed-credit',
  refundId: 'refund1', eligibleRefundPaise: 10000, previous: [], ...overrides,
});
const entry = result => {
  assert.equal(result.status, 'draft', result.reason);
  assert.equal(result.entry.mode, 'dry_run');
  return result.entry;
};

test('verified QR / app / bot origins are rated independently of fulfillment surface', () => {
  assert.equal(entry(charge({ origin: verified.qr })).amountPaise, 350);
  assert.equal(entry(charge({ origin: verified.app, latestSurface: 'whatsapp' })).amountPaise, 350);
  assert.equal(entry(charge()).amountPaise, 875);
  assert.equal(entry(charge({ origin: { ...verified.whatsapp, verifier: 'bot_checkout_link' } })).amountPaise, 875);
  assert.equal(charge({ origin: verified.pos }).reason, 'pos_subscription_only');
});
test('unknown/manual/missing or incompatible evidence is quarantined', () => {
  for (const origin of [undefined, { channel: 'unknown', verifier: 'bot_ingress', reference: 'x' }, { channel: 'app', verifier: 'bot_ingress', reference: 'x' }, { channel: 'app', verifier: 'app_checkout' }]) {
    assert.equal(charge({ origin }).status, 'quarantined');
  }
  assert.equal(charge({ eligibleItemsPaise: 10.1 }).status, 'quarantined');
  assert.equal(charge({ outlet: { businessId: 'cross:tenant', outletId: 'o' } }).status, 'quarantined');
});
test('fixed precision rounds half-up only once and rejects unsafe amounts', () => {
  assert.equal(entry(charge({ eligibleItemsPaise: 33333 })).amountPaise, 833);
  assert.equal(entry(charge({ eligibleItemsPaise: 20 })).amountPaise, 1);
  assert.equal(charge({ eligibleItemsPaise: 19 }).reason, 'zero_fee');
  assert.equal(charge({ eligibleItemsPaise: Number.MAX_SAFE_INTEGER + 1 }).status, 'quarantined');
  const max = Number.MAX_SAFE_INTEGER;
  assert.equal(entry(charge({ eligibleItemsPaise: max })).amountPaise, Number((BigInt(max) * 250n + 5000n) / 10000n));
});
test('pre-cutover, test/demo, unfulfilled, unpaid, and unsupported payment labels are not charged', () => {
  assert.equal(charge({ acceptedAt: cutover - 1 }).reason, 'before_cutover');
  assert.equal(charge({ environment: 'test' }).reason, 'not_a_billable_fixture');
  assert.equal(charge({ fulfillment: 'cancelled' }).reason, 'not_fulfilled');
  assert.equal(charge({ payment: { status: 'pending', verifier: 'cod_collection' } }).reason, 'not_paid');
  assert.equal(charge({ payment: { status: 'confirmed', verifier: 'cod_collection' } }).reason, 'unverified_payment');
  assert.equal(entry(charge({ payment: { status: 'confirmed', verifier: 'cod_collection', reference: 'cash1' } })).amountPaise, 875);
  assert.equal(entry(charge({ payment: { status: 'confirmed', verifier: 'cash_collection', reference: 'receipt1' } })).amountPaise, 875);
});
test('rate snapshot is immutable and replays use tenant/order key regardless of event retry', () => {
  assert.ok(Object.isFrozen(policy) && Object.isFrozen(policy.bps));
  const original = entry(charge());
  assert.ok(Object.isFrozen(original) && Object.isFrozen(original.outlet));
  assert.deepEqual(entry(charge()), original);
  assert.equal(charge({ acceptedPolicyVersion: 'unknown' }).status, 'quarantined');
  assert.equal(charge({ policy: { ...policy, bps: { ...policy.bps, whatsapp: 300 } } }).reason, 'invalid_policy_snapshot');
  assert.notEqual(entry(charge({ outlet: { ...outlet, outletId: 'another' } })).key, original.key);
});
test('refund recomputes remaining base; duplicates/conflicts and over-refunds are handled', () => {
  const original = entry(charge({ eligibleItemsPaise: 41 }));
  const first = entry(refund(original, { eligibleRefundPaise: 2 }));
  assert.equal(first.amountPaise, 0);
  const second = entry(refund(original, { refundId: 'refund2', eligibleRefundPaise: 39, previous: [first] }));
  assert.equal(second.amountPaise, -1);
  assert.equal(refund(original, { eligibleRefundPaise: 2, previous: [first, second] }).reason, 'refund_already_previewed');
  assert.equal(refund(original, { eligibleRefundPaise: 3, previous: [first] }).reason, 'refund_id_conflict');
  assert.equal(refund(original, { refundId: 'refund3', eligibleRefundPaise: 40, previous: [first] }).reason, 'refund_exceeds_eligible_base');
  assert.equal(refund(original, { eligibleRefundPaise: 2, previous: [{ ...first, amountPaise: -1 }] }).reason, 'invalid_refund_history');
  assert.equal(refund(original, { eligibleRefundPaise: 2, status: 'pending' }).status, 'skipped');
});
test('POS has one stable outlet-month key across IST midnights/revisions, never a per-order fee', () => {
  const january = entry(pos());
  const februaryStart = Date.parse('2027-02-01T00:00:00+05:30');
  assert.equal(january.amountPaise, 30000);
  assert.equal(january.month, '2027-01');
  assert.equal(entry(pos({ asOf: februaryStart - 1 })).key, january.key);
  assert.equal(entry(pos({ policy: createBillingPolicy('later', cutover) })).key, january.key);
  assert.equal(entry(pos({ asOf: februaryStart })).month, '2027-02');
  assert.notEqual(entry(pos({ asOf: februaryStart })).key, january.key);
  assert.equal(pos({ asOf: cutover - 1 }).reason, 'subscription_not_effective');
  assert.equal(pos({ posEnabled: false }).reason, 'pos_not_enabled');
});

test('POS prorates the first IST month including the activation day, then renews at full price', () => {
  const enabledAt = Date.parse('2028-02-15T23:59:59+05:30');
  const marchStart = Date.parse('2028-03-01T00:00:00+05:30');
  const first = entry(pos({ enabledAt, asOf: enabledAt }));
  assert.equal(first.month, '2028-02');
  assert.equal(first.amountPaise, 15517); // 15 of 29 days, rounded once
  assert.deepEqual(entry(pos({ enabledAt, asOf: marchStart - 1 })), first);
  assert.equal(entry(pos({ enabledAt, asOf: marchStart })).amountPaise, 30000);

  const lastDayCutover = Date.parse('2028-02-29T00:00:00+05:30');
  const laterPolicy = createBillingPolicy('late-cutover', lastDayCutover);
  assert.equal(entry(pos({ enabledAt, policy: laterPolicy, asOf: marchStart - 1 })).amountPaise, 1034);
});
