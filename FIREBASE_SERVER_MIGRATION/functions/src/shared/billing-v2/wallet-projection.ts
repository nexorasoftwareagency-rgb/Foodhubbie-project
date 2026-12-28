import { selectBillingEnrollment, BillingEnrollment } from './enrollment';
import { CheckoutRecord } from './checkout-record';
import { previewOrderRefund, quoteVerifiedOrderCharge } from './quote';
import type { Settlement } from './settlement';

type LegacyCharge = Readonly<{ amountPaise: number }>;

export type ActivatedWalletBilling = Readonly<{
  enrollment: BillingEnrollment;
  legacyCharges?: Record<string, LegacyCharge>;
  settledCheckouts?: Record<string, Settlement>;
}>;

/**
 * Projects a wallet from server-owned data only. The cutover writer must capture
 * historical fees before enabling this projection. POS is invoiced separately.
 */
export function projectActivatedWallet(
  outlet: Readonly<{ businessId: string; outletId: string }>,
  billing: ActivatedWalletBilling,
  checkouts: Readonly<Record<string, CheckoutRecord>>,
): { orderFeesPaise: number; orders: number } {
  let orderFeesPaise = 0;
  let orders = 0;
  function add(amountPaise: number): void {
    if (!Number.isSafeInteger(amountPaise) || amountPaise < 0
      || !Number.isSafeInteger(orderFeesPaise + amountPaise)) {
      throw new RangeError('Invalid wallet fee amount');
    }
    orderFeesPaise += amountPaise;
    orders++;
  }

  const legacy = billing.legacyCharges || {};
  for (const entry of Object.values(legacy)) add(entry.amountPaise);
  for (const [orderId, settled] of Object.entries(billing.settledCheckouts || {})) {
    // A historical order must never be included under both rate cards.
    if (Object.prototype.hasOwnProperty.call(legacy, orderId)) continue;
    if (!Object.prototype.hasOwnProperty.call(checkouts, orderId)) throw new Error('Missing verified checkout');
    const checkout = checkouts[orderId];
    const { collection } = settled;
    const rate = selectBillingEnrollment(billing.enrollment, checkout.acceptedAt);
    if (rate.kind !== 'new_rates') throw new Error('Invalid activation for settled checkout');
    const quote = quoteVerifiedOrderCharge({
      ...checkout,
      policy: rate.policy,
      acceptedPolicyVersion: rate.policy.version,
      outlet,
      orderId,
      fulfillment: 'fulfilled',
      payment: { status: 'confirmed', ...collection },
    });
    if (quote.status === 'quarantined') throw new Error('Invalid settled checkout: ' + quote.reason);

    if (quote.status === 'draft') {
      const refunds = Object.values(settled.refunds || {});
      if (refunds.length) {
        const validation = previewOrderRefund({
          original: quote.entry, status: 'confirmed', refundId: refunds[0].refundId,
          eligibleRefundPaise: refunds[0].eligibleRefundPaise, verifier: 'cash_refund',
          reference: 'stored-refund', previous: refunds,
        });
        if (validation.status !== 'skipped' || validation.reason !== 'refund_already_previewed') {
          throw new Error('Invalid stored refund history');
        }
      }
      add(quote.entry.amountPaise + refunds.reduce((total, refund) => total + refund.amountPaise, 0));
    }
  }
  return { orderFeesPaise, orders };
}
