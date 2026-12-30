/** Strict evidence helpers. Refuse unverifiable lines instead of inventing a
 * fee from a client subtotal. The existing catalog engine is reused.
 */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
const pricing = require(join(__dirname, '../../vendor/bot/order-pricing.js'));
const loyalty = require(join(__dirname, '../../vendor/shared/loyalty-math.js'));
const normal = (s: any) => String(s ?? '').trim().toLowerCase().replace(/\s+/g,' ');
const list = (x: any) => Array.isArray(x) ? x : Object.values(x || {});
const integerQty = (it: any) => {
  const q = Number(it?.quantity ?? it?.qty);
  if (!Number.isInteger(q) || q < 1 || q > 999) throw new Error('Unverified quantity');
  return q;
};
export function strictPaise(x: any): number {
  if (typeof x !== 'number' || !Number.isFinite(x) || x < 0 || !Number.isSafeInteger(Math.round(x * 100))) throw new Error('Unverified amount');
  return Math.round(x * 100);
}
/** Ignore mutable prices here (server re-prices); retain identity, variant,
 * quantity, combo and add-on names, canonicalized independently of order.
 */
export function itemFingerprint(items: any): string {
  const rows = list(items).map((i: any) => JSON.stringify({
    dish: String(i?.dishId || ''), name: normal(i?.name), size: normal(i?.size),
    qty: integerQty(i), combo: String(i?.comboId || ''),
    addons: list(i?.addons).map((a: any) => normal(typeof a === 'object' ? a?.name ?? a?.label : a)).sort(),
  })).sort();
  if (!rows.length || rows.length > 200) throw new Error('Unverified order items');
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}
export function verifiedGross(items: any, dishes: any, combos: any): number {
  itemFingerprint(items);
  const composition = new Map<string, Map<string, number>>();
  for (const i of list(items) as any[]) {
    const found = pricing.resolveDish(dishes, i);
    if (!found || !found.dish || !normal(i.name)) throw new Error('Unmatched dish');
    // Unknown/ambiguous selected add-ons must not use the client claim.
    const names = (found.dish.addons || []).map((a: any) => normal(a.name));
    for (const a of list(i.addons) as any[]) if (!names.includes(normal(typeof a === 'object' ? a?.name ?? a?.label : a))) throw new Error('Unmatched add-on');
    if (i.comboId) {
      const group = composition.get(i.comboId) || new Map<string,number>();
      group.set(found.key, (group.get(found.key) || 0) + integerQty(i)); composition.set(i.comboId, group);
    }
  }
  for (const [comboId, actual] of composition) {
    const combo = combos?.[comboId];
    if (!combo || combo.disabled) throw new Error('Unmatched combo');
    const expected = new Map<string,number>();
    for (const line of list(combo.items) as any[]) {
      if (!dishes?.[line.dishId]) throw new Error('Unmatched combo dish');
      const q = Number(line.qty);
      if (!Number.isInteger(q) || q <= 0) throw new Error('Unverified combo quantity');
      expected.set(line.dishId,(expected.get(line.dishId)||0)+q);
    }
    const copies = [...expected].map(([d,q]) => (actual.get(d)||0)/q);
    if (!copies.length || expected.size !== actual.size || !Number.isInteger(copies[0]) || copies[0] < 1 || copies.some(n => n !== copies[0])) throw new Error('Combo composition changed');
  }
  const result = pricing.repriceOrder({ items, dishes, combos });
  if (result.unmatched.length) throw new Error('Unmatched price');
  return strictPaise(result.subtotal);
}
/** Compute bill-level discounts across all participating orders, including POS,
 * so the chargeable QR share is neither inflated nor understated. */
export function billDiscountSharePaise(orderIds: string[], bases: number[], billDiscount: number, orderId: string): number {
  if (!orderIds.length || new Set(orderIds).size !== orderIds.length || orderIds.length !== bases.length ||
      !bases.every(n => Number.isSafeInteger(n) && n >= 0) || !Number.isSafeInteger(billDiscount) || billDiscount < 0 ||
      billDiscount > bases.reduce((a,b)=>a+b,0) || !orderIds.includes(orderId)) throw new Error('Unverified bill allocation');
  const shares = loyalty.distributeBillDiscountPaise(billDiscount/100, bases.map(n => n/100));
  return shares[orderIds.indexOf(orderId)];
}
