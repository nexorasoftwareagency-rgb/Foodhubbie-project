/**
 * tests/loyalty-coupons.check.mjs
 * Phase 0 test scaffold: Loyalty + Coupons logic verification.
 * Runs against pure modules only (no Firebase, no network).
 * Usage: node tests/loyalty-coupons.check.mjs
 */

import assert from 'node:assert/strict';

let passed = 0;
let failed = 0;

function check(name, fn) {
    try {
        fn();
        passed++;
        console.log(`  ✅ ${name}`);
    } catch (e) {
        failed++;
        console.error(`  ❌ ${name}: ${e.message}`);
    }
}

// ── 1. Loyalty math (shared/loyalty-math.js) ──────────────────────

import {
    computeEarnBase,
    computeEarnPoints,
    tierForPoints,
    computeTenderPaise,
    distributeBillDiscountPaise,
    round2,
} from '../shared/loyalty-math.js';

console.log('\nLoyalty math:');
check('computeEarnBase: subtotal − discount', () => {
    assert.strictEqual(computeEarnBase({ subtotal: 500, discount: 50 }), 450);
});
check('computeEarnBase: legacy total fallback', () => {
    assert.strictEqual(computeEarnBase({ total: 525 }), 525);
});
check('computeEarnBase: never negative', () => {
    assert.strictEqual(computeEarnBase({ subtotal: 300, discount: 400 }), 0);
});
check('computeEarnPoints: two-stage floor', () => {
    assert.strictEqual(computeEarnPoints(500, 2000, 1), 25);
    assert.strictEqual(computeEarnPoints(500, 2000, 1.5), 37);
});
check('tierForPoints: inclusive thresholds', () => {
    const tiers = {
        bronze: { min: 0, multiplier: 1 },
        silver: { min: 1000, multiplier: 1.25 },
        gold: { min: 5000, multiplier: 1.5 },
    };
    assert.strictEqual(tierForPoints(0, tiers), 'bronze');
    assert.strictEqual(tierForPoints(1000, tiers), 'silver');
    assert.strictEqual(tierForPoints(4999, tiers), 'silver');
    assert.strictEqual(tierForPoints(5000, tiers), 'gold');
});
check('computeTenderPaise: R10 cap beats balance', () => {
    assert.strictEqual(
        computeTenderPaise({ points: 500, redeemValuePaisePerPoint: 100, totalDuePaise: 50000, subtotalPaise: 29900, maxRedeemPercentOfOrder: 10 }),
        2990
    );
});
check('computeTenderPaise: below min spend → 0', () => {
    assert.strictEqual(
        computeTenderPaise({ points: 500, redeemValuePaisePerPoint: 100, totalDuePaise: 8000, minSpendAfterRedemptionPaise: 10000 }),
        0
    );
});
check('distributeBillDiscountPaise: exact sum', () => {
    const shares = distributeBillDiscountPaise(100, [500, 300, 200]);
    assert.strictEqual(shares.reduce((s, x) => s + x, 0), 10000);
});

// ── 2. Coupon rules (shared/discount-rules.js) ────────────────────

import {
    couponStatus,
    discountAllowsChannel,
    inSchedule,
    COUPON_STATUS_TEXT,
} from '../shared/discount-rules.js';

const baseCoupon = {
    id: 'WELCOME50',
    couponCode: 'WELCOME50',
    name: 'Welcome 50',
    channel: 'app',
    enabled: true,
    stats: { usedCount: 0 },
};

console.log('\nCoupon rules:');
check('couponStatus: valid when all conditions met', () => {
    const d = { ...baseCoupon, startsAt: null, endsAt: 0, globalLimit: 100 };
    assert.strictEqual(couponStatus(d, Date.now()), 'valid');
});
check('couponStatus: limit_reached when globalLimit exhausted', () => {
    const d = { ...baseCoupon, startsAt: null, endsAt: 0, globalLimit: 100, stats: { usedCount: 100 } };
    assert.strictEqual(couponStatus(d, Date.now()), 'limit_reached');
});
check('couponStatus: not_in_window outside schedule', () => {
    // Sunday 14:00 IST, coupon only valid Mon–Fri
    const now = new Date('2026-12-20T14:00:00+05:30').getTime();
    const d = {
        ...baseCoupon,
        startsAt: null,
        endsAt: 0,
        globalLimit: 100,
        daysOfWeek: [1, 2, 3, 4, 5],
        startTime: '10:00',
        endTime: '22:00',
    };
    assert.strictEqual(couponStatus(d, now), 'not_in_window');
});
check('couponStatus: expired when past endsAt', () => {
    const d = { ...baseCoupon, startsAt: null, endsAt: Date.now() - 86400000, globalLimit: 100 };
    assert.strictEqual(couponStatus(d, Date.now()), 'expired');
});
check('couponStatus: disabled when enabled=false', () => {
    const d = { ...baseCoupon, enabled: false, startsAt: null, endsAt: 0, globalLimit: 100 };
    assert.strictEqual(couponStatus(d, Date.now()), 'disabled');
});
check('discountAllowsChannel: app channel matches', () => {
    assert.strictEqual(discountAllowsChannel({ channel: 'app' }, 'app'), true);
    assert.strictEqual(discountAllowsChannel({ channel: 'whatsapp' }, 'app'), false);
});
check('discountAllowsChannel: pos covers table', () => {
    assert.strictEqual(discountAllowsChannel({ channel: 'pos' }, 'table'), true);
});
check('inSchedule: unscheduled = always', () => {
    assert.strictEqual(inSchedule({ daysOfWeek: [], startTime: null, endTime: null }, new Date()), true);
});
check('COUPON_STATUS_TEXT has all statuses', () => {
    assert.ok(COUPON_STATUS_TEXT.valid === undefined, 'valid has no text (it is valid)');
    assert.strictEqual(typeof COUPON_STATUS_TEXT.limit_reached, 'string');
    assert.strictEqual(typeof COUPON_STATUS_TEXT.expired, 'string');
    assert.strictEqual(typeof COUPON_STATUS_TEXT.not_in_window, 'string');
});

// ── Summary ───────────────────────────────────────────────────────

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);