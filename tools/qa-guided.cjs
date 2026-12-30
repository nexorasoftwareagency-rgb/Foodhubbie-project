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
 const res=await fetch(base+'/'+p+'.json',{method,headers:{Authorization:'Bearer '+access_token,'content-type':'application/json',...(method==='PUT'?{'if-match':'null_etag'}:{})},body:body===undefined?undefined:JSON.stringify(body)});
 if(!res.ok)throw Error(method+' failed '+res.status+' for '+p.split('/')[0]);
 return res.json();
}
const crypto=require('node:crypto');
const fx=require('./demo-fixtures.cjs'),{createDemoSeedCore}=require('./demo-seed-core.cjs');
const money={...require('../shared/money-math.js'),...require('../shared/payroll-math.js')};
const uid='qa_marigold_301226_812a97',stamp='guided-training-301226-r1';
const size=o=>Object.keys(o||{}).length;
function build(){
 const now=Date.now();
 const groups=[...new Set(fx.DISHES.map(d=>d.category))];
 const categories=Object.fromEntries(groups.map((name,i)=>['cat'+i,{name,order:i+1,visible:true}]));
 const dishes=Object.fromEntries(fx.DISHES.map(d=>[d.id,{...d,stock:true,available:true,outlet:oid}]));
 const combos=Object.fromEntries([['Lunch for one','d1','d14'],['Pasta and sides','d9','d6'],['Family pizza deal','d3','d4','d7','d11']].map(([name,...ids],i)=>['deal'+i,{name,items:ids.map(dishId=>({dishId,qty:1,price:dishes[dishId].price,name:dishes[dishId].name})),discountType:'percentage',discountValue:10,customerSegment:'all'}]));
 const data=createDemoSeedCore({now,money,fixtures:fx,live:{categories,dishes,combos}}).buildTenant();
 const original=data.business.outlets.demo;
 delete original.bot;
 delete original.contactPhone;
 delete original.settings.Delivery.developerPhone;
 delete original.settings.Delivery.reportPhone;
 delete original.settings.Delivery.notifyPhone;
 original.settings.Delivery.backupCode=String(crypto.randomInt(1000,10000));
 Object.assign(original.settings.Store,{entityName:name,storeName:name,address:'Training Plaza, Sample Lane, Mumbai (fictional)',gstin:'',fssai:'',tagline:'Training only · Sample orders and sample staff',wifiName:'',wifiPass:'',instagram:'',facebook:'',googleReviewLink:'',shopStatus:'CLOSED'});
 original.settings.features.whatsappBot=false;
 original.settings.Display.checkShowQR=false;
 original.settings.Display.checkShowGSTIN=false;
 original.settings.Display.checkShowFSSAI=false;
 for(const c of Object.values(original.customers))c.promotionalConsent=false;
 for(const r of Object.values(original.riders)){delete r.aadharNo;delete r.aadharPhoto;delete r.fcmToken;}
 for(const s of Object.values(original.tableSessions))if(s.status==='open'){s.status='active';s.expiresAt=now+24*3600000;}
 for(const order of Object.values(original.orders)){order.training=true;order.sampleSource=order.source;order.source='TRAINING';delete order.stockDeducted;}
 const o=JSON.parse(JSON.stringify(original).replaceAll('foodhubbie-demo',bid).replaceAll('"demo"','"'+oid+'"').replaceAll('Demo Dashboard',name).replaceAll('DD-','MG-').replace(/(?:91)?900000(\d{4})/g,'000000$1').replace(/[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}/ig,(v)=>v.split('@')[0]+'@example.invalid'));
 Object.assign(o,{name,email,outletNo:'MG',locked:false,training:true,adminLogin:{email},metadata:{...o.metadata,seededBy:stamp}});
 o.bot={status:'disconnected',pair:{status:'disconnected'},promotions:{enabled:false,killSwitch:true}};
 o.settings.Website={about:'Training restaurant using sample dishes only.',showMenu:true};
 const business={name,email,plan:'growth',isDemo:true,training:true,createdAt:now,outlets:{[oid]:o}};
 assert(!o.whatsapp && !o.bot.promotions.campaigns && !o.settings.Delivery.notifyPhone);
 assert.equal(size(o.dishes),14);assert.equal(size(o.staff),5);
 assert(!JSON.stringify(o).includes('foodhubbie-demo'));
 return business;
}
function check(o){
 console.log('QA inventory '+['categories','dishes','combos','tables','orders','customers','riders','staff','attendance','shifts','leave','payrollRuns','inventory','expenses','discounts','feedbacks','chats','settlements'].map(k=>k+'='+size(o[k])).join(' '));
 console.log('QA payload '+Buffer.byteLength(JSON.stringify(o))+' bytes');
 for(const order of Object.values(o.orders))for(const line of order.items)assert(o.dishes[line.id]);
 for(const session of Object.values(o.tableSessions))for(const id of session.orders)assert(o.orders[id]);
 for(const line of Object.values(o.payrollRuns)[0].lines)assert(o.staff[line.userId]);
}
async function seed(){
 const business=build(),o=business.outlets[oid];check(o);
 const orders=o.orders;delete o.orders;
 assert.equal(await db('outletIndex/'+oid),null);
 assert.equal(await db('walletBilling/'+bid),null);
 const existing=await db(root);
 if(existing===null)await db(root,'PUT',business);
 else if(existing?.outlets?.[oid]?.metadata?.seededBy!==stamp)throw Error('unrelated existing tenant');
 const saved=await db(path);
 if(saved.metadata.seededBy!==stamp)throw Error('unexpected tenant');
 const entries=Object.entries(orders).filter(([id])=>!saved.orders?.[id]);
 if(saved.orders && size(saved.orders)!==size(orders))throw Error('partial import needs review');
 if(!saved.orders)for(let i=0;i<entries.length;i+=18)await db(path+'/orders','PATCH',Object.fromEntries(entries.slice(i,i+18)));
 const stored=await db(path);check(stored);assert.equal(size(stored.orders),size(orders));
 assert.equal(stored.settings.Store.storeName,name);
 console.log('Verified persisted outlet, menu, table references and payroll');
 let user=await admin.auth().getUserByEmail(email).catch(e=>{if(e.code!=='auth/user-not-found')throw e;return null});
 if(!user){
    const password=crypto.randomBytes(24).toString('base64url');
    const encrypted=crypto.publicEncrypt({key:Buffer.from('MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAteNVEkFMlkRaUk+oxlvyQLebKUXbIDOcD1AmE6VlMAwCsSSzNmsETjnyzcHxqWek59f0r4aUPQkKw5YTewZQsZRXS+DxgNaJpWFU8o7LybQTMdPCQWvFT5EwqeJhxpUFOXBJmIT68wntshWtqWdamjC5yp76QmaGIgqFG+AH5q92+MEsFN7uaauFIPb7eTryYN8hGZ82nX0gGzAofvUFiiNEI8L3oaMHk55cS+78sTMkA/jLycrr+viKpugsfAZpcEn9UvLz0XwGiHI4HN7POAFVMFZx6pp4W2s9XDW8/qhla0uJi8uD5TQGlaLtzb9TpHL1+nw/wtr9tai5EQsOzQIDAQAB','base64'),type:'spki',format:'der',oaepHash:'sha256'},Buffer.from(password));
    console.log('Envelope '+encrypted.toString('base64'));
    user=await admin.auth().createUser({uid,email,password,emailVerified:true,displayName:'Marigold Training Admin'});
    console.log('Verified separate test identity created');
 }else if(user.uid!==uid)throw Error('identity conflict');
 const login=await db('admins/'+uid);
 if(login===null)await db('admins/'+uid,'PUT',{email,name:'Marigold Training Admin',role:'Admin',outlet:oid,businessId:bid,training:true});
 const profile=await db('admins/'+uid);
 assert(profile.businessId===bid && profile.outlet===oid && profile.role==='Admin' && !profile.isSuper && !profile.isSupreme);
 console.log('Verified standard Admin role, no platform privileges');
}
seed().catch(e=>{console.log('Issue '+(e.code||'')+' '+String(e.message).split('\n')[0].slice(0,125));process.exitCode=1});
