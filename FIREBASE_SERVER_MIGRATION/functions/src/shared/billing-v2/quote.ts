/**
 * Billing v2 draft math only. No Firebase imports, registration or side effects.
 * A future server adapter must derive these inputs from trusted, tenant-scoped
 * checkout/payment data, never pass through client fields. This is NOT auth.
 */
type Channel = 'qr' | 'app' | 'whatsapp' | 'pos';
type Outlet = Readonly<{ businessId: string; outletId: string }>;
type Origin = Readonly<{ channel?: unknown; verifier?: unknown; reference?: unknown }>;
type Payment = Readonly<{ status?: unknown; verifier?: unknown; reference?: unknown }>;

const mode = 'dry_run' as const;
const basis = 'net_eligible_items_excluding_tax_tip_delivery_packaging_gateway_v1' as const;
const rates = Object.freeze({ qr: 100, app: 100, whatsapp: 250, pos: 0 });
const posMonthlyPaise = 30000;
const verifierByChannel = { qr: 'table_session', app: 'app_checkout', whatsapp: 'bot_ingress', pos: 'staff_pos' } as const;
const dateFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });

type Policy = Readonly<{
  mode: typeof mode; version: string; cutoverMillis: number; currency: 'INR';
  feeBasis: typeof basis; bps: typeof rates; posMonthlyPaise: number;
}>;
type Entry = Readonly<{
  mode: typeof mode; key: string; outlet: Outlet; currency: 'INR';
  policyVersion: string; amountPaise: number;
}>;
type OrderFee = Entry & Readonly<{
  kind: 'order_fee'; orderId: string; channel: Exclude<Channel, 'pos'>;
  basePaise: number; bps: number; feeBasis: typeof basis; acceptedAt: number;
}>;
type OrderRefund = Entry & Readonly<{
  kind: 'order_refund'; chargeKey: string; refundId: string; eligibleRefundPaise: number;
}>;
type PosMonth = Entry & Readonly<{ kind: 'pos_month'; month: string }>;
type Result<T> =
  | Readonly<{ status: 'draft'; entry: T }>
  | Readonly<{ status: 'skipped' | 'quarantined'; reason: string }>;

const quarantine = (reason: string) => ({ status: 'quarantined', reason } as const);
const skip = (reason: string) => ({ status: 'skipped', reason } as const);
const draft = <T extends Entry>(entry: T) => ({ status: 'draft', entry: Object.freeze(entry) } as const);
const validToken = (x: unknown): x is string => typeof x === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(x);
const validReference = (x: unknown): x is string =>
  typeof x === 'string' && x.length <= 256 && x.trim().length > 0;
const validPaise = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;
const validTime = (x: unknown): x is number =>
  Number.isSafeInteger(x) && (x as number) >= 0 && (x as number) < Date.UTC(10000, 0, 1) - 19800000;
const validOutlet = (x: Outlet | undefined): x is Outlet => !!x && validToken(x.businessId) && validToken(x.outletId);
const key = (outlet: Outlet, kind: string, reference: string) =>
  [outlet.businessId, outlet.outletId, kind, reference].join(':');
const common = (outlet: Outlet, policyVersion: string) => ({
  mode, currency: 'INR' as const, policyVersion,
  outlet: Object.freeze({ businessId: outlet.businessId, outletId: outlet.outletId }),
});

export function createBillingPolicy(version: string, cutoverMillis: number): Policy {
  if (!validToken(version) || !validTime(cutoverMillis) || cutoverMillis === 0) throw new RangeError('Explicit fixture version and cutover required');
  return Object.freeze({ mode, version, cutoverMillis, currency: 'INR', feeBasis: basis, bps: rates, posMonthlyPaise });
}

function validPolicy(p: Policy | undefined): p is Policy {
  return !!p && p.mode === mode && p.feeBasis === basis && p.currency === 'INR' &&
    validTime(p.cutoverMillis) && p.cutoverMillis > 0 && validToken(p.version) &&
    p.posMonthlyPaise === posMonthlyPaise && !!p.bps &&
    p.bps.qr === rates.qr && p.bps.app === rates.app && p.bps.whatsapp === rates.whatsapp && p.bps.pos === rates.pos;
}

