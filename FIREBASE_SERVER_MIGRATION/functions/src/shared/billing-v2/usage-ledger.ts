/**
 * Prepaid plan usage journal. Pure, retry-safe reducer; no RTDB/HTTP access.
 *
 * Only a server-scoped evidence adapter may supply receipts. Never pass
 * restaurant-writable order nodes or browser request bodies directly.
 * The journal and planCredits commit at the SAME walletBilling outlet path
 * as Cashfree purchases. Legacy rates, payments and historical orders are untouched.
 */
import { isDeepStrictEqual } from 'node:util';

export const USAGE_POLICY = 'fh-usage-net-items-v1';
export const USAGE_BPS = Object.freeze({ qr: 100, app: 100, whatsapp: 250, pos: 0 });
type Channel = keyof typeof USAGE_BPS;
type Bucket = 'growthPaise' | 'whatsappPaise';
type Scope = { bid: string; oid: string };
export type Origin = {
  channel: Channel; verifier: 'table_session' | 'app_checkout' | 'bot_checkout_link' | 'bot_ingress' | 'staff_pos';
  reference: string; acceptedAt: number; bps: number; policy: typeof USAGE_POLICY;
};
type Settlement = {
  id: string; verifier: 'cash_collection' | 'cod_collection' | 'gateway_capture' | 'staff_collection';
  reference: string; fulfilled: true; confirmed: true; collectedAt: number;
};
type Charge = {
  type: 'charge'; id: string; scope: Scope; orderId: string; origin: Origin;
  settlement: Settlement; eligiblePaise: number;
};
type Refund = {
  type: 'refund'; id: string; scope: Scope; orderId: string; chargeId: string;
  verifier: 'gateway_refund' | 'cash_refund' | 'staff_void';
  reference: string; confirmed: true; eligibleRefundPaise: number; refundedAt: number;
};
export type UsageReceipt = Charge | Refund;
type Result =
  | { status: 'recorded'; next: any; amountPaise: number }
  | { status: 'duplicate' | 'skipped' | 'quarantined'; reason: string };
const id = (x: unknown): x is string => typeof x === 'string' && /^(?!__proto__$|constructor$|prototype$)[A-Za-z0-9_-]{1,128}$/.test(x);
const positiveTime = (x: unknown): x is number => Number.isSafeInteger(x) && Number(x) > 0;
const paise = (x: unknown): x is number => Number.isSafeInteger(x) && Number(x) >= 0;
const safeInt = (x: unknown): x is number => Number.isSafeInteger(x);
const validRef = (x: unknown): x is string => typeof x === 'string' && x.length >= 1 && x.length <= 256;
const scopeOk = (s: Scope | undefined) => !!s && id(s.bid) && id(s.oid) && s.bid !== 'foodhubbie-demo';
const sameScope = (a: Scope, b: Scope) => scopeOk(a) && scopeOk(b) && a.bid === b.bid && a.oid === b.oid;
const skip = (reason: string): Result => ({ status: 'skipped', reason });
const quarantine = (reason: string): Result => ({ status: 'quarantined', reason });
const duplicate = (reason: string): Result => ({ status: 'duplicate', reason });
const bucketFor = (c: Channel): Bucket => c === 'whatsapp' ? 'whatsappPaise' : 'growthPaise';
const sum = (a: number, b: number) => {
  const result = a + b;
  if (!safeInt(a) || !safeInt(b) || !safeInt(result)) throw new RangeError('Unsafe paise arithmetic');
  return result;
};
export function feePaise(base: number, bps: number): number {
  if (!paise(base) || !Number.isSafeInteger(bps) || bps < 0 || bps > 10000) throw new RangeError('Invalid fee basis');
  return Number((BigInt(base) * BigInt(bps) + 5000n) / 10000n);
}
const verifierByChannel = { qr: ['table_session'], app: ['app_checkout'], whatsapp: ['bot_checkout_link','bot_ingress'], pos: ['staff_pos'] };
function originOk(x: Origin | undefined): x is Origin {
  return !!x && Object.prototype.hasOwnProperty.call(USAGE_BPS, x.channel) &&
    verifierByChannel[x.channel].includes(x.verifier) && validRef(x.reference) &&
    positiveTime(x.acceptedAt) && x.policy === USAGE_POLICY &&
    (x.bps === USAGE_BPS[x.channel] || ((x.channel === 'qr' || x.channel === 'app') && x.bps === 0));
}
const settlementOk = (s: Settlement | undefined): s is Settlement => !!s && id(s.id) &&
  ['cash_collection','cod_collection','gateway_capture','staff_collection'].includes(s.verifier) &&
  validRef(s.reference) && s.fulfilled === true && s.confirmed === true && positiveTime(s.collectedAt);

