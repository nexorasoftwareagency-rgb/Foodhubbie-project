import type { Database } from 'firebase-admin/database';
import { CheckoutScope, readVerifiedCheckout, recordVerifiedCheckout } from './checkout-record';

import { checkoutEligiblePaise } from './checkout-pricing';
const key = /^[A-Za-z0-9_-]{1,128}$/;

type QrOrder = {
  source?: string;
  status?: string;
  tableId?: string;
  sessionId?: string;
  orderGroupId?: string;
  items?: Record<string, unknown> | unknown[];
  discountSource?: string;
};

const isKey = (value: unknown): value is string => typeof value === 'string' && key.test(value);

export async function recordPlacedQrCheckout(
  db: Database, scope: CheckoutScope, before: QrOrder | null, after: QrOrder | null, acceptedAt: number,
): Promise<'recorded' | 'replayed' | 'skipped'> {
  const { businessId, outletId, orderId } = scope;
  if (![businessId, outletId, orderId].every(isKey) || businessId === 'foodhubbie-demo') return 'skipped';
  if (!before || !after || before.source !== 'QR' || after.source !== 'QR'
    || before.status !== 'Pending' || after.status !== 'Placed'
    || !isKey(after.tableId) || !isKey(after.sessionId)
    || before.tableId !== after.tableId || before.sessionId !== after.sessionId
    || before.orderGroupId !== after.orderGroupId) return 'skipped';

  const activation = db.ref(`billingV2Wallet/${businessId}/${outletId}`);
  const [effective, captured] = await Promise.all([
    activation.child('enrollment/effectiveAt').get(),
    activation.child('legacyCapturedAt').get(),
  ]);
  if (!Number.isSafeInteger(effective.val()) || effective.val() <= 0
    || effective.val() !== captured.val() || acceptedAt < effective.val()) return 'skipped';

  const existing = await readVerifiedCheckout(db, scope);
  if (existing) {
    if (existing.acceptedAt === acceptedAt && existing.origin.channel === 'qr'
      && existing.origin.reference === after.sessionId) return 'replayed';
    throw new Error('Conflicting QR checkout evidence');
  }

  const base = `businesses/${businessId}/outlets/${outletId}`;
  const resolvePath = (p: string) => `${base}/${p}`;
  const getData = async (p: string) => (await db.ref(resolvePath(p)).get()).val();
  const [table, session] = await Promise.all([
    getData(`tables/${after.tableId}`), getData(`tableSessions/${after.sessionId}`),
  ]);
  if (!table || table.active === false || table.currentSession !== after.sessionId
    || session?.tableId !== after.tableId
    || !Array.isArray(session.orders) || !session.orders.includes(orderId)) return 'skipped';
  if (after.orderGroupId) {
    if (!isKey(after.orderGroupId)) return 'skipped';
    const group = session.orderGroups?.[after.orderGroupId];
    if (!Array.isArray(group?.orders) || !group.orders.includes(orderId)) return 'skipped';
  }
  const eligibleItemsPaise = await checkoutEligiblePaise(db, businessId, outletId, after, acceptedAt);
  if (eligibleItemsPaise === null) return 'skipped';
  return recordVerifiedCheckout(db, scope, {
    acceptedAt, eligibleItemsPaise,
    origin: { channel: 'qr', verifier: 'table_session', reference: after.sessionId },
  });
}
