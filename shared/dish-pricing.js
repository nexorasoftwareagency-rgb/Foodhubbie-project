/**
 * FoodHubbie ERP | DISH PRICING (pure — no imports, runnable in node or browser)
 * Single source of truth for what a dish is QUOTED at and which size the
 * customise sheet opens on. Consumed by:
 *   menu/js/ui.js        (the price on the dish card the customer sees)
 *   menu/js/app.js       (QR / customer-app customise sheet)
 *   menu/js/delivery.js  (WhatsApp delivery webview customise sheet)
 *   Admin/js/features/pos.js (the walk-in POS tile — the same contract)
 *
 * The contract, one rule on every surface:
 *   A dish with size variants is quoted FROM its cheapest variant, and the
 *   customise sheet opens on that same variant. The Admin POS tile already
 *   worked this way ("the tile and the default charge must never disagree",
 *   2026-11-19); the customer app opened on the FIRST variant instead, so a
 *   card that said ₹69 jumped to ₹119 the moment the customer tapped the
 *   dish. One function now decides both numbers, so they cannot drift.
 *
 * A dish without variants keeps its flat price. Nothing here changes what the
 * customer is charged for a size they PICK — the bot re-prices the order from
 * the catalog either way (bot/order-pricing.js); this is only about what the
 * customer is told before they pick.
 *
 * menu/shared/dish-pricing.js must stay byte-identical to this file
 * (tools/check-shared-twins.cjs guards it).
 */

/**
 * The size variants of a dish as {label, price} pairs.
 *
 * @param {Object|Array} sizes  {Small: 69, Medium: 119} or [{label, price}]
 * @param {number} defaultPrice used when a variant carries no price of its own
 * @returns {Array<{label: string, price: number}>}
 */
export function normalizeSizes(sizes, defaultPrice) {
    const fallback = Number(defaultPrice) || 0;
    if (!sizes) return [{ label: 'Regular', price: fallback }];
    if (Array.isArray(sizes)) {
        return sizes.map(s => ({ label: s && s.label, price: Number(s && s.price) || fallback }));
    }
    return Object.entries(sizes).map(([label, price]) => ({
        label,
        price: typeof price === 'number' ? price : (Number(price && price.price) || fallback),
    }));
}

/**
 * The variant the customise sheet opens on: the CHEAPEST one with a usable
 * price. Falls back to the first variant when none of them carries a price.
 *
 * @param {Array<{label: string, price: number}>} sizes
 * @returns {{label: string, price: number}|null}
 */
export function defaultSize(sizes) {
    const list = Array.isArray(sizes) ? sizes : [];
    let best = null;
    for (const s of list) {
        const p = Number(s && s.price);
        if (!Number.isFinite(p) || p <= 0) continue;
        if (!best || p < Number(best.price)) best = s;
    }
    return best || list[0] || null;
}

/** True when the dish has size variants at all (the "from ₹X" case). */
export function hasSizeVariants(dish) {
    const sizes = dish && dish.sizes;
    if (!sizes) return false;
    if (Array.isArray(sizes)) return sizes.length > 0;
    return Object.keys(sizes).length > 0;
}

/**
 * The price a dish card quotes: the cheapest variant when the dish has any,
 * otherwise the flat price. This is the number the customer sees BEFORE they
 * choose, so it must be the number the customise sheet starts on.
 *
 * @param {{price?: number, sizes?: Object|Array}} dish
 * @returns {number}
 */
export function dishPrice(dish) {
    if (!dish) return 0;
    const flat = Number(dish.price) || 0;
    const sizes = normalizeSizes(dish.sizes, flat);
    const best = defaultSize(sizes);
    const quoted = best ? (Number(best.price) || 0) : 0;
    return quoted > 0 ? quoted : flat;
}

/**
 * The unit price of a customise-sheet line: the chosen size + the chosen
 * add-ons. This is the number the sheet QUOTES and the number the cart line
 * CHARGES, so both surfaces (the app shell and the delivery webview) call
 * this one function and can never disagree.
 *
 * @param {number} sizePrice     the chosen size's price
 * @param {Array<{name?: string, price?: number}>} addons  the dish's add-on table
 * @param {number[]} selectedIdxs indexes into `addons` that the customer picked
 * @returns {number}
 */
