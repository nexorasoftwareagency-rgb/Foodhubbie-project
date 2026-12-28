import type { Database } from 'firebase-admin/database';
import { CheckoutScope, readVerifiedCheckout } from './checkout-record';
import { BillingEnrollment, selectBillingEnrollment } from './enrollment';
import { isCheckoutBillingActive, isCheckoutId } from './online-checkout';
import { previewOrderRefund, quoteVerifiedOrderCharge } from './quote';

export type Collection = Readonly<{
  verifier: 'gateway_capture' | 'cash_collection' | 'cod_collection';
  reference: string;
}>;
type RefundQuote = Extract<ReturnType<typeof previewOrderRefund>, {status: 'draft'}>['entry'];
export type Settlement = Readonly<{ collection: Collection; refunds?: Record<string, RefundQuote> }>;

async function readContext(db: Database, scope: CheckoutScope) {
  const { businessId: bid, outletId: oid, orderId } = scope;
  if (![bid, oid, orderId].every(isCheckoutId)) throw new RangeError('Invalid settlement scope');
  const root = db.ref(`billingV2Wallet/${bid}/${oid}`);
  if (!await isCheckoutBillingActive(db, bid, oid, Date.now())) return null;
  const [enrollment, checkout] = await Promise.all([
    root.child('enrollment').get(), readVerifiedCheckout(db, scope),
  ]);
  if (!checkout) return null;
  const selected = selectBillingEnrollment(enrollment.val() as BillingEnrollment, checkout.acceptedAt);
  if (selected.kind !== 'new_rates') return null;
  return { settlement: root.child(`settledCheckouts/${orderId}`), checkout, policy: selected.policy };
}

function orderQuote(scope: CheckoutScope, context: NonNullable<Awaited<ReturnType<typeof readContext>>>, collection: Collection) {
  return quoteVerifiedOrderCharge({
    ...context.checkout,
    policy: context.policy,
    acceptedPolicyVersion: context.policy.version,
    outlet: { businessId: scope.businessId, outletId: scope.outletId },
    orderId: scope.orderId,
    fulfillment: 'fulfilled',
    payment: { status: 'confirmed', ...collection },
  });
}

/** Call after server-side verification of fulfillment and collection. */
export async function postVerifiedCollection(db: Database, scope: CheckoutScope, collection: Collection) {
  const context = await readContext(db, scope);
  if (!context) return 'skipped';
  const quote = orderQuote(scope, context, collection);
  if (quote.status === 'quarantined') throw new Error('Invalid collection: ' + quote.reason);
  if (quote.status !== 'draft') return 'skipped';
  const tx = await context.settlement.transaction(current => current === null ? { collection } : undefined);
  if (tx.committed) return 'posted';
  const existing = (tx.snapshot.val() as Settlement | null)?.collection;
  if (existing?.reference === collection.reference && existing?.verifier === collection.verifier) return 'replayed';
  throw new Error('Conflicting verified collection');
}

/** Call only after verifying a refund outside the order's editable RTDB row. */
export async function postVerifiedRefund(db: Database, scope: CheckoutScope, refund: Readonly<{
  refundId: string;
  eligibleRefundPaise: number;
  verifier: 'gateway_refund' | 'cash_refund';
  reference: string;
}>) {
  if (!isCheckoutId(refund.refundId)) throw new RangeError('Invalid refund ID');
  const context = await readContext(db, scope);
  if (!context) return 'skipped';
  const seed = (await context.settlement.get()).val() as Settlement | null;
  if (!seed) throw new Error('No verified collection for this refund');
  let verdict: ReturnType<typeof previewOrderRefund> | undefined;
  const tx = await context.settlement.transaction((current: Settlement | null) => {
    const settled = current || seed;
    const original = orderQuote(scope, context, settled.collection);
    if (original.status !== 'draft') throw new Error('Original order fee could not be reproduced');
    const stored = settled.refunds || {};
    verdict = previewOrderRefund({ ...refund, original: original.entry, status: 'confirmed', previous: Object.values(stored) });
    if (verdict.status !== 'draft') return;
    return { ...settled, refunds: { ...stored, [refund.refundId]: verdict.entry } };
  });
  if (tx.committed) return 'posted';
  if (verdict?.status === 'skipped' && verdict.reason === 'refund_already_previewed') return 'replayed';
  throw new Error('Invalid verified refund: ' + (verdict && verdict.status !== 'draft' ? verdict.reason : 'transaction aborted'));
}
