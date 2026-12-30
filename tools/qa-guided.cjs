const admin=require('../bot/node_modules/firebase-admin');
const assert=require('node:assert/strict');
const key=JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
delete process.env.FIREBASE_SERVICE_ACCOUNT;
assert.equal(key.project_id,'foodhubbie-10');
const base='https://foodhubbie-10-default-rtdb.firebaseio.com';
const bid='training-marigold-301226', oid='marigold301226', name='Marigold Kitchen · Training',email='marigold301226@example.invalid';
const cred=admin.credential.cert(key);
admin.initializeApp({credential:cred,databaseURL:base});
const root='businesses/'+bid, path=root+'/outlets/'+oid;
async function db(p,method='GET',body){
 const {access_token}=await cred.getAccessToken();
 const res=await fetch(base+'/'+p+'.json',{method,headers:{Authorization:'Bearer '+access_token,...(method==='PUT'?{'if-match':'null_etag','content-type':'application/json'}:{})},body:body===undefined?undefined:JSON.stringify(body)});
 if(!res.ok)throw Error(method+' failed '+res.status+' for '+p.split('/')[0]);
 return res.json();
}
async function main(){
 for(const p of [root,'outletIndex/'+oid,'walletBilling/'+bid]){try{console.log('Check',p,(await db(p))===null?'vacant':'occupied')}catch(e){console.log(e.message)}}
 try {await admin.auth().getUserByEmail(email);console.log('Identity already exists')}catch(e){console.log('Identity check',e.code)}
}
main().catch(e=>{console.log(e.code||'preflight error');process.exitCode=1});
