const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const ts = require('../FIREBASE_SERVER_MIGRATION/functions/node_modules/typescript');

const root = 'businesses/fixture/outlets/test';
const base = `${root}/tableSessions/s1`;
const rewardPath = `${root}/customers/9000000001/rewards/r1`;
const rows = new Map();
const seed = (path, value) => rows.set(path, structuredClone(value));
const read = path => structuredClone(rows.get(path) ?? null);
const removeOrSet = (path, value) => value === null ? rows.delete(path) : seed(path, value);
const ref = name => ({
    orderByChild(field) { assert.equal(field,'code'); return this; },
    equalTo(code) { assert.match(code,/^LOYAL[0-9]{6}$/); return this; },
    limitToFirst(limit) { assert.equal(limit,2); return this; },
    async set(value) { seed(name, value); },
    async remove() { rows.delete(name); },
    async get() { return { val: () => read(name), exists: () => rows.has(name) }; },
    async transaction(callback) {
        if (rows.has(name) && callback(null) === undefined) return { committed: false };
        const value = callback(read(name));
        if (value === undefined) return { committed: false };
        removeOrSet(name, value);
        return { committed: true };
    },
    async update(updates) {
        for (const [path, value] of Object.entries(updates)) removeOrSet(path, value);
    },
});

class HttpError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

const file = 'FIREBASE_SERVER_MIGRATION/functions/src/api/tableLoyalty.ts';
const mod = new Module(file, module);
let actor = { bid: 'fixture', oid: 'test', role: 'manager', uid: 'manager-1' };
mod.require = name => {
    if (name === 'firebase-functions/v2/https') return { onRequest: (_options, handler) => handler };
    if (name === '../shared/firebase/admin') return { initializeAdmin: async () => {}, getDB: () => ({ ref }),
        getAuth: () => ({ verifyIdToken: async value => value === 'guest' ? { uid: 'guest1' } : { uid: 'unknown' } }) };
    if (name === '../shared/http/tenant') return { HttpError, routeOf: req => req.path, readJsonBody: async req => req.body,
        loyaltyTenantFromToken: async req => { if (!req.headers.authorization) throw new HttpError(401, 'Sign in'); return actor; } };
    if (name === 'node:path') return require(name);
    if (name.endsWith('vendor/shared/loyalty-math.js') || name.endsWith('vendor\\shared\\loyalty-math.js')) return require('../shared/loyalty-math.js');
    if (name.replace(/\\/g, '/').endsWith('vendor/shared/plan-access.js')) return require('../shared/plan-access.js');
    throw new Error(`Unexpected test dependency ${name}`);
};
mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
} }).outputText, file);

async function call(path, body, token = 'guest') {
    const response = { code: 200, set() {}, status(code) { this.code = code; return this; }, json(result) { this.result = result; } };
    await mod.exports.tableLoyalty({ method: 'POST', path, body, headers: { authorization: token ? `Bearer ${token}` : '' } }, response);
    return response;
}

