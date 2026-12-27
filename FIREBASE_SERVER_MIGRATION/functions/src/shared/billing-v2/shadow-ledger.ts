/**
 * Local-only, no-charge shadow journal. No admin SDK, function registration,
 * merchant wallet, payment-provider calls, or production configuration.
 */
import { isDeepStrictEqual } from 'node:util';
import { previewOrderCharge, previewOrderRefund, previewPosMonth } from './quote';

type FromQuote<T> = T extends { status: 'draft'; entry: infer Entry } ? Entry : never;
type OrderInput = Parameters<typeof previewOrderCharge>[0];
type OrderEntry = FromQuote<ReturnType<typeof previewOrderCharge>>;
type RefundInput = Parameters<typeof previewOrderRefund>[0];
type RefundEntry = FromQuote<ReturnType<typeof previewOrderRefund>>;
type PosInput = Parameters<typeof previewPosMonth>[0];
type PosEntry = FromQuote<ReturnType<typeof previewPosMonth>>;
type Outlet = OrderInput['outlet'];
type Entry = OrderEntry | RefundEntry | PosEntry;

type Outcome<T extends Entry> =
  | Readonly<{ status: 'recorded' | 'duplicate'; entry: T }>
  | Readonly<{ status: 'skipped' | 'quarantined'; reason: string }>;
type JournalNode =
  | Readonly<{ charge: OrderEntry; refunds?: Readonly<Record<string, RefundEntry>> }>
  | Readonly<{ charge: PosEntry }>;
type Scope = Readonly<
  { outlet: Outlet; bucket: 'orders'; item: string } |
  { outlet: Outlet; bucket: 'posMonths'; item: string }
>;
type Decision<T extends Entry> = Readonly<{ value: Outcome<T>; next?: JournalNode }>;

/**
 * Inject stand-ins only in tests; never pass a production implementation.
 * The reducer may re-run on conflict; it must have no side effects.
 */
export interface ShadowTestPort {
  transact<T extends Entry>(scope: Scope, reduce: (current: unknown) => Decision<T>): Promise<Outcome<T>>;
}

const own = (value: object, k: string) => Object.prototype.hasOwnProperty.call(value, k);
const pattern = /^[A-Za-z0-9_-]{1,128}$/;
const monthPattern = /^\d{4}-(?:0[1-9]|1[0-2])$/;
const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);
const refundSlot = (refundId: string) => 'r_' + refundId;
const isId = (x: unknown): x is string => typeof x === 'string' && pattern.test(x);
const validOutlet = (outlet: Outlet | undefined): outlet is Outlet => !!outlet && isId(outlet.businessId) && isId(outlet.outletId);
const outletMatches = (x: unknown, outlet: Outlet) => object(x) && x.businessId === outlet.businessId && x.outletId === outlet.outletId;
const orderKey = (outlet: Outlet, orderId: string) => [outlet.businessId, outlet.outletId, 'order_fee', orderId].join(':');
const skip = (reason: string) => ({ value: { status: 'skipped', reason } } as const);
const quarantine = (reason: string) => ({ value: { status: 'quarantined', reason } } as const);
const duplicate = <T extends Entry>(entry: T): Decision<T> => ({ value: { status: 'duplicate', entry } });
const append = <T extends Entry>(entry: T, next: JournalNode): Decision<T> => ({ value: { status: 'recorded', entry }, next });

