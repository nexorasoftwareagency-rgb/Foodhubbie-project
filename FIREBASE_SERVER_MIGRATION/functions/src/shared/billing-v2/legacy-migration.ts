/** Explicit, reviewable renewal migration. Never backdate pricing or infer a
 * missing renewal date. Pure preparation and application; the caller reads
 * authoritative legacy records and supplies the exact reviewed snapshot.
 */
import { createHash } from 'node:crypto';

export type MigrationReview = {
  bid: string; oid: string; renewalAt: number; plan: 'starter' | 'growth';
  growthAllocationPaise: number; whatsappAllocationPaise: number;
  whatsappChosen: boolean; operator: string;
};
type LegacyFee = { source: string; feePaise: number; billable: boolean; createdAt: string | number | null };
type LegacyWallet = { paid: number; charges: number; used: number; orderFees: number; balance: number; promoBilled: number; promoSends: number; promoCovered: number };
type CostMath = {
  computeWallet: (x: any) => LegacyWallet; feeOf: (o: any, rates: any, mode: any) => number;
  billingSourceOf: (o: any, mode: any) => string; isBilledOrder: (o: any) => boolean;
  normalizeMode: (m: any) => string; DEFAULT_RATES: any;
};
const id = (x: unknown) => typeof x === 'string' && /^(?!__proto__$|constructor$|prototype$)[A-Za-z0-9_-]{1,128}$/.test(x);
const paise = (x: unknown) => Number.isSafeInteger(x) && Number(x) >= 0;
const positiveTime = (x: unknown) => Number.isSafeInteger(x) && Number(x) > 0;
function toPaise(x: number) {
  if (!Number.isFinite(x) || !Number.isSafeInteger(Math.round(x * 100))) throw new Error('Invalid legacy rupee amount');
  return Math.round(x * 100);
}
function stable(x: any): string {
  if (x == null || typeof x !== 'object') return JSON.stringify(x) ?? 'null';
  if (Array.isArray(x)) return '[' + x.map(stable).join(',') + ']';
  return '{' + Object.keys(x).sort().map(k => JSON.stringify(k) + ':' + stable(x[k])).join(',') + '}';
}
export const snapshotHash = (x: unknown) => createHash('sha256').update(stable(x)).digest('hex');

/** Ignore unrelated Meta monitoring and plan fields, but any legacy money
 * record, mode, or promotional credit change invalidates the review. */
export function legacyMoneyFingerprint(billing: any) {
  return snapshotHash({ mode: billing?.mode ?? null, rates: billing?.rates ?? null, payments: billing?.payments ?? {},
    charges: billing?.charges ?? {}, tokenPacks: billing?.tokenPacks ?? {}, tokens: billing?.tokens ?? {},
    setup: billing?.setup ?? null });
}
function validateReview(r: MigrationReview) {
  if (!r || !id(r.bid) || !id(r.oid) || r.bid === 'foodhubbie-demo' || !id(r.operator) || !positiveTime(r.renewalAt) ||
      !['starter','growth'].includes(r.plan) || !paise(r.growthAllocationPaise) || !paise(r.whatsappAllocationPaise) ||
      typeof r.whatsappChosen !== 'boolean') throw new Error('Explicit renewal, plan, scope, operator and credit allocation required');
  if (r.plan === 'starter' && r.growthAllocationPaise !== 0) throw new Error('Growth credit allocation requires Growth plan');
  if (!r.whatsappChosen && r.whatsappAllocationPaise !== 0) throw new Error('WhatsApp allocation requires separate opt-in');
}