async function test() {
    const g1 = { status: 'active', orders: ['o1'] };
    const g2 = { status: 'active', orders: ['o2'] };
    seed(base, { tableId: 't1', status: 'active', orderGroups: { g1, g2 } });
    seed(`${root}/orders/o1`, { sessionId: 's1', status: 'Served', total: 315, subtotal: 300 });
    seed(`${root}/orders/o2`, { sessionId: 's1', status: 'Served', total: 105, subtotal: 100 });
    seed(`${root}/tables/t1`, { token: 'fixture-token', currentSession: 's1', number: 1 });
    seed(`${root}/customers/9000000001/devices/guest1`, true);
    seed(`${root}/loyalty/config/tableRedeemEnabled`, true);
    seed(`${root}/loyalty/config`, { redeemValuePaisePerPoint: 100, minSpendAfterRedemption: 50, maxRedeemPercentOfOrder: 50 });
    seed(rewardPath, { status: 'active', cost: 200, label: 'Test reward' });
    const body = { bid: 'fixture', oid: 'test', sessionId: 's1', groupId: 'g1', phone: '9000000001', rewardKey: 'r1', tableToken: 'fixture-token' };
    assert.equal((await call('/request', body, '')).code, 401);
    assert.equal((await call('/request', body, 'unknown')).code, 403);
    const rollout = 'billingV2Wallet/fixture/test';
    const effective = Date.now() - 1000;
    seed(`${rollout}/enrollment/effectiveAt`, effective);
    seed(`${rollout}/legacyCapturedAt`, effective);
    assert.equal((await call('/request', body)).code, 409);
    seed(`${rollout}/legacyCapturedAt`, null);
    assert.equal((await call('/request', body)).result.amountPaise, 15000);
    assert.equal((await call('/request', body)).result.amountPaise, 15000);
    assert.equal(read(rewardPath).status, 'table-held');
    assert.equal(read(`${base}/orderGroups/g1/loyaltyPending`), true);
    assert.equal(read(`${base}/orderGroups/g2/loyaltyPending`), null);
    assert.equal((await call('/request', { ...body, groupId: 'g2' })).code, 409);
    assert.equal((await call('/request', { ...body, groupId: null })).code, 404);
    const staff = { sessionId: 's1', groupId: 'g1' };
    actor = { ...actor, oid: 'other' };
    assert.equal((await call('/quote', staff, 'staff')).code, 404);
    actor = { ...actor, oid: 'test', role: 'waiter' };
    assert.equal((await call('/quote', staff, 'staff')).code, 403);
    actor.role = 'manager';
    assert.equal((await call('/quote', staff, 'staff')).result.reward.duePaise, 16500);
    assert.equal((await call('/prepare', { ...staff, grossPaise: 31500, discountPaise: 2000, amountPaise: 15000 }, 'staff')).code, 409);
    assert.equal((await call('/prepare', { ...staff, grossPaise: 31500, discountPaise: 2000, amountPaise: 14000 }, 'staff')).result.reward.duePaise, 15500);
    assert.equal((await call('/settled', staff, 'staff')).code, 409);
    seed(base, { ...read(base), orderGroups: { g1: { ...g1, status: 'paid', paidAmount: 295, paymentEntries: [{ method: 'Cash', amount: 155 }], loyaltyTender: { amountPaise: 14000 } }, g2 } });
    assert.equal((await call('/settled', staff, 'staff')).result.ok, true);
    assert.equal(read(rewardPath).status, 'used');
    assert.equal((await call('/void', staff, 'staff')).code, 409);
    seed(base, { ...read(base), orderGroups: { g1: { ...g1, status: 'billing' }, g2 } });
    assert.equal((await call('/void', staff, 'staff')).code, 200);
    assert.equal(read(rewardPath).status, 'active');
    assert.equal(read(rewardPath).tableClaim, null);
    const locks = 'tableLoyaltyClaims/fixture/test/s1';
    seed(locks, { g1: { state: 'held', requestedAt: 1, phone: body.phone, rewardKey: 'r1' } });
    seed(locks + '/g1', read(locks).g1);
    seed(rewardPath, { status: 'table-held', tableClaim: locks + '/g1' });
    const release = status => mod.exports.releaseUnusedTableRewards('fixture', 'test', 's1', { status, orderGroups: { g1 } });
    await release('active');
    assert.equal(read(rewardPath).status, 'table-held');
    await release('expired');
    assert.equal(read(rewardPath).status, 'active');
    assert.equal(read(locks + '/g1'), null);
    const settings = { share: true, counter: true };
    assert.equal((await call('/branches', settings, 'staff')).code, 403);
    actor.role = 'owner';
    assert.equal((await call('/branches', settings, 'staff')).result.share, true);
    assert.equal((await call('/branches', { outlet: 'other' }, 'staff')).code, 403);
    const configPath = root + '/loyalty/config';
    const fields = { earnEnabled:true, dineInEarnEnabled:true, clawbackEnabled:true, tableRedeemEnabled:false,
        earnRatePaisePerPoint:2000, redeemValuePaisePerPoint:100, minSpendAfterRedemption:50,
        maxRedeemPercentOfOrder:50, expiryDays:90, reminderDays:7, birthdayPoints:20, anniversaryPoints:15,
        tiers:{ bronze:{ min:0,multiplier:1 }, silver:{ min:100,multiplier:1.25 }, gold:{ min:500,multiplier:1.5 } } };
    const submit = { fields, snapshot: JSON.stringify(read(configPath)) };
    seed('walletBilling/fixture/test/planAccess', { version:1, plan:'starter' });
    assert.equal((await call('/program', submit, 'staff')).code, 403);
    assert.equal((await call('/branches', settings, 'staff')).code, 403);
    seed('walletBilling/fixture/test/planAccess', { version:1, plan:'growth' });
    actor.role = 'manager';
    assert.equal((await call('/program', {}, 'staff')).result.editable,false);
    assert.equal((await call('/program', submit, 'staff')).code,403);
    actor.role = 'owner';
    assert.equal((await call('/program', { ...submit,fields:{ ...fields, reminderDays:100 } }, 'staff')).code,422);
    assert.equal((await call('/program', submit, 'staff')).result.config.birthdayPoints,20);
    assert.equal((await call('/program', submit, 'staff')).code,409);
    seed(root + '/customers/9000000001/loyalty', { points:3 });
    const dates = { phone:'9000000001', birthday:'10-25', anniversary:'' };
    assert.equal((await call('/dates', dates, 'staff')).code,422);
    assert.equal((await call('/dates', { ...dates, birthday:'02-31',consent:true }, 'staff')).code,422);
    assert.equal((await call('/dates', { ...dates,consent:true }, 'staff')).code,200);
    assert.equal((await call('/dates', { phone:dates.phone,remove:true }, 'staff')).code,200);
    assert.equal(read('loyaltyDates/fixture/test/' + dates.phone),null);
    console.log('Program settings: Growth, owner, stale writes, dates and consent passed.');
    const sale = { phone: '9000000001', code: 'LOYAL123456', total: 315, subtotal: 300, discount: 0 };
    const other = 'businesses/fixture/outlets/second/customers/' + sale.phone + '/rewards';
    const reward = { status: 'active', cost: 200, code: sale.code };
    const branches = { test: settings, second: { share: false } };
    seed('loyaltyBranches/fixture', branches);
    seed(other, { saved: reward });
    seed(other + '/saved', reward);
    actor.role = 'cashier';
    assert.equal((await call('/counter', sale, 'staff')).code, 409);
    branches.second.share = true;
    seed('loyaltyBranches/fixture', branches);
    assert.equal((await call('/counter', sale, 'staff')).code, 409);
    seed(rollout + '/enrollment/effectiveAt', null);
    branches.second.share = false;
    seed('loyaltyBranches/fixture', branches);
    assert.equal((await call('/counter', sale, 'staff')).code, 409);
    branches.second.share = true;
    seed('loyaltyBranches/fixture', branches);
    const preview = await call('/counter', sale, 'staff');
    assert.equal(preview.result.duePaise, 16500);
    const args = { ...sale, ...preview.result.tender, orderId: 'pos-1' };
    assert.equal((await call('/reserve', { ...args, amountPaise: 1 }, 'staff')).code, 409);
    const temporary = await call('/reserve', { ...args, orderId:'pos-cancel' }, 'staff');
    const releaseArgs = { ...args, orderId:'pos-cancel', entry:temporary.result.tender.entry };
    const cashier = actor.uid;
    const cancelLedger = 'loyaltyCounterLedger/fixture/test/' + releaseArgs.entry;
    const beforeRelease = read(cancelLedger);
    actor.uid = 'other-staff';
    assert.equal((await call('/release', releaseArgs, 'staff')).code,409);
    actor.uid = cashier;
    assert.equal((await call('/release', releaseArgs, 'staff')).result.released,true);
    assert.equal(read(other + '/saved').status,'active');
    assert.equal((await call('/release', releaseArgs, 'staff')).result.released,true);
    // Simulate losing the ledger write after the release, then reserving again.
    seed(cancelLedger, beforeRelease);
    const reserved = await call('/reserve', args, 'staff');
    assert.equal(reserved.code, 200);
    actor.uid = 'other-staff';
    assert.equal((await call('/release', releaseArgs, 'staff')).code,409);
    actor.uid = cashier;
    assert.equal((await call('/release', releaseArgs, 'staff')).result.released,true);
    assert.equal(read(cancelLedger).state,'released');
    assert.equal(read(other + '/saved').posEntry, reserved.result.tender.entry);
    assert.equal(read(other + '/saved').status,'pos-held');
    assert.equal((await call('/reserve', args, 'staff')).code, 409);
    const reconcile = order => mod.exports.synchronizeCounterReward('fixture', 'test', 'pos-1', {
        source: 'POS', phone: sale.phone, loyaltyTender: reserved.result.tender, total: 315, totalDue: 165,
        status: 'Delivered', paymentStatus: 'Paid', ...order });
    await reconcile({ totalDue: 166 });
    assert.equal(read(other + '/saved').status, 'pos-held');
    const entry = reserved.result.tender.entry;
    assert.equal((await call('/register', { entry }, 'staff')).code, 403);
    actor.role = 'owner';
    assert.equal((await call('/register', { entry }, 'staff')).code, 409);
    seed(root + '/orders/pos-1', { source: 'POS', phone:sale.phone, loyaltyTender: reserved.result.tender,
        total:315, totalDue:165, status:'Delivered', paymentStatus:'Paid' });
    assert.equal((await call('/register', { entry }, 'staff')).result.state, 'settled');
    await reconcile({});
    assert.equal(read(other + '/saved').status, 'used');
    await reconcile({ status: 'Refunded' });
    assert.equal(read('loyaltyCounterLedger/fixture/test/' + entry).state, 'reversed');
    assert.equal(read(other + '/saved').status, 'active');
    console.log('Counter rewards: permissions, branch consent, cap, replay and refund passed.');
    console.log('Table loyalty passed device and staff checks, group isolation, cap, settlement and release after void.');
}
test().catch(error => { console.error(error); process.exitCode = 1; });
