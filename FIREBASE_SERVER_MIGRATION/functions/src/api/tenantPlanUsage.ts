/**
 * Isolated checkout provenance + authenticated collection adapter.
 * No amount or rate is accepted from a settlement request. New customer orders
 * obtain a server ticket BEFORE the direct RTDB write; all evidence paths are
 * inaccessible to clients. Unmatched or modified lines require review.
 */
import { onRequest } from 'firebase-functions/v2/https';
import { createHash } from 'node:crypto';
import { initializeAdmin, getDB, getAuth } from '../shared/firebase/admin';
import { HttpError, readJsonBody } from '../shared/http/tenant';
import { planUsageAllowed, productionDatabaseTarget, PRODUCTION_PLAN_PROJECT } from '../shared/billing-v2/pilot';
import { snapshotOrigin, Origin } from '../shared/billing-v2/usage-ledger';
import { itemFingerprint, strictPaise, verifiedGross, billDiscountSharePaise } from '../shared/billing-v2/order-evidence';
import { makeOrderFinalizer } from '../shared/order-finalizer/factory';
const validId = (x: unknown): x is string => typeof x === 'string' && /^(?!__proto__$|constructor$|prototype$)[A-Za-z0-9_-]{1,128}$/.test(x);
const get = async (ref: any) => (await ref.get()).val();
const token = async (req: any) => {
  const h = String(req.headers.authorization || '');
  if (!h.startsWith('Bearer ')) return null;
  try { return await getAuth().verifyIdToken(h.slice(7)); } catch { throw new HttpError(401,'Invalid sign-in'); }
};
const anonymous = (who: any) => who && who.firebase?.sign_in_provider === 'anonymous';
const stableId = (s: string) => createHash('sha256').update(s).digest('hex');
const validPhone = (v: unknown) => typeof v === 'string' && /^[6-9]\d{9}$/.test(v);
export const tenantPlanUsage = onRequest({ region: 'us-central1', cors: true, timeoutSeconds: 90, secrets: ['FIREBASE_DATABASE_URL'] }, async (req,res) => {
  res.set('Cache-Control','no-store');
  try {
    if (req.method !== 'POST') throw new HttpError(405,'Use POST');
    const live = [process.env.GCLOUD_PROJECT, process.env.GOOGLE_CLOUD_PROJECT].includes(PRODUCTION_PLAN_PROJECT);
    if (live && !productionDatabaseTarget()) throw new HttpError(503,'Production plan usage is not released.');
    await initializeAdmin();
    const db = getDB();
    const body = await readJsonBody(req, 100000, 'Request too large');
    const { bid, oid, orderId } = body || {};
    if (!validId(bid) || !validId(oid) || !validId(orderId) || bid === 'foodhubbie-demo') throw new HttpError(422,'Invalid restaurant or order');
    if (!(await planUsageAllowed(db, bid, oid))) throw new HttpError(503,'Plan usage is not released for this restaurant.');
    const outlet = db.ref(`businesses/${bid}/outlets/${oid}`);
    const billing = await get(db.ref(`walletBilling/${bid}/${oid}`));
    if (billing?.planAccess?.ledgerEnabled !== true || billing.planAccess.version !== 2) { res.json({ mode:'legacy' }); return; }
    if (await get(outlet.child('disabled')) === true) throw new HttpError(403,'Restaurant unavailable');
    const who = await token(req);
    const orderRef = outlet.child(`orders/${orderId}`);
    const proofRef = db.ref(`planOrderOrigins/${bid}/${oid}/${orderId}`);
    const now = Date.now();
    if (req.path === '/prepare') {
      const data = body.order;
      if (!data || data.orderId !== orderId || !['QR','APP','webview_delivery'].includes(data.source) || data.paymentStatus !== 'Pending') throw new HttpError(422,'Invalid checkout');
      const oldOrder = await get(orderRef);
      if (oldOrder) throw new HttpError(409,'Order already exists');
      let origin: Origin, binding: any;
      if (data.source === 'QR') {
        if (!validId(data.tableId) || !validId(data.sessionId) || typeof body.tableToken !== 'string') throw new HttpError(422,'Invalid table session');
        const [table, session] = await Promise.all([get(outlet.child(`tables/${data.tableId}`)),get(outlet.child(`tableSessions/${data.sessionId}`))]);
        if (!table?.token || table.token !== body.tableToken || table.active === false || table.currentSession !== data.sessionId ||
            !session || session.tableId !== data.tableId || !['open','active'].includes(session.status)) throw new HttpError(403,'Table session is not active');
        origin = snapshotOrigin(billing.planAccess,'qr','table_session',data.sessionId,now);
        binding = { tableId:data.tableId, sessionId:data.sessionId };
      } else if (data.source === 'APP') {
        if (!anonymous(who) || data.appUid !== who.uid || !validPhone(data.phone)) throw new HttpError(403,'App checkout identity required');
        origin = snapshotOrigin(billing.planAccess,'app','app_checkout',who.uid,now);
        binding = { uid:who.uid };
      } else {
        if (!validId(data.webviewToken) || !validPhone(data.phone)) throw new HttpError(422,'Invalid checkout link');
        const tokenId = data.webviewToken;
        const pub = await get(outlet.child(`webviewTokens/${tokenId}`));
        if (!pub || pub.used !== false) throw new HttpError(403,'Checkout link used or unavailable');
        if (pub.phone === 'anonymous' && anonymous(who) && pub.anonUid === who.uid) {
          origin = snapshotOrigin(billing.planAccess,'app','app_checkout',who.uid,now); binding = { uid:who.uid, webviewToken:tokenId };
        } else {
          // WhatsApp remains an independently released channel in the live pilot.
          if (live) throw new HttpError(403,'WhatsApp ordering is temporarily unavailable.');
          const privateRef = db.ref(`billingWhatsAppIntents/${bid}/${oid}/${tokenId}`);
          const intent = await get(privateRef);
          if (!intent || !validPhone(intent.phone) || intent.phone !== data.phone || !Number.isSafeInteger(intent.issuedAt) ||
              intent.issuedAt > now || now-intent.issuedAt > 3600000 || (intent.orderId && intent.orderId !== orderId)) throw new HttpError(403,'WhatsApp checkout link not verified');
          origin = snapshotOrigin(billing.planAccess,'whatsapp','bot_checkout_link',tokenId,now); binding = { webviewToken:tokenId };
          // Private one-order reservation prevents reuse even if the browser
          // forgets to update the public used flag or the requests race.
          let first = true;
          const claim = await privateRef.transaction((cur:any) => {
            const i = cur ?? (first ? intent : null); first=false;
            return i && (!i.orderId || i.orderId === orderId) ? { ...i, orderId } : undefined;
          });
          if (!claim.committed) throw new HttpError(409,'WhatsApp link already reserved');
        }
      }
      const itemsHash = itemFingerprint(data.items);
      let monetaryEvidence: any;
      try {
        const [dishes, combos] = await Promise.all([get(outlet.child('dishes')),get(outlet.child('combos'))]);
        const grossPaise = verifiedGross(data.items,dishes,combos);
        const { discountEngine } = makeOrderFinalizer(bid,oid);
        const customer = data.source !== 'QR' && validPhone(data.phone) ? await get(outlet.child(`customers/${data.phone}`)) : null;
        const code = String(data.discountSource || '').startsWith('coupon:') ? data.discountSource.slice(7) : null;
        const verifiedDiscount = await discountEngine.evaluateDiscount({ OUTLET:oid, customer, subtotal:grossPaise/100,
          couponCode:code, cart:Array.isArray(data.items) ? data.items : Object.values(data.items || {}), channel:'website' });
        const discountPaise = strictPaise(Number(verifiedDiscount?.amount || 0));
        if (discountPaise > grossPaise) throw Error('Discount exceeds eligible subtotal');
        monetaryEvidence = { grossPaise, discountPaise };
      } catch { monetaryEvidence = { requiresReview:true }; }
      const proof = { origin, binding, source:data.source, ...monetaryEvidence, itemsHash,
        preparedAt:now, expiresAt:now+10*60000 };
      const existing = await get(proofRef);
      // Ticket is immutable. A retry can only use an identical item/source/
      // identity claim, and receives the original quote rather than repricing.
      const same = (p:any) => p?.source === proof.source && p.itemsHash === proof.itemsHash &&
        JSON.stringify(p.binding) === JSON.stringify(proof.binding) && p.expiresAt >= now;
      if (existing) {
        if (!same(existing)) throw new HttpError(409,'Checkout already reserved; create a new order');
        res.json({ mode:'pilot', ready:true }); return;
      }
      const tx = await proofRef.transaction((cur:any) => !cur ? proof : same(cur) ? cur : undefined);
      if (!tx.committed) throw new HttpError(409,'Checkout already reserved');
      res.json({ mode:'pilot', ready:true }); return;
    }
    if (req.path !== '/settle' && req.path !== '/void') throw new HttpError(404,'Unknown usage route');
    if (!who || anonymous(who)) throw new HttpError(401,'Staff or assigned rider sign-in required');
    const [order, staff, rider, proof] = await Promise.all([get(orderRef),get(db.ref(`admins/${who.uid}`)),get(outlet.child(`riders/${who.uid}`)),get(proofRef)]);
    const isStaff = !!staff && (staff.isSuper === true || staff.isSupreme === true ||
      staff.businessId === bid && staff.outlet === oid && ['owner','admin','manager','cashier','super admin'].includes(String(staff.role||'').toLowerCase())) && staff.isDemo !== true;
    const isRider = !!rider && rider.active !== false && order?.riderId === who.uid && order?.status === 'Delivered';
    if (!isStaff && !isRider) throw new HttpError(403,'Not authorized for order collection');
    if (req.path === '/void') {
      if (!isStaff || !order || order.paymentStatus !== 'Unpaid') throw new HttpError(409,'A staff-confirmed table payment void is required');
      const previous = billing.planUsage?.orders?.[orderId];
      const saved = previous?.charges?.[previous.activeChargeId];
      if (!saved || saved.voided) { res.json({ status:'no_active_charge' }); return; }
      if (previous.origin.channel !== 'qr') throw new HttpError(422,'Non-table refunds require confirmed refund review');
      const id = 'void-'+stableId([bid,oid,orderId,previous.activeChargeId].join(':'));
      const receipt = { type:'refund',id,scope:{bid,oid},orderId,chargeId:previous.activeChargeId,verifier:'staff_void',
        reference:who.uid,confirmed:true,eligibleRefundPaise:saved.basePaise-saved.refundedBasePaise,refundedAt:now };
      await db.ref(`planUsageEvidence/${bid}/${oid}/${id}`).transaction((cur:any)=>cur || receipt);
      res.json({ status:'queued',receiptId:id });return;
    }
    if (!order || !proof || proof.requiresReview === true || order.source !== proof.source || itemFingerprint(order.items) !== proof.itemsHash ||
        strictPaise(order.subtotal) !== proof.grossPaise || strictPaise(order.discount || 0) !== proof.discountPaise) throw new HttpError(409,'Order evidence needs reconciliation');
    if (!['Served','Delivered'].includes(order.status) || (order.paymentStatus !== 'Paid' && !(order.status === 'Delivered' && order.paymentCollected === true))) throw new HttpError(409,'Order is not confirmed paid and fulfilled');
    if (!['cash','upi','card','cod','loyalty','bank','online','split','mixed'].includes(String(order.paymentMethod||'').toLowerCase())) throw new HttpError(409,'Collection method requires review');
    let eligiblePaise = proof.grossPaise-proof.discountPaise;
    if (proof.origin.channel === 'qr') {
      const session = await get(outlet.child(`tableSessions/${proof.binding.sessionId}`));
      const groupId = order.orderGroupId;
      const bill = groupId ? session?.orderGroups?.[groupId] : session;
      if (!bill || !['paid','closed'].includes(bill.status) || !Array.isArray(bill.orders) || !bill.orders.includes(orderId)) throw new HttpError(409,'Table bill is not settled');
      const ids = bill.orders.filter(validId).sort();
      const rows = await Promise.all(ids.map(id => get(outlet.child('orders/'+id))));
      const valid = ids.map((id,i)=>({id,o:rows[i]})).filter(x=>x.o && x.o.status !== 'Cancelled');
      const discount = strictPaise(bill.discount || 0);
      eligiblePaise -= billDiscountSharePaise(valid.map(x=>x.id),valid.map(x=>strictPaise(x.o.subtotal)-strictPaise(x.o.discount||0)),discount,orderId);
    }
    // An authenticated collection attestation is not a bank/gateway capture.
    // Stable settlement sequence: replay returns queued/existing; full verified
    // void alone allows a later new sequence for the same accepted order.
    const prior = billing.planUsage?.orders?.[orderId];
    const current = prior?.charges?.[prior.activeChargeId];
    if (current && current.voided !== true) { res.json({ status:'already_recorded' }); return; }
    const seq = Object.keys(prior?.charges || {}).length+1;
    const receiptId = 'charge-'+stableId([bid,oid,orderId,seq].join(':'));
    const receipt = { type:'charge', id:receiptId, scope:{bid,oid}, orderId, origin:proof.origin, eligiblePaise,
      settlement:{ id:receiptId, verifier:isRider?'cod_collection':'staff_collection', reference:who.uid,
        fulfilled:true, confirmed:true, collectedAt:now } };
    const evidenceRef = db.ref(`planUsageEvidence/${bid}/${oid}/${receiptId}`);
    const tx = await evidenceRef.transaction((cur:any)=>cur || receipt);
    if (!tx.committed) throw new HttpError(409,'Collection evidence is pending');
    res.json({ status:'queued', receiptId });
  } catch(e:any) {
    const orderingUnavailable = ['Online ordering is temporarily unavailable.', 'Growth channel unavailable', 'Channel suspended', 'WhatsApp is not funded'].includes(e?.message);
    res.status(orderingUnavailable ? 403 : e instanceof HttpError ? e.status : 422).json({ error:orderingUnavailable ? 'Online ordering is temporarily unavailable. Please contact the restaurant or order at the counter.' : e instanceof HttpError ? e.message : 'Order evidence needs reconciliation.' });
  }
});
