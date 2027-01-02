/**
 * Offline layout regression for mobile POS checkout. Reads real POS HTML and
 * source CSS; does not execute Admin, load Firebase, authenticate or submit.
 * Run: node tests/pos-checkout-mobile.browser.mjs
 * Optional: PW_CHANNEL=chrome when only system Chrome is installed.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const html = read('Admin/index.html');
const baseCss = read('Admin/style.css') + '\n' + read('Admin/mobile-overrides.css');
const newCss = read('Admin/pos-checkout-mobile.css');
const begin = html.indexOf('<div id="tab-walkin"');
const end = html.indexOf('<!-- PROMOTIONS TAB', begin);
const pillStart = html.indexOf('<div id="mobileCartSummary"');
const pillEnd = html.indexOf('</button>', pillStart) + '</button>'.length;
assert.ok(begin >= 0 && end > begin && pillStart >= 0 && pillEnd > pillStart);
const pos = html.slice(begin, end).replace(/(<div id="tab-walkin"[^>]+)\bhidden\b/, '$1');
const pill = html.slice(pillStart, pillEnd).replace('mobile-cart-summary hidden', 'mobile-cart-summary') + '</div></div>';
const browser = await chromium.launch({
    channel: process.env.PW_CHANNEL || undefined,
    args: ['--disable-background-networking', '--disable-sync'],
});
try {
    for (const width of [320, 360, 390, 1125, 1280]) {
        const context = await browser.newContext({
            viewport: { width, height: 720 }, reducedMotion: 'reduce', serviceWorkers: 'block',
        });
        await context.route('**/*', route => route.abort());
        const page = await context.newPage();
        let network = 0;
        page.on('request', () => network++);
        const measure = () => page.evaluate(() => {
            const $ = s => document.querySelector(s);
            const box = e => {
                const r = e.getBoundingClientRect();
                return { x: r.x, y: r.y, right: r.right, w: r.width, h: r.height, bottom: r.bottom };
            };
            const pay = $('.walkin-pay-row');
            const methods = [...pay.querySelectorAll('button')].map(e => ({ ...box(e), method: e.dataset.method }));
            const name = $('#walkinCustName');
            const table = $('#walkinTableNo');
            const assign = $('#btnAssignNextTable');
            const badge = $('#tableNoBadge');
            badge.textContent = 'Table 12 is ready';
            const badgeBox = box(badge);
            badge.textContent = '';
            const noBadge = getComputedStyle(badge).display === 'none';
            const submit = $('#walkinSubmitBtn');
            return {
                name: box(name), table: box(table), assign: box(assign), badge: badgeBox, noBadge,
                row: box(name.parentElement), pay: box(pay), methods, scrollWidth: document.documentElement.scrollWidth,
                submitAction: submit.dataset.action, assignId: assign.id,
            };
        });
        const baseline = async () => {
            await page.setContent('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">' +
                '<style>' + baseCss + '</style></head><body><main class="main">' + pos +
                '</main>' + pill + '<nav class="bottom-nav"></nav></body></html>');
            return measure();
        };
        const before = await baseline();
        await page.addStyleTag({ content: newCss });
        const after = await measure();
        assert.deepEqual(after.methods.map(m => m.method), ['Cash', 'UPI']);
        assert.equal(after.submitAction, 'submitWalkinSale');
        assert.equal(after.assignId, 'btnAssignNextTable');
        if (width <= 480) {
            assert.equal(after.scrollWidth, width);
            assert.ok(after.name.w >= after.row.w - 1 && after.name.w >= 120, 'name must have its full row');
            assert.ok(after.name.bottom <= after.table.y && Math.abs(after.table.y - after.assign.y) <= 1, 'table and assign share the next row');
            assert.ok(after.badge.y >= after.assign.bottom && after.noBadge, 'only a filled badge consumes a row');
            assert.ok(after.table.h >= 44 && after.assign.h >= 44);
            assert.ok(after.methods.every(m => m.h >= 48 && m.w > before.methods[0].w + 30));
            assert.ok(Math.abs(after.methods[0].w - after.methods[1].w) <= 1);
            assert.ok(Math.abs(after.methods[1].right - after.pay.right) <= 1);
            const hits = await page.evaluate(async () => {
                const selectors = ['.walkin-pay-btn[data-method="Cash"]', '.walkin-pay-btn[data-method="UPI"]', '#walkinSubmitBtn'];
                const expected = selectors.map(selector => document.querySelector(selector));
                const check = async demo => {
                    document.documentElement.classList.toggle('demo-mode', demo);
                    const targets = [];
                    for (const button of expected) {
                        button.scrollIntoView({ block: 'center', behavior: 'instant' });
                        await new Promise(resolve => requestAnimationFrame(resolve));
                        const b = button.getBoundingClientRect();
                        targets.push(button.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)));
                    }
                    return targets;
                };
                return [await check(false), await check(true)];
            });
            assert.deepEqual(hits, [[true, true, true], [true, true, true]], 'payment and submit hit targets must stay reachable with the cart pill');
        } else {
            assert.ok(after.name.w>=120 && after.table.w>=100, 'Desktop customer fields are readable');
            assert.ok(after.table.right<=after.assign.x && after.table.bottom<=after.badge.y && after.noBadge);
            assert.ok(after.scrollWidth<=width,'Desktop POS fits viewport');
        }
        assert.equal(network, 0, 'no application or external network requests');
        console.log(width + 'px: Cash ' + Math.round(before.methods[0].w) + ' -> ' + Math.round(after.methods[0].w) +
            'px, customer name ' + Math.round(before.name.w) + ' -> ' + Math.round(after.name.w) + 'px; offline checks passed');
        await context.close();
    }
} finally {
    await browser.close();
}
