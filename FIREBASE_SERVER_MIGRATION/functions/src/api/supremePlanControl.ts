/** The only Supreme client mutation route for versioned plan controls.
 * All monetary state stays server-written, even for a Supreme browser.
 */
import { onRequest } from 'firebase-functions/v2/https';
import { randomUUID, createHash } from 'node:crypto';
import { join } from 'node:path';
import { initializeAdmin, getDB } from '../shared/firebase/admin';
import { supremeFromToken, requireSuperRole, HttpError, readJsonBody } from '../shared/http/tenant';
import { planUsagePilotEnabled, productionChannelControlAllowed } from '../shared/billing-v2/pilot';
import { previewLegacyMigration, applyLegacyMigration } from '../shared/billing-v2/legacy-migration';
const math = require(join(__dirname, '../vendor/shared/cost-math.js'));
const validId = (x: unknown): x is string => typeof x === 'string' && /^(?!__proto__$|constructor$|prototype$)[A-Za-z0-9_-]{1,128}$/.test(x);
const CHANNELS = ['pos','qr','app','riders','whatsapp'];
export const supremePlanControl = onRequest({ region: 'us-central1', cors: true, timeoutSeconds: 120, secrets: ['FIREBASE_DATABASE_URL'] }, async (req, res) => {
  res.set('Cache-Control','no-store');
  try {
    if (req.method !== 'POST') throw new HttpError(405,'Use POST');
    await initializeAdmin();
    const db = getDB();
    if (!productionChannelControlAllowed(db, req.path) && !(await planUsagePilotEnabled(db))) throw new HttpError(503,'This billing operation is not released on this project.');
    const who = await supremeFromToken(req);
    requireSuperRole(who);
    const body = await readJsonBody(req, 12000, 'Request too large');
    const { bid, oid } = body || {};
    if (!validId(bid) || !validId(oid) || bid === 'foodhubbie-demo') throw new HttpError(422,'Invalid restaurant');
    const ref = db.ref(`walletBilling/${bid}/${oid}`);
    const outlet = db.ref(`businesses/${bid}/outlets/${oid}`);
    const seed = (await ref.get()).val();
    if (!seed || !(await outlet.child('outletNo').get()).exists() && !(await outlet.orderByKey().limitToFirst(1).get()).exists()) throw new HttpError(404,'Restaurant not found');
    const now = Date.now();
    if (req.path === '/channel') {
      const { channel, stop } = body;
      if (!CHANNELS.includes(channel) || typeof stop !== 'boolean' || seed.planAccess?.version !== 2) throw new HttpError(422,'Invalid channel control');
      const key = randomUUID();
      const tx = await ref.transaction((current: any) => {
        const b = current || seed;
        const a = b.planAccess;
        if (a?.version !== 2) return undefined;
        return { ...b, planAccess: { ...a, stoppedChannels: { ...a.stoppedChannels, [channel]: stop },
          channelControl: { ...a.channelControl, [channel]: { stopped: stop, actor: who.uid, at: now } } },
          planChannelHistory: { ...b.planChannelHistory, [key]: { channel, stopped: stop, actor: who.uid, at: now } } };
      });
      if (!tx.committed) throw new HttpError(409,'Plan changed; retry');
      res.json({ ok: true }); return;
    }
    if (req.path === '/confirmed-usage-refund') {
      // Explicit operator-reviewed cash/external refund of the guest's eligible
      // item amount; this credits only FoodHubbie's usage fee and never sends
      // money back to the guest. Gateway refunds need provider evidence separately.
      const { orderId, refundId, chargeId, eligibleRefundPaise, reference, confirmed } = body;
      if (seed.planAccess?.ledgerEnabled !== true || !validId(orderId) || !validId(refundId) || !validId(chargeId) ||
          typeof reference !== 'string' || !reference.trim() || reference.trim().length > 120 ||
          !Number.isSafeInteger(eligibleRefundPaise) || eligibleRefundPaise <= 0 || confirmed !== true) throw new HttpError(422,'Verified refund reference and eligible item amount required');
      const id = 'refund-' + createHash('sha256').update([bid,oid,orderId,chargeId,refundId].join(':')).digest('hex');
      const receipt = { type:'refund',id,scope:{bid,oid},orderId,chargeId,verifier:'cash_refund',
        reference:who.uid+':'+reference.trim(),confirmed:true,eligibleRefundPaise,refundedAt:now };
      const eref = db.ref(`planUsageEvidence/${bid}/${oid}/${id}`);
      const previous = (await eref.get()).val();
      const matches = (cur:any) => cur?.eligibleRefundPaise === eligibleRefundPaise && cur?.reference === receipt.reference;
      if (previous) {
        if (!matches(previous)) throw new HttpError(409,'Refund reference already used for different evidence');
        res.json({ status:'queued', receiptId:id }); return;
      }
      const charge = seed.planUsage?.orders?.[orderId]?.charges?.[chargeId];
      if (!charge || charge.voided || eligibleRefundPaise > charge.basePaise-charge.refundedBasePaise) throw new HttpError(409,'Refund exceeds unreversed eligible items or original charge not found');
      const tx = await eref.transaction((cur:any)=> !cur ? receipt : (matches(cur) ? cur : undefined));
      if (!tx.committed) throw new HttpError(409,'Refund reference already used for different evidence');
      res.json({ status:'queued',receiptId:id });return;
    }
    if (req.path !== '/migration-preview' && req.path !== '/migration-apply') throw new HttpError(404,'Unknown route');
    const review = { bid, oid, operator: who.uid, renewalAt: Number(body.renewalAt), plan: body.plan,
      growthAllocationPaise: Number(body.growthAllocationPaise), whatsappAllocationPaise: Number(body.whatsappAllocationPaise),
      whatsappChosen: body.whatsappChosen };
    const [ordersSnap, campaignsSnap] = await Promise.all([outlet.child('orders').get(),outlet.child('bot/promotions/campaigns').get()]);
    const preview = previewLegacyMigration(seed, ordersSnap.val() || {}, campaignsSnap.val() || {}, review, now, math);
    const s = preview.snapshot;
    if (req.path === '/migration-preview') {
      res.json({ reviewedHash: preview.reviewedHash, canApply: preview.canApply, cutoverAt: s.cutoverAt,
        balancePaise: s.legacyBalancePaise, orderFeesPaise: s.legacyOrderFeesPaise,
        paidPaise: s.legacyPaidPaise, legacyUsagePaise: s.legacyUsagePaise, chargesPaise: s.legacyChargesPaise,
        remainingLegacyBalancePaise: s.remainingLegacyBalancePaise, allocation: s.allocation, orderCount: Object.keys(s.fees).length });
      return;
    }
    if (typeof body.approvedHash !== 'string' || !preview.canApply || body.approvedHash !== preview.reviewedHash) throw new HttpError(409,'Review changed or renewal not reached; preview again.');
    let first = true;
    const tx = await ref.transaction((current: any) => {
      const row = current ?? (first ? seed : null); first = false;
      if (!row) return undefined;
      return applyLegacyMigration(row, preview, body.approvedHash, now);
    });
    if (!tx.committed) throw new HttpError(409,'Migration did not commit');
    await outlet.child('planBillingPilot').set(true);
    res.json({ ok: true, cutoverAt: s.cutoverAt });
  } catch (e: any) {
    // Errors from pure validators are actionable review issues; no raw database or credential details.
    res.status(e instanceof HttpError ? e.status : 422).json({ error: e instanceof HttpError ? e.message : 'Unable to apply verified plan control. Review renewal, balance, and allocation.' });
  }
});
