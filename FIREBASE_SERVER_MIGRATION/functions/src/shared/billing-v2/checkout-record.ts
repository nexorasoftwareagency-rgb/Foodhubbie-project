import type { Database } from 'firebase-admin/database';

const token = /^[A-Za-z0-9_-]{1,128}$/;
const sourceProofs = {
  qr: ['table_session'],
  app: ['app_checkout'],
  whatsapp: ['bot_ingress', 'bot_checkout_link'],
  pos: ['staff_pos'],
} as const;

type Channel = keyof typeof sourceProofs;
type Proof = {
  [C in Channel]: Readonly<{ channel: C; verifier: typeof sourceProofs[C][number] }>;
}[Channel];

export type CheckoutScope = Readonly<{ businessId: string; outletId: string; orderId: string }>;
export type CheckoutRecord = Readonly<{
  origin: Proof & Readonly<{ reference: string }>;
  acceptedAt: number;
  eligibleItemsPaise: number;
}>;

function pathFor(scope: CheckoutScope): string {
  const { businessId, outletId, orderId } = scope;
  if (![businessId, outletId, orderId].every(value => typeof value === 'string' && token.test(value))) {
    throw new RangeError('Invalid checkout scope');
  }
  return `billingCheckoutRecords/${businessId}/${outletId}/${orderId}`;
}

function validRecord(record: CheckoutRecord): boolean {
  const { origin, acceptedAt, eligibleItemsPaise } = record;
  const verifiers = origin && Object.prototype.hasOwnProperty.call(sourceProofs, origin.channel)
    ? sourceProofs[origin.channel] as readonly string[]
    : [];
  return !!origin && verifiers.includes(origin.verifier)
    && typeof origin.reference === 'string' && origin.reference.trim().length > 0
    && origin.reference.length <= 256
    && Number.isSafeInteger(acceptedAt) && acceptedAt > 0 && acceptedAt <= Date.now()
    && Number.isSafeInteger(eligibleItemsPaise) && eligibleItemsPaise >= 0;
}

function sameRecord(left: CheckoutRecord, right: CheckoutRecord): boolean {
  return left.acceptedAt === right.acceptedAt && left.eligibleItemsPaise === right.eligibleItemsPaise
    && left.origin.channel === right.origin.channel && left.origin.verifier === right.origin.verifier
    && left.origin.reference === right.origin.reference;
}

/**
 * Only call from server checkout code that has independently verified origin,
 * acceptance time and catalog pricing. This store does not verify client claims.
 * The RTDB path is outside businesses and has no client grants.
 */
export async function recordVerifiedCheckout(
  db: Pick<Database, 'ref'>,
  scope: CheckoutScope,
  checkout: CheckoutRecord,
): Promise<'recorded' | 'replayed'> {
  if (!validRecord(checkout)) throw new RangeError('Invalid verified checkout record');
  const { acceptedAt, eligibleItemsPaise, origin: { channel, verifier, reference } } = checkout;
  const record = { acceptedAt, eligibleItemsPaise, origin: { channel, verifier, reference } };
  const ref = db.ref(pathFor(scope));
  const result = await ref.transaction(existing => existing === null ? record : undefined);
  if (result.committed) return 'recorded';
  const existing = result.snapshot.val() as CheckoutRecord | null;
  if (existing && validRecord(existing) && sameRecord(existing, checkout)) return 'replayed';
  throw new Error('Conflicting verified checkout record');
}

export async function readVerifiedCheckout(
  db: Pick<Database, 'ref'>,
  scope: CheckoutScope,
): Promise<CheckoutRecord | null> {
  const value = (await db.ref(pathFor(scope)).get()).val() as CheckoutRecord | null;
  if (value !== null && !validRecord(value)) throw new Error('Invalid stored checkout record');
  return value;
}