/** Snapshot rate at verified order acceptance, not settlement date. */
export function snapshotOrigin(access: any, channel: Channel, verifier: Origin['verifier'], reference: string, at: number): Origin {
  if (access?.version !== 2 || !positiveTime(at) || !Object.prototype.hasOwnProperty.call(USAGE_BPS, channel)) throw new Error('No valid plan policy');
  const cutover = access.cutoverAt || access.trialStartedAt;
  if (!positiveTime(cutover) || at < cutover) throw new Error('Before plan cutover');
  const stops = access.stoppedChannels || {};
  if (stops[channel] === true) throw new Error('Channel suspended');
  let bps: number = USAGE_BPS[channel];
  if (channel === 'whatsapp' && (access.whatsappActive !== true || access.whatsappFunded !== true)) throw new Error('WhatsApp is not funded');
  if (channel === 'qr' || channel === 'app') {
    if (!['trial','growth'].includes(access.plan)) throw new Error('Growth channel unavailable');
    // Trial setup is free; once the paid plan begins, accepted orders have 1%.
    if (access.plan === 'trial') {
      if (!positiveTime(access.trialEndsAt) || at >= access.trialEndsAt) throw new Error('Online ordering is temporarily unavailable.');
      bps = 0;
    }
  }
  const origin = { channel, verifier, reference, acceptedAt: at, bps, policy: USAGE_POLICY } as Origin;
  if (!originOk(origin)) throw new Error('Invalid verified order origin');
  return origin;
}

/** One notification per crossing, in the same transaction as the debit.
 * A committed receipt can never debit twice or enqueue a second notice.
 */
function changeCredit(row: any, bucket: Bucket, feeDelta: number, scope: Scope, at: number) {
  const before = row.planCredits?.[bucket] ?? 0;
  const after = sum(before, -feeDelta);
  const credits = { ...row.planCredits, [bucket]: after };
  let access = row.planAccess;
  let outbox = row.planNoticeOutbox || {};
  if (bucket === 'whatsappPaise' && access.whatsappActive === true) {
    const funded = after > 0 && (access.whatsappFunded === true || (feeDelta < 0 && access.whatsappResumeOnRefund === true));
    access = { ...access, whatsappFunded: funded };
    if (before > 0 && after <= 0) {
      const episode = sum(access.whatsappExhaustionEpisode || 0, 1);
      access.whatsappExhaustionEpisode = episode;
      const key = 'wa-exhausted-' + episode;
      outbox = { ...outbox, [key]: { type: 'whatsapp_credit_exhausted', ...scope, episode, createdAt: at, balancePaise: after, state: 'pending' } };
    }
  }
  return { ...row, planCredits: credits, planAccess: access, planNoticeOutbox: outbox };
}

/** Fee rows immutable. A new verified settlement on the SAME order is legal
 * only after a confirmed full staff void (not just a refund). A replayed ID
 * with different content always quarantines. */
