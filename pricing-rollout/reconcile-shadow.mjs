/**
 * Offline synthetic reconciliation only. No external records, network, Firebase,
 * payment requests, writes, or runtime registration. This is not an adapter.
 * Run with Node 22.18+ (native TypeScript stripping).
 */
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { costIndexFor, orderFeePaise } from '../shared/cost-math.js';
import { createBillingPolicy, previewOrderCharge, previewOrderRefund, previewPosMonth }
  from '../FIREBASE_SERVER_MIGRATION/functions/src/shared/billing-v2/quote.ts';

const monthFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit' });
const month = (ms) => {
  const p = monthFmt.formatToParts(ms);
  return p.find(x => x.type === 'year').value + '-' + p.find(x => x.type === 'month').value;
};
const at = (day) => Date.parse(day);
const cutover = at('2026-12-01T00:00:00+05:30');
const accepted = at('2026-12-02T10:00:00+05:30');
const december = at('2026-12-31T23:59:59+05:30');
const january = at('2027-01-01T00:00:00+05:30');
const policy = createBillingPolicy('shadow_dec_2026', cutover);
const north = { businessId: 'demo-restaurants', outletId: 'demo-north' };
const south = { businessId: 'demo-restaurants', outletId: 'demo-south' };
const east = { businessId: 'demo-restaurants', outletId: 'demo-east' };
const other = { businessId: 'different-business', outletId: east.outletId };

const origins = {
  table_session_order_link: ['qr', 'table_session'],
  app_server_checkout_binding: ['app', 'app_checkout'],
  bot_message_order_binding: ['whatsapp', 'bot_ingress'],
  bot_signed_checkout_binding: ['whatsapp', 'bot_checkout_link'],
  authenticated_staff_pos_receipt: ['pos', 'staff_pos'],
};
const collections = {
  gateway_captured: 'gateway_capture', register_cash_closed: 'cash_collection', rider_cod_collected: 'cod_collection',
};
const refunds = { gateway_refund_confirmed: 'gateway_refund', cash_refund_receipt: 'cash_refund' };
const source = { qr: 'QR', app: 'APP', wa: 'webview_delivery', pos: 'POS' };
const sameOutlet = (a, b) => a?.businessId === b?.businessId && a?.outletId === b?.outletId;
const safePaise = (v) => Number.isSafeInteger(v) && v >= 0;

