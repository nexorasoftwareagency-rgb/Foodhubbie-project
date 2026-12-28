import path from 'node:path';
import type { Database } from 'firebase-admin/database';

const vendor = path.join(__dirname, '../../vendor');
const { repriceOrder } = require(path.join(vendor, 'bot/order-pricing.js'));
const { createDiscountEngine } = require(path.join(vendor, 'bot/discount-engine-core.js'));

type PricedOrder = { items?: Record<string, unknown> | unknown[]; discountSource?: string };
export async function checkoutEligiblePaise(
  db: Database, businessId: string, outletId: string, order: PricedOrder, acceptedAt: number,
  customer: unknown = null,
): Promise<number | null> {
  const resolvePath = (p: string) => `businesses/${businessId}/outlets/${outletId}/${p}`;
  const getData = async (p: string) => (await db.ref(resolvePath(p)).get()).val();
  const [dishes, combos] = await Promise.all([getData('dishes'), getData('combos')]);
  const items = Object.values(order.items || {});
  if (!items.length) return null;
  const priced = repriceOrder({ items, dishes, combos });
  if (priced.unmatched.length || !Number.isFinite(priced.subtotal)) return null;
  const couponCode = typeof order.discountSource === 'string' && order.discountSource.startsWith('coupon:')
    ? order.discountSource.slice(7) : null;
  const discountEngine = createDiscountEngine({ db, getData, resolvePath });
  const discount = await discountEngine.evaluateDiscount({
    OUTLET: outletId, customer, subtotal: priced.subtotal, couponCode,
    cart: priced.items, channel: 'website', now: acceptedAt,
  });
  const eligibleItemsPaise = Math.max(0, Math.round((priced.subtotal - (discount?.amount ?? 0)) * 100));
  return eligibleItemsPaise;
}