export function previewLegacyMigration(billing: any, orders: Record<string, any>, campaigns: any, review: MigrationReview, asOf: number, math: CostMath) {
  validateReview(review);
  if (billing?.planAccess?.version === 2 || !billing || !positiveTime(asOf)) throw new Error('Not eligible for legacy migration');
  const mode = math.normalizeMode(billing.mode);
  const rates = { ...math.DEFAULT_RATES, ...billing.rates };
  const fees: Record<string, LegacyFee> = {};
  const beforeCutover: Record<string, any> = {};
  for (const [orderId, o] of Object.entries(orders || {})) {
    if (!id(orderId) || !o || typeof o !== 'object') throw new Error('Invalid legacy order: review before migration');
    const createdAt = typeof o.createdAt === 'number' ? o.createdAt : Date.parse(o.createdAt);
    // Missing/malformed historical dates cannot be guessed. Quarantine
    // rather than accidentally shifting the charge into the new plan.
    if (!positiveTime(createdAt)) throw new Error('Legacy order date needs reconciliation: ' + orderId);
    if (createdAt >= review.renewalAt) continue;
    beforeCutover[orderId] = o;
    const billable = math.isBilledOrder(o);
    fees[orderId] = { source: math.billingSourceOf(o, mode), feePaise: billable ? toPaise(math.feeOf(o, rates, mode)) : 0,
      billable, createdAt: o.createdAt };
  }
  const wallet = math.computeWallet({ billing, orders: beforeCutover, campaigns });
  const balance = toPaise(wallet.balance);
  const transfer = review.growthAllocationPaise + review.whatsappAllocationPaise;
  if (!paise(transfer) || transfer > Math.max(0, balance)) throw new Error('Allocation exceeds reconciled positive legacy balance');
  const snapshot = {
    version: 1, cutoverAt: review.renewalAt, policy: { mode, rates },
    legacyMoneyHash: legacyMoneyFingerprint(billing),
    fees, legacyPaidPaise: toPaise(wallet.paid), legacyChargesPaise: toPaise(wallet.charges),
    legacyOrderFeesPaise: toPaise(wallet.orderFees), legacyUsagePaise: toPaise(wallet.used),
    legacyPromoBilled: wallet.promoBilled, legacyBalancePaise: balance,
    remainingLegacyBalancePaise: balance - transfer,
    allocation: { growthPaise: review.growthAllocationPaise, whatsappPaise: review.whatsappAllocationPaise },
    review,
  };
  return { snapshot, reviewedHash: snapshotHash(snapshot), canApply: asOf >= review.renewalAt };
}

export function applyLegacyMigration(billing: any, preview: ReturnType<typeof previewLegacyMigration>, approvedHash: string, asOf: number) {
  if (billing?.planAccess?.version === 2) throw new Error('Already migrated');
  const s = preview.snapshot;
  if (!preview.canApply || asOf < s.cutoverAt) throw new Error('Next renewal has not arrived');
  if (approvedHash !== preview.reviewedHash || snapshotHash(s) !== approvedHash || legacyMoneyFingerprint(billing) !== s.legacyMoneyHash) throw new Error('Legacy balance or reviewed snapshot changed; re-review required');
  validateReview(s.review);
  // Migration records the chosen base scope but cannot invent a paid renewal.
  // An unpaid subscription shows warnings until a verified Cashfree payment.
  // Reconciled allocated legacy funds are kept separate from new payments.
  const access = {
    version: 2, cutoverAt: s.cutoverAt, plan: s.review.plan, paidUntil: s.cutoverAt,
    migratedAt: asOf, ledgerEnabled: true, whatsappActive: s.review.whatsappChosen && s.allocation.whatsappPaise > 0,
    whatsappFunded: s.review.whatsappChosen && s.allocation.whatsappPaise > 0,
    // Previously paid credit counts towards the initial Growth advance, while
    // the next verified base subscription remains required.
    ...(s.review.plan === 'growth' && s.allocation.growthPaise >= 100000 ? { growthActivatedAt: asOf } : {}),
  };
  return { ...billing, planAccess: access, planCredits: { ...s.allocation }, legacyPlanSnapshot: { ...s, reviewedHash: approvedHash, appliedAt: asOf },
    wallet: { ...billing.wallet, enforce: false } };
}
