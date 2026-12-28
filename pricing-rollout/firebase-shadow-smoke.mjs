import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const project = 'demo-foodhubbie-billing';
const root = 'http://127.0.0.1:19000/';
const auth = 'http://127.0.0.1:19199/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key';
const cfg = JSON.parse(readFileSync(new URL('./firebase.shadow.json', import.meta.url)));
const rules = JSON.parse(readFileSync(new URL('./database.shadow.rules.json', import.meta.url))).rules;
const roots = ['billingRateCards', 'billingV2Ledger', 'billingV2Statements', 'billingV2Audit', '__foodhubbie_shadow_billing_v2'];
const fixture = process.argv.includes('--fixture-only');
assert.equal(cfg.database.rules, 'database.shadow.rules.json');
assert.deepEqual(Object.keys(cfg).sort(), ['database', 'emulators']);
assert.deepEqual(cfg.emulators.database, { host: '127.0.0.1', port: 19000 });
assert.deepEqual(cfg.emulators.auth, { host: '127.0.0.1', port: 19199 });
assert.equal(rules['.read'], false);
assert.equal(rules['.write'], false);
for (const path of roots) assert.deepEqual(rules[path], { '.read': false, '.write': false });

let count = 0;
if (fixture) {
  console.log('PASS: emulator config is loopback-only, private billing paths are deny-by-default; emulator not run.');
} else {
  const call = (path, { token, admin = false, body, method = 'GET', etag, wantTag = false } = {}) => {
    const url = new URL(path + '.json', root);
    url.searchParams.set('ns', project + '-default-rtdb');
    if (token) url.searchParams.set('auth', token);
    const headers = {};
    if (admin) headers.authorization = 'Bearer owner'; // RTDB emulator-only admin credential
    if (wantTag) headers['X-Firebase-ETag'] = 'true';
    if (etag) headers['if-match'] = etag;
    if (body !== undefined) headers['content-type'] = 'application/json';
    return fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10_000), redirect: 'error' });
  };
  const unique = 'test-' + Date.now() + '-' + process.pid;
  const signup = await fetch(auth, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: unique + '@example.test', password: 'fixture-only-password', returnSecureToken: true }),
    redirect: 'error', signal: AbortSignal.timeout(10_000),
  });
  assert.equal(signup.status, 200, 'local Auth emulator creates one synthetic user');
  const { idToken } = await signup.json();
  assert.ok(idToken);
  for (const name of roots) {
    const path = name + '/' + unique;
    const data = { amountPaise: 875, live: false };
    assert.equal((await call(path, { admin: true, method: 'PUT', body: data })).status, 200, 'emulated backend can seed ' + name);
    for (const token of [undefined, idToken]) {
      assert.ok([401, 403].includes((await call(path, { token })).status), 'client cannot read ' + name);
      assert.ok([401, 403].includes((await call(path, { token, method: 'PUT', body: { amountPaise: 0 } })).status), 'client cannot write ' + name);
      count += 2;
    }
    const result = await call(path, { admin: true });
    assert.deepEqual(await result.json(), data, 'client attempts did not change seeded record');
    count++;
  }
  // Conditional insert models the storage precondition, not a live ledger or charge.
  const path = 'billingV2Ledger/' + unique + '/sample-outlet/fee-for-order-a';
  const empty = await call(path, { admin: true, wantTag: true });
  assert.equal(await empty.json(), null);
  const etag = empty.headers.get('etag');
  assert.ok(etag, 'RTDB returns a tag for an empty child');
  const insert = () => call(path, { admin: true, method: 'PUT', etag, body: { amountPaise: 875, live: false } });
  const attempts = await Promise.all([insert(), insert()]);
  assert.deepEqual(attempts.map((res) => res.status).sort(), [200, 412], 'only one conditional write can create the same draft fee');
  assert.deepEqual(await (await call(path, { admin: true })).json(), { amountPaise: 875, live: false });
  console.log('PASS: ' + (count + 1) + ' local emulator checks, including repeat-create precondition.');
}
