// Static guard: the customer app's legibility + tap-target floors.
// Run: node tests/menu-mobile-legibility.check.cjs
//
// The phone-testers sweep (a deterministic stand-in for the AI phone agents,
// which are blocked on an empty OpenRouter balance) found the menu app
// rendering readable text as small as 9px and a tap target 17px wide:
//   - 58 CSS rules below the 12px legibility floor (labels, hints, badges,
//     status pills, nav labels, tracking steps)
//   - two inline font-size:11.5px paragraphs in index.html
//   - the "Go" button on the app-link card was 17x45px (WCAG 2.5.8 wants
//     24x24 CSS px minimum)
//   - the dish search field was 21px tall
//
// The floor is the same one the Admin mobile pass set (batch 25): nothing
// readable on a phone is smaller than 12px, and no control is smaller than
// the WCAG 2.5.8 minimum of 24x24 CSS px.
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

let checks = 0;
const ok = (msg) => { checks++; console.log('  ok  ' + msg); };

(async () => {
    const css = read('menu/css/app.css');

    // ---- 1. no CSS rule renders text below 12px ----------------------------
    const offenders = [];
    for (const rule of css.split('}')) {
        const sel = rule.split('{')[0].trim();
        if (!sel) continue;
        if (/checkbox|radio|toggle|switch/i.test(sel)) continue;   // a switch paints its own size
        const m = rule.match(/font-size:\s*(\d+(?:\.\d+)?)px/);
        if (m && Number(m[1]) < 12) offenders.push(sel.replace(/\s+/g, ' ').slice(0, 60) + ' -> ' + m[1] + 'px');
    }
    assert.deepEqual(offenders, [], 'menu CSS still renders text under 12px: ' + offenders.join(', '));
    ok('no menu CSS rule renders text under 12px');

    // ---- 2. no inline font-size below 12px in the menu HTML or the JS
    //         templates (most of the app's text is rendered from JS) ------
    const inlineScan = (label, text, where) => {
        const bad = [];
        text.split('\n').forEach((line, i) => {
            const re = /font-size:\s*(\d+(?:\.\d+)?)px/g;
            let m;
            while ((m = re.exec(line))) if (Number(m[1]) < 12) bad.push(where + ':' + (i + 1) + ' ' + m[1] + 'px');
        });
        assert.deepEqual(bad, [], label + ' has an inline font-size under 12px: ' + bad.join(', '));
        ok(label + ' has no inline font-size under 12px');
    };
    for (const file of ['menu/index.html', 'menu/delivery.html']) {
        inlineScan(file, read(file), file);
    }
    for (const file of fs.readdirSync(path.join(ROOT, 'menu', 'js'))) {
        if (!file.endsWith('.js')) continue;
        inlineScan('menu/js/' + file, read('menu/js/' + file), 'menu/js/' + file);
    }

    // ---- 3. the count pills are big enough for their 12px digit -----------
    const badge = (sel) => {
        const m = css.match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}'));
        assert.ok(m, 'no CSS rule for ' + sel);
        return m[1];
    };
    for (const sel of ['.topbar-cart-count', '.bottom-nav-badge', '.hamburger-item .hamburger-badge']) {
        const b = badge(sel);
        const h = Number((b.match(/height:\s*(\d+(?:\.\d+)?)px/) || [])[1] || 0);
        const w = Number((b.match(/min-width:\s*(\d+(?:\.\d+)?)px/) || [])[1] || 0);
        assert.ok(h >= 18, sel + ' is ' + h + 'px tall — a 12px digit needs 18px');
        assert.ok(w >= 18, sel + ' is ' + w + 'px wide');
        ok(sel + ' is ' + w + 'x' + h + 'px');
    }

    // ---- 4. the two controls the sweep found too small --------------------
    const search = badge('.search-input-wrap input');
    assert.ok(/min-height:\s*24px/.test(search), 'the dish search field is at least 24px tall (WCAG 2.5.8)');
    ok('the dish search field meets the 24px tap-target minimum');

    const html = read('menu/index.html');
    assert.ok(/id="btnGoToRestaurantLink"[^>]*min-width:44px/.test(html),
        'the "Go" button is at least 44px wide');
    ok('the "Go" button is 44px wide (it was 17px)');

    // ---- 5. every button class the markup uses is actually styled -------
    // The customer-app screen used .btn-primary / .btn-secondary with NO rule
    // anywhere in the menu stylesheet, so the browser drew its default grey
    // 17px-tall button (the phone agent's screenshot showed a grey "Go").
    for (const sel of ['.btn-primary', '.btn-secondary']) {
        const b = badge(sel);
        const h = Number((b.match(/min-height:\s*(\d+(?:\.\d+)?)px/) || [])[1] || 0);
        assert.ok(h >= 44, sel + ' has no min-height (it rendered as a 17px default button)');
        ok(sel + ' is styled with a ' + h + 'px minimum height');
    }
    // and nothing else in the markup is left to the browser's defaults.
    // A class the JS uses as a HOOK (e.g. `direct-only`, which app.js finds
    // with querySelectorAll to unhide the Orders/Loyalty/Account tabs) is not
    // a missing style — it is a marker.
    const cssClasses = new Set();
    for (const m of css.matchAll(/\.([a-zA-Z][\w-]*)/g)) cssClasses.add(m[1]);
    const jsSrc = fs.readdirSync(path.join(ROOT, 'menu', 'js'))
        .filter((f) => f.endsWith('.js'))
        .map((f) => read('menu/js/' + f)).join('\n');
    const unstyled = [];
    for (const file of ['menu/index.html', 'menu/delivery.html']) {
        const html = read(file);
        // delivery.html carries its own inline <style> block for the location
        // dialog, so its classes are covered by that block, not app.css
        if (file.endsWith('delivery.html')) continue;
        html.split('\n').forEach((line, i) => {
            for (const m of line.matchAll(/class="([^"]+)"/g)) {
                for (const c of m[1].split(/\s+/)) {
                    if (!c || c === 'hidden' || c === 'active') continue;
                    // a class whose element is styled inline carries its own look
                    if (/style="/.test(line)) continue;
                    if (cssClasses.has(c)) continue;
                    if (jsSrc.includes('.' + c)) continue;   // a JS hook
                    unstyled.push(file + ':' + (i + 1) + ' ' + c);
                }
            }
        });
    }
    assert.deepEqual(unstyled, [], 'markup classes with no CSS rule: ' + unstyled.join(', '));
    ok('every class the customer-app markup uses is styled by app.css');

    // ---- 6. the combo discount badge does not collide with the ADD button --
    // The phone agent's own screenshot showed the green "ADD" pill sitting on
    // top of the "₹40 OFF" badge: the badge was bottom-LEFT of a 92px image
    // and the FAB hung off its bottom-RIGHT, so the two overlapped and both
    // became unreadable. The card body already prints the same discount next
    // to the price, so the in-image copy was removed outright.
    for (const file of ['menu/js/app.js', 'menu/js/delivery.js', 'menu/css/app.css']) {
        const src = read(file);
        assert.ok(!src.includes('combo-img-off'), file + ' still renders the duplicate in-image combo discount badge (it overlapped the ADD button)');
    }
    ok('the combo card shows the discount once (no badge over the ADD button)');

    // ---- 7. a dish name is never cut to one line -------------------------
    // The phone sweep found the menu card showing "Spicy Twist Loaded Piz…"
    // and "Crunchy Aloo Tikki Burg…" at 320px: the name was a single line
    // with an ellipsis, so the customer could not tell two dishes apart on
    // the card itself. The name now wraps to two lines (and only two).
    const dishName = badge('.dish-card-name');
    assert.ok(!/white-space:\s*nowrap/.test(dishName), '.dish-card-name is nowrap (the dish name is cut to one line)');
    assert.ok(/-webkit-line-clamp:\s*2/.test(dishName), '.dish-card-name clamps to two lines');
    ok('.dish-card-name wraps to two lines (no dish name is cut on the card)');
    const comboItems = badge('.combo-card-items');
    assert.ok(!/white-space:\s*nowrap/.test(comboItems), '.combo-card-items is nowrap (the combo contents are cut to one line)');
    assert.ok(/-webkit-line-clamp:\s*2/.test(comboItems), '.combo-card-items clamps to two lines');
    ok('.combo-card-items wraps to two lines (the combo contents are readable)');

    // ---- 8. the service worker knows about the CSS change -----------------
    const sw = read('menu/sw.js');
    assert.ok(sw.includes("'./css/app.css'"), 'the menu SW precaches the stylesheet');
    assert.ok(/menu-shell-v(7\d|8\d|9\d|\d{3,})/.test(sw), 'the menu SW cache was bumped (it must be v70 or later)');
    ok('the menu service worker ships the new stylesheet');

    console.log(`\nmenu-mobile-legibility: ${checks} checks passed`);
})().catch((e) => {
    console.error('\nFAILED:', e && e.message ? e.message : e);
    process.exit(1);
});
