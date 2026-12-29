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
    async remove() { rows.delete(name); },
    async get() { return { val: () => read(name), exists: () => rows.has(name) }; },
    async transaction(callback) {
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
        tenantFromToken: async req => { if (!req.headers.authorization) throw new HttpError(401, 'Sign in'); return actor; } };
    if (name === 'node:path') return require(name);
    if (name.endsWith('vendor/shared/loyalty-math.js') || name.endsWith('vendor\\shared\\loyalty-math.js')) return require('../shared/loyalty-math.js');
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
    console.log('Table loyalty passed device and staff checks, group isolation, cap, settlement and release after void.');
}
test().catch(error => { console.error(error); process.exitCode = 1; });
