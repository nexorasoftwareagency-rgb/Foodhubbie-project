import type { Database } from 'firebase-admin/database';
import { HttpError } from '../http/tenant';
import { isCheckoutBillingActive, isCheckoutId } from './online-checkout';
import { postVerifiedCollection } from './settlement';

export async function confirmTableCash(
  db: Database, bid: string, oid: string, sessionId: string, groupId?: string,
) {
  if (![bid, oid, sessionId].every(isCheckoutId) || (groupId && !isCheckoutId(groupId))) {
    throw new HttpError(400, 'Invalid table bill');
  }
  if (!await isCheckoutBillingActive(db, bid, oid, Date.now())) return 'legacy';
  const base = `businesses/${bid}/outlets/${oid}`;
  const session = (await db.ref(`${base}/tableSessions/${sessionId}`).get()).val();
  const bill = groupId ? session?.orderGroups?.[groupId] : session;
  if (!bill || bill.status !== (groupId ? 'paid' : 'closed') || !bill.paidAt
    || !Array.isArray(bill.orders)) throw new HttpError(409, 'Table bill is not settled');
  // Split tender and table-level discounts need their own allocation and
  // reconciliation. Leave those receipts unchanged and hold platform charging.
  if (bill.discount > 0 || !Array.isArray(bill.paymentEntries)
    || !bill.paymentEntries.length
    || !bill.paymentEntries.every((entry: any) => String(entry.method).toLowerCase() === 'cash')) {
    return 'review';
  }
  for (const orderId of bill.orders) {
    if (!isCheckoutId(orderId)) throw new HttpError(409, 'Invalid order in table bill');
    const order = (await db.ref(`${base}/orders/${orderId}`).get()).val();
    if (order?.source !== 'QR' || order.sessionId !== sessionId || order.paymentStatus !== 'Paid'
      || order.status !== 'Served' || (groupId && order.orderGroupId !== groupId)) continue;
    await postVerifiedCollection(db, { businessId: bid, outletId: oid, orderId }, {
      verifier: 'cash_collection', reference: `table:${sessionId}:${groupId || 'full'}:${bill.paidAt}`,
    });
  }
  return 'confirmed';
}

export async function confirmAssignedRiderCash(db: Database, uid: string, orderId: string) {
  if (![uid, orderId].every(isCheckoutId)) throw new HttpError(400, 'Invalid delivery confirmation');
  const scope = (await db.ref(`riderIndex/${uid}`).get()).val();
  const { bid, outlet: oid } = scope || {};
  if (![bid, oid].every(isCheckoutId)) throw new HttpError(403, 'Rider is not assigned to an outlet');
  if (!await isCheckoutBillingActive(db, bid, oid, Date.now())) return 'legacy';
  const root = db.ref(`businesses/${bid}/outlets/${oid}`);
  const [rider, order] = await Promise.all([
    root.child(`riders/${uid}`).get(), root.child(`orders/${orderId}`).get(),
  ]);
  const delivered = order.val();
  if (!rider.exists() || delivered?.riderId !== uid || delivered.status !== 'Delivered'
    || delivered.paymentCollected !== true || delivered.paymentMethod !== 'CASH') {
    throw new HttpError(409, 'Assigned rider and delivered cash order required');
  }
  return postVerifiedCollection(db, { businessId: bid, outletId: oid, orderId }, {
    verifier: 'cod_collection', reference: 'rider:' + uid + ':' + orderId,
  });
}
