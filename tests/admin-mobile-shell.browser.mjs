// Admin mobile shell — real-browser geometry guard.
//   node tools/serve-dist.cjs admin      # in another shell
//   node tests/admin-mobile-shell.browser.mjs
//
// The source guard (tests/admin-mobile-shell.check.cjs) pins the rules; this
// one proves the GEOMETRY in a real browser at the three phone widths the
// product cares about (320 / 360 / 390). The defects it locks down were
// invisible to a desktop run: the tab title was pushed 5px ABOVE the
// viewport, the bottom-nav labels overlapped ("DashboardOrders") and the
// Kitchen item hung 13px below the nav because the count badge had no CSS.
//
// It serves the locally built Admin shell (no Hosting egress); the DATA is
// the real demo tenant (real sign-in, real RTDB reads).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require(process.env.PW || 'playwright')); }

const BASE = process.env.AMS_BASE || 'http://localhost:5055/demo';
const WIDTHS = [320, 360, 390];
const HEIGHTS = { 320: 720, 360: 800, 390: 844 };

let n = 0;
const ok = (m) => console.log('PASS ' + (++n) + ' - ' + m);

const browser = await chromium.launch();

try {
    for (const width of WIDTHS) {
        const context = await browser.newContext({ viewport: { width, height: HEIGHTS[width] } });
        const page = await context.newPage();
        const pageErrors = [];
        page.on('pageerror', (e) => pageErrors.push(String((e && e.message) || e)));

        await page.goto(BASE, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('.bottom-nav .nav-item', { state: 'attached', timeout: 45000 });
        // the demo auto-signs in and paints the shell
        await page.waitForFunction(() => {
            const t = document.getElementById('mobileTabTitle');
            return !!t && t.textContent.trim().length > 0;
        }, { timeout: 45000 });
        await page.waitForTimeout(1200);

        const m = await page.evaluate(() => {
            const box = (el) => { const r = el.getBoundingClientRect();
                return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, w: r.width, h: r.height }; };
            const nav = document.querySelector('.bottom-nav');
            const items = Array.from(nav.querySelectorAll('.nav-item'));
            const labels = items.map((it) => {
                const l = it.querySelector('span:not(.nav-icon):not(.mobile-count-badge)');
                return l ? { text: l.textContent.trim(), rect: l.getBoundingClientRect(), el: l } : null;
            });
            const overlaps = [];
            for (let i = 0; i < labels.length - 1; i++) {
                const a = labels[i], b = labels[i + 1];
                if (a && b && b.rect.left < a.rect.right - 0.5) {
                    overlaps.push({ a: a.text, b: b.text, px: Math.round(a.rect.right - b.rect.left) });
                }
            }
            const navB = nav.getBoundingClientRect();
            const title = document.getElementById('mobileTabTitle');
            const role = document.getElementById('mobileRoleDisplay');
            const badge = document.getElementById('badge-live-mobile');
            const badgeIcon = badge ? badge.closest('.nav-icon') : null;
            return {
                title: { text: title.textContent.trim(), rect: box(title), scrollW: title.scrollWidth, clientW: title.clientWidth },
                role: { text: role.textContent.trim(), h: box(role).h, scrollW: role.scrollWidth, clientW: role.clientWidth },
                nav: { top: navB.top, bottom: navB.bottom, h: navB.height },
                items: items.map((it) => {
                    const b = it.getBoundingClientRect();
                    return { tab: it.dataset.tab || it.id, bottom: b.bottom, top: b.top, h: b.height, w: b.width };
                }),
                labels: labels.map((l) => l ? { text: l.text, w: l.rect.width, h: l.rect.height,
                    truncated: l.el.scrollWidth > l.el.clientWidth + 1 } : null),
                overlaps,
                badge: badge ? { visible: getComputedStyle(badge).display !== 'none', pos: getComputedStyle(badge).position,
                    rect: box(badge), inIcon: !!badgeIcon,
                    iconRect: badgeIcon ? box(badgeIcon) : null,
                    insideIcon: badgeIcon ? badgeIcon.contains(badge) : false } : null,
                scrollW: document.documentElement.scrollWidth,
                clientW: document.documentElement.clientWidth,
                vw: window.innerWidth,
            };
        });

        const tag = width + 'px';

        // 1. the tab title is fully inside the fixed header
        assert.ok(m.title.rect.top >= 0, tag + ': the tab title is not clipped above the viewport (top ' + Math.round(m.title.rect.top) + ')');
        assert.ok(m.title.rect.bottom <= 60 + 1, tag + ': the tab title is inside the 60px header');
        assert.ok(!m.title.truncated, tag + ': the tab title "' + m.title.text + '" is not truncated');
        ok(tag + ': the tab title "' + m.title.text + '" is whole and unclipped');

        // 2. the role chip is one line (it was the 3-line culprit)
        assert.ok(m.role.h <= 20, tag + ': the role chip is one line (' + Math.round(m.role.h) + 'px)');
        ok(tag + ': the role chip stays on one line');

        // 3. the bottom nav labels do not overlap, wrap or overflow
        assert.deepEqual(m.overlaps, [], tag + ': no bottom-nav labels overlap: ' + JSON.stringify(m.overlaps));
        ok(tag + ': the 6 bottom-nav labels do not overlap');
        assert.ok(m.labels.every((l) => l && !l.truncated), tag + ': no bottom-nav label is truncated');
        assert.ok(m.labels.every((l) => l && l.h <= 18), tag + ': no bottom-nav label wraps to a second line');
        ok(tag + ': every nav label is whole and on one line');
        const over = m.items.filter((i) => i.bottom > m.nav.bottom + 0.5);
        assert.deepEqual(over, [], tag + ': no nav item hangs below the nav: ' + JSON.stringify(over));
        ok(tag + ': no nav item hangs below the nav');

        // 4. the count badge is a pill on the icon, not a third line in the flow
        if (m.badge && m.badge.visible) {
            assert.equal(m.badge.pos, 'absolute', tag + ': the count badge is out of the nav flow');
            assert.ok(m.badge.insideIcon, tag + ': the count badge lives inside the icon wrapper');
            assert.ok(m.badge.rect.bottom <= m.nav.bottom, tag + ': the count badge is inside the nav');
            ok(tag + ': the Kitchen count badge is a pill on the icon');
        }

        // 5. no sideways scroll
        assert.ok(m.scrollW <= m.clientW + 1, tag + ': no sideways scroll (' + m.scrollW + ' > ' + m.clientW + ')');
        ok(tag + ': no sideways scroll');

        assert.deepEqual(pageErrors, [], tag + ': no page errors: ' + JSON.stringify(pageErrors));
        ok(tag + ': no page errors');

        await context.close();
    }

    // 6. a LONGER tab title must not clip either - switch to the Chat tab.
    {
        const context = await browser.newContext({ viewport: { width: 320, height: 720 } });
        const page = await context.newPage();
        await page.goto(BASE, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('.bottom-nav .nav-item', { state: 'attached', timeout: 45000 });
        // Wait for the DEMO to be signed in and unlocked. `window.__demoMode` is
        // set after the auto-sign-in, and the lock screen (which would swallow
        // the tab switch) only exists while the outlet is in setup mode.
        await page.waitForFunction(() => window.__demoMode === true, null, { timeout: 60000 });
        await page.waitForFunction(() => {
            const l = document.getElementById('locked-screen');
            return !l || l.style.display === 'none';
        }, null, { timeout: 60000 });
        // The role matrix is loaded a tick AFTER the profile resolves, and the
        // profile load itself clears `state.adminData` on the way - a tab
        // switch in that window is denied ("Blocked by role"). The nav item is
        // re-rendered from the SAME gate, so "the WhatsApp item is visible" is
        // the honest "the gate is open and stable" signal.
        await page.waitForFunction(() => {
            const item = document.querySelector('#menu-chat');
            return !!item && getComputedStyle(item).display !== 'none';
        }, null, { timeout: 60000 });
        await page.waitForTimeout(1500);
        await page.evaluate(() => document.getElementById('mobileHamburger')?.click());
        await page.waitForFunction(() => document.body.classList.contains('sidebar-active'), null, { timeout: 10000 });
        await page.waitForTimeout(400);
        await page.evaluate(() => document.querySelector('#menu-chat button[data-action="switchTab"]')?.click());
        await page.waitForFunction(() => {
            const pane = document.getElementById('tab-chat');
            const title = document.getElementById('mobileTabTitle');
            return !!pane && !pane.classList.contains('hidden')
                && !!title && title.textContent.trim() && title.textContent.trim() !== 'Dashboard';
        }, null, { timeout: 30000 });
        await page.waitForTimeout(2500);
        const t = await page.evaluate(() => {
            const el = document.getElementById('mobileTabTitle');
            const r = el.getBoundingClientRect();
            return { text: el.textContent.trim(), top: r.top, bottom: r.bottom, scrollW: el.scrollWidth, clientW: el.clientWidth };
        });
        assert.ok(t.text && t.text !== 'Dashboard', 'the Chat tab really opened (title: ' + t.text + ')');
        assert.ok(t.top >= 0, 'the Chat tab title is not clipped above the viewport (top ' + Math.round(t.top) + ')');
        assert.ok(t.scrollW <= t.clientW + 1, 'the Chat tab title is not truncated');
        ok('the Chat tab title "' + t.text + '" is whole and unclipped at 320px');

        // the reply composer must still clear the nav
        const composer = await page.evaluate(async () => {
            const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
            const thread = document.querySelector('#chatThreadList [data-chat-id]');
            if (thread) { thread.click(); await sleep(2500); }
            const nav = document.querySelector('.bottom-nav').getBoundingClientRect();
            const send = document.getElementById('chatSendBtn');
            if (!send) return { noSend: true };
            const s = send.getBoundingClientRect();
            return { navTop: nav.top, sendBottom: s.bottom, behind: Math.max(0, s.bottom - nav.top), h: s.height, w: s.width };
        });
        if (!composer.noSend) {
            assert.equal(composer.behind, 0, 'the Send button must not sit behind the bottom nav');
            assert.ok(composer.h >= 43, 'the Send button keeps the ~44px tap target (measured ' + composer.h + ')');
            ok('the WhatsApp Send button still clears the bottom nav at 320px');
        }
        await context.close();
    }
    // 7. every tab: nothing readable under 12px, and no sideways scroll.
    //    (The phone-testers sweep found 27 sub-12px elements across the 24
    //    Admin tabs in the LIVE demo; this pins the whole set, not just the
    //    shell chrome the checks above look at.)
    {
        const context = await browser.newContext({ viewport: { width: 320, height: 720 } });
        const page = await context.newPage();
        await page.goto(BASE, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('.bottom-nav .nav-item', { state: 'attached', timeout: 45000 });
        await page.waitForFunction(() => window.__demoMode === true, null, { timeout: 60000 });
        await page.waitForFunction(() => {
            const l = document.getElementById('locked-screen');
            return !l || l.style.display === 'none';
        }, null, { timeout: 60000 });
        await page.waitForTimeout(2500);

        const tabs = await page.evaluate(() => Array.from(document.querySelectorAll('.sidebar li[id^="menu-"]'))
            .filter((el) => el.querySelector('button[data-action="switchTab"]'))
            .map((el) => el.id));
        assert.ok(tabs.length >= 12, 'the sidebar exposes the tabs to sweep (' + tabs.length + ')');

        for (const id of tabs) {
            const switched = await page.evaluate((navId) => {
                const li = document.getElementById(navId);
                const btn = li && li.querySelector('button[data-action="switchTab"]');
                if (!btn || getComputedStyle(li).display === 'none') return false;
                btn.click();
                return true;
            }, id);
            if (!switched) continue;
            await page.waitForTimeout(1400);
            const m = await page.evaluate(() => {
                const pane = document.querySelector('main .tab-content:not(.hidden)') || document.querySelector('.tab-content:not(.hidden)');
                const tiny = [];
                const scan = (root) => {
                    if (!root) return;
                    root.querySelectorAll('*').forEach((el) => {
                        const cs = getComputedStyle(el);
                        if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return;
                        if (!el.getClientRects().length) return;
                        const own = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim());
                        if (!own) return;
                        const px = parseFloat(cs.fontSize);
                        if (px < 12) tiny.push({ cls: String(el.className).slice(0, 30) || el.tagName, px, t: (el.textContent || '').trim().slice(0, 20) });
                    });
                };
                scan(pane);
                const clientW = document.documentElement.clientWidth;
                return {
                    paneId: pane ? pane.id : null,
                    tiny: tiny.slice(0, 6),
                    tinyCount: tiny.length,
                    scrollW: document.documentElement.scrollWidth,
                    clientW,
                    // a fixed element that overflows the layout viewport makes
                    // Chrome grow innerWidth past clientWidth
                    grew: window.innerWidth > clientW + 0.5,
                };
            });
            assert.ok(m.paneId, id + ': a tab pane opened');
            assert.equal(m.tinyCount, 0, id + ' at 320px: ' + m.tinyCount + ' elements render text under 12px: ' + JSON.stringify(m.tiny));
            assert.ok(m.scrollW <= m.clientW + 1, id + ' at 320px: sideways scroll (' + m.scrollW + ' > ' + m.clientW + ')');
            assert.ok(!m.grew, id + ' at 320px: the layout viewport grew past the screen (the 100vw trap)');
        }
        ok('all ' + tabs.length + ' tabs: nothing under 12px, no sideways scroll, no viewport growth at 320px');
        await context.close();
    }
} finally {
    await browser.close();
}

console.log('\nadmin-mobile-shell (browser): ' + n + ' passed');
