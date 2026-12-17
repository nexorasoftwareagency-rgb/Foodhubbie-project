// Supreme Admin — the WhatsApp template panel: the CREATE form + the library
// list.
//
// Why this exists: every library entry was already installed on the platform's
// own WABA, so the Install button had nothing left to do, and the Meta App
// Review screencast (which must show a template being CREATED through the app)
// had no path. The panel now carries a create form with a custom name.
//
// The library LIST is covered here too, because the screencast shows it and it
// had a production bug: the profile re-renders on every store tick and each
// re-render REPLACES the panel's DOM node, so a load that captured its node
// before the fetch landed wrote the list into a detached element and the panel
// stayed on "Loading template library…" for ever.
//
// Runs the REAL SupremeAdmin files in headless Chromium against the in-memory
// Firebase stand-in. The POST is intercepted, so nothing reaches Meta.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { openSupreme } from './supreme-harness.mjs';
const require = createRequire(import.meta.url);
let chromium; try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require(process.env.PW || 'playwright')); }

const browser = await chromium.launch();
let n = 0; const ok = (m) => console.log(`ok ${++n} - ${m}`);
const click = async (page, sel) => { await page.click(sel); await page.waitForTimeout(250); };

try {
  const { page, errors } = await openSupreme(browser, { hash: '#profile/b1/o2' });

  // Capture the create call instead of letting it leave the browser.
  const posts = [];
  await page.route('**/api/whatsapp/templates/**', async (route) => {
    const req = route.request();
    if (req.method() === 'POST') posts.push(JSON.parse(req.postData() || '{}'));
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, name: 'demo_template' }) });
  });

  await click(page, '[data-action=profile-tab][data-tab=whatsapp]');
  assert.ok(await page.$('#wa-template-create'), 'the create block exists on the WhatsApp tab');
  assert.ok(await page.$('[data-action=toggle-wa-create-template]'), 'the create button exists');
  ok('create button renders on the WhatsApp tab');

  // The Embedded Signup launcher must be reachable on a LINKED outlet - the
  // App Review screencast clicks it. It used to render only while NOT
  // connected, so a connected outlet had no such button at all (the
  // `reconnect-whatsapp` handler was registered but never rendered).
  const relink = await page.$('[data-action=wa-meta]');
  assert.ok(relink, 'the Embedded Signup launcher renders on a connected outlet');
  assert.match(await relink.textContent(), /Relink with Meta/i, 'the launcher is labelled');
  assert.equal(await relink.isDisabled(), false, 'the launcher is enabled for an editable account');
  ok('the Embedded Signup launcher renders, labelled and enabled');

  await click(page, '[data-action=toggle-wa-create-template]');
  assert.equal(await page.isVisible('#wa-create-form'), true, 'the form opens');
  assert.ok(await page.$('#wa-create-name'), 'name input');
  assert.ok(await page.$('#wa-create-body'), 'body input');
  assert.ok(await page.$('#wa-create-category'), 'category select');
  assert.ok(await page.$('#wa-create-language'), 'language select');
  ok('the form has name / category / language / body');

  // A variable in the body creates an example-text input.
  await page.fill('#wa-create-body', 'Hi {{1}}, your order is ready.');
  await page.waitForTimeout(200);
  assert.equal(await page.$$eval('[data-wa-sample]', (e) => e.length), 1, 'one example input for {{1}}');
  ok('a {{1}} placeholder creates one example-text input');

  // Invalid draft -> inline error, NO request.
  await page.fill('#wa-create-name', 'Has Spaces');
  await page.fill('[data-wa-sample="{{1}}"]', 'Priya');
  await click(page, '[data-action=create-wa-template]');
  assert.equal(posts.length, 0, 'an invalid draft must not be sent');
  assert.match(await page.textContent('#wa-create-error'), /lowercase/i);
  ok('an invalid name is rejected inline, nothing is sent');

  // Missing example text -> inline error, NO request.
  await page.fill('#wa-create-name', 'demo_template');
  await page.fill('[data-wa-sample="{{1}}"]', '');
  await click(page, '[data-action=create-wa-template]');
  assert.equal(posts.length, 0, 'a variable without example text must not be sent');
  assert.match(await page.textContent('#wa-create-error'), /example text/i);
  ok('a variable without example text is rejected inline');

  // Valid draft -> exactly one POST with the right payload.
  await page.fill('[data-wa-sample="{{1}}"]', 'Priya');
  await click(page, '[data-action=create-wa-template]');
  await page.waitForTimeout(600);
  assert.equal(posts.length, 1, 'one create call');
  assert.deepEqual(posts[0], {
    name: 'demo_template',
    category: 'UTILITY',
    language: 'en',
    body: 'Hi {{1}}, your order is ready.',
    variables: { '{{1}}': 'Priya' },
  });
  ok('the create call carries the exact payload the API expects');

  // The button says what it is doing while the request is in flight - a
  // create can take a while (the function scales from zero, Meta validates
  // synchronously) and a frozen-looking click reads as a broken app.
  await page.route('**/api/whatsapp/templates/**', async (route) => {
    if (route.request().method() === 'POST') {
      posts.push(JSON.parse(route.request().postData() || '{}'));
      await new Promise((r) => setTimeout(r, 1200));
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, name: 'demo_template' }) });
  });
  await click(page, '[data-action=toggle-wa-create-template]');
  await page.fill('#wa-create-name', 'demo_template');
  await page.fill('#wa-create-body', 'Hi {{1}}, your order is ready.');
  await page.fill('[data-wa-sample="{{1}}"]', 'Priya');
  await page.click('[data-action=create-wa-template]');
  await page.waitForTimeout(250);
  const busy = await page.textContent('[data-action=create-wa-template]');
  assert.match(busy, /Creating/i, 'the button shows an in-flight state');
  assert.equal(await page.isDisabled('[data-action=create-wa-template]'), true, 'the button is disabled while in flight');
  ok('the button shows "Creating…" and is disabled while the request runs');

  await page.waitForTimeout(1500);
  assert.equal(await page.isDisabled('[data-action=create-wa-template]'), false, 'the button comes back');
  assert.match(await page.textContent('[data-action=create-wa-template]'), /Create template/i, 'the label is restored');
  ok('the button is re-enabled and its label restored');

  assert.equal(errors.length, 0, 'no page errors: ' + errors.join(' | '));
  ok('0 page errors');

  // ── the library LIST, and the re-render race ────────────────────────────
  // Production bug: the profile re-renders on every store tick and each
  // re-render REPLACES the panel's DOM node. A load that captured its node
  // before the fetch landed wrote the list into a DETACHED element, so the
  // panel stayed on "Loading template library…" for ever. Reproduce exactly
  // that: the GET is slow, and a store update replaces the DOM while it is out.
  const { page: page2, errors: errors2 } = await openSupreme(browser, {
    hash: '#profile/b1/o2',
    onPage: (p) => p.route('**/api/whatsapp/templates/**', async (route) => {
      if (route.request().method() === 'GET') await new Promise((r) => setTimeout(r, 1500));
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ templates: [{ name: 'demo_order_ready' }] }) });
    }),
  });
  await click(page2, '[data-action=profile-tab][data-tab=whatsapp]');
  // Mark the panel node, then force a re-render: the profile re-renders on
  // every store tick and REPLACES the node.
  await page2.evaluate(() => { const el = document.getElementById('wa-templates-content'); if (el) el.dataset.raceMark = '1'; });
  await page2.evaluate(() => firebase.database().ref('businesses/b1/outlets/o2').update({ 'settings/Store/tagline': 'race' }));
  await page2.waitForTimeout(3000);
  const marked = await page2.evaluate(() => !!(document.getElementById('wa-templates-content') || {}).dataset?.raceMark);
  assert.equal(marked, false, 'the re-render really replaced the panel node (the race was exercised)');
  const panelText = (await page2.textContent('#wa-templates-content')) || '';
  assert.doesNotMatch(panelText, /Loading template library/, 'the panel must not be stuck on the placeholder');
  assert.match(panelText, /demo_order_ready/, 'the library list renders even when the DOM was replaced mid-load');
  assert.match(panelText, /Installed/, 'the "installed on this WABA" mark comes from the API, not the library');
  ok('the library list survives a re-render during the load');
  assert.equal(errors2.length, 0, 'no page errors on the panel page: ' + errors2.join(' | '));
} finally {
  await browser.close();
}
console.log(`wa-template-create browser: ${n} checks passed`);
