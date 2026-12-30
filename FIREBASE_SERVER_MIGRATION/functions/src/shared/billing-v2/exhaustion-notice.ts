/** Durable WhatsApp exhaustion delivery. Sender is injected so tests never
 * contact Meta. An ambiguous send is NOT blindly retried: a provider might
 * have accepted it before the connection failed. Ops sees needs_review.
 */
import { randomUUID } from 'node:crypto';

export type NoticeSendResult = { providerId: string };
export type NoticeSender = (recipient: string, notice: { bid: string; oid: string; episode: number }) => Promise<NoticeSendResult>;

export async function deliverExhaustionNotice(db: any, bid: string, oid: string, key: string, send: NoticeSender, now: number, allowedRecipient: string) {
  if (![bid, oid, key].every(s => /^[A-Za-z0-9_-]{1,128}$/.test(s)) || bid === 'foodhubbie-demo') return 'invalid_scope';
  const outletRef = db.ref(`walletBilling/${bid}/${oid}`);
  const noticeRef = outletRef.child(`planNoticeOutbox/${key}`);
  const initial = (await noticeRef.get()).val();
  if (!initial || initial.type !== 'whatsapp_credit_exhausted' || initial.bid !== bid || initial.oid !== oid) return 'invalid_notice';
  if (initial.state !== 'pending') return initial.state;
  // Verified operator-maintained phone; never send to a number supplied by
  // an order, a guest, or editable outlet settings.
  const contact = (await db.ref(`planBillingContacts/${bid}/${oid}`).get()).val();
  if (contact?.verified !== true || !/^91[6-9]\d{9}$/.test(contact.phone || '') || contact.phone !== allowedRecipient) {
    await noticeRef.update({ lastReason: 'verified_test_admin_contact_required' });
    return 'pending';
  }
  const claim = randomUUID();
  let first = true;
  const tx = await noticeRef.transaction((current: any) => {
    const n = current ?? (first ? initial : null); first = false;
    if (n?.state !== 'pending') return undefined;
    return { ...n, state: 'sending', claim, attemptedAt: now };
  });
  if (!tx.committed) return 'claimed_elsewhere';
  try {
    const reply = await send(contact.phone, { bid, oid, episode: initial.episode });
    if (!reply?.providerId) throw new Error('No provider message reference');
    await noticeRef.transaction((n: any) => n?.claim === claim && n.state === 'sending'
      ? { ...n, state: 'sent', sentAt: now, providerId: reply.providerId } : undefined);
    return 'sent';
  } catch {
    // Including timeout/5xx. No automatic duplicate sends; the immutable
    // dashboard notice remains visible and Supreme can check provider logs.
    await noticeRef.transaction((n: any) => n?.claim === claim && n.state === 'sending'
      ? { ...n, state: 'needs_review', lastReason: 'delivery_unconfirmed' } : undefined);
    return 'needs_review';
  }
}
