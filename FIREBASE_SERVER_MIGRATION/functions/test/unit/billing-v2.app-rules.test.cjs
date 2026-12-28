const assert = require('node:assert/strict');
const test = require('node:test');

const enabled = process.env.FOODHUBBIE_PRODUCTION_RULES_TEST === '1';
test('production rules preserve legacy App checkout and require the authenticated intent after activation', { skip: !enabled }, async () => {
  const project = 'demo-foodhubbie-rules';
  const host = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
  const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  assert.match(host, /^(127\.0\.0\.1|localhost):\d+$/);
  assert.match(authHost, /^(127\.0\.0\.1|localhost):\d+$/);
  const auth = await fetch('http://' + authHost + '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-key', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"returnSecureToken":true}',
  });
  assert.equal(auth.status, 200);
  const identity = await auth.json();
  const path = 'businesses/intent-tenant/outlets/intent-outlet/orders/';
  const put = (path, value, token) => {
    const url = new URL('http://' + host + '/' + path + '.json');
    url.searchParams.set('ns', project + '-default-rtdb');
    const headers = { 'Content-Type': 'application/json' };
    if (token === 'owner') headers.Authorization = 'Bearer owner';
    else url.searchParams.set('auth', token);
    return fetch(url, { method: 'PUT', headers, body: JSON.stringify(value) });
  };
  const order = {
    source: 'APP', appUid: identity.localId, phone: '9000000001', type: 'Pickup',
    status: 'Placed', paymentStatus: 'Pending', stockDeducted: false, total: 350,
    items: [{ dishId: 'd1', quantity: 1 }], createdAt: new Date().toISOString(),
  };
  assert.equal((await put(path + 'legacy', order, identity.idToken)).status, 200);
  const effectiveAt = Date.now() - 1000;
  assert.equal((await put('billingV2Wallet/intent-tenant/intent-outlet', {
    legacyCapturedAt: effectiveAt, enrollment: { effectiveAt, policyVersion: 'test' },
  }, 'owner')).status, 200);
  assert.equal((await put(path + 'active', order, identity.idToken)).status, 401);
  const intent = 'billingAppIntents/intent-tenant/intent-outlet/active';
  assert.equal((await put(intent, { uid: identity.localId, issuedAt: effectiveAt }, identity.idToken)).status, 401);
  assert.equal((await put(intent, { uid: identity.localId, issuedAt: effectiveAt }, 'owner')).status, 200);
  assert.equal((await put(path + 'active', order, identity.idToken)).status, 200);
});
