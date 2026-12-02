// PHONE COVERAGE — real-browser guard for BOTH phone surfaces.
//
//   node tools/serve-dist.cjs admin     # 5055  (the locally BUILT Admin shell)
//   node tools/serve-dist.cjs menu      # 5057  (the raw menu/ source)
//   node tests/phone-coverage.browser.mjs
//
// Why this exists: the mobile-agent-testers harness (the AI phone testers) can
// only run while the model provider has quota, and one agent turn is one
// provider request - so the agent matrix is hostage to a credit balance. This
// guard is the deterministic stand-in: it drives the same phone journeys in a
// real browser and asserts the defect classes the agents report.
//
//   * a CONTROL that is painted over (a real tap would hit whatever is on top)
//   * text under the 12px floor
//   * a tap target under the 24px floor (WCAG 2.5.8)
//   * sideways scrolling / a layout viewport that grew
//   * uncaught page errors (this is how the Firebase Messaging bug was found)
//
// THE GRADING (the hard part - a naive check produces false positives):
//   1. Each candidate gets a STABLE id (data-pc-id). The earlier sweep
//      filtered its candidate list but re-queried the UNFILTERED list by
//      index, so it could report one control while testing another.
//   2. A control scrolled out of its OWN scroll box (the KDS columns scroll
//      internally by design) is SCROLLABLE, not covered.
//   3. A control under a fixed bar is only a defect if it cannot be scrolled
//      clear - so every candidate is scrolled with a REAL wheel gesture (the
//      phone shell scrolls BODY, not the documentElement, so scrollIntoView
//      does nothing) with the pointer kept over the CONTENT.
//   4. elementsFromPoint is stacking aware; the paint stack's top element must
//      be the control (or an ancestor/descendant of it).
//
// It serves the local shells (no Hosting egress); the DATA is the real demo
// tenant (real sign-in, real RTDB reads). The customer-app run signs in with
// ONE synthetic demo phone (9000000099) and REMOVES its own residue on the way
// out - otherwise every run leaves four anonymous device bindings and a ghost
// customer behind in the public demo (they only disappear at the nightly
// reseed). The seeder's own phones are never touched.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let chromium, webkit;
try { ({ chromium, webkit } = require('playwright')); }
catch { ({ chromium, webkit } = require(process.env.PW || 'playwright')); }

const ADMIN_BASE = process.env.PC_ADMIN || 'http://localhost:5055/demo';
const MENU_BASE = process.env.PC_MENU || 'http://localhost:5057/?b=foodhubbie-demo&o=demo';
const PHONE = process.env.PC_PHONE || '9000000099';

let n = 0;
const ok = (m) => console.log('PASS ' + (++n) + ' - ' + m);
const bad = (m) => { console.error('FAIL ' + m); process.exitCode = 1; };

async function reachable(url) {
    try { const r = await fetch(url, { method: 'GET' }); return r.ok || r.status < 500; }
    catch { return false; }
}

