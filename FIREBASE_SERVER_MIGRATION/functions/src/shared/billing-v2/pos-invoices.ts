import type { Database } from 'firebase-admin/database';
import { selectBillingEnrollment, BillingEnrollment } from './enrollment';
import { previewPosMonth } from './quote';

const safeKey = /^[A-Za-z0-9_-]{1,128}$/;

export async function issueCurrentPosInvoice(
  db: Pick<Database, 'ref'>,
  businessId: string,
  outletId: string,
  asOf: number,
): Promise<'issued' | 'existing' | 'skipped'> {
  if (!safeKey.test(businessId) || !safeKey.test(outletId)) throw new RangeError('Invalid outlet');
  if (businessId === 'foodhubbie-demo') return 'skipped';

  const wallet = db.ref(`billingV2Wallet/${businessId}/${outletId}`);
  const [enrollmentSnap, captureSnap] = await Promise.all([
    wallet.child('enrollment').get(),
    wallet.child('legacyCapturedAt').get(),
  ]);
  const enrollment = enrollmentSnap.val() as BillingEnrollment | null;
  if (enrollment === null || captureSnap.val() !== enrollment.effectiveAt) return 'skipped';
  const selected = selectBillingEnrollment(enrollment, asOf);
  if (selected.kind === 'invalid') throw new Error('Invalid POS billing enrollment');
  if (selected.kind !== 'new_rates' || selected.posEnabledAt === undefined) return 'skipped';
  const quote = previewPosMonth({
    policy: selected.policy,
    outlet: { businessId, outletId },
    asOf,
    enabledAt: selected.posEnabledAt,
    posEnabled: true,
  });
  if (quote.status === 'quarantined') throw new Error('Invalid POS quote: ' + quote.reason);
  if (quote.status !== 'draft') return 'skipped';

  const { amountPaise, month, currency, policyVersion } = quote.entry;
  const invoice = { amountPaise, month, currency, policyVersion, kind: 'counter_pos', issuedAt: asOf };
  const ref = db.ref(`billingPosInvoices/${businessId}/${outletId}/${month}`);
  const result = await ref.transaction(current => current === null ? invoice : undefined);
  return result.committed ? 'issued' : 'existing';
}
