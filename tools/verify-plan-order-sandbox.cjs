#!/usr/bin/env node
/** Real isolated HTTP order provenance + deployed usage-trigger verification.
 * Existing paid receipt is read/confirmed, never repurchased. Orders are
 * synthetic and Admin SDK simulates checkout persistence/collection because
 * this sandbox deliberately retains deny-all RTDB client rules. No real
 * Cashfree payment, restaurant, rider or outbound WhatsApp message. */
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {randomUUID,randomBytes}=require('node:crypto');
const repo=path.resolve(__dirname,'..'),root=path.join(repo,'FIREBASE_SERVER_MIGRATION/functions');
const project='foodhubbie-payment-sandbox',database='https://foodhubbie-payment-sandbox-default-rtdb.firebaseio.com';
const origin='https://'+project+'.web.app',fn='https://us-central1-'+project+'.cloudfunctions.net/';
const billingEndpoint=fn+'tenantPlanBilling',usageEndpoint=fn+'tenantPlanUsage';
const [p,d,...extra]=process.argv.slice(2);
if(p!==project||d!==database||extra.length)throw Error('Use only the exact isolated FoodHubbie payment sandbox target.');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function poll(check,description,ms=90000){
 const end=Date.now()+ms;while(Date.now()<end){const v=await check();if(v)return v;await wait(1000)}
 throw Error('Timed out: '+description);
}
async function request(url,body,token){
 const result=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin,
  ...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(45000),cache:'no-store'});
 const data=await result.json().catch(()=>({}));return {status:result.status,data};
}
async function authRequest(key,action,body){
 const r=await request('https://identitytoolkit.googleapis.com/v1/accounts:'+action+'?key='+encodeURIComponent(key),{...body,returnSecureToken:true});
 if(r.status!==200||!r.data.idToken||!r.data.localId)throw Error('Sandbox Auth '+action+' failed: '+(r.data.error?.message||r.status));
 return r.data;
}
const get=async ref=>(await ref.get()).val();
async function adminReturnProof(row,orderId,token){
 const plan=fs.readFileSync(path.join(repo,'shared/plan-access.js'),'utf8').replace(/\bexport\s+/g,'');
 const src=fs.readFileSync(path.join(repo,'Admin/js/features/plan-billing.js'),'utf8').replace(/^import .*;\n/gm,'').replace(/\bexport\s+/g,'');
 const calls=[];
 const el=()=>({textContent:'',disabled:true,children:[],addEventListener(){},append(x){this.children.push(x)}});
 const status=el(),notice=el(),buttons=['starter','growth','growth-credit','whatsapp'].map(x=>({...el(),dataset:{planBuy:x}}));
 const host={innerHTML:'',querySelector:s=>s==='[data-plan-status]'?status:notice,querySelectorAll:()=>buttons,contains:x=>x===status};
 let returnCleared=false;
 const context={console,URLSearchParams,Date,Map,Number,Error,auth:{currentUser:{getIdToken:async()=>token}},
  window:{firebaseConfig:{projectId:project},FOODHUBBIE_PLAN_BILLING_ENDPOINT:billingEndpoint,
   location:{search:'?planPayment='+orderId,pathname:'/index.html',hash:'#costs'},
   Cashfree:()=>{throw Error('SDK should not be called with checkout paused')}},
  document:{createElement:()=>el()},history:{replaceState(){returnCleared=true}},
  fetch:async(url,opts)=>{assert(url===billingEndpoint+'/confirm'||url===billingEndpoint+'/status');calls.push(url.split('/tenantPlanBilling')[1]);return fetch(url,{...opts,headers:{...opts.headers,Origin:origin},signal:AbortSignal.timeout(45000)})}
 };
 vm.createContext(context);vm.runInContext(plan+'\n'+src+'\nglobalThis.render=renderPlanBilling;',context);
 assert(context.render(host,row));
 await poll(()=>returnCleared&&calls.includes('/status')&&notice.textContent.includes('unavailable'),'Admin paid return and paused checkout');
 assert.match(status.textContent,/Payment confirmed/);assert(buttons.every(b=>b.disabled));
 assert.deepEqual(calls,['/confirm','/status']);
}

