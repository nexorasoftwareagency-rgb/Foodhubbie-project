const assert = require('node:assert/strict');
const test = require('node:test');
const { selectBillingEnrollment } = require('../../lib/shared/billing-v2/enrollment.js');

const effectiveAt = Date.parse('2027-03-01T00:00:00+05:30');
const record = { policyVersion: 'in-2027-03', effectiveAt };

test('activation is specific to the outlet and applies to acceptance at or after cutover', () => {
  assert.deepEqual(selectBillingEnrollment(null, effectiveAt), { kind: 'legacy' });
  assert.deepEqual(selectBillingEnrollment(record, effectiveAt - 1), { kind: 'legacy' });
  const selected = selectBillingEnrollment(record, effectiveAt);
  assert.equal(selected.kind, 'new_rates');
  assert.equal(selected.policy.version, record.policyVersion);
  assert.equal(selected.policy.posMonthlyPaise, 30000);
  assert.deepEqual(selected.policy.bps, { qr: 100, app: 100, whatsapp: 250, pos: 0 });
  assert.equal(selected.posEnabledAt, undefined);
  assert.equal(selectBillingEnrollment({ ...record, posEnabledAt: effectiveAt + 1 }, effectiveAt).posEnabledAt, effectiveAt + 1);
});

test('missing acceptance or invalid activation data blocks billing selection', () => {
  assert.deepEqual(selectBillingEnrollment(record, undefined), { kind: 'invalid' });
  assert.deepEqual(selectBillingEnrollment({ ...record, policyVersion: ' ' }, effectiveAt), { kind: 'invalid' });
  assert.deepEqual(selectBillingEnrollment({ ...record, posEnabledAt: effectiveAt - 1 }, effectiveAt), { kind: 'invalid' });
});
