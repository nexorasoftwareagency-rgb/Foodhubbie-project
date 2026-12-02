// Guard: the website signup hands over to the Admin login with the EMAIL
// pre-filled - and the password never travels through the database.
//
// Why this guard exists
// ---------------------
// The signup used to write the applicant's PLAINTEXT password into
// `loginTokens/{token}` (5 min TTL) and put the token id in the URL, so the
// Admin could auto-sign-in. That contradicted the standing decision
// "signup never writes a password" (2026-11-07) and the owner's 2026-11-30
// decision "drop the token, pre-fill email".
//
// The hand-over is now:
//   website/signup.html  -> a link to https://app.foodhubbie.in/?email=...
//   Admin/js/auth.js     -> reads ?email=, fills #loginEmail, cleans the URL
// The applicant types the password they just chose.
//
// Run: node tests/admin-login-prefill.check.cjs
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

let passed = 0, failed = 0;
function check(name, cond) {
    if (cond) { passed++; console.log('  ok  ' + name); }
    else { failed++; console.error('  FAIL ' + name); }
}

console.log('admin login pre-fill guard');

const auth = read('Admin/js/auth.js');
const signup = read('website/signup.html');
const index = read('Admin/index.html');
const rules = JSON.parse(read('database.rules.json')).rules;

// ------------------------------------------------------------- the Admin ---
check('the login form has an email field', /id="loginEmail"/.test(index));
check('auth.js reads the email from the query string', /urlParams\.get\('email'\)/.test(auth));
check('auth.js fills the login email field', /getElementById\('loginEmail'\)/.test(auth) && /emailEl\.value\s*=\s*email/.test(auth));
check('auth.js cleans the query string afterwards', /history\.replaceState/.test(auth));
check('auth.js never signs in with a password from the database',
    !/tokenData\.password/.test(auth) && !/loginTokens/.test(auth));
check('auth.js no longer has the auto-login token branch', !/autoLogin/.test(auth));

// ---------------------------------------------------------- the website ---
check('signup links to the login screen with the email', /ADMIN_LOGIN_URL\s*\+\s*encodeURIComponent\(v\.adminEmail\)/.test(signup));
check('signup never writes a token', !/loginTokens/.test(signup));
check('signup never puts a password in a URL', !/autoLogin=1/.test(signup) && !/token=/.test(signup));
check('signup does not redirect away by itself', !/window\.location\.href\s*=\s*adminLoginUrl/.test(signup));
check('signup offers a hand-over link', /id="successLoginLink"/.test(signup));
// The href must be built BEFORE the success block is shown, or the visible
// link is a dead "#" for a moment.
const hrefAt = signup.indexOf('loginLink.href = ADMIN_LOGIN_URL');
const showAt = signup.indexOf("classList.add('show')");
check('the hand-over href is built before the success block is shown',
    hrefAt > -1 && showAt > -1 && hrefAt < showAt);

// ------------------------------------------------------------ the rules ---
check('the loginTokens rules are gone', rules.loginTokens === undefined);

console.log(failed ? `\n${failed} FAILED, ${passed} passed` : `\nALL PASSED (${passed})`);
process.exit(failed ? 1 : 0);
