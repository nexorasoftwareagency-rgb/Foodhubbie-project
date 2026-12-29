// Local check for website/signup.html. Mocks Firebase Auth + the RTDB REST call,
// so it never touches production.
// Run: node tests/signup-onboarding.check.mjs   (needs Playwright's chromium)
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright'); // CJS resolution honours NODE_PATH / global installs
import path from 'path';
import fs from 'node:fs';
import { pathToFileURL } from 'url';

const url = pathToFileURL(path.resolve('website/signup.html')).href;
let failures = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) failures++; };

const browser = await chromium.launch();
const page = await browser.newPage();

// Test seam: the page imports ./signup-auth.js only when this is absent.
await page.addInitScript(() => {
  window.__fhTestMode = 'ok';
  window.__fhSignupAuth = {
    calls: [],
    createAccount: async (email, password) => {
      window.__fhSignupAuth.calls.push(['create', email, password]);
      if (window.__fhTestMode === 'taken' || window.__fhTestMode === 'taken-wrong') {
        const e = new Error('email in use'); e.code = 'auth/email-already-in-use'; throw e;
      }
      return { uid: 'uid-new' };
    },
    existingDashboard: async () => false,
    prepareDashboard: async (uid, key) => {
      window.__fhPreparedSignup = [uid, key];
      return new Promise(resolve => { window.__fhFinishSignup = resolve; });
    },
    signInExisting: async (email, password) => {
      window.__fhSignupAuth.calls.push(['signin', email, password]);
      if (window.__fhTestMode === 'taken-wrong') {
        const e = new Error('bad password'); e.code = 'auth/invalid-credential'; throw e;
      }
      return { uid: 'uid-existing' };
    },
  };
});

const calls = [];
const bodies = [];
let failRequestOnce = true;
await page.route('**/*', r => {
  const u = r.request().url(), m = r.request().method();
  if (u.startsWith('file:')) return r.continue();
  if (u.includes('firebaseio.com/onboardingRequests.json')) {
    calls.push(m + ' requests');
    bodies.push(JSON.parse(r.request().postData() || '{}'));
    if (failRequestOnce) { failRequestOnce = false; return r.fulfill({ status: 500, body: 'x' }); }
    return r.fulfill({ status: 200, contentType: 'application/json', body: '{"name":"-Kreq1"}' });
  }
  if (u.includes('onboardingSecrets')) {
    calls.push(m + ' secrets'); // must never happen again
    return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  }
  if (u.includes('/loginTokens/') && u.includes('.json')) {
    // TRIPWIRE: the one-time login token is gone. It carried the PLAINTEXT
    // password into RTDB (and the token travelled in the URL). The signup
    // hands over with ?email=... instead.
    calls.push(m + ' tokens');
    return r.abort();
  }
  if (u.startsWith('https://foodhubbie.in/signup?')) {
    return r.fulfill({ contentType: 'text/html', body: fs.readFileSync('website/signup.html', 'utf8') });
  }
  if (u.startsWith('https://app.foodhubbie.in/register/index.html')) {
    const html = fs.readFileSync('website/signup.html', 'utf8').replace('id="signupForm"', 'id="signupForm" data-keep-session');
    return r.fulfill({ contentType: 'text/html', body: html });
  }
  if (u.startsWith('https://app.foodhubbie.in/index.html')) {
    return r.fulfill({ contentType: 'text/html', body: '<h1>Dashboard</h1>' });
  }
  if (u.startsWith('https://app.foodhubbie.in/')) {
    calls.push('GET admin-login ' + u);
    return r.abort(); // the hand-over is a link - the page must NOT navigate
  }
  return r.abort(); // no real Firebase Auth traffic: the stub handles it
});
await page.goto(url + '?plan=starter');

ok(!(await page.locator('#successMsg').isVisible()), 'success message hidden before submit');
ok(await page.locator('input[value="starter"]').isChecked(), 'Starter link preselects Starter');
ok(!(await page.locator('#waGroup').isVisible()), 'Starter skips WhatsApp setup');

