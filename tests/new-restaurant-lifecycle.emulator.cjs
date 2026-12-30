// Isolated only. Requires Firebase Auth and RTDB emulators on localhost.
// First copy a current, authorized Firebase rules export to database.outlet-qa.local.rules.json.
// From the repository root:
// firebase emulators:exec --config firebase.outlet-qa.json --only auth,database --project demo-foodhubbie-outlet "node tests/new-restaurant-lifecycle.emulator.cjs"
// The fixture signs in with test-only auth, and the script never contacts production.
const assert=require('node:assert/strict'), path=require('node:path'), fs=require('node:fs'), vm=require('node:vm');
const {createServer}=require('node:http'),{pathToFileURL}=require('node:url');
const root=path.resolve(__dirname,'..');
const db='http://127.0.0.1:9481', project='demo-foodhubbie-outlet', ns=project+'-default-rtdb';
let bid,oid,base; const slug='test-restaurant';
const pub='outletSitePublications/'+slug, ts={'.sv':'timestamp'};
const b64=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
function fixtureToken(uid,role='password'){
 const iat=Math.floor(Date.now()/1000);
 return b64({alg:'HS256',typ:'JWT'})+'.'+b64({sub:uid,user_id:uid,uid,aud:project,iss:'https://securetoken.google.com/'+project,iat,exp:iat+3600,auth_time:iat,firebase:{sign_in_provider:role,identities:{}}})+'.ZmFrZQ';
}
async function dbCall(method,key,actor,payload){
 const u=new URL('/'+key+'.json',db);u.searchParams.set('ns',ns);
 if(actor&&actor!=='owner-emulator-seed')u.searchParams.set('auth',actor);
 return fetch(u,{method,headers:{'Content-Type':'application/json',...(actor==='owner-emulator-seed'?{Authorization:'Bearer owner'}:{})},body:payload===undefined?undefined:JSON.stringify(payload)});
}
let actor; const pubActor=fixtureToken('publisher'), superActor=fixtureToken('ordinary-super'),guest1=fixtureToken('guest1','anonymous'),guest2=fixtureToken('guest2','anonymous');
const accepted=async(method,key,t,payload)=>{const r=await dbCall(method,key,t,payload);assert.equal(r.status,200,key+' '+await r.clone().text());return r.json();};
const rejected=async(method,key,t,payload)=>{const r=await dbCall(method,key,t,payload);assert([401,403].includes(r.status),key+' should reject '+r.status);};
const setPublication=(active,updatedBy)=>({bid,oid,active,updatedBy,updatedAt:ts});
(async()=>{
 assert.equal(process.env.FIREBASE_DATABASE_EMULATOR_HOST,'127.0.0.1:9481');
 assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,'127.0.0.1:9484');
 assert.equal((await accepted('GET','businesses','owner-emulator-seed')),null,'fresh namespace required');
 const {initializeApp,deleteApp}=require('node:module').createRequire(root+'/package.json')('firebase-admin/app');
 const {getAuth}=require('node:module').createRequire(root+'/package.json')('firebase-admin/auth');
 const {getDatabase}=require('node:module').createRequire(root+'/package.json')('firebase-admin/database');
 const app=initializeApp({projectId:project,databaseURL:'https://'+ns+'.firebaseio.com'},'test-restaurant');
 const emuAuth=getAuth(app), emuDB=getDatabase(app);
 const email='test-restaurant-owner@example.invalid', password='Local-Only-Example-Pass-934!';
 const user=await emuAuth.createUser({email,password,emailVerified:true});
 const role=await emuAuth.createUser({uid:'publisher',email:'publisher@example.invalid',password,emailVerified:true});
 await emuDB.ref().update({
  'admins/publisher':{isSuper:true,isSupreme:true},
  'admins/ordinary-super':{isSuper:true},
  'onboardingRequests/qa-new':{authUid:user.uid,adminEmail:email,status:'pending'}
 });
 const trans=(rel)=>require('esbuild').transformSync(fs.readFileSync(path.join(root,rel),'utf8'),{loader:'ts',format:'cjs'}).code;
 const onboard={exports:{}};
 vm.runInNewContext(trans('FIREBASE_SERVER_MIGRATION/functions/src/api/tenantOnboarding.ts'),{
  module:onboard,exports:onboard.exports,__dirname:'/fixture/api',require(name){
    if(name==='path')return path;
    if(name==='firebase-functions/v2/https')return {onRequest:(_opts,handler)=>handler};
    if(name==='firebase-functions/v2')return {logger:{warn(){},error(){}}};
    if(name==='../shared/billing-v2/pilot')return {planUsagePilotEnabled:async()=>false};
    if(name==='../shared/firebase/admin')return {getDB:()=>emuDB,getAuth:()=>emuAuth,serverTimestamp:ts,initializeAdmin:async()=>{}};
    if(name==='../shared/http/tenant')return {HttpError:class extends Error{constructor(status,message){super(message);this.status=status;}}};
    if(name.endsWith('plan-access.js'))return require(path.join(root,'shared/plan-access.js'));
    if(name.endsWith('billing-defaults.cjs'))return require(path.join(root,'shared/billing-defaults.cjs'));
    throw Error(name);
  }
 });
 const setup=await onboard.exports.approveOnboardingRequest('qa-new',{
   businessName:'FoodHubbie QA',outletName:'Test Restaurant',adminEmail:email,
   adminName:'Local Test Owner',plan:'starter'
 },role.uid);
 ({bid,oid}=setup);base='businesses/'+bid+'/outlets/'+oid;
 assert(bid&&oid&&setup.uid===user.uid);
 assert.equal((await emuDB.ref('onboardingRequests/qa-new/status').get()).val(),'approved');
 assert.equal((await emuDB.ref(base+'/locked').get()).val(),true);
 assert.equal((await emuDB.ref('admins/'+user.uid+'/role').get()).val(),'owner');
 assert.equal((await emuDB.ref('outletIndex/'+oid+'/bid').get()).val(),bid);
 const authRes=await fetch('http://127.0.0.1:9484/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=local-only',{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password,returnSecureToken:true})
 });
 assert.equal(authRes.status,200);
 actor=(await authRes.json()).idToken;
 await accepted('PATCH',base+'/settings/Store',actor,{storeName:'Test Restaurant',address:'Local emulator address only',whatsappNumber:'9000000000',shopOpenTime:'11:00',shopCloseTime:'20:00',wifiPass:'PRIVATE_FIXTURE_ONLY'});
 await accepted('PUT',base+'/categories/c1',actor,{name:'Test Kitchen'});
 await accepted('PUT',base+'/dishes/dish',actor,{name:'Test Kitchen Original',category:'Test Kitchen',price:100});
 console.log('PASS new Test Restaurant via the actual onboarding core and Auth emulator; owner signed in.');
 const compiled=require('esbuild').transformSync(fs.readFileSync(path.join(root,'FIREBASE_SERVER_MIGRATION/functions/src/api/outletSite.ts'),'utf8'),{loader:'ts',format:'cjs'}).code;
 const site=await import(pathToFileURL(path.join(root,'shared/restaurant-site.js')));
 const publication=await import(pathToFileURL(path.join(root,'shared/restaurant-publication.js')));
 const mod={exports:{}};
 function getDB(){return {ref:key=>({get:async()=>{const value=await accepted('GET',key,'owner-emulator-seed');return {val:()=>value};}})};}
 vm.runInNewContext(compiled,{module:mod,exports:mod.exports,__dirname:'/fixture/api',require(name){
  if(name==='path')return path;if(name==='firebase-functions/v2/https')return {onRequest:(_opts,handler)=>handler};if(name==='firebase-functions/v2')return {logger:{error(){}}};
  if(name==='../shared/firebase/admin')return {initializeAdmin:async()=>{},getDB};if(name.endsWith('restaurant-site.js'))return site;if(name.endsWith('restaurant-publication.js'))return publication;
  throw Error(name);
 }});
 const server=createServer((req,res)=>{const response={set(k,v){res.setHeader(k,v);return this;},status(k){res.statusCode=k;return this;},send(b){res.end(b);return this;},end(){res.end();return this;}};
 return mod.exports.outletSite({method:req.method,path:new URL(req.url,'http://127.0.0.1').pathname},response);});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const page=()=>fetch('http://127.0.0.1:'+server.address().port+'/restaurant/'+slug);
 try {
  assert.equal((await page()).status,404);
  await rejected('PUT',pub,actor,setPublication(true,user.uid));
  await rejected('PUT',pub,superActor,setPublication(true,'ordinary-super'));
  await rejected('PUT',pub,pubActor,setPublication(true,'wrong-id'));
  await accepted('PATCH',base+'/settings/Store',actor,{shopOpenTime:'12:30',tagline:'Restaurant QA preview'});
  await accepted('PATCH',base+'/dishes/dish',actor,{name:'Restaurant QA Edited'});
  const raw=await accepted('GET',base+'/settings/Store',actor);
  const menu=site.buildMenu(await accepted('GET',base+'/categories',actor),await accepted('GET',base+'/dishes',actor));
  const preview=site.renderPage({bid,oid,name:'Test Restaurant'},publication.publicRestaurantStore(raw),menu,slug,{privatePreview:true});
  assert.match(preview,/Restaurant QA Edited/);assert.match(preview,/12:30/);assert.match(preview,/noindex,nofollow/);assert.doesNotMatch(preview,/PRIVATE_FIXTURE_ONLY/);
  assert.equal((await page()).status,404);
  await accepted('PUT',pub,pubActor,setPublication(true,'publisher'));
  let r=await page();assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');
  let html=await r.text();assert.match(html,/Restaurant QA Edited/);assert.match(html,/12:30/);assert.doesNotMatch(html,/PRIVATE_FIXTURE_ONLY/);assert(html.includes('?b='+bid+'&amp;o='+oid));
  await accepted('PATCH',base+'/dishes/dish',actor,{name:'Restaurant QA Saved While Active'});
  await accepted('PATCH',base+'/settings/Store',actor,{shopOpenTime:'13:15'});
  html=await (await page()).text();assert.match(html,/Restaurant QA Saved While Active/);assert.match(html,/13:15/);
  const order=(uid,id)=>({orderId:id,outlet:oid,type:'Online',orderMode:'delivery',source:'APP',channel:'app',appUid:uid,customerName:'Restaurant QA Customer',phone:'9000000001',total:100,status:'Placed',paymentStatus:'Pending',paymentMethod:'COD',createdAt:new Date().toISOString(),stockDeducted:false,items:[{name:'Restaurant QA Saved While Active',quantity:1,unitPrice:100,total:100}]});
  await rejected('PUT',base+'/orders/QA-LOCKED',guest1,order('guest1','QA-LOCKED'));
  assert.equal((await emuAuth.getUser(user.uid)).emailVerified,true);
  await accepted('PATCH',base,pubActor,{locked:false});
  assert.equal((await emuDB.ref(base+'/locked').get()).val(),false);
  await accepted('PUT',base+'/orders/QA-ACTIVE',guest1,order('guest1','QA-ACTIVE'));
  await rejected('PUT',pub,actor,setPublication(false,user.uid));
  await accepted('PUT',pub,pubActor,setPublication(false,'publisher'));
  r=await page();assert.equal(r.status,404);assert.equal(r.headers.get('cache-control'),'no-store');
  await accepted('PUT',base+'/orders/QA-INACTIVE',guest2,order('guest2','QA-INACTIVE'));
  assert.notEqual((await accepted('GET','outletIndex/'+oid,pubActor)).disabled,true);
  assert.equal((await accepted('GET',pub,pubActor)).active,false);
  console.log('PASS Test Restaurant emulator: owner edits hours/menu and noindex preview; blocked unauthorized publication; publisher activates; live template updates with saved edits; publisher deactivates; ordering rules accept fixture orders both before and after.');
 }finally{await new Promise(resolve=>server.close(resolve)); await deleteApp(app);}
})().catch(e=>{console.error(e);process.exit(1)});