// ── the shared in-page audit ────────────────────────────────────────────────
// Returns the defect classes for the CURRENT view.
const AUDIT = () => {
    const vis = (el) => {
        const s = getComputedStyle(el);
        if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity === 0) return false;
        if (!el.getClientRects().length) return false;
        const b = el.getBoundingClientRect();
        if (b.bottom < 0 || b.right < 0 || b.top > innerHeight + 2 || b.left > innerWidth + 2) return false;
        if (el.closest('.sr-only')) return false;
        return true;
    };
    const tiny = [], small = [], clipped = [];
    for (const el of document.querySelectorAll('body *')) {
        if (!vis(el)) continue;
        const s = getComputedStyle(el);
        const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
        if (own && parseFloat(s.fontSize) < 12) {
            tiny.push({ t: (el.textContent || '').trim().slice(0, 24), fs: parseFloat(s.fontSize), sel: el.tagName + '.' + String(el.className || '').split(' ')[0] });
        }
        const r = el.getBoundingClientRect();
        if (el.matches('button, a, [role=button], input, select, textarea') && (r.width < 24 || r.height < 24)) {
            small.push({ t: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 22), w: Math.round(r.width), h: Math.round(r.height), sel: el.tagName + '#' + (el.id || '') });
        }
        // a hard cut is a defect; a line clamp is intentional
        const clamped = s.webkitLineClamp && s.webkitLineClamp !== 'none';
        if (own && s.overflow === 'hidden' && !clamped && el.scrollHeight > el.clientHeight + 1) {
            clipped.push({ t: (el.textContent || '').trim().slice(0, 24), sel: el.tagName + '.' + String(el.className || '').split(' ')[0], over: el.scrollHeight - el.clientHeight });
        }
        if (own && (s.overflow === 'hidden' || s.textOverflow === 'ellipsis') && !clamped && el.scrollWidth > el.clientWidth + 1) {
            clipped.push({ t: (el.textContent || '').trim().slice(0, 24), sel: el.tagName + '.' + String(el.className || '').split(' ')[0], over: el.scrollWidth - el.clientWidth, dir: 'x' });
        }
    }
    const de = document.documentElement;
    return {
        tiny, small, clipped,
        clientWidth: de.clientWidth, innerWidth, scrollWidth: de.scrollWidth, bodyScroll: document.body.scrollWidth,
    };
};

// Tag every candidate with a stable id and return its identity.
const COLLECT = (rootSelector) => {
    const out = [];
    document.querySelectorAll('[data-pc-id]').forEach((el) => el.removeAttribute('data-pc-id'));
    const root = document.querySelector(rootSelector);
    if (!root) return out;
    root.querySelectorAll('button, a, input, select, textarea, [role=button]').forEach((el, i) => {
        const s = getComputedStyle(el);
        if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity === 0) return;
        if (el.disabled) return;
        if (!el.getClientRects().length) return;
        const r = el.getBoundingClientRect();
        if (r.width < 4 || r.height < 4) return;
        const id = 'pc-' + i + '-' + Math.random().toString(36).slice(2, 7);
        el.setAttribute('data-pc-id', id);
        out.push({ id, t: (el.textContent || el.getAttribute('aria-label') || el.id || '').trim().replace(/\s+/g, ' ').slice(0, 24), cls: String(el.className || el.tagName).slice(0, 26), h: Math.round(r.height) });
    });
    return out;
};

// The paint stack at the control's centre, with the scrollable-clip rule.
const STACK = (id) => {
    const el = document.querySelector('[data-pc-id="' + id + '"]');
    if (!el) return { skip: true };
    const r = el.getBoundingClientRect();
    if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) return { skip: true };
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (!/auto|scroll|hidden/.test(cs.overflowY + cs.overflowX)) continue;
        const pr = p.getBoundingClientRect();
        const inside = r.top >= pr.top - 1 && r.bottom <= pr.bottom + 1 && r.left >= pr.left - 1 && r.right <= pr.right + 1;
        if (inside) continue;
        if (p.scrollHeight > p.clientHeight + 1 || p.scrollWidth > p.clientWidth + 1) return { skip: true, why: 'in-scroller' };
    }
    const cx = Math.min(Math.max(r.left + r.width / 2, 1), innerWidth - 1);
    const cy = Math.min(Math.max(r.top + r.height / 2, 1), innerHeight - 1);
    const stack = document.elementsFromPoint(cx, cy) || [];
    if (!stack.length) return { skip: true };
    if (stack[0] === el || el.contains(stack[0]) || stack[0].contains(el)) return { skip: true };
    // Two CANDIDATES on the same point (e.g. two Leaflet rider markers at the
    // same map coordinate): one is painted over the other. That is a map
    // de-collision problem, not a covered control - it is reported separately.
    const other = document.querySelector('[data-pc-id="' + (stack[0].closest('[data-pc-id]') || {}).dataset?.pcId + '"]');
    if (other && other !== el && stack[0].closest('[data-pc-id]')) {
        const or = other.getBoundingClientRect();
        if (Math.abs(or.top - r.top) < 2 && Math.abs(or.left - r.left) < 2) {
            return { overlap: true, with: (other.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 18), rect: { t: Math.round(r.top), l: Math.round(r.left), w: Math.round(r.width), h: Math.round(r.height) } };
        }
    }
    return { covered: true, rect: { t: Math.round(r.top), l: Math.round(r.left), w: Math.round(r.width), h: Math.round(r.height) }, by: stack[0].tagName + '.' + String(stack[0].className || '').slice(0, 26) };
};

