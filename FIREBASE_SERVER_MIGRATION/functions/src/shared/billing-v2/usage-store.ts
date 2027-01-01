/** One atomic root transaction for fee, refund, credit and exhaustion notice.
 * Caller is the trusted receipt processor; receipt objects must NEVER come
 * directly from public or tenant-writable paths.
 */
import { applyUsageReceipt, UsageReceipt } from './usage-ledger';
export async function postUsageReceipt(db: any, bid: string, oid: string, receipt: UsageReceipt, at: number) {
  if (!/^(?!__proto__$|constructor$|prototype$)[A-Za-z0-9_-]{1,128}$/.test(bid) ||
      !/^(?!__proto__$|constructor$|prototype$)[A-Za-z0-9_-]{1,128}$/.test(oid) || bid === 'foodhubbie-demo') {
    return { status: 'quarantined', reason: 'invalid_scope' };
  }
  const ref = db.ref(`walletBilling/${bid}/${oid}`);
  const seed = (await ref.get()).val();
  if (seed?.planAccess?.version !== 2 || seed.planAccess.ledgerEnabled !== true) return { status: 'skipped', reason: 'ledger_not_enabled' };
  let outcome: ReturnType<typeof applyUsageReceipt>;
  // A cold RTDB transaction can initially observe null even when the server
  // has a row. A null CAS permits a retry with the server's actual value, but
  // never recreates a genuinely deleted account from the pre-read balance.
  const result = await ref.transaction((row: any) => {
    if (row == null) {
      outcome = { status: 'skipped', reason: 'ledger_not_enabled' };
      return null;
    }
    if (row.planAccess?.ledgerEnabled !== true) {
      outcome = { status: 'skipped', reason: 'ledger_not_enabled' }; return undefined;
    }
    outcome = applyUsageReceipt(row, { bid, oid }, receipt, at);
    return outcome.status === 'recorded' ? outcome.next : undefined;
  });
  if (outcome?.status === 'recorded' && result.committed) return { status: 'recorded', amountPaise: outcome.amountPaise };
  if (outcome?.status === 'recorded' || !outcome) throw new Error('Usage transaction incomplete: retry identical receipt');
  return outcome;
}
