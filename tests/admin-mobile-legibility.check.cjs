// Static guard: the Admin's PHONE legibility + horizontal-overflow floors.
// Run: node tests/admin-mobile-legibility.check.cjs
//
// The phone-testers sweep (a deterministic stand-in for the AI phone agents,
// which are blocked on an empty OpenRouter balance) walked all 24 Admin tabs
// at 320/360/390px and found, in the LIVE demo:
//
//   (1) 27 elements still rendered under the 12px type floor the Admin's own
//       PHONE FLOOR block claims to guarantee (status pills, dashboard stat
//       chips, the "TABLE 07" source badge, kitchen timers, tracker chips,
//       inventory buttons, ...), plus 86 INLINE font sizes under 12px spread
//       over 19 Admin JS files (inline styles cannot be overridden by a
//       normal CSS rule, so the floor has to be fixed at the source).
//   (2) The page was laid out 7px WIDER than the screen at every width:
//       `body { width: 100vw }` (mobile-overrides.css) counts the scrollbar
//       gutter, so Chrome widened the layout viewport from 320px to 327px and
//       the fixed header + bottom nav hung 7px off the right edge.
//   (3) Four structures pushed their content past the card they live in: the
//       order row's action group (a 175px nowrap status dropdown + a 44px
//       button on a 236px line), the POS cart (a 354px min-content header in
//       a 320px column), the rider-analytics card header (a 230px button
//       pair on a 296px line) and the reports hero (-16px margins on a 12px
//       padded pane).
//
// The floor is the same one the customer app got in batch 28: nothing
// readable on a phone is smaller than 12px, and no control is smaller than
// the WCAG 2.5.8 minimum of 24x24 CSS px.
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

let checks = 0;
const ok = (msg) => { checks++; console.log('  ok  ' + msg); };

const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);

