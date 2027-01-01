const {test} = require('node:test');
const assert = require('node:assert/strict');
const lib = '../FIREBASE_SERVER_MIGRATION/functions/lib/shared/billing-v2/';
const {snapshotOrigin, applyUsageReceipt, feePaise}=require(lib+'usage-ledger.js');
const {previewLegacyMigration, applyLegacyMigration}=require(lib+'legacy-migration.js');
const {verifiedGross,billDiscountSharePaise,itemFingerprint}=require(lib+'order-evidence.js');
const math=require('../FIREBASE_SERVER_MIGRATION/functions/lib/vendor/shared/cost-math.js');
const {applyVerifiedPurchase}=require('../FIREBASE_SERVER_MIGRATION/functions/lib/vendor/shared/plan-access.js');
const at=Date.UTC(2026,11,30), scope={bid:'fixture-business',oid:'fixture-outlet'};
const make=(credits={growthPaise:1000,whatsappPaise:100})=>({planAccess:{version:2,plan:'growth',paidUntil:at-1,cutoverAt:at,ledgerEnabled:true,whatsappActive:true,whatsappFunded:true},planCredits:credits});
const charge=(b,channel='whatsapp',orderId='order1',id='charge1',base=10000)=>({type:'charge',id,scope,orderId,origin:snapshotOrigin(b.planAccess,channel,channel==='whatsapp'?'bot_checkout_link':channel==='qr'?'table_session':'app_checkout','origin-'+orderId,at+1),eligiblePaise:base,settlement:{id:'settle-'+id,verifier:'staff_collection',reference:'staff1',fulfilled:true,confirmed:true,collectedAt:at+2}});
const refund=(c,id,base,verifier='cash_refund')=>({type:'refund',id,scope,orderId:c.orderId,chargeId:c.settlement.id,verifier,reference:'reviewed-refund-'+id,confirmed:true,eligibleRefundPaise:base,refundedAt:at+3});
const apply=(b,r)=>applyUsageReceipt(b,scope,r,at+10);
test('exact fee and trial cutoff; POS never usage billed; unconverted trial expiry pauses QR/App',()=>{
 assert.equal(feePaise(303,100),3);assert.equal(feePaise(20,250),1);assert.equal(feePaise(35000,250),875);
 const b=make();let c=charge(b,'qr');assert.equal(c.origin.bps,100);assert.equal(apply(b,c).next.planCredits.growthPaise,900);
 const trial={...b.planAccess,plan:'trial',trialEndsAt:at+5,expiredTrialUsage:'charge'};
 assert.equal(snapshotOrigin(trial,'app','app_checkout','anon',at+4).bps,0);
 assert.throws(()=>snapshotOrigin(trial,'app','app_checkout','anon',at+5),/unavailable/);
 assert.throws(()=>snapshotOrigin({...trial,expiredTrialUsage:'free'},'qr','table_session','table',at+5),/unavailable/);
 assert.throws(()=>snapshotOrigin({...b.planAccess,plan:'starter'},'qr','table_session','table',at+1));
 assert.throws(()=>snapshotOrigin({...b.planAccess,whatsappFunded:false},'whatsapp','bot_checkout_link','token',at+1));
});
test('debit, exhaustion, independent credits and idempotent duplicate/conflict',()=>{
 const b=make(), c=charge(b), result=apply(b,c);
 assert.equal(result.status,'recorded');assert.equal(result.amountPaise,250);
 assert.equal(result.next.planCredits.whatsappPaise,-150);assert.equal(result.next.planCredits.growthPaise,1000);
 assert.equal(result.next.planAccess.whatsappFunded,false);assert.equal(Object.keys(result.next.planNoticeOutbox).length,1);
 assert.equal(apply(result.next,c).status,'duplicate');
 assert.equal(apply(result.next,{...c,eligiblePaise:10001}).status,'quarantined');
 assert.equal(apply(result.next,{...c,scope:{...scope,oid:'other'}}).status,'quarantined');
 const c2=charge(b,'whatsapp','order2','charge2',1000);const next=apply(result.next,c2).next;
 assert.equal(next.planCredits.whatsappPaise,-175);assert.equal(Object.keys(next.planNoticeOutbox).length,1);
});
test('partial refunds round against remaining base; duplicate and full void then fresh settlement',()=>{
 const b=make({growthPaise:10000,whatsappPaise:10000}), c=charge(b,'whatsapp','order1','charge1',39);
 let row=apply(b,c).next;
 assert.equal(row.planUsage.totals.whatsappFeesPaise,1);
 const r1=refund(c,'r1',19);row=apply(row,r1).next;
 assert.equal(row.planUsage.totals.whatsappFeesPaise,1);assert.equal(apply(row,r1).status,'duplicate');
 assert.equal(apply(row,refund(c,'too-much',21)).status,'quarantined');
 row=apply(row,refund(c,'r2',20,'staff_void')).next;
 assert.equal(row.planUsage.totals.whatsappFeesPaise,0);assert.equal(row.planCredits.whatsappPaise,10000);
 const c2={...c,id:'charge2',settlement:{...c.settlement,id:'settle-charge2',collectedAt:at+4}};
 assert.equal(apply(row,c2).status,'recorded');
 assert.equal(apply(apply(b,c).next,c2).status,'quarantined');
});
test('top-up repays debt first and never overrides operator suspension',()=>{
 let b=make({growthPaise:5,whatsappPaise:-200000});b.planAccess.stoppedChannels={whatsapp:true};b.planAccess.whatsappFunded=false;
 b.planPurchases={p:{product:'whatsapp',subscriptionPaise:0,growthPaise:0,whatsappPaise:150000,amountPaise:150000}};
 b=applyVerifiedPurchase(b,'p',{order_id:'p',order_status:'PAID',order_currency:'INR',order_amount:1500},at+10);
 assert.equal(b.planCredits.whatsappPaise,-50000);assert.equal(b.planAccess.whatsappFunded,false);assert.equal(b.planAccess.stoppedChannels.whatsapp,true);
});
test('legacy review freezes historical fee basis, rejects early and stale migration and retains debt',()=>{
 const old={mode:'percentage',payments:{p:{amount:100}},charges:{a:{amount:10}},wallet:{enforce:true}};
 const orders={a:{source:'QR',total:500,status:'Delivered',createdAt:new Date(at-1000).toISOString()},b:{source:'APP',total:500,status:'Delivered',createdAt:new Date(at+1000).toISOString()}};
 const review={...scope,plan:'growth',renewalAt:at,growthAllocationPaise:5000,whatsappAllocationPaise:0,whatsappChosen:false,operator:'super1'};
 const pre=previewLegacyMigration(old,orders,{},review,at-1,math);
 assert.equal(pre.snapshot.legacyOrderFeesPaise,500);assert.equal(pre.snapshot.legacyBalancePaise,8500);
 assert.throws(()=>applyLegacyMigration(old,pre,pre.reviewedHash,at-1));
 const p=previewLegacyMigration(old,orders,{},review,at,math);
 assert.throws(()=>applyLegacyMigration({...old,payments:{p:{amount:99}}},p,p.reviewedHash,at));
 const row=applyLegacyMigration(old,p,p.reviewedHash,at);
 assert.equal(row.planCredits.growthPaise,5000);assert.equal(row.legacyPlanSnapshot.remainingLegacyBalancePaise,3500);
 assert.equal(row.legacyPlanSnapshot.fees.a.feePaise,500);assert.equal(row.legacyPlanSnapshot.fees.b,undefined);
 assert.equal(row.planAccess.paidUntil,at);assert.equal(row.wallet.enforce,false);assert.deepEqual(row.payments,old.payments);
 assert.throws(()=>previewLegacyMigration(old,orders,{}, {...review,growthAllocationPaise:10000},at,math));
});
test('catalog validation, paid base and group allocation do not use taxes or delivery',()=>{
 const dishes={a:{name:'Pizza',price:300,addons:[{name:'Cheese',price:20}]}};
 const items=[{dishId:'a',name:'Pizza',qty:2,price:1,addons:[{name:'Cheese',price:0}]}];
 assert.equal(verifiedGross(items,dishes,{}),64000);
 assert.equal(itemFingerprint(items),itemFingerprint([{...items[0],price:320}]));
 assert.throws(()=>verifiedGross([{...items[0],addons:['Unknown']}],dishes,{}));assert.throws(()=>verifiedGross([{...items[0],qty:0}],dishes,{}));
 assert.equal(billDiscountSharePaise(['a','b'],[64000,36000],10000,'a'),6400);
});

