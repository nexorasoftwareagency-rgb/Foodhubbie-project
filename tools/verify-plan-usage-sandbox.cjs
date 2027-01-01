#!/usr/bin/env node
/**
 * Owner-run isolated RTDB usage-ledger verification. Synthetic evidence only;
 * not an order-provenance, Cashfree payment or outbound WhatsApp test.
 * Never touches a real business/outlet, existing pilot wallet or global flags.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const root = path.resolve(__dirname, '../FIREBASE_SERVER_MIGRATION/functions');
const { postUsageReceipt } = require(path.join(root, 'lib/shared/billing-v2/usage-store.js'));
const { snapshotOrigin } = require(path.join(root, 'lib/shared/billing-v2/usage-ledger.js'));
const { createTrial, planState, planAlerts } = require(path.join(root, 'lib/vendor/shared/plan-access.js'));
const project = 'foodhubbie-payment-sandbox';
const database = 'https://foodhubbie-payment-sandbox-default-rtdb.firebaseio.com';

async function verifyLedger(db) {
  assert.equal((await db.ref('config/planBilling/checkoutEnabled').get()).val(), false, 'Pause sandbox checkout first');
  const at = Date.now() - 1000;
  const scope = { bid: 'cashfree-usage-proof-' + randomUUID().replace(/-/g, ''), oid: 'test-only-outlet' };
  const ref = db.ref(`walletBilling/${scope.bid}/${scope.oid}`);
  const read = async () => (await ref.get()).val();
  assert.equal(await read(), null, 'Refuse to overwrite an existing wallet');
  const access = {
    ...createTrial(at - 10000), ledgerEnabled: true, plan: 'growth',
    activatedAt: at - 10000, growthActivatedAt: at - 10000, paidUntil: at + 30 * 86400000,
    whatsappActive: true, whatsappFunded: true, whatsappResumeOnRefund: false
  };
  // Small starting credits deliberately make depletion possible with ordinary
  // simulated order values. These are not purchased or provider-funded credits.
  const created = await ref.transaction(cur => cur == null ? {
    testFixture: true, testPurpose: 'isolated_usage_proof',
    planAccess: access, planCredits: { growthPaise: 1000, whatsappPaise: 2500 }
  } : undefined);
  assert.equal(created.committed, true);
  assert.equal((await read()).testFixture, true);
  const verifiers = {qr:'table_session', app:'app_checkout', whatsapp:'bot_checkout_link', pos:'staff_pos'};
  const charge = (channel, id, eligiblePaise) => ({
    type: 'charge', id, scope, orderId: 'order-' + id,
    origin: snapshotOrigin(access, channel, verifiers[channel], 'synthetic-' + id, at),
    settlement: { id: 'settlement-' + id, verifier:'staff_collection', reference:'synthetic-staff',
      confirmed:true, fulfilled:true, collectedAt:at + 1 },
    eligiblePaise
  });
  const post = r => postUsageReceipt(db, scope.bid, scope.oid, r, at + 100);
  const qr = charge('qr','qr-charge',50000);
  const app = charge('app','app-charge',80000);
  const wa = charge('whatsapp','wa-charge',100000);
  const inFlight = charge('whatsapp','wa-existing-charge',20000);
  const pos = charge('pos','pos-charge',100000);
  const duplicateRace = await Promise.all([post(qr), post(qr)]);
  assert.deepEqual(duplicateRace.map(x=>x.status).sort(), ['duplicate','recorded']);
  assert.deepEqual((await read()).planCredits, {growthPaise:500,whatsappPaise:2500});
  assert.equal((await post({...qr,eligiblePaise:50001})).status, 'quarantined');
  assert.deepEqual(await post(app),{status:'recorded',amountPaise:800});
  let row=await read();
  assert.equal(row.planCredits.growthPaise,-300);
  assert.equal(planState(row.planAccess,at+100).qr,true);
  assert.equal(planState(row.planAccess,at+100).app,true);
  assert(planAlerts(row,at+100).some(a=>a.priority===3&&a.text.includes('Growth')));
  assert.equal((await post(pos)).status,'skipped');
  assert.deepEqual(await post(wa),{status:'recorded',amountPaise:2500});
  row=await read();
  assert.deepEqual(row.planCredits,{growthPaise:-300,whatsappPaise:0});
  assert.equal(row.planAccess.whatsappFunded,false);
  assert.equal(planState(row.planAccess,at+100).whatsapp,false);
  assert.throws(()=>snapshotOrigin(row.planAccess,'whatsapp','bot_checkout_link','new-order',at+2),/not funded/);
  assert.equal(Object.keys(row.planNoticeOutbox||{}).length,1);
  assert.equal(row.planNoticeOutbox['wa-exhausted-1'].state,'pending');
  assert.equal((await post(wa)).status,'duplicate');
  assert.deepEqual(await post(inFlight),{status:'recorded',amountPaise:500});
  row=await read();
  assert.equal(row.planCredits.whatsappPaise,-500);
  assert.equal(Object.keys(row.planNoticeOutbox||{}).length,1);
  const refund=(c,id,eligibleRefundPaise)=>({
    type:'refund',id,scope,orderId:c.orderId,chargeId:c.settlement.id,verifier:'cash_refund',
    reference:'synthetic-refund-'+id,confirmed:true,eligibleRefundPaise,refundedAt:at+2
  });
  const r1=refund(app,'app-partial-refund',10000);
  assert.deepEqual(await post(r1),{status:'recorded',amountPaise:-100});
  assert.equal((await post(r1)).status,'duplicate');
  assert.deepEqual(await post(refund(wa,'wa-refund',100000)),{status:'recorded',amountPaise:-2500});
  row=await read();
  assert.deepEqual(row.planCredits,{growthPaise:-200,whatsappPaise:2000});
  assert.deepEqual(row.planUsage.totals,{growthFeesPaise:1200,whatsappFeesPaise:500});
  assert.equal(row.planAccess.whatsappFunded,false);
  assert.equal(planState(row.planAccess,at+100).whatsapp,false);
  assert.equal(Object.keys(row.planNoticeOutbox||{}).length,1);
  assert.equal(Object.keys(row.planUsage.receipts).length,6);
  const trial = createTrial(at);
  assert.equal(snapshotOrigin(trial,'qr','table_session','trial-table',at+1).bps,0);
  assert.throws(()=>snapshotOrigin(trial,'app','app_checkout','trial-app',trial.trialEndsAt),/unavailable/);
  const expired=planState(trial,trial.trialEndsAt);
  assert.equal(expired.pos,true);assert.equal(expired.qr,false);assert.equal(expired.app,false);
  assert.equal((await db.ref('config/planBilling/checkoutEnabled').get()).val(),false);
  return { fixture:scope, result:'PASS', syntheticOnly:true, receiptCount:6,
    feesPaise:row.planUsage.totals, finalCreditsPaise:row.planCredits,
    checks:{qrAndAppOnePercent:true, whatsappTwoPointFivePercent:true, posNoUsageFee:true,
      duplicateRaceSafe:true, conflictingReceiptRejected:true, growthAdvisoryOnly:true,
      whatsappDepletionPauses:true, acceptedOrderCompletes:true, oneExhaustionNotice:true,
      refundIdempotent:true, refundDoesNotResumeWhatsApp:true, freeTrialAndExpiry:true},
    externalPaymentOrMessageSent:false };
}

function fakeDB() {
  const rows = new Map([['config/planBilling/checkoutEnabled',false]]);
  const clone = v => v == null ? null : structuredClone(v);
  return {ref(key){return {get:async()=>({val:()=>clone(rows.get(key))}),
    transaction:async fn=>{const next=fn(clone(rows.get(key)));if(next===undefined)return {committed:false};
      rows.set(key,clone(next));return {committed:true}}};}};
}

async function main(){
  const args=process.argv.slice(2);
  if(args.length===1 && args[0]==='--offline'){
    console.log(JSON.stringify({mode:'in_memory',...await verifyLedger(fakeDB())},null,2));return;
  }
  if(args.length!==2 || args[0]!==project || args[1]!==database)
    throw Error('This operation is restricted to the exact isolated FoodHubbie payment sandbox');
  const {sandboxDatabaseTarget}=require(path.join(root,'lib/shared/billing-v2/cashfree-checkout.js'));
  assert.equal(sandboxDatabaseTarget({GCLOUD_PROJECT:project,PLAN_BILLING_SANDBOX_PROJECT:project,
    CASHFREE_MODE:'sandbox',PLAN_BILLING_SANDBOX_RETURN_ORIGIN:'https://'+project+'.web.app',
    PLAN_BILLING_SANDBOX_DATABASE_URL:database,FIREBASE_DATABASE_URL:database}),database);
  const admin=require(path.join(root,'node_modules/firebase-admin'));
  const app=admin.initializeApp({credential:admin.credential.applicationDefault(),projectId:project,databaseURL:database});
  try{
    const db=app.database();
    assert.equal(String(db.ref()).replace(/\/$/,''),database,'Unexpected runtime database');
    console.log(JSON.stringify({mode:'isolated_rtdb',project,...await verifyLedger(db)},null,2));
  }finally{await app.delete();}
}

if(require.main===module)main().catch(e=>{console.error('Verification stopped:',e.message);process.exitCode=1;});
module.exports={verifyLedger};