function runSynthetic(migrationRequest = []) {
  // Keep client-shaped rows separate from the hypothetical trusted-event store.
  // Evidence families reflect checkout/finalizer patterns; verifier names and
  // provenance are proposed, not fields or guarantees established in production.
  const raw = [], checkouts = new Map(), payments = new Map(), refundProofs = [];
  const versions = new Map([[north.outletId, {mode:'percentage'}], [south.outletId, {mode:'percentage'}], [east.outletId, {mode:'per_order', rates:{WA:7, other:4}}]]);
  const fixture = (outlet, id, info = {}) => {
    const { kind = 'app', base = 10000, discount = 0, tax = 0, delivery = 0, packaging = 0,
      tip = 0, gateway = 0, ts = accepted, rawOverride = {}, provenance = 'valid',
      pay = 'gateway_captured', final = 'Delivered', gatewayAmount, fromOtherOutlet = false } = info;
    const collected = base - discount + tax + delivery + packaging + tip;
    const order = {
      orderId: id, outlet: outlet.outletId, source: source[kind] ?? 'typo', ...(kind === 'app' && {channel:'app'}),
      createdAt: new Date(ts).toISOString(), status: final,
      subtotal: base / 100, discount: discount / 100, deliveryFee: delivery / 100, tax: tax / 100, total: collected / 100,
      paymentMethod: ['rider_cod_collected','authority_pending'].includes(pay) ? 'COD' : 'UPI', paymentStatus: 'Paid',
      stockDeducted: true, ...rawOverride,
    };
    const binding = {
      qr:'table_session_order_link', app:'app_server_checkout_binding', wa:'bot_signed_checkout_binding', pos:'authenticated_staff_pos_receipt',
    }[kind];
    raw.push({outlet, id, order, fixtureTime: ts});
    if (provenance !== 'no_binding') checkouts.set(id, {
      outlet: fromOtherOutlet ? other : outlet, id, acceptedAt:ts, reference:'checkout-' + id,
      // An immutable synthetic snapshot, not the browser's subtotal or stock flag.
      proof: provenance === 'valid' ? binding : 'client_only',
      state: final === 'Delivered' ? 'fulfilled' : 'unfulfilled',
      repriced: { eligibleSubtotalPaise:base, itemDiscountPaise:discount, taxPaise:tax,
        deliveryPaise:delivery, packagingPaise:packaging, tipPaise:tip, gatewayPaise:gateway,
        collectionDuePaise:collected },
    });
    if (pay !== 'none') payments.set(id, {
      outlet, id, reference:'payment-' + id, proof:pay, state: pay === 'authority_pending' ? 'pending' : 'confirmed',
      amountPaise:gatewayAmount ?? collected,
    });
  };

  // Exact dashboard example, one order per channel to avoid aggregate rounding drift.
  fixture(north,'north-counter',{kind:'pos',base:1800000,pay:'register_cash_closed'});
  fixture(north,'north-qr',{kind:'qr',base:800000,pay:'register_cash_closed'});
  fixture(north,'north-app',{kind:'app',base:400000});
  fixture(north,'north-wa',{kind:'wa',base:600000,pay:'rider_cod_collected'});
  // Preserved history: old rates/wa alias, separate optional POS fees after cutover only.
  fixture(north,'old-pos',{kind:'pos',base:1200000,ts:cutover-1});
  fixture(north,'old-qr',{kind:'qr',base:350000,ts:cutover-1});
  fixture(north,'old-app',{kind:'app',base:200000,ts:cutover-1});
  fixture(north,'old-wa',{kind:'wa',base:400000,ts:cutover-1,rawOverride:{source:'wa'}});
  fixture(east,'old-flat-wa',{kind:'wa',base:7500,ts:cutover-1,rawOverride:{source:'WA'}});
  fixture(east,'old-flat-unknown',{kind:'unknown',base:5000,ts:cutover-1});
  // The server evidence wins over raw flags and reduces the basis to net items.
  fixture(south,'south-app',{kind:'app',base:50000,discount:5000,tax:2250,delivery:3500,
    packaging:1000,tip:2000,gateway:800,rawOverride:{source:'POS',channel:null,total:1}});
  fixture(south,'south-cod',{kind:'wa',base:20100,pay:'rider_cod_collected'});
  fixture(south,'south-direct-wa',{kind:'wa',base:10000,pay:'register_cash_closed',rawOverride:{source:'wa'}});
  checkouts.get('south-direct-wa').proof = 'bot_message_order_binding';
  // These remain legacy-observed records, never eligible to trigger draft charges.
  fixture(east,'unknown-source',{kind:'unknown',provenance:'no_binding',rawOverride:{source:'APP',channel:'app'}});
  fixture(east,'unsettled-cod',{kind:'wa',pay:'authority_pending'});
  fixture(east,'browser-paid-not-captured',{kind:'app',pay:'none'});
  fixture(east,'gateway-not-verified',{kind:'app',pay:'client_callback'});
  fixture(east,'payment-amount-mismatch',{kind:'app',gatewayAmount:100});
  fixture(east,'wrong-outlet-evidence',{kind:'qr',fromOtherOutlet:true});
  fixture(east,'cancelled',{kind:'qr',final:'Cancelled'});
  fixture(east,'still-placed',{kind:'qr',final:'Placed'});
  const refund = (outlet,id,refundId,proof,basePaise,ts,more={}) => refundProofs.push({
    outlet,id,refundId,proof,reference:'refund-' + refundId,basePaise,at:ts,
    state:'confirmed',...more,
  });
  refund(south,'south-app','partial','gateway_refund_confirmed',10000,december);
  refund(south,'south-app','partial','gateway_refund_confirmed',10000,december); // replay
  refund(south,'south-app','pending','gateway_refund_confirmed',13000,december,{state:'pending'});
  refund(south,'south-cod','cash-credit','cash_refund_receipt',10000,december);
  refund(south,'south-app','full-remainder','gateway_refund_confirmed',35000,january);
  refund(south,'south-app','too-much','gateway_refund_confirmed',1,january);
  refund(east,'browser-paid-not-captured','no-charge','gateway_refund_confirmed',5000,december);
  refund(north,'north-qr','browser-refund','client_callback',10000,december);
  refund(other,'south-app','wrong-scope','gateway_refund_confirmed',100,december);

  const before = JSON.stringify(raw);
  const entries = [], reports = new Map(), exceptions = [], preservedLegacy = [];
  const chargeByOrder = new Map(), refundHistory = new Map(), usedKeys = new Set();
  const keyFor = (outlet, ym) => outlet.businessId + '/' + outlet.outletId + '/' + ym;
  const bucket = (outlet, ym) => {
    const key = keyFor(outlet, ym);
    if (!reports.has(key)) reports.set(key, { key, ...outlet, month:ym, legacyObservedPaise:0,
      legacyComparablePaise:0, orderPaise:0, posPaise:0, refundPaise:0, exceptions:0, cutoverApplicable: ym >= '2026-12' });
    return reports.get(key);
  };
  const issue = (row, ym, reason, type='order') => {
    bucket(row.outlet, ym).exceptions++;
    exceptions.push({ ...row.outlet, month:ym, id:row.id, ...(row.refundId && {refundId:row.refundId}), type, reason });
  };
  const record = (entry, stamp) => {
    if (usedKeys.has(entry.key)) return;
    usedKeys.add(entry.key);
    entries.push(entry);
    const b = bucket(entry.outlet, stamp);
    if (entry.kind === 'order_fee') b.orderPaise += entry.amountPaise;
    else if (entry.kind === 'order_refund') b.refundPaise += entry.amountPaise;
    else if (entry.kind === 'pos_month') b.posPaise += entry.amountPaise;
  };
  const legacyByBucket = new Map();
  for (const row of raw) {
    const { outlet,id,order,fixtureTime } = row;
    const ym = month(fixtureTime), b = bucket(outlet,ym);
    const version = versions.get(outlet.outletId);
    const legacyOrder = orderFeePaise(version, order);
    b.legacyObservedPaise += legacyOrder;
    if (!legacyByBucket.has(b.key)) legacyByBucket.set(b.key, { version, orders:{} });
    legacyByBucket.get(b.key).orders[id] = order;
    if (fixtureTime < cutover) {
      preservedLegacy.push(Object.freeze({ ...outlet, id, month:ym, mode:version.mode, feePaise:legacyOrder }));
      continue;
    }
    const checkout = checkouts.get(id), payment = payments.get(id);
    if (!checkout || checkout.id !== id || !sameOutlet(checkout.outlet,outlet)) {
      issue(row,ym,'unbound_or_cross_outlet_checkout'); continue;
    }
    const origin = origins[checkout.proof];
    if (!origin || !checkout.reference) { issue(row,ym,'unverified_order_origin'); continue; }
    if (checkout.state !== 'fulfilled') {
      if (order.status !== 'Cancelled') issue(row,ym,'not_fulfilled');
      continue;
    }
    if (!payment || payment.id !== id || !sameOutlet(payment.outlet,outlet) || payment.state !== 'confirmed') {
      issue(row,ym,'payment_unsettled_or_missing'); continue;
    }
    const verifier = collections[payment.proof];
    if (!verifier || !payment.reference) { issue(row,ym,'unverified_payment'); continue; }
    const pricing = checkout.repriced;
    if (!safePaise(payment.amountPaise) || payment.amountPaise !== pricing.collectionDuePaise) {
      issue(row,ym,'collection_amount_mismatch'); continue;
    }
    const base = pricing.eligibleSubtotalPaise - pricing.itemDiscountPaise;
    if (!safePaise(pricing.eligibleSubtotalPaise) || !safePaise(pricing.itemDiscountPaise) || !safePaise(base)) {
      issue(row,ym,'invalid_eligible_base'); continue;
    }
    const result = previewOrderCharge({ policy, acceptedPolicyVersion:policy.version, acceptedAt:checkout.acceptedAt,
      outlet, orderId:id, origin:{channel:origin[0],verifier:origin[1],reference:checkout.reference},
      payment:{status:'confirmed',verifier,reference:payment.reference},
      fulfillment:'fulfilled', eligibleItemsPaise:base, environment:'sandbox_fixture' });
    if (result.status === 'draft') {
      record(result.entry,ym);
      chargeByOrder.set(id,result.entry);
      b.legacyComparablePaise += legacyOrder;
    } else if (result.reason === 'pos_subscription_only' || result.reason === 'zero_fee') {
      b.legacyComparablePaise += legacyOrder;
    } else issue(row,ym,result.reason);
  }
  for (const [outlet,enabled,asOf] of [[north,true,december], [north,true,december], [south,false,december],
    [north,true,cutover-1], [north,true,january]]) {
    const result = previewPosMonth({policy,outlet,asOf,posEnabled:enabled,enabledAt:cutover});
    if (result.status === 'draft') record(result.entry,result.entry.month);
  }
  for (const proof of refundProofs) {
    const ym = month(proof.at);
    const charge = chargeByOrder.get(proof.id);
    if (!charge || !sameOutlet(charge.outlet,proof.outlet)) {
      issue(proof,ym,'no_scoped_original_draft_charge','refund'); continue;
    }
    const result = previewOrderRefund({original:charge,refundId:proof.refundId,eligibleRefundPaise:proof.basePaise,
      status:proof.state,verifier:refunds[proof.proof],reference:proof.reference,
      previous:refundHistory.get(charge.key) || []});
    if (result.status === 'draft') {
      const prior = refundHistory.get(charge.key) || [];
      refundHistory.set(charge.key,[...prior,result.entry]);
      record(result.entry,ym);
    } else if (result.reason !== 'refund_already_previewed') issue(proof,ym,result.reason,'refund');
  }
  for (const [k,{version,orders}] of legacyByBucket) {
    assert.equal(reports.get(k).legacyObservedPaise,Math.round(costIndexFor(version,orders).total*100));
  }
  assert.equal(JSON.stringify(raw),before,'raw legacy snapshots were altered');
  // Historic repricing is opt-in and simulates a distinct policy entirely offline.
  // The fixture registry below is deliberately independent of record labels/claims.
  // Never replace this registry with a heuristic ("demo" in a name, ID or flag).
  const approvedDemoFixtures = [
    {outlet:north,pos:true,enrolledAt:at('2026-11-01T00:00:00+05:30')},
    {outlet:east,pos:false,enrolledAt:null},
  ];
  const reproPolicy = createBillingPolicy('synthetic_history_requote_v1',at('2026-11-01T00:00:00+05:30'));
  const migration = migrationRequest.map(({outlet, statementMonth})=>{
    const key = keyFor(outlet,statementMonth);
    const target = approvedDemoFixtures.find(x=>sameOutlet(x.outlet,outlet));
    const statement = raw.filter(r=>sameOutlet(r.outlet,outlet) && r.fixtureTime < cutover && month(r.fixtureTime) === statementMonth);
    if (!target) return {key,status:'refused_not_on_fixture_allowlist'};
    if (!statement.length) return {key,status:'refused_no_historical_fixture'};
    const version = versions.get(target.outlet.outletId);
    const backup = {key, policy:structuredClone(version),
      legacyObservedPaise:Math.round(costIndexFor(version,Object.fromEntries(statement.map(r=>[r.id,r.order]))).total*100),
      orders:statement.map(r=>({id:r.id, legacyFeePaise:orderFeePaise(version,r.order), snapshot:structuredClone(r.order)}))};
    const proposal = [], problems = [];
    for (const r of statement) {
      const c = checkouts.get(r.id), p = payments.get(r.id);
      const origin = c && origins[c.proof], verifier = p && collections[p.proof];
      if (!origin || c.id !== r.id || !sameOutlet(c.outlet,outlet) || !c.reference ||
          !verifier || p.id !== r.id || !sameOutlet(p.outlet,outlet) || !p.reference ||
          p.state !== 'confirmed' || p.amountPaise !== c.repriced.collectionDuePaise) {
        problems.push({id:r.id,reason:'historical_trusted_evidence_missing'}); continue;
      }
      const q = previewOrderCharge({policy:reproPolicy,acceptedPolicyVersion:reproPolicy.version,acceptedAt:c.acceptedAt,
        outlet,orderId:r.id,origin:{channel:origin[0],verifier:origin[1],reference:c.reference},
        payment:{status:'confirmed',verifier,reference:p.reference},fulfillment:c.state,
        eligibleItemsPaise:c.repriced.eligibleSubtotalPaise-c.repriced.itemDiscountPaise,environment:'sandbox_fixture'});
      if (q.status==='draft') proposal.push(q.entry);
      else if (!['pos_subscription_only','zero_fee'].includes(q.reason)) problems.push({id:r.id,reason:q.reason});
    }
    if (problems.length) return {key,status:'refused_incomplete_evidence',backup,problems};
    const lastIncluded = Math.max(...statement.map(r=>checkouts.get(r.id).acceptedAt));
    if (target.pos) {
      const q = previewPosMonth({policy:reproPolicy,outlet,asOf:lastIncluded,posEnabled:true,enabledAt:target.enrolledAt});
      if (q.status !== 'draft') return {key,status:'refused_pos_requote_failed',backup,problems:[{reason:q.reason}]};
      proposal.push(q.entry);
    }
    const proposedReplacementPaise = proposal.reduce((sum,entry)=>sum+entry.amountPaise,0);
    return {key,status:'dry_run_replacement_only',backup,proposedReplacementPaise,
      deltaPaise:proposedReplacementPaise-backup.legacyObservedPaise,proposedEntries:proposal};
  });
  return { migration, entries, reports:[...reports.values()].map(r=>({...r, proposedNetPaise:r.cutoverApplicable ? r.orderPaise+r.posPaise+r.refundPaise : null,
    status:!r.cutoverApplicable?'preserved_legacy':r.exceptions?'partial_needs_review':'fixture_comparable'})), exceptions, preservedLegacy };
}

