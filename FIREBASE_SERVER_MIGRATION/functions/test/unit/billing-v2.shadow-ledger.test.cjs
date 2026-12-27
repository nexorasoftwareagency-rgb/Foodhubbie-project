const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const dir = path.resolve(__dirname, '../../src/shared/billing-v2');
function loadPure(name, dependencies) {
  const source = fs.readFileSync(path.join(dir, name + '.ts'), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('exports', 'require', outputText)(exports, id => {
    if (id === 'node:util') return require(id);
    if (Object.hasOwn(dependencies, id)) return dependencies[id];
    throw new Error('Unexpected dependency in the dry-run fixture: ' + id);
  });
  return exports;
}
const quote = loadPure('quote', {});
const { createShadowLedger, createLoopbackShadowPort } = loadPure('shadow-ledger', { './quote': quote });
const isActualEmulator = !!process.env.FOODHUBBIE_SHADOW_TEST_HOST;
const time = Date.parse('2027-01-01T00:00:00+05:30');
const policy = quote.createBillingPolicy('preview', time);
const outlet = { businessId: 'fixture' + process.pid + '_' + Date.now(), outletId: 'outletA' };
const charge = {
  policy, acceptedPolicyVersion: policy.version, acceptedAt: time, outlet, orderId: '123',
  origin: { channel: 'whatsapp', verifier: 'bot_ingress', reference: 'synthetic-fixture' },
  fulfillment: 'fulfilled',
  payment: { status: 'confirmed', verifier: 'cod_collection', reference: 'synthetic-cash' },
  eligibleItemsPaise: 35000, environment: 'sandbox_fixture',
};
const refund = {
  outlet, orderId: charge.orderId, refundId: '1', eligibleRefundPaise: 25000,
  status: 'confirmed', verifier: 'cash_refund', reference: 'synthetic-refund', environment: 'sandbox_fixture',
};
const pos = { policy, outlet, enabledAt: time, asOf: time, posEnabled: true, environment: 'sandbox_fixture' };

const wait = () => new Promise(done => setImmediate(done));

function standInPort() {
  const data = new Map();
  let writes = 0;
  let retried = 0;
  return {
    writes: () => writes,
    retried: () => retried,
    async transact(scope, update) {
      const key = [scope.outlet.businessId, scope.outlet.outletId, scope.bucket, scope.item].join('/');
      for (let tries = 0; tries < 20; tries += 1) {
        const snapshot = data.get(key);
        const decision = update(snapshot ? structuredClone(snapshot) : null);
        if (decision.next === undefined) return structuredClone(decision.value);
        await wait();
        if (data.get(key) !== snapshot) { retried++; continue; }
        data.set(key, structuredClone(decision.next));
        writes++;
        return structuredClone(decision.value);
      }
      throw new Error('Test contention exceeded');
    },
  };
}

async function exercise(ledger) {
  const orders = await Promise.all(Array.from({ length: 5 }, () => ledger.previewAndRecordOrder(charge)));
  assert.equal(orders.filter(x => x.status === 'recorded').length, 1);
  assert.equal(orders.filter(x => x.status === 'duplicate').length, 4);
  assert.ok(orders.every(x => x.entry.amountPaise === 875 && x.entry.mode === 'dry_run'));
  assert.equal((await ledger.previewAndRecordOrder({ ...charge, eligibleItemsPaise: 36000 })).reason, 'order_key_conflict');
  assert.equal((await ledger.previewAndRecordRefund({ ...refund, outlet: { ...outlet, outletId: 'outletB' } })).reason, 'original_charge_not_found');
  const races = await Promise.all([
    ledger.previewAndRecordRefund(refund),
    ledger.previewAndRecordRefund({ ...refund, refundId: '2' }),
  ]);
  assert.equal(races.filter(x => x.status === 'recorded').length, 1);
  assert.equal(races.filter(x => x.reason === 'refund_exceeds_eligible_base').length, 1);
  const applied = races.find(x => x.status === 'recorded').entry;
  assert.equal(applied.amountPaise, -625);
  const replay = await ledger.previewAndRecordRefund({ ...refund, refundId: applied.refundId });
  assert.equal(replay.status, 'duplicate');
  assert.deepEqual(replay.entry, applied);
  assert.equal((await ledger.previewAndRecordRefund({ ...refund, refundId: applied.refundId, eligibleRefundPaise: 1 })).reason, 'refund_id_conflict');
  const remainder = await ledger.previewAndRecordRefund({ ...refund, refundId: '3', eligibleRefundPaise: 10000 });
  assert.equal(remainder.entry.amountPaise, -250);
  const months = await Promise.all(Array.from({ length: 4 }, () => ledger.previewAndRecordPos(pos)));
  assert.equal(months.filter(x => x.status === 'recorded').length, 1);
  assert.equal(months.filter(x => x.status === 'duplicate').length, 3);
  assert.ok(months.every(x => x.entry.amountPaise === 30000));
  const laterVersion = await ledger.previewAndRecordPos({ ...pos, policy: quote.createBillingPolicy('revised', time) });
  assert.equal(laterVersion.status, 'duplicate');
  assert.equal(laterVersion.entry.policyVersion, 'preview');
  assert.equal((await ledger.previewAndRecordPos({ ...pos, environment: 'production' })).reason, 'not_a_billable_fixture');
}

test('atomic dedupe, partial refund contention, replay and tenant isolation with a stand-in port', async () => {
  const port = standInPort();
  await exercise(createShadowLedger(port));
  assert.equal(port.writes(), 4);
  assert.ok(port.retried() > 0);
});

test('loopback adapter refuses remote/custom host syntax and non-demo projects before any read', async () => {
  for (const host of ['https://127.0.0.1:9000', 'localhost:9000', '127.0.0.1:0', '127.0.0.1:99999', '127.0.0.1:9000@remote', '10.0.0.1:9000']) {
    assert.throws(() => createLoopbackShadowPort({ host, projectId: 'demo-foodhubbie-test' }));
  }
  assert.throws(() => createLoopbackShadowPort({ host: '127.0.0.1:9000', projectId: 'foodhubbie-prod' }));
  const port = createLoopbackShadowPort({ host: '127.0.0.1:9000', projectId: 'demo-foodhubbie-test' });
  await assert.rejects(port.transact({ outlet, bucket: 'orders', item: '../test' }, () => assert.fail('read not allowed')), /Invalid shadow journal scope/);
});

test('atomic journal against a disposable RTDB emulator when explicitly supplied', { skip: !isActualEmulator }, async () => {
  const port = createLoopbackShadowPort({ host: process.env.FOODHUBBIE_SHADOW_TEST_HOST, projectId: process.env.FOODHUBBIE_SHADOW_TEST_PROJECT });
  await exercise(createShadowLedger(port));
});