function verifiedChannel(origin: Origin | undefined): Channel | undefined {
  const c = origin?.channel;
  if (c !== 'qr' && c !== 'app' && c !== 'whatsapp' && c !== 'pos') return;
  const matchingVerifier = origin?.verifier === verifierByChannel[c] ||
    (c === 'whatsapp' && origin?.verifier === 'bot_checkout_link');
  if (!matchingVerifier || !validReference(origin?.reference)) return;
  return c;
}

// Nonnegative integer half-up; BigInt protects multiplication at the safe-number limit.
const orderFee = (basePaise: number, bps: number) => Number((BigInt(basePaise) * BigInt(bps) + 5000n) / 10000n);

type OrderChargeInput = Readonly<{
  policy: Policy; acceptedPolicyVersion: string; acceptedAt: number; outlet: Outlet; orderId: string;
  origin?: Origin; fulfillment: unknown; payment?: Payment; eligibleItemsPaise: number;
}>;

export function previewOrderCharge(
  input: OrderChargeInput & Readonly<{ environment: 'sandbox_fixture' | 'demo' | 'test' }>,
): Result<OrderFee> {
  if (input.environment !== 'sandbox_fixture') return skip('not_a_billable_fixture');
  return quoteVerifiedOrderCharge(input);
}

/** Pure quote for server callers that verified the inputs independently. */
export function quoteVerifiedOrderCharge(input: OrderChargeInput): Result<OrderFee> {
  if (!validOutlet(input.outlet) || !validToken(input.orderId) || !validTime(input.acceptedAt)) return quarantine('invalid_order_identity');
  if (!validPolicy(input.policy) || input.policy.version !== input.acceptedPolicyVersion) return quarantine('invalid_policy_snapshot');
  if (input.acceptedAt < input.policy.cutoverMillis) return skip('before_cutover');
  const channel = verifiedChannel(input.origin);
  if (!channel) return quarantine('unverified_order_origin');
  if (channel === 'pos') return skip('pos_subscription_only');
  if (input.fulfillment !== 'fulfilled') return skip('not_fulfilled');
  const p = input.payment;
  if (p?.status !== 'confirmed') return skip('not_paid');
  if ((p.verifier !== 'gateway_capture' && p.verifier !== 'cash_collection' && p.verifier !== 'cod_collection') ||
      !validReference(p.reference)) return quarantine('unverified_payment');
  const basePaise = input.eligibleItemsPaise;
  if (!validPaise(basePaise)) return quarantine('invalid_eligible_base');
  const bps = input.policy.bps[channel];
  const amountPaise = orderFee(basePaise, bps);
  if (amountPaise === 0) return skip('zero_fee');
  return draft<OrderFee>({
    ...common(input.outlet, input.policy.version), kind: 'order_fee', orderId: input.orderId,
    key: key(input.outlet, 'order_fee', input.orderId), channel, basePaise, bps, amountPaise,
    feeBasis: basis, acceptedAt: input.acceptedAt,
  });
}