// Scroll a control into the clear band: its own scroll box first, then a REAL
// wheel over the content (the phone shell scrolls BODY).
async function reveal(page, c, vh) {
    const scroller = await page.evaluate((id) => {
        const el = document.querySelector('[data-pc-id="' + id + '"]');
        if (!el) return null;
        for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
            const cs = getComputedStyle(p);
            if (/auto|scroll/.test(cs.overflowY + cs.overflowX) && p.scrollHeight > p.clientHeight + 1) {
                const r = el.getBoundingClientRect(), pr = p.getBoundingClientRect();
                if (r.top < pr.top || r.bottom > pr.bottom) p.scrollTop += (r.top - pr.top) - (pr.height - r.height) / 2;
                return 'inner';
            }
        }
        return 'page';
    }, c.id);
    if (scroller !== 'page') return;
    // scrollIntoView works in EVERY engine - mobile WebKit has NO mouse.wheel
    // at all ("Mouse wheel is not supported in mobile WebKit"), and the two
    // shells scroll DIFFERENT roots (the Admin's documentElement, the menu's
    // body), so a wheel was never the portable way to do this.
    await page.evaluate((id) => {
        const el = document.querySelector('[data-pc-id="' + id + '"]');
        if (el) el.scrollIntoView({ block: 'center', inline: 'nearest' });
    }, c.id);
    await page.waitForTimeout(220);
    // if it is still outside the clear band, nudge the root scroller. A
    // POSITIVE scrollTop moves the content UP, so a control that sits too
    // LOW needs a POSITIVE delta and one that sits too HIGH a NEGATIVE one.
    for (let k = 0; k < 3; k++) {
        const step = await page.evaluate((id) => {
            const el = document.querySelector('[data-pc-id="' + id + '"]');
            if (!el) return null;
            const r = el.getBoundingClientRect();
            const bandTop = 100, bandBottom = innerHeight - 170;
            let delta = 0;
            if (r.top > bandBottom) delta = r.top - bandTop;
            else if (r.top < bandTop) delta = -(bandTop - r.top);
            if (!delta) return { done: true };
            document.body.scrollTop += delta;
            document.documentElement.scrollTop += delta;
            const r2 = el.getBoundingClientRect();
            return { done: Math.abs(r2.top - r.top) < 2, top: Math.round(r2.top) };
        }, c.id);
        if (!step || step.done) break;
        await page.waitForTimeout(150);
    }
}

async function coverPass(page, rootSelector, vh) {
    const cands = await page.evaluate(COLLECT, rootSelector);
    const hits = [];
    const overlaps = [];
    for (const c of cands) {
        await reveal(page, c, vh);
        await page.waitForTimeout(90);
        const hit = await page.evaluate(STACK, c.id);
        if (hit.covered) hits.push({ ...c, rect: hit.rect, by: hit.by });
        else if (hit.overlap) overlaps.push({ ...c, rect: hit.rect, with: hit.with });
    }
    return { hits, overlaps };
}

