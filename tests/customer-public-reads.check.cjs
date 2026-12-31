// Guard: the QR guest may read THEIR OWN session's orders - and only that.
//
// Why this guard exists
// ---------------------
// The customer app has to show a guest their live order (tracking, the bill
// card, the order history). Reading `orders/{id}` directly is impossible:
// the order id is guessable-ish and a direct read would expose ANY order of
// ANY table. The 2026-11-15 rules hardening removed the old
// `|| (data.child('source').val() == 'QR')` tail that used to allow it.
//
// The owner decision (2026-11-30) is a SESSION-SCOPED QUERY READ: the guest
// queries the orders of the session it already holds, and the rules grant
// that one filtered query when the queried session is a live table session
// of the SAME outlet. A direct `get(orders/{id})` stays denied for strangers.
//
// This guard pins BOTH halves of that contract:
//   - the rules grant the session query (scoped to the outlet, not expired)
//   - the client uses ONLY that query and never reads an order directly
//
// Run: node tests/customer-public-reads.check.cjs
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

let passed = 0, failed = 0;
function check(name, cond) {
    if (cond) { passed++; console.log('  ok  ' + name); }
    else { failed++; console.error('  FAIL ' + name); }
}

console.log('customer public reads guard (session-scoped order query)');

const rules = JSON.parse(read('database.rules.json')).rules;
const app = read('menu/js/app.js');
const fb = read('menu/js/firebase.js');
const order = read('menu/js/order.js');

// ---------------------------------------------------------------- rules ---
const outlets = rules.businesses.$businessId.outlets.$outletId;
const ordersRules = outlets.orders;
const readExpr = String(ordersRules['.read']);
const indexOn = ordersRules['.indexOn'] || [];

check('orders has a .read rule', typeof readExpr === 'string' && readExpr.length > 0);
check('orders is indexed on sessionId', indexOn.includes('sessionId'));
check('the session query is granted', readExpr.includes("query.orderByChild == 'sessionId'"));
check('the query filter value is checked', readExpr.includes('query.equalTo'));
check('the session lookup is scoped to the SAME outlet',
    readExpr.includes("root.child('businesses').child($businessId).child('outlets').child($outletId).child('tableSessions"));
check('the session must exist', readExpr.includes(".child('tableSessions/' + query.equalTo).exists()"));
check('an expired session is denied', readExpr.includes(".child('status').val() != 'expired'"));
check('a non-string filter cannot slip through',
    readExpr.includes('query.equalTo == null'));
// A string method on the query value would ERROR the whole rule for a
// non-string equalTo (a failed rule denies, which would break an admin
// query). The path is built with '+' instead, which never errors.
check('the rule never calls a string method on the query value',
    !/query\.equalTo\.(matches|contains|beginsWith|endsWith|toLowerCase|toUpperCase|replace|length)/.test(readExpr));

// The guest is NOT authenticated - the session query must sit OUTSIDE the
// `auth != null` gate. Split the expression on the top-level `||` that
// separates the admin/riders branch from the session branch.
const sessionBranch = readExpr.slice(readExpr.lastIndexOf('||'));
check('the guest branch does not require auth', !/auth\s*!=\s*null/.test(sessionBranch));

// The old wide-open tail must be gone.
check('no "source == QR" read tail survives', !/source'\)\.val\(\)\s*==\s*'QR'/.test(readExpr));

// A direct per-order read must not be granted to guests.
const orderIdRules = ordersRules.$orderId || {};
check('a direct order document read is not granted to guests',
    !orderIdRules['.read'] || !/auth\s*==\s*null/.test(String(orderIdRules['.read'])));

check('the loginTokens rules are gone', rules.loginTokens === undefined);
check('nothing else references loginTokens',
    !/loginTokens/.test(read('website/signup.html')) && !/loginTokens/.test(read('Admin/js/auth.js')));

// --------------------------------------------------------------- client ---
check('firebase.js imports query/orderByChild/equalTo',
    /query,\s*orderByChild,\s*equalTo/.test(fb) || /orderByChild/.test(fb.split('\n').slice(0, 40).join('\n')));
check('firebase.js exports query/orderByChild/equalTo',
    /export \{[^}]*query[^}]*orderByChild[^}]*equalTo[^}]*\}/.test(fb));
check('the client queries the orders node by sessionId',
    /query\(outletRef\('orders'\),\s*orderByChild\('sessionId'\),\s*equalTo\(/.test(app));
check('the query filter is the session id', /equalTo\(sid\)/.test(app));

// NO direct order read may survive in the menu client.
const directReads = [
    /get\(outletRef\(`orders\/\$\{/,
    /get\(outletRef\('orders\/\$\{/,
    /onValue\(outletRef\(`orders\/\$\{/,
    /onValue\(outletRef\('orders\/\$\{/,
].filter(re => re.test(app));
check('the menu client never reads a single order document directly', directReads.length === 0);

// A query with no session id is null, and `get(null)` THROWS. Every
// one-shot read of the session query must go through the guarded helper.
check('the one-shot session read is guarded against a missing session',
    /function _fetchSessionOrders\(\)[\s\S]*?const q = sessionOrdersQuery\(\);[\s\S]*?if \(!q\) return \{\};/.test(app));
check('no call site reads the session query without the guard',
    !/get\(sessionOrdersQuery\(\)\)/.test(app));

// The menu SW precaches js/app.js and js/firebase.js, so a change to
// either needs a cache-name bump (the house rule: a served file changed
// -> the shell version changes).
const menuSw = read('menu/sw.js');
check('the menu service worker precaches the changed files',
    /'\.\/js\/app\.js'/.test(menuSw) && /'\.\/js\/firebase\.js'/.test(menuSw));
check('the menu service worker cache name was bumped',
    Number(menuSw.match(/const CACHE_NAME = 'menu-shell-v(\d+)'/)?.[1]) >= 73);

// The order document must carry the session id, or the query can never match.
check('the order payload carries sessionId', /sessionId:\s*Session\.sessionId/.test(order));

// The phone number must NOT be in the order document (PII lives in the
// auth-gated tableSessionsContact). Scope the check to the order payload
// literal - the customer MIRROW (customers/{phone}/orders/{id}) is a
// different node and legitimately carries the phone.
const payloadBlock = (order.match(/orderPayload\s*=\s*\{[\s\S]*?\n    \};/) || [''])[0];
check('the order payload block was found', payloadBlock.length > 50);
// A phone KEY (the comment "PII (phone) intentionally omitted" must not
// trip this - only a property would).
check('the order document does not carry the phone',
    !/(^|[^\w])(customerPhone|phone|mobile|contactNumber)\s*:/.test(payloadBlock) && !/cleanPhone/.test(payloadBlock));

console.log(failed ? `\n${failed} FAILED, ${passed} passed` : `\nALL PASSED (${passed})`);
process.exit(failed ? 1 : 0);
