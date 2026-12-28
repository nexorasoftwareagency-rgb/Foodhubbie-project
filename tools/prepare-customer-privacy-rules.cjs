#!/usr/bin/env node
// Prepare a minimal customer privacy patch from the currently deployed RTDB rules.
// Work on a fresh authorized export; the Firebase deploy replaces the whole rules document.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const [src, dest] = process.argv.slice(2);
if (process.argv.length !== 4) throw Error('Usage: node tools/prepare-customer-privacy-rules.cjs <current-rules.json> <candidate-rules.json>');
const before = JSON.parse(fs.readFileSync(src, 'utf8'));
const next = structuredClone(before);
const customers = next.rules.businesses['$businessId'].outlets['$outletId'].customers;
const phone = customers.$phone;
assert.equal(phone['.read'], 'auth != null', 'Rebase: existing customer rule does not match the expected baseline');
assert.match(phone.devices.$uid['.read'], /auth\.uid == \$uid/);
for (const key of ['app','orders','ratings','rewards','loyalty','link']) assert.match(phone[key]['.read'], /devices.*auth.uid/);
delete phone['.read'];
for (const key of ['claimedCoupons','discountUsage']) {
    assert(!Object.hasOwn(phone, key), 'Rebase: an existing permission needs manual review at '+key);
    const read = { ".read": phone.rewards[".read"] };
    phone[key] = key === "discountUsage" ? { "$couponId": read } : read;
}
const inverse = structuredClone(next);
const reversePhone = inverse.rules.businesses['$businessId'].outlets['$outletId'].customers.$phone;
reversePhone['.read'] = 'auth != null';
delete reversePhone.claimedCoupons;
delete reversePhone.discountUsage;
assert.deepEqual(inverse, before, 'Exactly one broad read removed and two scoped reads added');
fs.writeFileSync(dest, JSON.stringify(next, null, 2)+'\n', {flag:'wx'});
console.log('Customer privacy overlay ready; all other rules unchanged.');