test('production release permits only Supreme non-monetary channel controls on the exact live DB',()=>{
 const {productionChannelControlAllowed,isolatedPlanDatabase}=require(lib+'pilot.js');
 const old=process.env.GCLOUD_PROJECT;
 const db=url=>({ref:()=>({toString:()=>url})});
 try {
   process.env.GCLOUD_PROJECT='foodhubbie-10';
   const live=db('https://foodhubbie-10-default-rtdb.firebaseio.com/');
   assert.equal(productionChannelControlAllowed(live,'/channel'),true);
   for (const route of ['/migration-apply','/migration-preview','/confirmed-usage-refund','/create','/webhook'])
     assert.equal(productionChannelControlAllowed(live,route),false);
   assert.equal(productionChannelControlAllowed(db('https://other-default-rtdb.firebaseio.com/'),'/channel'),false);
   assert.equal(isolatedPlanDatabase(live),false);
 } finally {if(old===undefined) delete process.env.GCLOUD_PROJECT;else process.env.GCLOUD_PROJECT=old}
});

test('usage store never recreates a deleted ledger; a cold null ticket retries against the actual balance',async()=>{
 const {postUsageReceipt}=require(lib+'usage-store.js');
 const b=make({growthPaise:1000,whatsappPaise:2500});
 const c=charge(b,'qr','order-safe','charge-safe',10000);
 let seen;
 const deleted={ref:()=>({get:async()=>({val:()=>structuredClone(b)}),transaction:async fn=>{
  seen=fn(null);return {committed:true};
 }})};
 assert.equal((await postUsageReceipt(deleted,scope.bid,scope.oid,c,at+10)).status,'skipped');
 assert.equal(seen,null);
 const newer=make({growthPaise:400,whatsappPaise:2500});
 const cold={ref:()=>({get:async()=>({val:()=>structuredClone(b)}),transaction:async fn=>{
  assert.equal(fn(null),null);seen=fn(structuredClone(newer));return {committed:true};
 }})};
 assert.deepEqual(await postUsageReceipt(cold,scope.bid,scope.oid,c,at+10),{status:'recorded',amountPaise:100});
 assert.equal(seen.planCredits.growthPaise,300);
});