async function main(){
 const password=fs.readFileSync(0,'utf8').replace(/\r?\n$/,'');
 assert(password.length>=12,'Provide existing webhook-only sandbox password privately on stdin');
 const admin=require(path.join(root,'node_modules/firebase-admin'));
 const app=admin.initializeApp({credential:admin.credential.applicationDefault(),projectId:project,databaseURL:database});
 const cleanup=[];
 try{
  const db=app.database(),auth=app.auth();
  assert.equal(String(db.ref()).replace(/\/$/,''),database);
  assert.equal(await get(db.ref('config/planBilling/checkoutEnabled')),false,'Pause sandbox checkout first');
  assert.equal(await get(db.ref('config/planBilling/usagePilotEnabled')),true,'Isolated usage flag must be enabled');
  const cfg=await fetch(origin+'/__/firebase/init.json',{cache:'no-store',signal:AbortSignal.timeout(20000)}).then(r=>r.json());
  assert.equal(cfg.projectId,project);assert.equal(typeof cfg.apiKey,'string');
  const oldAuth=await authRequest(cfg.apiKey,'signInWithPassword',{email:'cashfree-webhook-owner@example.test',password});
  assert.equal(oldAuth.localId,'cashfree-webhook-owner');
  const priorRef=db.ref('walletBilling/cashfree-webhook-business/cashfree-webhook-outlet'),prior=await get(priorRef);
  const paid=Object.entries(prior?.planPurchases||{}).filter(([,v])=>v.appliedAt&&v.receipt);
  assert.equal(prior.planAccess.plan,'growth');assert.equal(paid.length,1);assert.equal(paid[0][1].receipt.amountPaise,130000);
  await adminReturnProof(prior,paid[0][0],oldAuth.idToken);
  assert.deepEqual(await get(priorRef),prior,'Admin recovery must not apply another payment');
  const paused=await request(billingEndpoint+'/create',{product:'growth'},oldAuth.idToken);
  assert.equal(paused.status,503,'New checkout must remain paused');
  console.log('PASS: real authenticated Admin paid return, paused checkout, receipt unchanged');

  const suffix=randomUUID().replace(/-/g,'');
  const scope={bid:'cashfree-order-proof-'+suffix,oid:'test-only-outlet'};
  const ownerUid='usage-staff-'+suffix,ownerEmail=ownerUid+'@example.test',ownerPass=randomBytes(24).toString('base64');
  const owner=await auth.createUser({uid:ownerUid,email:ownerEmail,password:ownerPass,displayName:'Sandbox usage test'});
  cleanup.push(owner.uid);
  const own=await authRequest(cfg.apiKey,'signInWithPassword',{email:ownerEmail,password:ownerPass});
  assert.equal(own.localId,ownerUid);
  const anon=await authRequest(cfg.apiKey,'signUp',{});
  cleanup.push(anon.localId);
  assert.equal((await auth.verifyIdToken(anon.idToken)).firebase.sign_in_provider,'anonymous');
  const at=Date.now(),{createTrial,planState}=require(path.join(root,'lib/vendor/shared/plan-access.js'));
  const access={...createTrial(at-10000),plan:'growth',ledgerEnabled:true,activatedAt:at-10000,growthActivatedAt:at-10000,
    paidUntil:at+30*86400000,whatsappActive:true,whatsappFunded:true,whatsappResumeOnRefund:false};
  const walletRef=db.ref(`walletBilling/${scope.bid}/${scope.oid}`);
  const outletRef=db.ref(`businesses/${scope.bid}/outlets/${scope.oid}`);
  const privateRef=db.ref(`billingWhatsAppIntents/${scope.bid}/${scope.oid}`);
  const tableId='test-table',sessionId='test-session',tableToken=randomBytes(18).toString('hex'),phone='9999999999';
  assert.equal(await get(walletRef),null);assert.equal(await get(outletRef),null);
  await db.ref().update({
   [`admins/${ownerUid}`]:{businessId:scope.bid,outlet:scope.oid,role:'owner',isDemo:false,name:'Synthetic staff'},
   [`businesses/${scope.bid}`]:{name:'Synthetic usage order proof',outlets:{[scope.oid]:{name:'Synthetic test outlet',contactPhone:phone,disabled:false,
    dishes:{qrDish:{name:'Test QR',price:500},appDish:{name:'Test App',price:800},waDish:{name:'Test WhatsApp',price:1000}},
    tables:{[tableId]:{token:tableToken,active:true,currentSession:sessionId}},
    tableSessions:{[sessionId]:{tableId,status:'open'}},
    webviewTokens:{waToken:{phone,used:false},blockedToken:{phone,used:false}}}}},
   [`walletBilling/${scope.bid}/${scope.oid}`]:{testFixture:true,planAccess:access,planCredits:{growthPaise:1000,whatsappPaise:2500}},
   [`billingWhatsAppIntents/${scope.bid}/${scope.oid}`]:{waToken:{phone,issuedAt:at},blockedToken:{phone,issuedAt:at}}
  });
  const call=(route,orderId,body={},token)=>request(usageEndpoint+route,{...scope,orderId,...body},token);
  function order(id,source,dishId,name,ex={}){
   return {orderId:id,source,items:[{dishId,name,qty:1,price:1}],status:'Pending',paymentStatus:'Pending',
     subtotal:1,total:1,discount:0,createdAt:new Date().toISOString(),...ex};
  }
  async function prepare(o,body,token){
   const r=await call('/prepare',o.orderId,{order:o,...body},token);
   assert.equal(r.status,200,'Prepare failed for '+o.source+': '+(r.data.error||r.status));
   assert.equal(r.data.ready,true);
   const proof=await get(db.ref(`planOrderOrigins/${scope.bid}/${scope.oid}/${o.orderId}`));
   assert.notEqual(proof.requiresReview,true);assert.equal(proof.itemsHash.length,64);return proof;
  }
  async function settle(o,amount,fee){
   const paid={...o,subtotal:amount,total:amount,discount:0,status:o.source==='QR'?'Served':'Delivered',paymentStatus:'Paid',paymentMethod:'cash'};
   await outletRef.child('orders/'+o.orderId).set({...paid,subtotal:1});
   if(o.source==='QR')await outletRef.child('tableSessions/'+sessionId).update({status:'paid',orders:[o.orderId],discount:0});
   const bad=await call('/settle',o.orderId,{},own.idToken);
   assert.equal(bad.status,409,'Client subtotal tampering must fail');
   await outletRef.child('orders/'+o.orderId).set(paid);
   assert.equal((await call('/settle',o.orderId,{},oldAuth.idToken)).status,403,'Cross-tenant settlement denied');
   const first=await call('/settle',o.orderId,{},own.idToken);
   assert.equal(first.status,200,first.data.error||'Settlement failed');assert.equal(first.data.status,'queued');
   const result=await poll(()=>get(db.ref(`planUsageResults/${scope.bid}/${scope.oid}/${first.data.receiptId}`)),'usage trigger '+o.orderId);
   assert.equal(result.status,'recorded');assert.equal(result.amountPaise,fee);
   const before=await get(walletRef);
   const replay=await call('/settle',o.orderId,{},own.idToken);
   assert.equal(replay.status,200);assert.equal(replay.data.status,'already_recorded');
   assert.deepEqual(await get(walletRef),before,'Replay may not debit again');
   console.log('PASS: '+o.source+' catalog proof, verified settlement, trigger fee '+fee+' paise, replay safe');
   return {receiptId:first.data.receiptId,paid};
  }
  const qr=order('qr-order','QR','qrDish','Test QR',{tableId,sessionId});
  assert.equal((await call('/prepare',qr.orderId,{order:qr,tableToken:'wrong'})).status,403);
  const q=await prepare(qr,{tableToken});
  assert.equal(q.grossPaise,50000);assert.equal(q.origin.bps,100);
  await settle(qr,500,500);
  const ap=order('app-order','APP','appDish','Test App',{appUid:anon.localId,phone});
  assert.equal((await call('/prepare',ap.orderId,{order:ap},own.idToken)).status,403);
  const a=await prepare(ap,{},anon.idToken);
  assert.equal(a.grossPaise,80000);assert.equal(a.origin.bps,100);
  await settle(ap,800,800);
  const wa=order('wa-order','webview_delivery','waDish','Test WhatsApp',{webviewToken:'waToken',phone});
  const w=await prepare(wa,{});
  assert.equal(w.grossPaise,100000);assert.equal(w.origin.bps,250);assert.equal(w.origin.channel,'whatsapp');
  await settle(wa,1000,2500);
  const after=await get(walletRef);
  assert.deepEqual(after.planCredits,{growthPaise:-300,whatsappPaise:0});
  assert.equal(planState(after.planAccess).qr,true);assert.equal(planState(after.planAccess).app,true);
  assert.equal(planState(after.planAccess).whatsapp,false);
  assert.equal(Object.keys(after.planNoticeOutbox||{}).length,1);
  const blocked=order('wa-blocked','webview_delivery','waDish','Test WhatsApp',{webviewToken:'blockedToken',phone});
  assert.equal((await call('/prepare',blocked.orderId,{order:blocked})).status,403,'Exhausted WhatsApp should reject new orders');
  assert.equal(await get(db.ref(`planOrderOrigins/${scope.bid}/${scope.oid}/wa-blocked`)),null);
  // Actual QR void endpoint reverses the remaining verified charge.
  await outletRef.child('orders/qr-order/paymentStatus').set('Unpaid');
  const v=await call('/void','qr-order',{},own.idToken);
  assert.equal(v.status,200);assert.equal(v.data.status,'queued');
  const vr=await poll(()=>get(db.ref(`planUsageResults/${scope.bid}/${scope.oid}/${v.data.receiptId}`)),'QR void trigger');
  assert.equal(vr.status,'recorded');assert.equal(vr.amountPaise,-500);
  const final=await get(walletRef);
  assert.deepEqual(final.planCredits,{growthPaise:200,whatsappPaise:0});
  assert.deepEqual(final.planUsage.totals,{growthFeesPaise:800,whatsappFeesPaise:2500});
  assert.equal(Object.keys(final.planUsage.receipts).length,4);
  assert.equal(await get(db.ref('config/planBilling/checkoutEnabled')),false);
  assert.deepEqual(await get(priorRef),prior);
  console.log(JSON.stringify({result:'PASS',project,fixture:scope,checks:{authenticatedAdminReturnWhilePaused:true,
   realOrderPrepareSettleAndTrigger:true,qrAppOnePercent:true,whatsappTwoPointFivePercent:true,clientAmountTamperingDenied:true,
   crossTenantDenied:true,replaySafe:true,waExhaustionBlocksNewOrder:true,qrVoidConfirmed:true,
   previousPaidReceiptUnchanged:true},receiptCount:4,feesPaise:final.planUsage.totals,creditsPaise:final.planCredits,
   externalPaymentOrMessageSent:false},null,2));
 }finally{
  for(const uid of cleanup)await app.auth().deleteUser(uid).catch(()=>console.warn('Synthetic auth cleanup requires review'));
  await app.delete();
 }
}
main().catch(e=>{console.error('Sandbox verification stopped:',e.message);process.exitCode=1});
