import assert from 'node:assert/strict';
const project='demo-foodhubbie';
const ns=project+'-default-rtdb';
const prefix='http://127.0.0.1:9481/';
const expiry=Math.floor(Date.now()/1000)+3600;
function session(uid, provider='password') {
 const stamp=expiry-3600;
 const encode=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
 const body={sub:uid,user_id:uid,uid,aud:project,iss:'https://securetoken.google.com/'+project,iat:stamp,exp:expiry,auth_time:stamp,firebase:{sign_in_provider:provider,identities:{}}};
 return encode({alg:'HS256',typ:'JWT'})+'.'+encode(body)+'.ZmFrZQ';
}
async function call(method, path, actor, data){
  const u=new URL(path+'.json',prefix);u.searchParams.set('ns',ns);
  if(actor&&actor!=='seed')u.searchParams.set('auth',actor);
  const r=await fetch(u,{method,headers:{'Content-Type':'application/json',...(actor==='seed'?{Authorization:'Bearer owner'}:{})},body:data===undefined?undefined:JSON.stringify(data)});
  return {status:r.status, data:await r.json()};
}
const owner=session('owner'), manager=session('manager'), staff=session('staff'), rider=session('rider'), other=session('other'), guest=session('guest','anonymous'), supreme=session('supreme');
const store='businesses/test-b/outlets/test-o/settings/Store';
const secret='storePrivate/test-b/test-o';
const st={storeName:'Test Restaurant',lat:25.9,lng:85.1,shopOpenTime:'10:00',shopCloseTime:'22:00',googleReviewLink:'https://example.invalid/reviews'};
const wifi={wifiName:'Synthetic only',wifiPass:'Synthetic private field'};
const push={admins:{owner:{role:'owner',businessId:'test-b',outlet:'test-o'},manager:{role:'manager',businessId:'test-b',outlet:'test-o'},staff:{role:'cashier',businessId:'test-b',outlet:'test-o'},other:{role:'owner',businessId:'other-b',outlet:'other-o'},supreme:{isSupreme:true}},
 outletIndex:{'test-o':{bid:'test-b',name:'Test Restaurant'},'other-o':{bid:'other-b',name:'Other Outlet'}},
 'businesses/test-b/outlets/test-o/settings/Store':st,'businesses/test-b/outlets/test-o/riders/rider':{name:'Test rider'},[secret]:wifi};
assert.equal((await call('PATCH','', 'seed',push)).status,200);
for(const who of [owner,manager,supreme])assert.deepEqual((await call('GET',secret,who)).data,wifi);
for(const who of [null,guest,rider,other,staff])assert([401,403].includes((await call('GET',secret,who)).status));
for(const who of [null,guest]) assert.deepEqual((await call('GET',store,who)).data,st);
assert.equal((await call('PATCH','',owner,{[store+'/storeName']:'Updated Test Restaurant',[secret]:{...wifi,wifiPass:'Replaced locally'}})).status,200);
assert.equal((await call('GET',store,null)).data.storeName,'Updated Test Restaurant');
assert(!Object.hasOwn((await call('GET',store,null)).data,'wifiPass'));
for(const [who,payload] of [[staff,wifi],[rider,wifi],[other,wifi],[owner,{...wifi,unexpected:'unapproved property'}]])assert([401,403].includes((await call('PATCH',secret,who,payload)).status));
assert([401,403].includes((await call('PATCH',store,owner,wifi)).status));
assert.equal((await call('GET',secret,supreme)).data.wifiPass,'Replaced locally');
console.log('PASS public Store compatibility, scoped private reads, multi-path admin save, and prevention of stale public credential writes');

const { moveField } = await import('../tools/migrate-private-store.cjs');
const headerCall = (method, key, payload, etag) => fetch(new URL(key+'.json?ns='+ns,prefix), {
 method, headers:{Authorization:'Bearer owner','Content-Type':'application/json',
 'X-Firebase-ETag':'true',...(etag?{'If-Match':etag}:{})},
 body:payload===undefined?undefined:JSON.stringify(payload)
});
const fetchValue=async key=>{const r=await headerCall('GET',key);assert.equal(r.status,200);return {body:await r.json(),etag:r.headers.get('etag')};};
const compareSet=async(key,data,etag)=>{assert(etag);const r=await headerCall('PUT',key,data,etag);assert([200,412].includes(r.status));return r.status===200;};
const demoPath='businesses/sample/outlets/local/settings/Store', privatePath='storePrivate/sample/local';
assert.equal((await call('PUT',demoPath+'/wifiPass','seed','synthetic')).status,200);
assert.equal(await moveField(fetchValue,compareSet,demoPath,privatePath,'wifiPass'),true);
assert.equal((await fetchValue(privatePath+'/wifiPass')).body,'synthetic');
assert.equal((await fetchValue(demoPath+'/wifiPass')).body,null);
assert.equal(await moveField(fetchValue,compareSet,demoPath,privatePath,'wifiPass'),false);
assert.equal((await call('PUT',demoPath+'/wifiPass','seed','conflicting synthetic')).status,200);
await assert.rejects(()=>moveField(fetchValue,compareSet,demoPath,privatePath,'wifiPass'),/both preserved/);
assert.equal((await fetchValue(demoPath+'/wifiPass')).body,'conflicting synthetic');
assert.equal((await fetchValue(privatePath+'/wifiPass')).body,'synthetic');
console.log('PASS guarded migration is repeatable, does not overwrite conflicting private data, and preserves both on conflict');
