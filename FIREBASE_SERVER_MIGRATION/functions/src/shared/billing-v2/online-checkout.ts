import type { Database } from 'firebase-admin/database';
import { CheckoutScope, readVerifiedCheckout, recordVerifiedCheckout } from './checkout-record';
import { checkoutEligiblePaise } from './checkout-pricing';

const safeId = /^[A-Za-z0-9_-]{1,128}$/;
const linkLifetime = 60 * 60 * 1000;
export const isCheckoutId = (v: unknown): v is string => typeof v === 'string' && safeId.test(v);

export async function isCheckoutBillingActive(db: Database, bid: string, oid: string, at: number) {
  if (![bid, oid].every(isCheckoutId) || bid === 'foodhubbie-demo' || !Number.isSafeInteger(at)) return false;
  const wallet = db.ref(`billingV2Wallet/${bid}/${oid}`);
  const [effective, captured] = await Promise.all([
    wallet.child('enrollment/effectiveAt').get(), wallet.child('legacyCapturedAt').get(),
  ]);
  const start = effective.val();
  return Number.isSafeInteger(start) && start > 0 && captured.val() === start && at >= start;
}

export async function prepareAppBillingCheckout(db: Database, scope: CheckoutScope, uid: string, now: number) {
  const { businessId: bid, outletId: oid, orderId } = scope;
  if (![bid, oid, orderId, uid].every(isCheckoutId)) throw new RangeError('Invalid checkout identity');
  if (!await isCheckoutBillingActive(db, bid, oid, now)) return 'legacy';
  const ref = db.ref(`billingAppIntents/${bid}/${oid}/${orderId}`);
  const tx = await ref.transaction(current => current === null ? { uid, issuedAt: now } : undefined);
  if (!tx.committed && tx.snapshot.val()?.uid !== uid) throw new Error('Order ID already reserved');
  return 'prepared';
}

type OnlineOrder = {
  source?: string; status?: string; appUid?: string; webviewToken?: string; phone?: string;
  items?: Record<string, unknown> | unknown[]; discountSource?: string;
};

export async function recordOnlineBillingCheckout(db: Database, scope: CheckoutScope, order: OnlineOrder, acceptedAt: number) {
  const { businessId: bid, outletId: oid, orderId } = scope;
  if (![bid, oid, orderId].every(isCheckoutId) || order.status !== 'Placed'
    || (order.source !== 'APP' && order.source !== 'webview_delivery')
    || !await isCheckoutBillingActive(db, bid, oid, acceptedAt)) return 'skipped';
  const app = order.source === 'APP';
  const sourceKey = app ? orderId : order.webviewToken;
  if (!isCheckoutId(sourceKey) || !/^\d{10}$/.test(order.phone || '')) return 'skipped';
  const origin = app
    ? { channel: 'app', verifier: 'app_checkout', reference: orderId } as const
    : { channel: 'whatsapp', verifier: 'bot_checkout_link', reference: sourceKey } as const;
  const previous = await readVerifiedCheckout(db, scope);
  if (previous) {
    if (previous.acceptedAt === acceptedAt && previous.origin.channel === origin.channel
      && previous.origin.reference === origin.reference) return 'replayed';
    throw new Error('Conflicting online checkout evidence');
  }
  const intent = db.ref(`${app ? 'billingAppIntents' : 'billingWhatsAppIntents'}/${bid}/${oid}/${sourceKey}`);
  const matches = (claim: any) => {
    if (!claim || !Number.isSafeInteger(claim.issuedAt) || claim.issuedAt > acceptedAt
      || acceptedAt - claim.issuedAt > linkLifetime) return false;
    return app ? isCheckoutId(order.appUid) && claim.uid === order.appUid : claim.phone === order.phone;
  };
  const seed = (await intent.get()).val();
  if (!matches(seed)) return 'skipped';
  const customer = (await db.ref(`businesses/${bid}/outlets/${oid}/customers/${order.phone}`).get()).val();
  const eligibleItemsPaise = await checkoutEligiblePaise(db, bid, oid, order, acceptedAt, customer);
  if (eligibleItemsPaise === null) return 'skipped';
  if (!app) {
    const tx = await intent.transaction(current => {
      const claim = current || seed;
      if (!matches(claim) || (claim.orderId && claim.orderId !== orderId)) return;
      return { ...claim, orderId };
    });
    if (!tx.committed) return 'skipped';
  }
  return recordVerifiedCheckout(db, scope, { origin, acceptedAt, eligibleItemsPaise });
}