export function customizeUnitPrice(sizePrice, addons = [], selectedIdxs = []) {
    const table = Array.isArray(addons) ? addons : [];
    const picked = Array.isArray(selectedIdxs) ? selectedIdxs : [];
    const addonsTotal = picked.reduce((sum, i) => sum + (Number(table[i] && table[i].price) || 0), 0);
    return (Number(sizePrice) || 0) + addonsTotal;
}

// check: node shared/dish-pricing.js
if (typeof process !== 'undefined' && process.argv?.[1]?.includes('dish-pricing')) {
    import('node:assert').then(({ default: assert }) => {
        // the live catalog shape: price = base, sizes = {Medium, Small}
        const pizza = { name: 'Cheese Pizza', price: 69, sizes: { Medium: 119, Small: 69 } };
        assert.strictEqual(dishPrice(pizza), 69, 'card quotes the cheapest size');
        assert.strictEqual(defaultSize(normalizeSizes(pizza.sizes, pizza.price)).label, 'Small',
            'sheet opens on the cheapest size, not the first one');
        assert.strictEqual(normalizeSizes(pizza.sizes, pizza.price).length, 2, 'both variants listed');

        // a base price that is NOT the cheapest must not be the advertised one
        const odd = { price: 100, sizes: { Small: 69, Medium: 119 } };
        assert.strictEqual(dishPrice(odd), 69, 'the from-price is the cheapest variant');

        // a flat dish keeps its price
        assert.strictEqual(dishPrice({ price: 199 }), 199, 'no variants → flat price');
        assert.strictEqual(dishPrice({ price: 199, sizes: {} }), 199, 'empty sizes → flat price');
        assert.strictEqual(dishPrice({ price: 199, sizes: [] }), 199, 'empty variant list → flat price');

        // arrays of variants, and variants that carry their price as an object
        assert.strictEqual(dishPrice({ price: 99, sizes: [{ label: '5 Piece', price: 99 }, { label: '10 Piece', price: 199 }] }), 99);
        assert.strictEqual(dishPrice({ price: 99, sizes: { Small: { price: 69 }, Large: { price: 119 } } }), 69,
            'a variant price may be an object');

        // hostile / degenerate input never yields NaN
        assert.strictEqual(dishPrice(null), 0);
        assert.strictEqual(dishPrice({}), 0);
        assert.strictEqual(dishPrice({ price: '69', sizes: { Small: '69' } }), 69, 'string money coerced');
        assert.strictEqual(dishPrice({ price: 69, sizes: { Small: 0 } }), 69, 'a zero-price variant never wins');
        assert.strictEqual(defaultSize([]), null, 'no variants → no default');
        assert.strictEqual(defaultSize([{ label: 'Regular', price: 0 }]).label, 'Regular', 'still shows something');

        // the variant table keeps every variant, in the authored order
        assert.deepStrictEqual(
            normalizeSizes({ Medium: 119, Small: 69 }, 69).map(s => s.label),
            ['Medium', 'Small'],
            'display order is the authored order — only the DEFAULT changes');

        // the customise-sheet unit price: the size + the picked add-ons
        const addons = [{ name: 'Extra Cheese', price: 30 }, { name: 'Olives', price: 20 }];
        assert.strictEqual(customizeUnitPrice(69, addons, []), 69, 'no add-on → the size price');
        assert.strictEqual(customizeUnitPrice(69, addons, [0]), 99, 'one add-on → size + add-on');
        assert.strictEqual(customizeUnitPrice(69, addons, [0, 1]), 119, 'two add-ons → size + both');
        assert.strictEqual(customizeUnitPrice(69, addons, [5]), 69, 'an out-of-range index adds nothing');
        assert.strictEqual(customizeUnitPrice(69, null, null), 69, 'no add-on table is not a crash');
        assert.strictEqual(customizeUnitPrice('69', addons, [0]), 99, 'string money coerced');
        assert.strictEqual(customizeUnitPrice(undefined, addons, [1]), 20, 'a missing size price is 0');

        console.log('dish-pricing OK');
    }).catch(e => { console.error(e); process.exit(1); });
}
