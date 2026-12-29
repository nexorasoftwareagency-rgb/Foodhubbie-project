const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const ts = require('../FIREBASE_SERVER_MIGRATION/functions/node_modules/typescript');

const clone = value => structuredClone(value);
class HttpError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

function load(file, dependencies) {
    const source = fs.readFileSync(file, 'utf8');
    const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
    const isolated = new Module(file, module);
    isolated.require = name => {
        if (Object.hasOwn(dependencies, name)) return dependencies[name];
        if (name === 'node:util') return require(name);
        throw new Error(`Unexpected test dependency ${name}`);
    };
    isolated._compile(compiled, file);
    return isolated.exports;
}

const core = load('FIREBASE_SERVER_MIGRATION/functions/src/shared/gst-records.ts', { './http/tenant': { HttpError } });
const gstin = base => [...'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(c => base + c).find(core.validGstin);
const supplier = gstin('10AAAAA0000A1Z');
const buyer = gstin('27BBBBB0000B1Z');
const eco = gstin('10CCCCC0000C1Z');
const store = { entityName: 'Test Kitchen', address: 'Fixture address, Bihar', gstin: supplier };
const day = '2025-04-01';
const line = { description: 'Restaurant service', code: '996331', uqc: 'OTH', quantity: '1', treatment: 'taxable',
    rate: '5', gross: '200', discount: '5', cgst: '4.88', sgst: '4.88' };
const sale = { kind: 'tax-invoice', date: day, number: 'POS/001', supplierState: '10', pos: '10', source: 'pos',
    customerGstin: buyer, customerName: 'Test Buyer', customerAddress: 'Fixture address, Maharashtra', customerState: '27',
    lines: [line], total: '204.76' };

assert(supplier && buyer && eco);
assert(!core.validGstin('10AAAAA0000A1Z!'));
assert.equal(core.fiscalYear('2025-03-31'), '2024-25');
assert.equal(core.fiscalYear(day), '2025-26');
assert.throws(() => core.recordDate('2025-02-30', day), /valid date/);
assert.equal(core.normalizeDocument(sale, store, day).total, 20476);
assert.equal(core.normalizeDocument(sale, store, day).customer.state, '27');
assert.throws(() => core.normalizeDocument({ ...sale, total: '204.00' }, store, day), /match the issued total/);
assert.throws(() => core.normalizeDocument({ ...sale, irnRequired: true }, store, day), /IRN/);
assert.throws(() => core.normalizeDocument({ ...sale, customerState: '10' }, store, day), /GSTIN state/);
assert.throws(() => core.normalizeDocument({ ...sale, pos: '27' }, store, day), /IGST/);
assert.equal(core.normalizeDocument({ ...sale, pos: '27', total: '204.75', lines: [{ ...line, cgst: '', sgst: '', igst: '9.75' }] }, store, day).igst, 975);
assert.equal(core.normalizeDocument({ ...sale, kind: 'bill-of-supply', total: '195.00', lines: [{ ...line, rate: '0', treatment: 'exempt', cgst: '', sgst: '' }] }, store, day).total, 19500);
assert.throws(() => core.normalizeDocument({ ...sale, kind: 'bill-of-supply' }, store, day), /cannot charge GST/);

const paths = new Map();
function valueAt(path) {
    const result = clone(paths.get(path) || {});
    for (const [key, value] of paths) {
        if (!key.startsWith(`${path}/`)) continue;
        const fields = key.slice(path.length + 1).split('/');
        const leaf = fields.pop();
        let row = result;
        for (const name of fields) row = (row[name] ||= {});
        row[leaf] = clone(value);
    }
    return Object.keys(result).length ? result : null;
}
function ref(path) {
    const snapshot = value => ({ val: () => clone(value ?? null), forEach(callback) {
        for (const [key, child] of Object.entries(value || {})) if (callback({ key, val: () => clone(child) })) break;
    } });
    return {
        get: async () => snapshot(valueAt(path)),
        set: async value => void paths.set(path, clone(value)),
        update: async value => void paths.set(path, { ...paths.get(path), ...clone(value) }),
        transaction: async operation => {
            const value = operation(clone(paths.get(path) ?? null));
            if (value !== undefined) paths.set(path, clone(value));
            return { committed: value !== undefined, snapshot: snapshot(paths.get(path)) };
        },
        orderByKey() { return this; },
        startAfter(cursor) { return { limitToFirst: limit => scan(cursor, limit) }; },
        limitToFirst(limit) { return scan('', limit); },
    };
    function scan(cursor, limit) {
        return { get: async () => snapshot(Object.fromEntries(Object.entries(valueAt(path) || {})
            .filter(([key]) => key > cursor).sort(([a], [b]) => a < b ? -1 : 1).slice(0, limit))) };
    }
}

let actor = { bid: 'business', oid: 'outlet', uid: 'owner', role: 'owner', isDemo: false };
const { gstRecords } = load('FIREBASE_SERVER_MIGRATION/functions/src/api/gstRecords.ts', {
    'firebase-functions/v2/https': { onRequest: (_, handler) => handler }, 'firebase-functions/v2': { logger: { error() {} } },
    '../shared/firebase/admin': { initializeAdmin: async () => {}, getDB: () => ({ ref }), outletRef: () => ({ get: async () => ({ val: () => clone(store) }) }) },
    '../shared/http/tenant': { HttpError, readJsonBody: async req => req.body, routeOf: req => req.path,
        tenantFromToken: async req => { if (!req.headers.authorization) throw new HttpError(401, 'Sign in'); return actor; },
        requireTenantManager: value => { if (value.role !== 'owner') throw new HttpError(403, 'Role'); } },
    '../shared/gst-records': core,
});
async function call(method, path, data, auth = true) {
    const response = { statusCode: 200, set() {}, status(n) { this.statusCode = n; return this; }, json(v) { this.data = v; } };
    await gstRecords({ method, path, query: data, body: data, headers: { authorization: auth ? 'Bearer fixture' : '' } }, response);
    return { status: response.statusCode, data: response.data };
}

(async () => {
    assert.equal((await call('GET', '/setup', {}, false)).status, 401);
    actor.role = 'cashier';
    assert.equal((await call('POST', '/document', sale)).status, 403);
    actor.role = 'owner'; actor.isDemo = true;
    assert.equal((await call('GET', '/setup', {})).status, 403);
    actor.isDemo = false;
    const initial = await call('POST', '/document', sale);
    assert.equal(initial.status, 200);
    assert.equal((await call('POST', '/document', sale)).data.id, initial.data.id);
    assert.equal((await call('POST', '/document', { ...sale, customerName: 'Different' })).status, 409);
    const credit = { ...sale, kind: 'credit-note', originalDate: day, originalNumber: sale.number, reason: 'Returned item', number: 'CN/001' };
    assert.equal((await call('POST', '/document', { ...credit, originalNumber: 'NO/002' })).status, 404);
    assert.equal((await call('POST', '/document', credit)).status, 200);
    assert.equal((await call('POST', '/document', { ...sale, kind: 'eco-record', source: 'marketplace', ecoName: 'Sample marketplace', ecoGstin: eco })).status, 200);
    const pay = { key: 'd7920c12-1950-4a2b-931c-6a3eb8ca1c24', kind: 'receipt', amount: '100.00', date: day, method: 'upi',
        reference: 'Sample UTR', documentId: initial.data.id };
    assert.equal((await call('POST', '/payment', pay)).status, 200);
    assert.equal((await call('POST', '/payment', { ...pay, key: 'd7920c12-1950-4a2b-931c-6a3eb8ca1c25' })).status, 200);
    assert.equal((await call('POST', '/payment', pay)).status, 200);
    assert.equal((await call('POST', '/payment', { ...pay, amount: '99.00' })).status, 409);
    assert.equal((await call('POST', '/payment', { ...pay, kind: 'refund' })).status, 422);
    const all = await call('GET', '/register', { from: day, to: day });
    assert.equal(all.data.documents.length, 3);
    assert.equal(all.data.payments.length, 1);
    const { buildGstRegisters } = await import('../shared/gst-register.js');
    const summary = buildGstRegisters(all.data, core.states);
    assert.equal(summary.tax.rows.length, 1);
    assert.deepEqual(summary.tax.rows[0].slice(-5), [0, 0, 0, 0, 0]);
    assert.equal(summary.hsn.rows[0][6], '996331');
    assert.equal(summary.marketplace.rows.length, 1);
    assert.equal(summary.payments.rows[0].at(-1), 100);
    assert.equal(summary.sales.rows.find(row => row[1] === 'CN/001')[summary.sales.columns.indexOf('Document total')], -204.76);
    assert.equal((await call('POST', '/cancel', { id: initial.data.id, date: '2025-05-01', reason: 'Wrong period' })).status, 422);
    assert.equal((await call('POST', '/cancel', { id: initial.data.id, date: day, reason: 'Source cancellation' })).status, 200);
    assert.equal((await call('POST', '/document', sale)).status, 200);
    assert.equal((await call('GET', '/document', { issuer: supplier, date: day, number: sale.number })).data.cancellation.reason, 'Source cancellation');
    const afterCancel = await call('GET', '/register', { from: day, to: day });
    assert.equal(buildGstRegisters(afterCancel.data).sales.rows.find(row => row[1] === sale.number)[3], 'Cancelled');
    for (let i = 0; i < 45; i++) await ref(`gstBooks/business/outlet/payments/${day}/extra-${i}`).set({ key: `extra-${i}` });
    assert.equal((await call('GET', '/register', { from: day, to: day })).data.payments.length, 46);
    const march = '2025-03-31';
    const crossMonthSale = await call('POST', '/document', { ...sale, date: march, number: 'MAR/042' });
    assert.equal(crossMonthSale.status, 200);
    assert.equal((await call('POST', '/payment', { ...pay, amount: '204.76', documentId: crossMonthSale.data.id })).status, 200);
    const period = { from: '2025-01-01', to: '2025-12-31' };
    async function readPages(part, asOf, overrides = {}) {
        const rows = [];
        let next = null;
        let pages = 0;
        do {
            const response = await call('GET', '/register-page', { ...period, ...overrides, part, asOf, ...next });
            assert.equal(response.status, 200, response.data.error);
            asOf = response.data.asOf;
            rows.push(...response.data.rows);
            next = response.data.next;
            assert(++pages < 25, 'Report pagination must terminate');
        } while (next);
        return { rows, asOf, pages };
    }
    const annualDocs = await readPages('documents');
    const annualPayments = await readPages('payments', annualDocs.asOf);
    assert(annualDocs.pages > 1);
    assert.equal(annualDocs.rows.length, 4);
    assert.equal(new Set(annualPayments.rows.map(x => `${x.documentId}/${x.key}`)).size, 47);
    const bridge = buildGstRegisters({ documents: annualDocs.rows, payments: annualPayments.rows.filter(p => p.documentId) }).reconciliation;
    assert.equal(bridge.rows.find(row => row[1] === 'MAR/042').at(-1), 0);
    assert.equal((await readPages('documents', annualDocs.asOf, { from: '2024-01-01', to: '2024-12-31' })).rows.length, 0);
    assert.equal((await call('GET', '/register-page', { ...period, from: '2024-01-01', part: 'documents' })).status, 422);
    assert.equal((await call('GET', '/register-page', { ...period, date: '2024-12-31', part: 'documents' })).status, 422);
    actor = { ...actor, bid: 'another-business', uid: 'other-owner' };
    assert.equal((await call('GET', '/document', { issuer: supplier, date: day, number: sale.number })).status, 404);
    assert.equal((await call('POST', '/payment', pay)).status, 404);
    assert.equal((await call('GET', '/register', { from: day, to: day })).data.documents.length, 0);
    assert.equal((await readPages('documents')).rows.length, 0);
    console.log('GST records passed fiscal dates, GSTIN, tax treatment, idempotency, outlet isolation, leap-year ranges and cross-month payment reconciliation.');
})().catch(error => { console.error(error); process.exitCode = 1; });