async function auditView(page, label, expect = {}) {
    const a = await page.evaluate(AUDIT);
    const sideways = a.scrollWidth > a.clientWidth + 1 || a.bodyScroll > a.clientWidth + 1;
    const layoutGrew = a.innerWidth > a.clientWidth + 1;
    if (expect.noTiny !== false && a.tiny.length) bad(label + ': text under the 12px floor: ' + JSON.stringify(a.tiny.slice(0, 4)));
    else ok(label + ': no text under the 12px floor');
    if (expect.noSmall !== false && a.small.length) bad(label + ': tap target under 24px: ' + JSON.stringify(a.small.slice(0, 4)));
    else ok(label + ': every tap target is at least 24px');
    if (expect.noClipped !== false && a.clipped.length) bad(label + ': text cut by its own box: ' + JSON.stringify(a.clipped.slice(0, 4)));
    else ok(label + ': no text is cut by its own box');
    if (sideways) bad(label + ': sideways scrolling (' + a.scrollWidth + ' > ' + a.clientWidth + ')');
    else ok(label + ': no sideways scrolling');
    if (layoutGrew) bad(label + ': the layout viewport grew (' + a.innerWidth + ' > ' + a.clientWidth + ')');
    else ok(label + ': the layout viewport did not grow');
    return a;
}