export function reconcileSynthetic() {
  const {migration,...result} = runSynthetic();
  return result;
}

export function previewDemoMigrationSynthetic() {
  return runSynthetic([
    {outlet:north,statementMonth:'2026-11'},
    {outlet:east,statementMonth:'2026-11'},
    {outlet:other,statementMonth:'2026-11'},
    {outlet:south,statementMonth:'2026-11'},
  ]).migration;
}

function selfTest(data) {
  const { entries, reports, exceptions, preservedLegacy } = data;
  const row = (id,m) => reports.find(r=>r.outletId === id && r.businessId === north.businessId && r.month===m);
  const northDec = row('demo-north','2026-12');
  assert.equal(northDec.legacyObservedPaise,52000);
  assert.equal(northDec.legacyComparablePaise,52000);
  assert.equal(northDec.proposedNetPaise,57000);
  assert.equal(row('demo-north','2026-11').legacyObservedPaise,31500);
  assert.equal(row('demo-north','2026-11').proposedNetPaise,null);
  assert.equal(row('demo-east','2026-11').legacyObservedPaise,1100);
  assert.equal(preservedLegacy.length,6);
  assert.equal(row('demo-south','2026-12').proposedNetPaise,853);
  assert.equal(row('demo-south','2027-01').proposedNetPaise,-350);
  assert.equal(row('demo-north','2027-01').proposedNetPaise,30000);
  assert.equal(row('demo-east','2026-12').status,'partial_needs_review');
  assert.equal(entries.find(e=>e.orderId==='south-app').basePaise,45000);
  assert.equal(entries.find(e=>e.orderId==='south-app').channel,'app');
  assert.equal(entries.filter(e=>e.refundId==='partial').length,1);
  assert.equal(new Set(entries.map(e=>e.key)).size,entries.length);
  assert(!entries.some(e=>e.orderId?.includes('old-')));
  assert(!entries.some(e=>e.orderId==='unknown-source' || e.orderId==='unsettled-cod' || e.orderId==='cancelled'));
  for (const reason of ['unbound_or_cross_outlet_checkout','payment_unsettled_or_missing','unverified_payment',
    'collection_amount_mismatch','not_fulfilled','invalid_refund','refund_not_confirmed',
    'refund_exceeds_eligible_base','no_scoped_original_draft_charge']) assert(exceptions.some(e=>e.reason===reason),reason);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = reconcileSynthetic();
  selfTest(result);
  const migration = previewDemoMigrationSynthetic();
  assert.equal(migration[0].status,'dry_run_replacement_only');
  assert.equal(migration[0].backup.legacyObservedPaise,31500);
  assert.equal(migration[0].backup.orders.length,4);
  assert.equal(migration[0].proposedReplacementPaise,45500);
  assert.equal(migration[0].deltaPaise,14000);
  assert.equal(migration[1].status,'refused_incomplete_evidence');
  assert.equal(migration[1].backup.legacyObservedPaise,1100);
  assert.equal(migration[1].proposedEntries,undefined);
  assert.equal(migration[2].status,'refused_not_on_fixture_allowlist');
  assert.equal(migration[3].status,'refused_not_on_fixture_allowlist');
  assert.deepEqual(reconcileSynthetic(),result,'migration changed rollout history or postings');
  console.log(JSON.stringify(process.argv.includes('--demo-migration')
    ? {test:'PASS',demoMigration:migration}
    : {test:'PASS',...result},null,2));
}
