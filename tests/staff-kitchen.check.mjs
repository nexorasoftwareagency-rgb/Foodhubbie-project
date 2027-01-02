import assert from 'node:assert/strict';
import { kitchenQueue, kitchenReviewKey } from '../Admin/js/kitchen-queue.js';
const now = Date.UTC(2026,11,30,10), cutoff = now - 43200000;
const old = { status:'Ready', createdAt:cutoff };
const orders = {
    recent:{...old, createdAt:cutoff+1}, old, missing:{status:'Placed'},
    resumed:{...old, confirmedAt:new Date(now-60000).toISOString()},
    table:{...old, tableId:'t',sessionId:'a'}, expired:{...old,tableId:'t',sessionId:'b'},
    done:{status:'Delivered',createdAt:now}, cancelled:{status:'Cancelled',createdAt:now},
    pending:{status:'Pending',createdAt:now}, confirmed:{status:'Confirmed',timestamp:now/1000}
};
const before = structuredClone(orders);
const { active,review } = kitchenQueue(orders,{}, {a:{status:'active'},b:{status:'active',expiresAt:now-1}},now);
assert.deepEqual(active.map(o=>o.id).sort(),['confirmed','recent','resumed','table']);
assert.deepEqual(review.map(o=>o.id).sort(),['expired','missing','old']);
assert.deepEqual(orders,before);
console.log('Kitchen age, activity, session, final status and non-mutation checks passed');

const cleared = Object.fromEntries(review.map(o=>[o.id,kitchenReviewKey(o)]));
const after = kitchenQueue(orders,{}, {a:{status:'active'},b:{status:'active',expiresAt:now-1}},now,cleared);
assert.deepEqual(after.review,[]);
assert.deepEqual(after.active,active);
assert.deepEqual(orders,before);
assert.deepEqual(kitchenQueue({old}, {}, {}, now, {}).review.map(o=>o.id), ['old']);
assert.deepEqual(kitchenQueue({old:{...old,status:'Confirmed'}},{},{},now,cleared).review.map(o=>o.id),['old']);
assert.deepEqual(kitchenQueue({old:{...old,readyAt:now}},{},{},now,cleared).active.map(o=>o.id),['old']);
assert.deepEqual(kitchenQueue({expired:orders.expired},{},{b:{status:'active'}},now,cleared).active.map(o=>o.id),['expired']);