async function fillForm() {
  await page.fill('#fBusiness', 'Spice Garden');
  await page.fill('#fOutlet', 'Spice Garden Andheri');
  await page.fill('#fPhone', '9724649971');
  await page.fill('#fEmail', 'o@sg.com');
  await page.fill('#fAdminEmail', 'a@sg.com');
  await page.fill('#fAdminName', 'Rahul');
  await page.fill('#fPassword', 'abcd1234');
  await page.fill('#fPassword2', 'abcd1234');
  await page.click('.radio-card[data-value="starter"]', { force: true });
  await page.locator('#fTerms').check();
  await page.evaluate(() => document.querySelectorAll('#signupForm [required]').forEach(e => e.removeAttribute('required')));
}

// invalid: short password, mismatch, no terms
await page.fill('#fBusiness', 'Spice Garden'); await page.fill('#fOutlet', 'Spice Garden Andheri');
await page.fill('#fPhone', '9724649971'); await page.fill('#fEmail', 'o@sg.com');
await page.fill('#fAdminEmail', 'a@sg.com'); await page.fill('#fAdminName', 'Rahul');
await page.fill('#fPassword', 'abcd1234'); await page.fill('#fPassword2', 'different1');
await page.click('.radio-card[data-value="starter"]', { force: true });
await page.evaluate(() => document.querySelectorAll('#signupForm [required]').forEach(e => e.removeAttribute('required'))); // bypass native bubbles to test our validation
await page.evaluate(() => document.getElementById('signupForm').requestSubmit());
ok(await page.locator('#fPassword2Err').isVisible(), 'mismatched passwords show inline error');
ok(await page.locator('#fTermsErr').isVisible(), 'missing terms shows inline error');
ok(calls.length === 0, 'no network call while invalid');
ok((await page.evaluate(() => window.__fhSignupAuth.calls.length)) === 0, 'no Auth account created while invalid');

// valid; the first request write fails, the account is already created
await page.fill('#fPassword2', 'abcd1234');
await page.locator('#fTerms').check();
await page.evaluate(() => document.getElementById('signupForm').requestSubmit());
await page.waitForSelector('#formStatus:not(:empty)');
ok(calls.join('|') === 'POST requests', 'request attempted, no secrets write');
ok((await page.inputValue('#fBusiness')) === 'Spice Garden', 'entered data preserved after failure');
ok((await page.textContent('#submitBtn')) === 'Retry Submit', 'retry button shown');
const afterCreate = await page.evaluate(() => window.__fhSignupAuth.calls.slice());
ok(afterCreate.length === 1 && afterCreate[0][0] === 'create' && afterCreate[0][1] === 'a@sg.com',
  'the password went browser -> Firebase Auth exactly once');

// retry must NOT create a second request or a second account
await page.evaluate(() => document.getElementById('signupForm').requestSubmit());
await page.waitForSelector('#signupForm.is-done', { timeout: 15000 });
ok(calls.filter(c => c === 'POST requests').length === 2, 'retry re-sends the request write');
ok((await page.evaluate(() => window.__fhSignupAuth.calls.length)) === 1, 'retry does not create a second Auth account');
ok(!calls.some(c => c.includes('secrets')), 'the password is never written to the database');
ok(okBody(), 'request carries authUid and no password field');
ok(bodies.at(-1).plan === 'starter' && !('whatsappConnect' in bodies.at(-1)), 'Starter request does not ask to connect WhatsApp');
function okBody() {
  const b = bodies[bodies.length - 1] || {};
  const keys = Object.keys(b);
  return b.authUid === 'uid-new'
    && !keys.some(k => /password/i.test(k));
}
ok(await page.locator('#successMsg').isVisible(), 'success shown');
ok(await page.locator('#fPassword').inputValue() === '', 'password cleared from the DOM after success');
// The one-time Admin login token is GONE: the password never reaches RTDB.
// The hand-over is the Admin login screen with the email pre-filled.
ok(calls.filter(c => c === 'PUT tokens').length === 0, 'no login token is written (the password never enters the database)');
const loginHref = await page.locator('#successLoginLink').getAttribute('href');
ok(!!loginHref && loginHref.startsWith('https://app.foodhubbie.in/?email='), 'the applicant is handed to the Admin login screen');
ok(String(loginHref).includes('a%40sg.com'), 'the hand-over carries the email, never the password');
ok(!/password/i.test(String(loginHref)), 'the hand-over URL carries no password');
ok(calls.filter(c => c.startsWith('GET admin-login')).length === 0, 'the signup page does not navigate away by itself');
ok((await page.evaluate(() => window.__fhSignupAuth.calls.length)) === 1, 'still one Auth account');
const before = calls.length;
await page.evaluate(() => document.getElementById('signupForm').requestSubmit());
await page.waitForTimeout(200);
ok(calls.length === before, 'no duplicate submission after success');