export function createShadowLedger(port: ShadowTestPort) {
  return Object.freeze({
    async previewAndRecordOrder(input: OrderInput): Promise<Outcome<OrderEntry>> {
      const quote = previewOrderCharge(input);
      if (quote.status !== 'draft') return quote;
      const entry = quote.entry;
      return port.transact({ outlet: entry.outlet, bucket: 'orders', item: entry.orderId }, current => {
        if (current === null) return append(entry, { charge: entry });
        if (!object(current) || !isDeepStrictEqual(current.charge, entry)) return quarantine('order_key_conflict');
        return duplicate(entry);
      });
    },
    async previewAndRecordRefund(
      input: Omit<RefundInput, 'original' | 'previous'> & Readonly<{
        outlet: Outlet; orderId: string; environment: 'sandbox_fixture';
      }>
    ): Promise<Outcome<RefundEntry>> {
      if (input.environment !== 'sandbox_fixture') return skip('not_a_billable_fixture').value;
      if (!validOutlet(input.outlet) || !isId(input.orderId) || !isId(input.refundId)) return quarantine('invalid_refund_identity').value;
      const outlet = Object.freeze({ businessId: input.outlet.businessId, outletId: input.outlet.outletId });
      const event = Object.freeze({ ...input, outlet });
      const { orderId } = event;
      const slot = refundSlot(event.refundId);
      return port.transact({ outlet, bucket: 'orders', item: orderId }, current => {
        if (current === null) return skip('original_charge_not_found');
        if (!object(current) || !object(current.charge) || current.charge.key !== orderKey(outlet, orderId) ||
            !outletMatches(current.charge.outlet, outlet) || current.charge.orderId !== orderId ||
            (own(current, 'refunds') && !object(current.refunds))) return quarantine('invalid_shadow_order');
        const refunds = (current.refunds ?? {}) as Record<string, RefundEntry>;
        // Each test scope is intentionally bounded. No historical backfills.
        const priorKeys = Object.keys(refunds);
        if (priorKeys.length > 128 || priorKeys.some(k => !isId(refunds[k]?.refundId) || refundSlot(refunds[k].refundId) !== k)) return quarantine('invalid_refund_history');
        const original = current.charge as unknown as OrderEntry;
        const quote = previewOrderRefund({ ...event, original, previous: Object.values(refunds) });
        if (quote.status !== 'draft') {
          if (quote.reason === 'refund_already_previewed' && own(refunds, slot)) return duplicate(refunds[slot]);
          return { value: quote };
        }
        if (priorKeys.length >= 128) return quarantine('fixture_refund_limit');
        return append(quote.entry, { charge: original, refunds: { ...refunds, [slot]: quote.entry } });
      });
    },
    async previewAndRecordPos(input: PosInput & { environment: 'sandbox_fixture' }): Promise<Outcome<PosEntry>> {
      if (input.environment !== 'sandbox_fixture') return skip('not_a_billable_fixture').value;
      const quote = previewPosMonth(input);
      if (quote.status !== 'draft') return quote;
      const entry = quote.entry;
      return port.transact({ outlet: entry.outlet, bucket: 'posMonths', item: entry.month }, current => {
        if (current === null) return append(entry, { charge: entry });
        const saved = object(current) ? current.charge : null;
        if (!object(saved) || !isId(saved.policyVersion) ||
            !isDeepStrictEqual(saved, { ...entry, policyVersion: saved.policyVersion })) return quarantine('pos_month_conflict');
        // The first full-month snapshot stays; a later version cannot post the month again.
        return duplicate(saved as unknown as PosEntry);
      });
    },
  });
}

export const shadowFixtureRoot = '__foodhubbie_shadow_billing_v2';

/** Strictly loopback + synthetic bill project. Uses emulator-only REST ETag CAS. */
export function createLoopbackShadowPort(options: { host: string; projectId: string }): ShadowTestPort {
  const match = /^127\.0\.0\.1:([1-9]\d{0,4})$/.exec(options.host);
  if (!match || Number(match[1]) > 65535 || !/^demo-foodhubbie-[a-z][a-z0-9-]{0,13}$/.test(options.projectId)) {
    throw new TypeError('Shadow ledger requires an explicit 127.0.0.1 port and demo-foodhubbie-* project');
  }
  const origin = 'http://' + options.host;
  const namespace = options.projectId + '-default-rtdb';
  const pathFor = (scope: Scope) => {
    if (!validOutlet(scope.outlet) ||
        !((scope.bucket === 'orders' && isId(scope.item)) ||
          (scope.bucket === 'posMonths' && typeof scope.item === 'string' && monthPattern.test(scope.item)))) {
      throw new TypeError('Invalid shadow journal scope');
    }
    return origin + '/' + [shadowFixtureRoot, scope.outlet.businessId, scope.outlet.outletId, scope.bucket, scope.item].join('/') +
      '.json?ns=' + namespace;
  };
  return Object.freeze({
    async transact<T extends Entry>(scope: Scope, reduce: (current: unknown) => Decision<T>): Promise<Outcome<T>> {
      const url = pathFor(scope);
      const signal = AbortSignal.timeout(10000);
      const get = () => fetch(url, {
        headers: { 'X-Firebase-ETag': 'true', Authorization: 'Bearer owner' }, redirect: 'error', signal,
      });
      let response = await get();
      for (let attempt = 0; attempt < 8; attempt += 1) {
        if (!response.ok) throw new Error('Shadow emulator read failed (' + response.status + ')');
        const etag = response.headers.get('etag');
        if (!etag) throw new Error('Shadow emulator returned no transaction tag');
        const decision = reduce(await response.json());
        if (decision.next === undefined) return decision.value;
        const write = await fetch(url, {
          method: 'PUT', redirect: 'error', signal,
          headers: { 'If-Match': etag, 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
          body: JSON.stringify(decision.next),
        });
        await write.text();
        if (write.ok) return decision.value;
        if (write.status !== 412) throw new Error('Shadow emulator write failed (' + write.status + ')');
        // Another fixture won the CAS; rerun the same pure decision against it.
        if (attempt === 7) break;
        await new Promise(resolve => setTimeout(resolve, 5 * (attempt + 1)));
        response = await get();
      }
      throw new Error('Shadow emulator contention: retry with the same event key');
    },
  });
}