(async () => {
    const css = read('Admin/mobile-overrides.css');
    const html = read('Admin/index.html');
    const sw = read('Admin/sw.js');

    // ---- 1. no CSS rule renders phone text below 12px -------------------
    const offenders = [];
    css.split('}').forEach((rule) => {
        const sel = rule.split('{')[0].trim();
        if (!sel) return;
        for (const m of rule.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) {
            if (Number(m[1]) < 12) offenders.push(sel.replace(/\s+/g, ' ').slice(0, 60) + ' -> ' + m[1] + 'px');
        }
    });
    assert.deepEqual(offenders, [], 'Admin phone CSS still renders text under 12px: ' + offenders.join(', '));
    ok('no Admin phone CSS rule renders text under 12px');

    // ---- 2. no inline font-size below 12px in the Admin JS ---------------
    const inline = [];
    for (const file of walk(path.join(ROOT, 'Admin', 'js')).filter((f) => f.endsWith('.js'))) {
        const src = fs.readFileSync(file, 'utf8');
        src.split(/\r?\n/).forEach((line, i) => {
            for (const m of line.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) {
                if (Number(m[1]) < 12) inline.push(path.relative(ROOT, file).replace(/\\/g, '/') + ':' + (i + 1) + ' ' + m[1] + 'px');
            }
        });
    }
    assert.deepEqual(inline, [], 'Admin JS still renders inline text under 12px: ' + inline.join(', '));
    ok('no Admin JS renders inline text under 12px');

    // ---- 3. no inline font-size below 12px in the Admin markup ----------
    for (const line of html.split(/\r?\n/)) {
        for (const m of line.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) {
            assert.ok(Number(m[1]) >= 12, 'Admin/index.html renders text under 12px: ' + line.trim().slice(0, 90));
        }
    }
    ok('Admin/index.html has no inline text under 12px');

    // ---- 4. the 100vw scrollbar-gutter trap ----------------------------
    assert.ok(!/width:\s*100vw/.test(css), 'Admin CSS must not use width:100vw (it counts the scrollbar gutter and widened the layout viewport by 7px)');
    ok('no width:100vw in the Admin CSS');
    assert.ok(/body\s*\{[^}]*width:\s*100%\s*!important/.test(css), 'the phone body is sized with width:100% (never wider than the screen)');
    ok('the phone body is width:100%');

    // ---- 5. the type-floor groups exist --------------------------------
    const floor = [
        '.status', '.status-badge', '.badge-payment-v4', '.source-badge', '.kitchen-time',
        '.premium-stat-row .rank-box', '.premium-stat-row .value-chip', '.kpi-card .kpi-label',
        '.dish-category-badge', '.notif-time-badge-premium', '.stock-badge',
        '#inventoryMenuGrid .dish-price-val', '.stock-status-badge', '.inventory-dish-card .track-dish-btn',
        '.qa-badge', '.qa-card__value span', '.lyd-legend-count small',
        '.chat-thread-time', '.chat-unread-badge', '.tracker-chip', '.tracker-chip-status',
        '.tracker-chip-avatar', '.rider-marker-name', '.dw-type-badge', '.dw-item-size', '.dw-act-btn',
    ];
    for (const sel of floor) {
        const re = new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*[,{][^}]*font-size:\\s*12px');
        assert.ok(re.test(css), 'the phone floor has no 12px rule for ' + sel);
    }
    ok('the phone floor pins ' + floor.length + ' selectors at 12px');

    // the count badge must grow with its 12px digit
    const badge = css.match(/\.mobile-count-badge\s*\{([^}]*)\}/);
    assert.ok(badge, 'no .mobile-count-badge rule');
    const badgeH = Number((badge[1].match(/height:\s*(\d+)px/) || [])[1] || 0);
    assert.ok(badgeH >= 18, 'the nav count badge is ' + badgeH + 'px tall — a 12px digit needs 18px');
    ok('the nav count badge is ' + badgeH + 'px tall');

    // ---- 6. the four overflow fixes ------------------------------------
    assert.ok(/\.mobile-card-table td\[data-label=["']?Actions["']?\]\s*\{[^}]*flex-wrap:\s*wrap/.test(css),
        'the order row action group may not wrap');
    assert.ok(/\.action-group-v4\s*\{[^}]*flex:\s*1 1 100%/.test(css),
        'the order row action group must take its own line');
    assert.ok(/\.status-dropdown-trigger\s*\{[^}]*white-space:\s*normal/.test(css),
        'the order row status dropdown must be allowed to wrap');
    assert.ok(/#tab-walkin \.walkin-cart\s*\{[^}]*min-width:\s*0/.test(css),
        'the POS cart must be allowed to shrink (its min-content width was 388px)');
    assert.ok(/#tab-riderAnalytics[\s\S]{0,400}?flex-wrap:\s*wrap/.test(css),
        'the rider-analytics card header must wrap');
    assert.ok(/#reportsMobileView\s*\{[^}]*margin-left:\s*-12px[^}]*margin-right:\s*-12px/.test(css),
        'the reports hero must bleed exactly the 12px pane padding');
    ok('the four overflow fixes are in place');

    // ---- 6b. the search icon must not sit on the placeholder ------------
    // The compact-input rule resets every input to 12px of padding, which
    // cancels the desktop `.input-with-icon { padding-left: 38px }` - the
    // absolutely-positioned magnifier then covered the first characters of
    // "Search ID or name" on every phone.
    assert.ok(/\.input-with-icon\s*\{[^}]*padding-left:\s*38px\s*!important/.test(css),
        'the phone input padding must not cancel the search icon clearance');
    ok('the search icon keeps its 38px clearance');

    // ---- 6c. a dish name is never cut on a phone ------------------------
    // style.css draws .dish-info h4 as ONE line with an ellipsis, so on a
    // 320px phone the owner read "Spicy Twist Loaded Piz..." / "Crunchy Aloo
    // Tikki Burg..." with no way to see the full name. The name now wraps to
    // two lines on a phone.
    // the phone rule for the dish name is the rule whose selector list ends
    // with ".dish-info h4" (the file also has id-scoped variants for other
    // grids, and the rule lives inside a @media block, so the raw text before
    // the last "{" also carries the media query)
    let dishName = null;
    const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const rule of cssNoComments.split('}')) {
        const idx = rule.lastIndexOf('{');
        if (idx < 0) continue;
        const sel = rule.slice(0, idx);
        const body = rule.slice(idx + 1);
        const parts = sel.split(',').map(s => s.trim().replace(/\s+/g, ' '));
        if (parts.includes('.dish-info h4')) { dishName = body; break; }
    }
    assert.ok(dishName, 'no phone rule for .dish-info h4');
    assert.ok(!/white-space:\s*nowrap/.test(dishName), '.dish-info h4 is nowrap on a phone (the dish name is cut to one line)');
    assert.ok(/-webkit-line-clamp:\s*2/.test(dishName), '.dish-info h4 must clamp to two lines on a phone');
    ok('.dish-info h4 wraps to two lines on a phone (no dish name is cut)');
    // and the catalog card carries the full name for hover / the long-press
    const catalog = read('Admin/js/features/catalog.js');
    assert.ok(/<h4 class="mb-8" title="\$\{escapeHtml\(d\.name/.test(catalog),
        'the catalog dish card must carry the full name in a title attribute');
    ok('the catalog dish card carries the full name in a title attribute');

    // ---- 6d. the Customers row checkbox is not stretched ----------------
    // `#tab-customers input { width: 120px !important }` (meant for the text
    // fields) also hit the row-selection checkbox: at 320px it overflowed its
    // 30px cell and painted OVER the customer's name button, so tapping the
    // name opened nothing. The rule must exclude checkboxes/radios.
    const custInputRule = css.match(/#tab-customers input[^{]*\{[^}]*\}/);
    assert.ok(custInputRule, 'no phone rule for the Customers tab inputs');
    assert.ok(/not\(\[type=["']?checkbox["']?\]\)/.test(custInputRule[0]),
        'the Customers input width rule must exclude the row checkbox: ' + custInputRule[0].slice(0, 80));
    assert.ok(!/#tab-customers input\s*\{[^}]*width:\s*120px/.test(css),
        'a bare "#tab-customers input" width rule stretches the row checkbox over the name button');
    ok('the Customers row checkbox keeps its own size (it no longer covers the name)');

    // ---- 6e. the demo banner never blocks a tap on a phone -------------
    // The banner is a fixed overlay on a desktop (z 9000). On a phone it
    // sat over a dashboard card, the Promotions search field, the Settings
    // GSTIN box and the live-tracker link: those controls could not be
    // tapped at all, and the Exit button swallowed taps aimed at a control.
    // On a phone the banner is IN THE FLOW (at the top of <main>), so it
    // scrolls with the page and can never cover anything.
    const demo = read('Admin/js/demo-mode.js');
    assert.ok(/matchMedia\('\(max-width:768px\)'\)\.matches/.test(demo),
        'the demo banner must know whether it is on a phone');
    assert.ok(/document\.querySelector\('main\.main'\)/.test(demo),
        'the phone demo banner must be placed in the CONTENT PANE (main.main), ' +
        'not the outer layout <main> - the content pane is the one with the ' +
        'padding that clears the fixed mobile header');
    const phoneBlock = demo.split('@media (max-width:768px)')[1] || '';
    assert.ok(/position:\s*static/.test(phoneBlock), 'the phone demo banner must not be a fixed overlay');
    assert.ok(/pointer-events:\s*none/.test(phoneBlock), 'the phone demo banner must not intercept taps');
    assert.ok(/dmb-exit[^{]*\{[^}]*pointer-events:\s*auto/.test(phoneBlock), 'the demo Exit button must stay tappable');
    ok('the demo banner is in the flow on a phone (it can never cover a control)');

    // ---- 6f. the bottom-nav clearance lives on the PANE ------------------
    // .main is a fixed-height, overflow:visible box. A pane TALLER than the
    // box escapes it, so a padding-bottom on .main stayed at the BOX bottom -
    // 100px ABOVE the real end of the content. The last row of the Discounts
    // / Loyalty / Riders tabs therefore ended UNDER the fixed nav: at 320px
    // the last Discounts row's edit/delete buttons sat at 639-683px with the
    // nav at 655px, so their CENTRE was on the nav and a tap hit the nav
    // instead of the button (found by the overlap sweep, 2026-11-30).
    const mainRule = css.match(/\.main\s*\{[^}]*\}/);
    assert.ok(mainRule, 'no phone rule for .main');
    assert.ok(!/padding-bottom:\s*calc\(var\(--bottom-nav-height\)/.test(mainRule[0]),
        'the bottom-nav clearance must not sit on .main - a pane that overflows the box escapes it');
    assert.ok(/\.tab-content:not\(#tab-chat\):not\(#tab-walkin\)\s*\{[^}]*padding-bottom:\s*calc\(var\(--bottom-nav-height\)/.test(css),
        'the bottom-nav clearance must live on the pane that actually overflows');
    assert.ok(/body\.pos-immersion-active \.tab-content\s*\{[^}]*padding-bottom:\s*0/.test(css),
        'the POS immersion mode hides the nav, so its pane must not keep the clearance');
    ok('the bottom-nav clearance lives on the overflowing pane, not on .main');

    // ---- 6g. a browser that cannot push never reaches the SDK ----------
    // getMessaging() SUCCEEDS in a browser without PushManager and the SDK's
    // own support check then rejects as an UNHANDLED promise
    // ("messaging/unsupported-browser") - an uncaught error on every page
    // load in iOS Safari / an in-app webview / WebKit. It was found by a
    // mobile-agent run on 2026-11-30.
    const fcm = read('Admin/js/fcm-init.js');
    assert.ok(/import \{ isPushSupported \} from '\.\.\/\.\.\/shared\/fcm-support\.js'/.test(fcm),
        'the Admin must import the shared push-support guard');
    assert.ok(fcm.indexOf('isPushSupported()') < fcm.indexOf('getMessaging(app)'),
        'the Admin must check push support BEFORE asking the SDK for a Messaging instance');
    ok('the Admin never asks the Messaging SDK in a browser that cannot push');

    // ---- 7. the reports race fix ---------------------------------------
    const am = read('Admin/js/features/analytics-mobile.js');
    assert.ok(/const customers = _customersCache \|\| \{\}/.test(am),
        'the mobile analytics render must snapshot the customer cache (leaving the tab nulled it mid-render)');
    ok('the reports tab no longer races its own cleanup');

    // ---- 8. the shell version is bumped and in sync ---------------------
    const cssVer = (html.match(/mobile-overrides\.css\?v=([\d.]+)/) || [])[1];
    const swCssVer = (sw.match(/mobile-overrides\.css\?v=([\d.]+)/) || [])[1];
    assert.ok(cssVer, 'index.html does not version mobile-overrides.css');
    assert.equal(swCssVer, cssVer, 'index.html and sw.js disagree on the mobile-overrides.css version (' + cssVer + ' vs ' + swCssVer + ')');
    ok('index.html and sw.js agree on mobile-overrides.css?v=' + cssVer);
    const shell = (sw.match(/CACHE_NAME\s*=\s*'foodhubbie-erp-shell-v([\d.]+)'/) || [])[1];
    assert.ok(shell, 'no Admin shell cache name in sw.js');
    assert.ok(compareVersion(shell, '5.12.87') >= 0, 'the Admin shell cache was not bumped (still v' + shell + '); every Admin CSS/JS change needs a bump');
    ok('the Admin shell cache is bumped (v' + shell + ')');

    console.log('\nadmin-mobile-legibility: ' + checks + ' checks passed');
})().catch((e) => { console.error('\nFAILED: ' + e.message); process.exit(1); });

function compareVersion(a, b) {
    const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const d = (pa[i] || 0) - (pb[i] || 0);
        if (d) return d;
    }
    return 0;
}