// email already taken + wrong password -> clear inline error, no request written
await page.goto(url);
await page.evaluate(() => { window.__fhTestMode = 'taken-wrong'; });
await fillForm();
await page.evaluate(() => document.getElementById('signupForm').requestSubmit());
await page.waitForSelector('#formStatus:not(:empty)');
ok((await page.textContent('#formStatus')).includes('already has a login'), 'existing email with a wrong password is explained');
ok(calls.filter(c => c === 'POST requests').length === 2, 'a taken email with a wrong password writes no request');

// email already taken + correct password -> resumes on the existing account
await page.goto(url + '?plan=growth');
await page.evaluate(() => { window.__fhTestMode = 'taken'; });
ok(await page.locator('input[value="growth"]').isChecked(), 'Growth link preselects Growth');
ok(await page.locator('#waGroup').isVisible() && !(await page.locator('#waOptIn').isChecked()), 'Growth makes WhatsApp opt-in');
await fillForm();
await page.click('.radio-card[data-value="growth"]', { force: true });
await page.locator('#waOptIn').check();
ok((await page.textContent('#initialTopUp')) === '₹1,500', 'Growth shows the correct initial wallet funding after WhatsApp opt-in');
await page.evaluate(() => document.getElementById('signupForm').requestSubmit());
await page.waitForSelector('#signupForm.is-done');
const last = bodies[bodies.length - 1] || {};
ok(last.authUid === 'uid-existing', 'a resumed signup reuses the existing account uid');
ok(last.plan === 'growth' && last.whatsappConnect === 'meta', 'Growth records an explicit Meta setup request');
ok((await page.textContent('#successInitialTopUp')) === '₹1,500', 'the signup handoff keeps the selected wallet requirement');
ok(bodies.filter(b => b.adminEmail === 'a@sg.com').length === 3, 'still exactly one request write per submit attempt');

await page.goto('https://app.foodhubbie.in/register/index.html?plan=starter');
await fillForm();
await page.evaluate(() => document.getElementById('signupForm').requestSubmit());
await page.waitForFunction(() => Boolean(window.__fhFinishSignup));
ok((await page.evaluate(() => window.__fhPreparedSignup)).join('|') === 'uid-new|-Kreq1', 'dashboard signup waits on the signed-in owner and saved request');
ok(!(await page.locator('#successLoginLink').isVisible()), 'dashboard signup skips the login screen');
ok(await page.locator('#fPassword').inputValue() === '', 'password is cleared while the new workspace provisions');
ok(await page.locator('#signupDashboardStatus').isVisible(), 'processing state remains visible until the dashboard exists');
await page.evaluate(() => window.__fhFinishSignup(true));
await page.waitForURL('https://app.foodhubbie.in/index.html#dashboard');
ok(await page.getByRole('heading',{ name:'Dashboard' }).isVisible(), 'ready workspace opens under the same origin');
ok(!page.url().includes('?'), 'dashboard handoff has no credential or email parameters');

await page.goto('https://foodhubbie.in/signup?plan=growth&ignored=private');
await page.waitForURL('https://app.foodhubbie.in/register/index.html?plan=growth');
ok(await page.locator('input[value="growth"]').isChecked(), 'public signup opens the dashboard-origin form with the selected plan');

await browser.close();
console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