export function previewOrderRefund(input: Readonly<{
  original: OrderFee; refundId: string; eligibleRefundPaise: number;
  status: 'confirmed' | 'pending'; verifier?: 'gateway_refund' | 'cash_refund'; reference?: string;
  previous: readonly OrderRefund[];
}>): Result<OrderRefund> {
  const o = input.original;
  if (!o || o.mode !== mode || o.kind !== 'order_fee' || o.currency !== 'INR' || o.feeBasis !== basis ||
      !validOutlet(o.outlet) || !validToken(o.orderId) || !validToken(o.policyVersion) ||
      !validTime(o.acceptedAt) || o.key !== key(o.outlet, 'order_fee', o.orderId) ||
      (o.channel !== 'app' && o.channel !== 'qr' && o.channel !== 'whatsapp') || o.bps !== rates[o.channel] ||
      !validPaise(o.basePaise) || !validPaise(o.amountPaise) || o.amountPaise <= 0 ||
      o.amountPaise !== orderFee(o.basePaise, o.bps)) return quarantine('invalid_original_charge');
  if (input.status !== 'confirmed') return skip('refund_not_confirmed');
  if ((input.verifier !== 'gateway_refund' && input.verifier !== 'cash_refund') || !validReference(input.reference) ||
      !validToken(input.refundId) || !validPaise(input.eligibleRefundPaise) || input.eligibleRefundPaise === 0) return quarantine('invalid_refund');
  if (!Array.isArray(input.previous)) return quarantine('invalid_refund_history');
  // Stable replay, caught by the same key even after another refund or a plan change.
  const refundKey = key(o.outlet, 'order_refund', o.orderId + ':' + input.refundId);
  const seen = new Set<string>();
  let alreadyRefunded = 0;
  let feeCredited = 0;
  let replay: OrderRefund | undefined;
  for (const p of input.previous) {
    if (p?.mode !== mode || p.kind !== 'order_refund' || p.chargeKey !== o.key || p.policyVersion !== o.policyVersion ||
        p.currency !== 'INR' || p.outlet?.businessId !== o.outlet.businessId || p.outlet?.outletId !== o.outlet.outletId ||
        !validToken(p.refundId) || p.key !== key(o.outlet, 'order_refund', o.orderId + ':' + p.refundId) ||
        seen.has(p.key) || !validPaise(p.eligibleRefundPaise) || p.eligibleRefundPaise <= 0 ||
        !Number.isSafeInteger(p.amountPaise) || p.amountPaise > 0 ||
        p.eligibleRefundPaise > o.basePaise - alreadyRefunded || -p.amountPaise > o.amountPaise - feeCredited) {
      return quarantine('invalid_refund_history');
    }
    seen.add(p.key);
    alreadyRefunded += p.eligibleRefundPaise;
    feeCredited -= p.amountPaise;
    if (p.key === refundKey) replay = p;
  }
  // Recompute fee on the remaining eligible base (not each refund independently).
  if (feeCredited !== o.amountPaise - orderFee(o.basePaise - alreadyRefunded, o.bps)) return quarantine('invalid_refund_history');
  if (replay) {
    return replay.eligibleRefundPaise === input.eligibleRefundPaise
      ? skip('refund_already_previewed') : quarantine('refund_id_conflict');
  }
  if (input.eligibleRefundPaise > o.basePaise - alreadyRefunded) return quarantine('refund_exceeds_eligible_base');
  const remaining = o.basePaise - alreadyRefunded - input.eligibleRefundPaise;
  const feeDelta = orderFee(remaining, o.bps) - (o.amountPaise - feeCredited);
  // Keep zero-credit entries to retain eligible-base and idempotency history.
  return draft<OrderRefund>({
    ...common(o.outlet, o.policyVersion), kind: 'order_refund', key: refundKey,
    chargeKey: o.key, refundId: input.refundId, eligibleRefundPaise: input.eligibleRefundPaise, amountPaise: feeDelta,
  });
}

export function previewPosMonth(input: Readonly<{
  policy: Policy; outlet: Outlet; asOf: number; posEnabled: boolean; enabledAt: number;
}>): Result<PosMonth> {
  if (!validOutlet(input.outlet) || !validTime(input.asOf) || !validPolicy(input.policy)) return quarantine('invalid_subscription_input');
  if (input.posEnabled !== true) return skip('pos_not_enabled');
  if (!validTime(input.enabledAt)) return quarantine('invalid_entitlement_date');
  const startsAt = Math.max(input.enabledAt, input.policy.cutoverMillis);
  if (input.asOf < startsAt) return skip('subscription_not_effective');

  const [year, monthNumber] = istCalendarDate(input.asOf);
  const month = String(year).padStart(4, '0') + '-' + String(monthNumber).padStart(2, '0');
  const [startYear, startMonth, startDay] = istCalendarDate(startsAt);
  const daysInMonth = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const billableDays = year === startYear && monthNumber === startMonth
    ? daysInMonth - startDay + 1
    : daysInMonth;
  const amountPaise = Math.floor(
    (2 * input.policy.posMonthlyPaise * billableDays + daysInMonth) / (2 * daysInMonth),
  );
  return draft<PosMonth>({
    ...common(input.outlet, input.policy.version), kind: 'pos_month',
    key: key(input.outlet, 'pos_month', month), month, amountPaise,
  });
}


function istCalendarDate(timestamp: number): [number, number, number] {
  const parts = dateFmt.formatToParts(timestamp);
  const part = (type: 'year' | 'month' | 'day'): number =>
    Number(parts.find(p => p.type === type)!.value);
  return [part('year'), part('month'), part('day')];
}