export function applyUsageReceipt(billing: any, scope: Scope, receipt: UsageReceipt, now: number): Result {
  if (!scopeOk(scope) || !receipt || !sameScope(scope, receipt.scope) || !id(receipt.id) || !id(receipt.orderId) || !positiveTime(now)) return quarantine('invalid_receipt_scope');
  if (billing?.planAccess?.version !== 2) return skip('legacy_billing');
  const access = billing.planAccess;
  const cutover = access.cutoverAt || access.trialStartedAt;
  if (!positiveTime(cutover)) return quarantine('missing_cutover');
  const journal = billing.planUsage || { version: 1 };
  if (journal.version !== 1) return quarantine('invalid_ledger_version');
  const orders = journal.orders || {};
  const receipts = journal.receipts || {};
  const prior = receipts[receipt.id];
  if (prior) return isDeepStrictEqual(prior, receipt) ? duplicate('receipt_already_recorded') : quarantine('receipt_id_conflict');
  const saved = orders[receipt.orderId];
  let nextOrder: any;
  let amount = 0;
  let bucket: Bucket;
  if (receipt.type === 'charge') {
    const { origin, settlement, eligiblePaise } = receipt;
    if (!originOk(origin) || !settlementOk(settlement) || !paise(eligiblePaise) || origin.acceptedAt > settlement.collectedAt || settlement.collectedAt > now) return quarantine('invalid_charge_evidence');
    if (origin.acceptedAt < cutover) return skip('before_cutover');
    if (origin.channel === 'pos') return skip('pos_subscription_only');
    if (saved && !isDeepStrictEqual(saved.origin, origin)) return quarantine('origin_conflict');
    const previous = saved?.charges?.[settlement.id];
    if (previous) return isDeepStrictEqual(previous.receipt, receipt) ? duplicate('settlement_already_recorded') : quarantine('settlement_id_conflict');
    const active = saved?.activeChargeId ? saved.charges[saved.activeChargeId] : null;
    if (active && active.voided !== true) return quarantine('order_already_settled');
    amount = feePaise(eligiblePaise, origin.bps);
    bucket = bucketFor(origin.channel);
    nextOrder = { origin, activeChargeId: settlement.id, charges: { ...saved?.charges,
      [settlement.id]: { receipt, basePaise: eligiblePaise, feePaise: amount, creditedPaise: 0, refundedBasePaise: 0, refunds: {}, voided: false } } };
  } else if (receipt.type === 'refund') {
    if (!id(receipt.chargeId) || !['gateway_refund','cash_refund','staff_void'].includes(receipt.verifier) || receipt.confirmed !== true ||
        !validRef(receipt.reference) || !paise(receipt.eligibleRefundPaise) || !positiveTime(receipt.refundedAt) || receipt.refundedAt > now) return quarantine('invalid_refund_evidence');
    const charge = saved?.charges?.[receipt.chargeId];
    if (!charge) return skip('original_charge_not_found');
    if (charge.voided || receipt.refundedAt < charge.receipt.settlement.collectedAt) return quarantine('refund_out_of_sequence');
    const remaining = charge.basePaise - charge.refundedBasePaise;
    if (!paise(remaining) || receipt.eligibleRefundPaise > remaining ||
        (receipt.eligibleRefundPaise === 0 && !(receipt.verifier === 'staff_void' && remaining === 0))) return quarantine('refund_exceeds_eligible_base');
    if (receipt.verifier === 'staff_void' && receipt.eligibleRefundPaise !== remaining) return quarantine('void_must_reverse_remaining_base');
    const refundedBasePaise = sum(charge.refundedBasePaise, receipt.eligibleRefundPaise);
    const remainingFee = feePaise(charge.basePaise - refundedBasePaise, saved.origin.bps);
    const creditedPaise = charge.feePaise - remainingFee;
    amount = charge.creditedPaise - creditedPaise;
    if (!paise(creditedPaise) || amount > 0) return quarantine('refund_fee_conflict');
    bucket = bucketFor(saved.origin.channel);
    nextOrder = { ...saved, charges: { ...saved.charges, [receipt.chargeId]: { ...charge,
      creditedPaise, refundedBasePaise, voided: receipt.verifier === 'staff_void',
      refunds: { ...charge.refunds, [receipt.id]: { receipt, feeDeltaPaise: amount } } } } };
  } else return quarantine('unknown_receipt_type');

  try {
    const changed = changeCredit(billing, bucket, amount, scope, now);
    const totalKey = bucket === 'growthPaise' ? 'growthFeesPaise' : 'whatsappFeesPaise';
    const totals = { ...(journal.totals || {}), [totalKey]: sum(journal.totals?.[totalKey] || 0, amount) };
    if (totals[totalKey] < 0) return quarantine('invalid_fee_total');
    const next = { ...changed, planUsage: { ...journal, totals, orders: { ...orders, [receipt.orderId]: nextOrder }, receipts: { ...receipts, [receipt.id]: receipt } } };
    return { status: 'recorded', next, amountPaise: amount };
  } catch {
    return quarantine('invalid_credit_arithmetic');
  }
}
