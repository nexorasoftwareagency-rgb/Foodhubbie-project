const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { sandboxConfig, amountPaise, idempotencyKey, verifiedReceipt, validWebhookSignature, cashfreeClient,
  createPurchase, confirmPurchase } = require('../FIREBASE_SERVER_MIGRATION/functions/lib/shared/billing-v2/cashfree-checkout.js');
const project = 'foodhubbie-payment-sandbox';
const env = { GCLOUD_PROJECT: project, PLAN_BILLING_SANDBOX_PROJECT: project, CASHFREE_MODE: 'sandbox',
  PLAN_BILLING_SANDBOX_RETURN_ORIGIN: 'https://' + project + '.web.app' };
const config = sandboxConfig(env);
const scope = { bid:'test-biz', oid:'test-outlet', uid:'sandbox-user' };
const path = 'walletBilling/test-biz/test-outlet';
const at = Date.UTC(2026,11,30);
const fixture = () => ({ planAccess:{version:2,plan:'trial',trialEndsAt:at+432000000,ledgerEnabled:true}, planCredits:{growthPaise:0,whatsappPaise:0} });
const clone = v => v == null ? v : structuredClone(v);
function dbFixture() {
 const rows = new Map([[path,fixture()]]);
 return {rows, ref(key) { return {
  async get() { return {val:()=>clone(rows.get(key)??null)}; },
  async transaction(fn) { const next=fn(clone(rows.get(key)??null)); if(next===undefined)return {committed:false,snapshot:{val:()=>clone(rows.get(key))}};
   rows.set(key,clone(next)); return {committed:true,snapshot:{val:()=>clone(next)}};
  }
 }; }};
}
function providerFixture() {
 const orders = new Map(), attempts = new Map(), calls=[];
 return {orders,attempts,calls,
  async getOrder(id){return clone(orders.get(id)||null);},
  async getPayments(id){return clone(attempts.get(id)||[]);},
  async createOrder(id,body){calls.push({id,body}); if(!orders.has(id)) orders.set(id,{...body,cf_order_id:'101',order_status:'ACTIVE',payment_session_id:'synthetic-session'}); return clone(orders.get(id));},
  paid(id, overrides={}){const order=orders.get(id);order.order_status='PAID'; attempts.set(id,[{order_id:id,cf_payment_id:'201',payment_status:'SUCCESS',payment_currency:'INR',payment_amount:order.order_amount,is_captured:true,...overrides}]);}
 };
}
const start=(db,client,product='growth')=>createPurchase(db,client,scope,product,'9999999999',config,at);
const confirm=(db,client,id)=>confirmPurchase(db,client,scope.bid,scope.oid,id,at+1000);
test('sandbox config and exact origin, no production or mixed project',()=>{
 assert.ok(config); assert.equal(config.notifyUrl,'https://us-central1-'+project+'.cloudfunctions.net/tenantPlanBilling/webhook');
 for(const patch of [{GCLOUD_PROJECT:'foodhubbie-10',PLAN_BILLING_SANDBOX_PROJECT:'foodhubbie-10'},{CASHFREE_MODE:'production'},{GOOGLE_CLOUD_PROJECT:'foodhubbie-10'},{PLAN_BILLING_SANDBOX_RETURN_ORIGIN:'https://app.foodhubbie.in'},{PLAN_BILLING_SANDBOX_RETURN_ORIGIN:'https://'+project+'.web.app.evil.test'}]) assert.equal(sandboxConfig({...env,...patch}),null);
});
test('exact paise and signature validation',()=>{
 assert.equal(amountPaise('1300.00'),130000); assert.equal(amountPaise(300),30000);
 for(const val of ['1.001','1e3',-1,NaN,null,'',true,Infinity]) assert.equal(amountPaise(val),null);
 const body=Buffer.from('{"amount":1300.00}'), stamp='1760000000000', secret='synthetic';
 const signature=createHmac('sha256',secret).update(stamp).update(body).digest('base64');
 assert.equal(validWebhookSignature(stamp,signature,body,secret),true);
 assert.equal(validWebhookSignature(stamp,signature,Buffer.from('{"amount":1300}'),secret),false);
 assert.equal(validWebhookSignature(stamp,signature+'\n',body,secret),false);
});
test('provider client is pinned to sandbox and stable UUID across retries',async()=>{
 const id='fh_12345678123442349234123456789abc', requests=[];
 const client=cashfreeClient('synthetic-client','synthetic-secret',async(url,options)=>{requests.push({url,options});return new Response(JSON.stringify({ok:true}),{status:200});});
 await client.createOrder(id,{order_id:id});await client.createOrder(id,{order_id:id});await client.getPayments(id);
 assert.equal(requests[0].url,'https://sandbox.cashfree.com/pg/orders');
 assert.equal(requests[0].options.headers['x-idempotency-key'],idempotencyKey(id));
 assert.equal(requests[0].options.headers['x-idempotency-key'],requests[1].options.headers['x-idempotency-key']);
 assert.equal(requests[2].url,'https://sandbox.cashfree.com/pg/orders/'+id+'/payments');
});
test('Growth first payment ₹1300; retries use one intent and never activate unpaid',async()=>{
 const db=dbFixture(), client=providerFixture(); const a=await start(db,client), b=await start(db,client);
 assert.equal(a.amountPaise,130000); assert.equal(a.orderId,b.orderId);assert.equal(client.calls.length,1);
 assert.equal(client.calls[0].body.order_meta.notify_url,config.notifyUrl);
 assert.equal(client.calls[0].body.order_meta.return_url,config.origin+'/index.html?planPayment='+a.orderId+'#costs');
 assert.equal((await confirm(db,client,a.orderId)).status,'ACTIVE');
 assert.equal(db.rows.get(path).planAccess.plan,'trial');
 await assert.rejects(start(db,client,'whatsapp'),/Finish the existing/);
});
test('two captured callbacks grant the same Growth purchase only once and renew at ₹300',async()=>{
 const db=dbFixture(), client=providerFixture();const a=await start(db,client);client.paid(a.orderId);
 const result=await Promise.all([confirm(db,client,a.orderId),confirm(db,client,a.orderId)]);
 assert.deepEqual(result,[{status:'PAID'},{status:'PAID'}]);
 const row=db.rows.get(path); assert.equal(row.planAccess.plan,'growth'); assert.equal(row.planCredits.growthPaise,100000);
 assert.equal(row.planPurchases[a.orderId].receipt.cfPaymentId,'201'); assert.equal(row.pendingPlanOrder,undefined);
 await confirm(db,client,a.orderId);assert.deepEqual(db.rows.get(path),row);
 const renewal=await start(db,client);assert.equal(renewal.amountPaise,30000);
});
test('paid status missing capture, bad amount, wrong currency, wrong order, duplicate success all fail closed',async()=>{
 const db=dbFixture(), client=providerFixture();const a=await start(db,client);
 for(const patch of [{is_captured:false},{is_captured:undefined},{payment_amount:1299.99},{payment_amount:1300.001},{payment_currency:'USD'},{order_id:'wrong'},{cf_payment_id:undefined}]){
  client.paid(a.orderId,patch); await assert.rejects(confirm(db,client,a.orderId),/reconciliation/);
 }
 client.paid(a.orderId);client.attempts.get(a.orderId).push({...client.attempts.get(a.orderId)[0],cf_payment_id:'202'});
 await assert.rejects(confirm(db,client,a.orderId),/reconciliation/);assert.equal(db.rows.get(path).planAccess.plan,'trial');
});
test('expired intent replaced; WhatsApp ₹1500 never ends trial and not charged to Growth',async()=>{
 const db=dbFixture(), client=providerFixture();const a=await start(db,client);
 client.orders.get(a.orderId).order_status='EXPIRED';const b=await start(db,client,'whatsapp');
 assert.notEqual(a.orderId,b.orderId);assert.equal(b.amountPaise,150000);
 client.paid(b.orderId);await confirm(db,client,b.orderId); const row=db.rows.get(path);
 assert.equal(row.planAccess.plan,'trial');assert.equal(row.planAccess.whatsappActive,true);
 assert.equal(row.planCredits.whatsappPaise,150000);assert.equal(row.planCredits.growthPaise,0);
});
test('timeout after provider creation reuses exact same pending intent; never charges a different product',async()=>{
 const db=dbFixture(), client=providerFixture();const create=client.createOrder;client.createOrder=async(...args)=>{await create(...args);throw new Error('simulated response loss');};
 await assert.rejects(start(db,client),/response loss/);const id=db.rows.get(path).pendingPlanOrder;
 const b=await start(db,client); assert.equal(b.orderId,id);assert.equal(client.calls.length,1);
});
test('cross tenant, invalid phone, disabled ledger and deleted row fail closed',async()=>{
 const db=dbFixture(), client=providerFixture();
 await assert.rejects(createPurchase(db,client,scope,'growth','123',config,at),/phone/);assert.equal(client.calls.length,0);
 db.rows.get(path).planAccess.ledgerEnabled=false;await assert.rejects(start(db,client),/pilot/);
 db.rows.get(path).planAccess.ledgerEnabled=true;const a=await start(db,client);client.paid(a.orderId);
 await assert.rejects(confirmPurchase(db,client,scope.bid,'other',a.orderId,at),/not found/);
 const getPayments=client.getPayments;client.getPayments=async(id)=>{db.rows.delete(path);return getPayments(id);};
 await assert.rejects(confirm(db,client,a.orderId),/reconciliation/);assert.equal(db.rows.get(path),null);
});
test('Starter is POS-only ₹300 and paid verification ends the trial',async()=>{
 const db=dbFixture(), client=providerFixture(); const a=await start(db,client,'starter');
 assert.equal(a.amountPaise,30000);client.paid(a.orderId);await confirm(db,client,a.orderId);
 const row=db.rows.get(path);assert.equal(row.planAccess.plan,'starter');assert.equal(row.planCredits.growthPaise,0);
 const growth=await start(db,client);assert.equal(growth.amountPaise,100000);
});
test('request lost before provider stores order: retry sends same ID and immutable contact payload',async()=>{
 const db=dbFixture(), client=providerFixture(), sent=[];const create=client.createOrder;
 client.createOrder=async(id,body)=>{sent.push(clone(body));if(sent.length===1)throw new Error('simulated failure before create');return create(id,body);};
 await assert.rejects(start(db,client),/simulated failure/);
 await createPurchase(db,client,{...scope,uid:'another-user'},'growth','8888888888',config,at+5);
 assert.deepEqual(sent[0],sent[1]);
});
test('hard sandbox database target gate excludes missing bound secret, production, spoofed hosts and mixed projects',()=>{
 const {sandboxDatabaseTarget}=require('../FIREBASE_SERVER_MIGRATION/functions/lib/shared/billing-v2/cashfree-checkout.js');
 const dbUrl='https://'+project+'-default-rtdb.firebaseio.com';
 const dbEnv={...env,PLAN_BILLING_SANDBOX_DATABASE_URL:dbUrl,FIREBASE_DATABASE_URL:dbUrl};
 assert.equal(sandboxDatabaseTarget(dbEnv),dbUrl);
 for(const change of [{FIREBASE_DATABASE_URL:undefined},{FIREBASE_DATABASE_URL:'https://foodhubbie-10-default-rtdb.firebaseio.com'},{PLAN_BILLING_SANDBOX_DATABASE_URL:undefined},{GOOGLE_CLOUD_PROJECT:'foodhubbie-10'}])assert.equal(sandboxDatabaseTarget({...dbEnv,...change}),null);
 for(const bad of [dbUrl+'.invalid',dbUrl+'/other',dbUrl+'?ns=foodhubbie-10',dbUrl+':8443','https://foodhubbie-10-default-rtdb.firebaseio.com','http://'+project+'-default-rtdb.firebaseio.com']){
  assert.equal(sandboxDatabaseTarget({...dbEnv,FIREBASE_DATABASE_URL:bad,PLAN_BILLING_SANDBOX_DATABASE_URL:bad}),null);
 }
 const regional='https://'+project+'-default-rtdb.asia-southeast1.firebasedatabase.app';
 assert.equal(sandboxDatabaseTarget({...dbEnv,FIREBASE_DATABASE_URL:regional,PLAN_BILLING_SANDBOX_DATABASE_URL:regional}),regional);
});
test('sandbox read view exposes server quotes and access, not sensitive intent details',()=>{
 const {sandboxBillingView}=require('../FIREBASE_SERVER_MIGRATION/functions/lib/shared/billing-v2/cashfree-checkout.js');
 const row=fixture(); const id='fh_12345678123442349234123456789abc';
 row.planPurchases={[id]:{product:'growth',amountPaise:130000,createdAt:at,customerPhone:'9999999999',paymentSessionId:'sensitive-test-session'}};
 row.pendingPlanOrder=id;
 const d=sandboxBillingView(row,false,at+1);
 assert.equal(d.checkoutEnabled,false); assert.equal(d.plan,'trial');assert.equal(d.pendingOrderId,id);
 assert.equal(d.quotes.find(q=>q.product==='growth').amountPaise,130000);
 assert.equal(d.access.qr,true);assert.equal(d.access.whatsapp,false);
 assert.equal(d.purchases[0].status,'PENDING');assert.equal(JSON.stringify(d).includes('9999999999'),false);
 assert.equal(JSON.stringify(d).includes('sensitive-test-session'),false);
});
