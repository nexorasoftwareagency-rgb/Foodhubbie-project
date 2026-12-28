import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { openSupreme } from './supreme-harness.mjs';

import { createBillingPolicy, previewOrderCharge, previewPosMonth } from '../FIREBASE_SERVER_MIGRATION/functions/src/shared/billing-v2/quote.ts';

// Cross-layer check: one synthetic order per channel makes the dashboard's
// aggregate-channel example equivalent to the engine's per-order rounding.
const acceptedAt = Date.parse('2026-12-01T00:00:00+05:30');
const policy = createBillingPolicy('december-comparison-fixture', acceptedAt);
const outlet = { businessId: 'demo-cafe', outletId: 'demo-north' };
const ratesFixture = [
  ['qr', 'table_session', 800000],
  ['app', 'app_checkout', 400000],
  ['whatsapp', 'bot_checkout_link', 600000],
  ['pos', 'staff_pos', 1800000],
];
const draftFees = ratesFixture.map(([channel, verifier, eligibleItemsPaise]) => previewOrderCharge({
  policy, acceptedPolicyVersion: policy.version, acceptedAt, outlet, orderId: 'example-' + channel,
  origin: { channel, verifier, reference: 'sample-origin' }, eligibleItemsPaise,
  environment: 'sandbox_fixture', fulfillment: 'fulfilled',
  payment: { status: 'confirmed', verifier: 'cash_collection', reference: 'sample-receipt' },
}));
assert.deepEqual(draftFees.map(x => x.status), ['draft', 'draft', 'draft', 'skipped']);
const posDraft = previewPosMonth({ policy, outlet, asOf: acceptedAt, posEnabled: true, enabledAt: acceptedAt });
assert.equal(posDraft.status, 'draft');
const backendTotal = draftFees.reduce((sum, fee) => sum + (fee.entry?.amountPaise ?? 0), posDraft.entry.amountPaise);
const backendFormatted = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(backendTotal / 100);

const browser = await chromium.launch(process.env.SUPREME_TEST_CHROME === '1' ? {channel:'chrome'} : {});
try {
  for (const {width, role} of [{width:1366, role:'super'}, {width:390, role:'super'}, {width:320, role:'support'}]) {
    const { page, ctx, errors } = await openSupreme(browser, { width, role, hash: '#billing-preview' });
    const writesBefore = await page.evaluate(() => window.__WRITES__?.length || 0);
    const heading = page.getByRole('heading', {name:'Billing Preview'});
    await heading.waitFor();
    const nav = page.getByRole('link', {name:'Billing Preview'});
    assert.equal(await nav.getAttribute('aria-current'), 'page');
    assert.match(await page.locator('#bp-count').innerText(), /5 sample outlet-months; 2 need review/);
    const north = page.locator('.bp-outlet').filter({hasText:'Example Cafe - North'});
    assert.match(await north.innerText(), /520\.00/);
    assert.match(await north.innerText(), /570\.00/);
    assert.equal(await north.locator('dd').nth(1).innerText(), backendFormatted, 'dashboard matches dry-run Functions sample');
    const summary = north.locator('summary');
    await summary.focus();
    await page.keyboard.press('Enter');
    assert.notEqual(await north.locator('details').getAttribute('open'), null);
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'SUMMARY');
    await page.getByLabel('Comparison status').selectOption('review');
    assert.equal(await page.locator('.bp-outlet').count(), 2);
    assert.match(await page.locator('#bp-summary').innerText(), /Not comparable/);
    assert.match(await page.locator('#bp-results').innerText(), /Missing POS enrollment/);
    const search = page.getByLabel('Find an outlet');
    await search.fill('unknown outlet');
    assert.match(await page.locator('#bp-results').innerText(), /No sample outlet-months match/);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'bp-search');
    await page.getByRole('button', {name:'Reset filters'}).click();
    await page.getByLabel('Billing month').selectOption('2026-11');
    assert.equal(await page.locator('.bp-outlet').count(), 1);
    assert.match(await north.innerText(), /315\.00/);
    assert.match(await north.innerText(), /455\.00/);
    assert(await page.getByRole('button',{name:'Publish pricing'}).isDisabled());
    assert(await page.getByRole('button',{name:'Apply charges'}).isDisabled());
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    assert.equal(await page.evaluate(() => window.__WRITES__?.length || 0), writesBefore);
    await page.getByRole('link',{name:'Usage & Payments'}).click();
    await page.getByRole('heading',{name:'Usage & Payments'}).waitFor();
    await page.getByRole('link',{name:'Billing Preview'}).click();
    await heading.waitFor();
    assert.match(await page.locator('#bp-count').innerText(), /5 sample outlet-months/);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  console.log('PASS: Supreme Admin Billing Preview (1366/390/320 px; super/support; rate calculations, filters, keyboard, safe controls, navigation, zero writes).');
} finally {
  await browser.close();
}
