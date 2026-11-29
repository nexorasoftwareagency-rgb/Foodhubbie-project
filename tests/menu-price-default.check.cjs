// What a dish is QUOTED at, and which size the customise sheet opens on.
// Run: node tests/menu-price-default.check.cjs
//
// The bug this guards (found while triaging the mobile-agent-testers runs):
//   the customer app opened the customise sheet on the FIRST size variant
//   while the dish card quoted the flat/base price. A card that said ₹69
//   jumped to ₹119 the moment the customer tapped the dish — the sheet
//   preselected "Medium" while the card promised "Small". The Admin POS tile
//   already had the right contract ("the tile and the default charge must
//   never disagree", 2026-11-19); the customer app did not.
//
// The fix puts both numbers behind shared/dish-pricing.js, so the card price,
// the sheet default and the POS tile can never drift apart again.
//
// Also guarded here: every text field in the menu is 16px or larger (iOS
// Safari zooms the page on a smaller field and leaves the customer zoomed
// into a broken layout), and the dish card text is readable on a phone.
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

let checks = 0;
const ok = (msg) => { checks++; console.log('  ok  ' + msg); };

(async () => {
    // ---- 1. the shared module's contract ----------------------------------
    const dp = await import(pathToFileURL(path.join(ROOT, 'shared/dish-pricing.js')).href);
    const { normalizeSizes, defaultSize, dishPrice, hasSizeVariants } = dp;

    const pizza = { price: 69, sizes: { Medium: 119, Small: 69 } };
    assert.equal(dishPrice(pizza), 69); ok('the card quotes the cheapest size');
    assert.equal(defaultSize(normalizeSizes(pizza.sizes, pizza.price)).label, 'Small');
    ok('the sheet opens on the cheapest size, not the first one');
    assert.equal(dishPrice({ price: 199 }), 199); ok('a flat dish keeps its price');
    assert.equal(dishPrice({ price: 100, sizes: { Small: 69 } }), 69);
    ok('a base price above the cheapest size never wins');
    assert.equal(dishPrice({ price: 69, sizes: { Small: 0 } }), 69);
    ok('a zero-price variant never wins');
    assert.equal(dishPrice(null), 0); ok('no dish → no price (never NaN)');
    assert.equal(hasSizeVariants(pizza), true); ok('size variants are detected');
    assert.equal(hasSizeVariants({ price: 10 }), false); ok('a flat dish has no variants');
    ok('the shared module is pure and importable');

    // ---- 2. the menu card quotes the shared price --------------------------
    const ui = read('menu/js/ui.js');
    assert.ok(ui.includes("import { dishPrice } from '../shared/dish-pricing.js'"));
    ok('menu/js/ui.js imports the shared price helper');
    assert.ok(/const price = dishPrice\(d\)/.test(ui), 'the dish card computes the price via dishPrice(d)');
    assert.ok(ui.includes('${fmtMoney(price)}'), 'the price chip renders that number');
    assert.ok(!/fmtMoney\(d\.price\)/.test(ui), 'the card never renders the raw base price again');
    ok('the dish card price comes from the shared helper');

    // ---- 3. both customise sheets open on the shared default ---------------
    for (const file of ['menu/js/app.js', 'menu/js/delivery.js']) {
        const src = read(file);
        assert.ok(/import \{[^}]*normalizeSizes[^}]*defaultSize[^}]*\} from '\.\.\/shared\/dish-pricing\.js'/.test(src),
            file + ' imports the shared size helpers');
        assert.ok(/M\.draftSize = defaultSize\(sizes\)/.test(src), file + ' opens on the shared default size');
        assert.ok(!/M\.draftSize = sizes\[0\]/.test(src), file + ' never opens on the first variant');
        assert.ok(!/function _normalizeSizes/.test(src), file + ' has no private copy of the size normaliser');
        ok(file + ' opens the customise sheet on the cheapest size');
    }

    // ---- 4. the Admin POS tile uses the same helper ------------------------
    const pos = read('Admin/js/features/pos.js');
    assert.ok(pos.includes("import { dishPrice, hasSizeVariants } from '../../shared/dish-pricing.js'"));
    assert.ok(/return \{ price: dishPrice\(dish\), from: hasSizeVariants\(dish\) \};/.test(pos),
        'posPriceInfo delegates to the shared helper');
    ok('the Admin POS tile quotes the same number as the customer app');

    // ---- 4b. the combo cross-sell adds the CHEAPEST size -------------------
    // A cross-sell used to go into the cart as size "Regular", which the
    // server re-prices to the LARGEST tier for a sized dish — the customer
    // was quoted ₹69 and charged ₹119.
    for (const file of ['menu/js/app.js', 'menu/js/delivery.js']) {
        const src = read(file);
        assert.ok(!/size: 'Regular'[^}]*unitPrice: Number\(p\)/.test(src),
            file + ' never adds a sized dish as "Regular" at the base price');
    }
    ok('no menu surface adds a sized dish as "Regular" at the base price');

    const appSrc = read('menu/js/app.js');
    assert.ok(/const s = defaultSize\(normalizeSizes\(dish\.sizes, dish\.price\)\)/.test(appSrc),
        'the cross-sell add uses the shared cheapest size');
    assert.ok(/size: s\.label/.test(appSrc), 'the cross-sell line carries that size label');
    ok('the combo cross-sell adds the dish at the size the customer was shown');

    // The COMBO base price keeps its own rule ("dish.price else the first
    // tier") — it must stay identical to the bot's comboBase(), or an honest
    // combo would be re-priced.
    for (const file of ['menu/js/app.js', 'menu/js/delivery.js']) {
        const src = read(file);
        assert.ok(/dish\.price \?\? \(dish\.sizes \? Object\.values\(dish\.sizes\)\[0\] : 0\)/.test(src),
            file + ' keeps the combo base-price rule');
    }
    const pricing = read('bot/order-pricing.js');
    assert.ok(/function comboBase/.test(pricing) && /entries\[0\]\.price/.test(pricing),
        'the bot comboBase keeps the same rule');
    assert.ok(/const hit = entries\.find\(e => normText\(e\.label\) === want\)/.test(pricing),
        'the bot re-prices a KNOWN size label to that tier');
    assert.ok(/return Math\.max\(\.\.\.entries\.map\(e => e\.price\)\)/.test(pricing),
        'an unknown size still falls back to the largest tier (the anti-tamper rule)');
    ok('the server charges the size the customer picked');

    // ---- 5. the menu copy is byte-identical to the canon --------------------
    assert.equal(read('shared/dish-pricing.js'), read('menu/shared/dish-pricing.js'));
    ok('shared/dish-pricing.js and menu/shared/dish-pricing.js are byte-identical');
    const twins = read('tools/check-shared-twins.cjs');
    assert.ok(twins.includes("['shared/dish-pricing.js', 'menu/shared/dish-pricing.js']"),
        'the twins guard knows about the new pair');
    ok('the twins guard covers the new pair');

    // ---- 6. every text field in the menu is 16px or larger -----------------
    const css = read('menu/css/app.css');
    // A rule that targets an input/textarea ELEMENT must not set a font-size
    // below 16px: iOS Safari zooms the page on a smaller field and leaves the
    // customer zoomed into a half-layout.
    const offenders = [];
    for (const rule of css.split('}')) {
        const sel = rule.split('{')[0];
        if (!/(^|[\s>+~])(input|textarea)\b/.test(sel)) continue;
        if (/checkbox|radio|toggle/.test(sel)) continue;      // switches and boxes keep their own size
        const fs2 = rule.match(/font-size:\s*(\d+(?:\.\d+)?)px/);
        if (fs2 && Number(fs2[1]) < 16) offenders.push(sel.trim() + ' -> ' + fs2[1] + 'px');
    }
    assert.deepEqual(offenders, [], 'text fields under 16px: ' + offenders.join(', '));
    ok('no text field in the menu is under 16px (iOS never zooms the page)');

    // The fields that are styled through a CLASS (not an element selector) —
    // each one the customer types into on a phone.
    const ruleFontSize = (selector) => {
        // match the selector as a RULE (`.promo-input{`), not as a prefix of
        // another selector (`.promo-input-wrap{`)
        const m = css.match(new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}'));
        assert.ok(m, 'no CSS rule for ' + selector);
        const fs2 = m[1].match(/font-size:\s*(\d+(?:\.\d+)?)px/);
        return Number(fs2 ? fs2[1] : 0);
    };
    for (const selector of ['.signin-input', '.onb-input', '.promo-input', '.search-input-group',
        '.special-instructions', '.form-group-mini input', '.form-group-mini textarea',
        '.discount-input-row input', '.search-input-wrap input']) {
        const size = ruleFontSize(selector);
        assert.ok(size >= 16, selector + ' is ' + size + 'px — iOS zooms the page on focus');
        ok(selector + ' is ' + size + 'px');
    }

    // ---- 7. the dish card is readable on a phone ---------------------------
    const card = css.split('.dish-card-name{')[1]?.split('}')[0] || '';
    const priceChip = css.split('.price-chip{')[1]?.split('}')[0] || '';
    const category = css.split('.dish-card-category{')[1]?.split('}')[0] || '';
    const px = (block) => Number((block.match(/font-size:\s*(\d+(?:\.\d+)?)px/) || [])[1] || 0);
    assert.ok(px(card) >= 13, 'dish name ≥13px (got ' + px(card) + ')');
    assert.ok(px(priceChip) >= 12, 'price chip ≥12px (got ' + px(priceChip) + ')');
    assert.ok(px(category) >= 11, 'category label ≥11px (got ' + px(category) + ')');
    ok('the dish card text is readable on a phone');

    // ---- 8. the service workers know about the change ----------------------
    const msw = read('menu/sw.js');
    assert.ok(msw.includes("'./shared/dish-pricing.js'"), 'the menu SW precaches the new module');
    assert.ok(/menu-shell-v6[7-9]|menu-shell-v[7-9]\d/.test(msw), 'the menu SW cache was bumped');
    ok('the menu service worker ships the new module');
    const asw = read('Admin/sw.js');
    assert.ok(!asw.includes('foodhubbie-erp-shell-v5.12.81'), 'the Admin SW cache was bumped for the POS change');
    ok('the Admin service worker cache was bumped');

    console.log(`\nmenu-price-default: ${checks} checks passed`);
})().catch((e) => {
    console.error('\nFAILED:', e && e.message ? e.message : e);
    process.exit(1);
});
