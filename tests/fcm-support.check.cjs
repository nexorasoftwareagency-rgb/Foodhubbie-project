// Guard: a browser that cannot do web push must never reach the Firebase
// Messaging SDK.
//
// Why this guard exists: getMessaging() SUCCEEDS in a browser without
// PushManager, and the SDK's own support check then rejects as an UNHANDLED
// promise ("messaging/unsupported-browser"). A try/catch around getMessaging()
// cannot catch it, so the capability has to be checked BEFORE the SDK is
// asked for a Messaging instance. It was found by a mobile-agent run on
// 2026-11-30 (an uncaught FirebaseError on every Admin and customer-app page
// load in WebKit / iOS Safari in a tab).
//
// Run: node tests/fcm-support.check.cjs
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

let passed = 0, failed = 0;
function check(name, cond) {
    if (cond) { passed++; console.log('  ok  ' + name); }
    else { failed++; console.error('  FAIL ' + name); }
}

console.log('fcm-support guard');

// ---------------------------------------------------------------- the module
const mod = fs.readFileSync(path.join(ROOT, 'shared/fcm-support.js'), 'utf8');
check('shared/fcm-support.js exists and exports isPushSupported',
    /export function isPushSupported\s*\(/.test(mod));
check('it checks PushManager', /!env\.PushManager/.test(mod));
check('it checks Notification', /!env\.Notification/.test(mod));
check('it checks the service worker', /'serviceWorker' in nav/.test(mod));
check('it checks IndexedDB', /env\.indexedDB/.test(mod));

// the twin must be byte-identical (menu/ is served raw and cannot reach /shared)
const twin = fs.readFileSync(path.join(ROOT, 'menu/shared/fcm-support.js'), 'utf8');
check('menu/shared/fcm-support.js is byte-identical to the canonical copy', twin === mod);

// ------------------------------------------------------------- the consumers
const admin = read('Admin/js/fcm-init.js');
check('Admin imports the shared guard', /import \{ isPushSupported \} from '\.\.\/\.\.\/shared\/fcm-support\.js'/.test(admin));
check('Admin checks the guard BEFORE getMessaging(', (() => {
    const i = admin.indexOf('isPushSupported()');
    const j = admin.indexOf('getMessaging(app)');
    return i > -1 && j > -1 && i < j;
})());
check('Admin never calls getMessaging without the guard', admin.indexOf('getMessaging(app)') > admin.indexOf('isPushSupported()'));

const menu = read('menu/js/pwa-install.js');
check('the customer app imports the shared guard', /import \{ isPushSupported \} from '\.\.\/\.\.\/shared\/fcm-support\.js'/.test(menu));
check('the customer app checks the guard BEFORE getMessaging(', (() => {
    const i = menu.indexOf('isPushSupported()');
    const j = menu.indexOf('getMessaging(app)');
    return i > -1 && j > -1 && i < j;
})());

// the honest message must still reach the customer
check('the customer app still says "not supported in this browser"',
    /Push notifications are not supported in this browser\./.test(menu));

// ------------------------------------------------------------------ the twin
const twins = read('tools/check-shared-twins.cjs');
check('the twins guard knows the new pair',
    twins.includes("['shared/fcm-support.js', 'menu/shared/fcm-support.js']"));

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
