/** No production IO. Requires explicit loopback emulator and demo namespace. */
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const lib=path.join(__dirname,'../FIREBASE_SERVER_MIGRATION/functions/lib');
const {postUsageReceipt}=require(lib+'/shared/billing-v2/usage-store');
const {snapshotOrigin}=require(lib+'/shared/billing-v2/usage-ledger');
const {deliverExhaustionNotice}=require(lib+'/shared/billing-v2/exhaustion-notice');
const host=process.env.FIREBASE_DATABASE_EMULATOR_HOST;
assert.match(host||'',/^127\.0\.0\.1:[1-9]\d{0,4}$/);
const project='demo-foodhubbie-phase2';
const ns=project+'-default-rtdb';
const base='http://'+host;
const bid='phase2-biz',oid='phase2-outlet',scope={bid,oid},outlet=`businesses/${bid}/outlets/${oid}`,billing=`walletBilling/${bid}/${oid}`;
const b64=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
function jwt(uid,provider='password') {
 const iat=Math.floor(Date.now()/1000);
 return b64({alg:'HS256',typ:'JWT'})+'.'+b64({sub:uid,user_id:uid,uid,aud:project,iss:'https://securetoken.google.com/'+project,iat,exp:iat+3600,auth_time:iat,firebase:{sign_in_provider:provider,identities:{}}})+'.ZmFrZQ';
}
async function request(method,key,data,actor='owner') {
 const url=new URL('/'+key+'.json',base);url.searchParams.set('ns',ns);
 let headers={'Content-Type':'application/json'};
 if(actor==='owner')headers.Authorization='Bearer owner';else if(actor)url.searchParams.set('auth',actor);
 const r=await fetch(url,{method,headers,body:data===undefined?undefined:JSON.stringify(data)});
 return {status:r.status,text:await r.text()};
}
async function okay(m,k,v,a) {const r=await request(m,k,v,a);assert.equal(r.status,200,k+': '+r.text);return JSON.parse(r.text);}
async function denied(m,k,v,a) {const r=await request(m,k,v,a);assert.ok([401,403].includes(r.status),k+' expected denied, got '+r.status+' '+r.text);}
(async()=>{
 await okay('PUT','.settings/rules',JSON.parse(fs.readFileSync(path.join(__dirname,'../database.rules.json'),'utf8')));
 const now=Date.now(), trial={version:2,plan:'trial',cutoverAt:now-4*86400000,trialStartedAt:now-4*86400000,trialEndsAt:now+86400000,ledgerEnabled:true,whatsappActive:true,whatsappFunded:true};
 const seeded={planAccess:trial,planCredits:{growthPaise:100000,whatsappPaise:100}};
 await okay('PUT','', { admins:{ owner1:{role:'owner',businessId:bid,outlet:oid},supreme1:{isSuper:true},other1:{role:'owner',businessId:'other',outlet:'other'} },
  businesses:{[bid]:{outlets:{[oid]:{outletNo:'01',planBillingPilot:true,tables:{t1:{token:'abc',currentSession:'s1'}},tableSessions:{s1:{tableId:'t1',status:'active'}},webviewTokens:{wt:{phone:'9876543210',used:false,createdAt:new Date(now).toISOString()},anon1:{phone:'anonymous',used:false,createdAt:new Date(now).toISOString(),anonUid:'guest1'}}}}}},
  walletBilling:{[bid]:{[oid]:seeded}},billingWhatsAppIntents:{[bid]:{[oid]:{wt:{phone:'9876543210',issuedAt:now,orderId:'wa1'}}}}});
 const own=jwt('owner1'),superUser=jwt('supreme1'),guest=jwt('guest1','anonymous'),other=jwt('other1');
 // Financial paths private even to an ordinary tenant; Supreme no direct v2 ledger mutation.
 await denied('PUT',billing+'/planCredits/whatsappPaise',999999,own);
 await denied('PUT',billing+'/planCredits/whatsappPaise',999999,superUser);
 await denied('PUT','planUsageEvidence/'+bid+'/'+oid+'/fake',{id:'fake'},own);
 await denied('PUT','planOrderOrigins/'+bid+'/'+oid+'/qr1',{source:'QR'},own);
 await denied('GET',billing,undefined,other);
 await okay('GET',billing,undefined,own);
 const common={items:[{name:'Pizza',qty:1,price:100}],subtotal:100,total:100,createdAt:new Date(now).toISOString(),paymentStatus:'Pending'};
 const qr={...common,orderId:'qr1',source:'QR',status:'Pending',tableId:'t1',sessionId:'s1',type:'Dine-in'};
 await denied('PUT',outlet+'/orders/qr1',qr,null);
 await okay('PUT','planOrderOrigins/'+bid+'/'+oid+'/qr1',{source:'QR',binding:{tableId:'t1',sessionId:'s1'},origin:{channel:'qr'},expiresAt:now+600000});
 await okay('PUT',outlet+'/orders/qr1',qr,null);
 await denied('PATCH',outlet+'/orders/qr1',{status:'Placed',paymentStatus:'Paid'},null);
 await okay('PATCH',outlet+'/orders/qr1',{status:'Placed'},null);
 await denied('PATCH',outlet+'/orders/qr1',{source:'APP'},own);
 const wa={...common,orderId:'wa1',source:'webview_delivery',status:'Placed',webviewToken:'wt',phone:'9876543210',type:'Online'};
 await okay('PUT','planOrderOrigins/'+bid+'/'+oid+'/wa1',{source:'webview_delivery',binding:{webviewToken:'wt'},origin:{channel:'whatsapp'},expiresAt:now+600000});
 await okay('PUT',outlet+'/orders/wa1',wa,null);
 // Direct old webview is APP, not WhatsApp, when bound to an anonymous identity.
 const direct={...common,orderId:'app1',source:'webview_delivery',status:'Placed',webviewToken:'anon1',channel:'app',phone:'9876543210',type:'Online'};
 await okay('PUT','planOrderOrigins/'+bid+'/'+oid+'/app1',{source:'webview_delivery',binding:{uid:'guest1',webviewToken:'anon1'},origin:{channel:'app'},expiresAt:now+600000});
 await okay('PUT',outlet+'/orders/app1',direct,guest);
 console.log('PASS RTDB rules: private evidence, cross-tenant read, Supreme money edits, ticket-required QR, anonymous paid spoof, direct App/WhatsApp provenance');
 // Unconverted trial expires even if a ticket was already issued. Direct App,
 // anonymous webview App, and QR all stop; existing order can still finish.
 await okay('PUT',billing+'/planAccess/trialEndsAt',now-1000);
 await okay('PUT','planOrderOrigins/'+bid+'/'+oid+'/qr-expired',{source:'QR',binding:{tableId:'t1',sessionId:'s1'},origin:{channel:'qr'},expiresAt:now+600000});
 await denied('PUT',outlet+'/orders/qr-expired',{...qr,orderId:'qr-expired'},null);
 await okay('PUT','planOrderOrigins/'+bid+'/'+oid+'/native-expired',{source:'APP',binding:{uid:'guest1'},origin:{channel:'app'},expiresAt:now+600000});
 const native = {...common,orderId:'native-expired',source:'APP',status:'Placed',type:'Online',stockDeducted:false,appUid:'guest1',phone:'9876543210'};
 await denied('PUT',outlet+'/orders/native-expired',native,guest);
 await okay('PUT','planOrderOrigins/'+bid+'/'+oid+'/app-expired',{source:'webview_delivery',binding:{uid:'guest1',webviewToken:'anon1'},origin:{channel:'app'},expiresAt:now+600000});
 await denied('PUT',outlet+'/orders/app-expired',{...direct,orderId:'app-expired'},guest);
 await okay('PATCH',outlet+'/orders/qr1',{status:'Delivered',paymentStatus:'Paid'},own);
 await okay('PUT',outlet+'/orders/pos-expired',{...common,orderId:'pos-expired',source:'POS',status:'Placed'},own);
 await okay('PUT',billing+'/planAccess/plan','growth');
 await okay('PUT',billing+'/planAccess/paidUntil',now+86400000);
 await okay('PUT',outlet+'/orders/qr-expired',{...qr,orderId:'qr-expired'},null);
 await okay('PUT',outlet+'/orders/native-expired',native,guest);
 await okay('PUT',outlet+'/orders/app-expired',{...direct,orderId:'app-expired'},guest);
 console.log('PASS trial expiry blocks new QR and both App paths, existing orders and POS continue; Growth resumes QR/App');
 // Loopback REST ETag CAS uses the actual emulator's atomic compare-and-set.
 // It implements the narrow Admin-SDK Reference port used by the production
 // transaction routines; WebSocket/Cloud Functions dispatch are not modeled.
 const refFor=(key='')=>({
  child:k=>refFor(key ? key+'/'+k : k),
  get:async()=>({val:()=>undefined}),
  async set(value){await okay('PUT',key,value);},
  async update(value){await okay('PATCH',key,value);},
  async transaction(reduce){
   const u=new URL('/'+key+'.json',base);u.searchParams.set('ns',ns);
   for(let tries=0;tries<40;tries++){
    const r=await fetch(u,{headers:{Authorization:'Bearer owner','X-Firebase-ETag':'true'}});
    assert.equal(r.status,200);const tag=r.headers.get('etag'), current=await r.json();
    const next=reduce(current);if(next===undefined)return {committed:false};
    const w=await fetch(u,{method:'PUT',headers:{Authorization:'Bearer owner','Content-Type':'application/json','If-Match':tag},body:JSON.stringify(next)});
    await w.text();if(w.status===200)return {committed:true};assert.equal(w.status,412);
   }
   throw Error('Emulator ETag contention');
  }
 });
 const db={ref(key=''){const r=refFor(key);r.get=async()=>{const value=await okay('GET',key);return {val:()=>value}};const child=r.child;r.child=k=>db.ref(key?key+'/'+k:k);return r;}};
 try{
  const receipt={type:'charge',id:'wa-charge',scope,orderId:'wa1',origin:snapshotOrigin(trial,'whatsapp','bot_checkout_link','wt',now),eligiblePaise:10000,
   settlement:{id:'wa-settle',verifier:'staff_collection',reference:'owner1',confirmed:true,fulfilled:true,collectedAt:now+1}};
  const results=await Promise.all(Array.from({length:8},()=>postUsageReceipt(db,bid,oid,receipt,now+500)));
  assert.equal(results.filter(x=>x.status==='recorded').length,1);assert.equal(results.filter(x=>x.status==='duplicate').length,7);
  const b=(await db.ref(billing).get()).val();
  assert.equal(b.planCredits.whatsappPaise,-150);assert.equal(b.planAccess.whatsappFunded,false);
  assert.equal(Object.keys(b.planNoticeOutbox).length,1);
  // Existing order updates still work, new WA order is rejected, QR & APP remain usable.
  await okay('PATCH',outlet+'/orders/wa1',{status:'Delivered',paymentStatus:'Paid'},own);
  await okay('PUT','billingWhatsAppIntents/'+bid+'/'+oid+'/wt2',{phone:'9876543210',issuedAt:now,orderId:'wa2'});
  await okay('PUT',outlet+'/webviewTokens/wt2',{phone:'9876543210',used:false,createdAt:new Date(now).toISOString()});
  await okay('PUT','planOrderOrigins/'+bid+'/'+oid+'/wa2',{source:'webview_delivery',binding:{webviewToken:'wt2'},origin:{channel:'whatsapp'},expiresAt:now+600000});
  await denied('PUT',outlet+'/orders/wa2',{...wa,orderId:'wa2',webviewToken:'wt2'},null);
  await okay('PUT','planOrderOrigins/'+bid+'/'+oid+'/qr2',{source:'QR',binding:{tableId:'t1',sessionId:'s1'},origin:{channel:'qr'},expiresAt:now+600000});
  await okay('PUT',outlet+'/orders/qr2',{...qr,orderId:'qr2'},null);
  // Real RTDB concurrent notice claims with FAKE sender. No Meta contact.
  await db.ref(`planBillingContacts/${bid}/${oid}`).set({verified:true,phone:'919876543210'});
  let calls=0;
  const notices=await Promise.all(Array.from({length:6},()=>deliverExhaustionNotice(db,bid,oid,'wa-exhausted-1',async()=>{calls++;return {providerId:'fixture-meta-id'}},now+600,'919876543210')));
  assert.equal(calls,1);assert.equal(notices.filter(n=>n==='sent').length>=1,true);
  assert.equal((await db.ref(billing+'/planNoticeOutbox/wa-exhausted-1/state').get()).val(),'sent');
  console.log('PASS real RTDB parallel receipt replay, one debit, exhaustion gate, existing fulfillment, QR continuation and one claimed mock notice');
 }finally{}
})().catch(e=>{console.error(e);process.exitCode=1});