// ── the Admin ───────────────────────────────────────────────────────────────
async function adminPass(browser) {
    for (const width of [320, 390]) {
        const vh = width === 320 ? 720 : 844;
        const context = await browser.newContext({ viewport: { width, height: vh }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
        const page = await context.newPage();
        const errs = [];
        page.on('pageerror', (e) => errs.push(String((e && e.message) || e)));
        await page.goto(ADMIN_BASE, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.__demoMode === true, null, { timeout: 90000 });
        await page.waitForFunction(() => {
            const c = document.getElementById('menu-chat');
            const l = document.getElementById('initial-loader');
            const gone = !l || getComputedStyle(l).display === 'none' || !l.getClientRects().length;
            return c && getComputedStyle(c).display !== 'none' && gone;
        }, null, { timeout: 90000 });
        await page.waitForTimeout(2500);

        const tabs = await page.evaluate(() => Array.from(document.querySelectorAll('.sidebar li[id^="menu-"]'))
            .filter((el) => el.querySelector('button[data-action="switchTab"]'))
            .map((el) => el.id));
        let hits = [];
        let overlaps = [];
        for (const id of tabs) {
            const switched = await page.evaluate((navId) => {
                const li = document.getElementById(navId);
                const b = li && li.querySelector('button[data-action="switchTab"]');
                if (!b || getComputedStyle(li).display === 'none') return false;
                b.click(); return true;
            }, id);
            if (!switched) continue;
            await page.waitForTimeout(1200);
            const h = await coverPass(page, 'main .tab-content:not(.hidden)', vh);
            if (h.hits.length) hits.push({ tab: id, hits: h.hits });
            if (h.overlaps.length) overlaps.push({ tab: id, overlaps: h.overlaps });
            await page.evaluate(() => { document.body.scrollTop = 0; document.documentElement.scrollTop = 0; });
            await page.waitForTimeout(200);
        }
        const flat = hits.flatMap((h) => h.hits.map((x) => ({ ...x, tab: h.tab })));
        if (flat.length) bad('Admin ' + width + 'px: a control is painted over: ' + JSON.stringify(flat.slice(0, 4)));
        else ok('Admin ' + width + 'px: no control is painted over on any of the ' + tabs.length + ' tabs');
        const flatOv = overlaps.flatMap((h) => h.overlaps.map((x) => ({ ...x, tab: h.tab })));
        if (flatOv.length) console.log('NOTE Admin ' + width + 'px: two map markers sit on the same point (one is painted over the other): ' + JSON.stringify(flatOv.slice(0, 3)));
        if (errs.length) bad('Admin ' + width + 'px: page errors: ' + JSON.stringify(errs.slice(0, 3)));
        else ok('Admin ' + width + 'px: no page errors');
        await context.close();
    }
}

// ── the customer app ────────────────────────────────────────────────────────
async function customerPass(engine, name) {
    for (const width of [320, 390]) {
        const vh = width === 320 ? 740 : 844;
        const context = await engine.newContext({ viewport: { width, height: vh }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 });
        const page = await context.newPage();
        const errs = [];
        page.on('pageerror', (e) => errs.push(String((e && e.message) || e)));
        page.on('console', (m) => { if (m.type() === 'error' && !/net::ERR_|Failed to load resource|favicon/i.test(m.text())) errs.push('console: ' + m.text()); });
        await page.goto(MENU_BASE, { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(3500);

        if (await page.locator('#screenSignIn').isVisible().catch(() => false)) {
            await auditView(page, name + ' ' + width + 'px sign-in');
            await page.locator('#signInPhone').fill(PHONE);
            await page.locator('#btnSignIn').click();
            await page.waitForTimeout(4000);
        }
        await auditView(page, name + ' ' + width + 'px menu');
        let menu = await coverPass(page, '#screenMenu', vh);
        if (menu.hits.length) bad(name + ' ' + width + 'px menu: a control is painted over: ' + JSON.stringify(menu.hits.slice(0, 4)));
        else ok(name + ' ' + width + 'px menu: no control is painted over');

        // the customise sheet on the cheapest size
        const opened = await page.evaluate(() => {
            const card = [...document.querySelectorAll('.dish-card')].find((c) => (c.querySelector('.dish-card-name') || {}).textContent === 'Cheese Pizza');
            if (!card) return false; card.scrollIntoView(); card.click(); return true;
        });
        if (!opened) { bad(name + ' ' + width + 'px: the menu has no dish card to open'); await context.close(); continue; }
        await page.waitForTimeout(1800);
        await auditView(page, name + ' ' + width + 'px customise sheet');
        const sheet = await page.evaluate(() => {
            const add = document.getElementById('btnAddToOrder');
            const selected = [...document.querySelectorAll('.size-opt')].find((e) => e.classList.contains('selected'));
            return { add: add ? add.textContent.trim().replace(/\s+/g, ' ') : null, size: selected ? selected.textContent.trim().replace(/\s+/g, ' ') : null };
        });
        // the sheet must quote the SAME price as the size it opened on
        const price = (sheet.size || '').match(/₹\s?([\d.]+)/);
        const addPrice = (sheet.add || '').match(/₹\s?([\d.]+)/);
        if (!price || !addPrice || price[1] !== addPrice[1]) {
            bad(name + ' ' + width + 'px: the sheet quotes ' + (sheet.add || 'nothing') + ' for the size ' + (sheet.size || 'nothing'));
        } else ok(name + ' ' + width + 'px: the sheet quotes the size it opened on (' + sheet.size + ' -> ' + sheet.add + ')');

        await page.locator('#btnAddToOrder').click().catch(() => {});
        await page.waitForTimeout(1600);
        if (await page.locator('#btnViewCartBar').count()) {
            await page.locator('#btnViewCartBar').click().catch(() => {});
            await page.waitForTimeout(1400);
            await auditView(page, name + ' ' + width + 'px cart');
            const cart = await coverPass(page, '#screenCart', vh);
            if (cart.hits.length) bad(name + ' ' + width + 'px cart: a control is painted over: ' + JSON.stringify(cart.hits.slice(0, 4)));
            else ok(name + ' ' + width + 'px cart: no control is painted over');
            await page.locator('#btnPlaceOrder').click().catch(() => {});
            await page.waitForTimeout(1600);
            await auditView(page, name + ' ' + width + 'px checkout');
        }
        if (errs.length) bad(name + ' ' + width + 'px: page errors: ' + JSON.stringify(errs.slice(0, 3)));
        else ok(name + ' ' + width + 'px: no page errors');
        await context.close();
    }
}

// ── leave the demo tenant as we found it ────────────────────────────────────
// Every sign-in registers an anonymous device under
// businesses/{bid}/outlets/{oid}/customers/{phone}/devices/{uid} and writes an
// app profile (name "Guest", source "signin"), so each run left four device
// bindings plus a ghost customer in the public demo - they only disappear at the
// nightly reseed. The guard removes its own probe phone's node (and any order it
// owns) on the way out. The seeder's own phones are never touched.
async function cleanupProbeDevices() {
    const bid = decodeURIComponent((MENU_BASE.match(/[?&]b=([^&]+)/) || [])[1] || 'foodhubbie-demo');
    const oid = decodeURIComponent((MENU_BASE.match(/[?&]o=([^&]+)/) || [])[1] || 'demo');
    const SEED = ['9000000201', '9000000202', '9000000203', '9000000204',
                  '9000000205', '9000000206', '9000000207', '9000000208'];
    if (SEED.includes(PHONE)) {
        console.log('NOTE - the probe phone ' + PHONE + ' is a seeder phone; its device rows were left alone');
        return;
    }
    let admin, sa;
    try {
        admin = require('../bot/node_modules/firebase-admin');
        sa = require('../bot/service-account.json');
    } catch (e) {
        console.log('NOTE - the probe residue under customers/' + PHONE + ' is still there (no admin SDK here)');
        return;
    }
    try {
        admin.initializeApp({ credential: admin.credential.cert(sa), databaseURL: 'https://foodhubbie-10-default-rtdb.firebaseio.com' });
        const root = admin.database().ref(`businesses/${bid}/outlets/${oid}`);
        // 1. any order the probe phone owns (the journey must not leave one behind)
        const orders = (await root.child('orders').get()).val() || {};
        const mine = Object.keys(orders).filter((id) => {
            const o = orders[id] || {};
            return String(o.customerPhone || o.phone || '') === PHONE;
        });
        for (const id of mine) await root.child('orders/' + id).remove();
        // 2. the probe customer itself: the device bindings AND the app profile the
        //    sign-in writes (name "Guest", source "signin") - the seeder's phones
        //    are never touched.
        const cust = await root.child('customers/' + PHONE).get();
        if (cust.exists()) await root.child('customers/' + PHONE).remove();
        if (!mine.length && !cust.exists()) { console.log('NOTE - no probe residue was left behind'); return; }
        ok('the guard removed its probe residue (' + mine.length + ' order(s), the customer node was there: ' + cust.exists() + ')');
    } catch (e) {
        console.log('NOTE - the probe residue could not be removed: ' + (e && e.message ? e.message : e));
    }
}

// ── run ─────────────────────────────────────────────────────────────────────
const adminUp = await reachable('http://localhost:5055/demo');
const menuUp = await reachable('http://localhost:5057/?b=foodhubbie-demo&o=demo');
if (!adminUp && !menuUp) {
    console.log('SKIP - neither local shell is up. Start them with:');
    console.log('  node tools/serve-dist.cjs admin   # 5055');
    console.log('  node tools/serve-dist.cjs menu    # 5057');
    process.exit(0);
}

try {
    if (adminUp) {
        console.log('\n=== ADMIN (Chromium) ===');
        const browser = await chromium.launch();
        try { await adminPass(browser); } finally { await browser.close(); }
    } else console.log('SKIP - the Admin shell is not up on 5055');

    if (menuUp) {
        console.log('\n=== CUSTOMER APP (WebKit - the iOS persona engine) ===');
        const browser = await webkit.launch();
        try { await customerPass(browser, 'WebKit'); } finally { await browser.close(); }
        console.log('\n=== CUSTOMER APP (Chromium) ===');
        const browser2 = await chromium.launch();
        try { await customerPass(browser2, 'Chromium'); } finally { await browser2.close(); }
    } else console.log('SKIP - the menu shell is not up on 5057');
} finally {
    if (menuUp) await cleanupProbeDevices();
}

console.log('\n' + n + ' checks passed' + (process.exitCode ? ', WITH FAILURES' : ''));
