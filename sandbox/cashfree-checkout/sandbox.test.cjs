const assert = require('node:assert/strict');
const vm = require('node:vm');
const id='fh_'+'a'.repeat(32);
const testEmail='cashfree-webhook-owner@example.test';
const fresh={plan:'trial',access:{status:'trial',pos:true,qr:true,app:true,riders:true,whatsapp:false},credits:{growthPaise:0,whatsappPaise:0},checkoutEnabled:true,quotes:[{product:'starter',amountPaise:30000},{product:'growth',amountPaise:130000},{product:'whatsapp',amountPaise:150000}],purchases:[],pendingOrderId:null};
const paid={...fresh,plan:'growth',access:{...fresh.access,status:'active'},credits:{growthPaise:100000,whatsappPaise:0},paidUntil:1,purchases:[{orderId:id,product:'growth',amountPaise:130000,status:'PAID'}],quotes:[{product:'growth',amountPaise:30000}],pendingOrderId:null};
const pending={...fresh,purchases:[{orderId:id,product:'growth',amountPaise:130000,status:'PENDING'}],pendingOrderId:id};
const source = require('node:fs').readFileSync(require('node:path').join(__dirname, 'sandbox.js'), 'utf8');
function element(){return {children:[],classList:{toggle(){}},listeners:{},textContent:'',value:'',hidden:false,disabled:false,replaceChildren(...x){this.children=x},append(x){this.children.push(x)},addEventListener(event,f){this.listeners[event]=f}}}
async function fixture(email, state, search=''){
 let data=state, onChange, calls=[], cashfreeCalls=[], elements=new Map(), urlChanged=false;
 let auth={currentUser:{email,getIdToken:async()=>'mock-token'}};
 const ctx={URLSearchParams,Date,Number,Error,console,
  location:{hostname:'foodhubbie-payment-sandbox.web.app',origin:'https://foodhubbie-payment-sandbox.web.app',pathname:'/index.html',search},
  history:{replaceState(){urlChanged=true}},
  document:{getElementById:(id)=>{if(!elements.has(id))elements.set(id,element());return elements.get(id)},createElement:()=>element()},
  window:{Cashfree:(options)=>({checkout:async(body)=>cashfreeCalls.push({options,body})})},
  initializeApp:r=>r,getAuth:()=>auth,setPersistence:async()=>{},browserSessionPersistence:{},
  onAuthStateChanged:(_,cb)=>{onChange=cb},signOut:async()=>{},signInWithEmailAndPassword:async()=>{},
  fetch:async(url,opts)=>{if(url==='/__/firebase/init.json')return {ok:true,json:async()=>({projectId:'foodhubbie-payment-sandbox',apiKey:'mock'})};
    const route=url.split('/tenantPlanBilling')[1];calls.push({route,body:JSON.parse(opts.body)});
    return {ok:true,json:async()=>route==='/status'?data:route==='/create'?{status:'ACTIVE',orderId:id,amountPaise:130000,mode:'sandbox',paymentSessionId:'mock-session'}:{status:'PAID'}};
  }
 };
 vm.createContext(ctx);
 vm.runInContext(source.replace(/^import .*;\n/gm,'').replace(/boot\(\)\.catch\(e=>status\(e\.message\)\);\s*$/,'')+'\nglobalThis.test={boot,api,confirm,purchase,refresh};',ctx);
 await ctx.test.boot();await onChange(auth.currentUser);
 return {api:ctx.test,el:(id)=>elements.get(id),calls,cashfreeCalls,changed:()=>urlChanged,setData:(d)=>data=d};
}
(async()=>{
 const f=await fixture(testEmail,fresh);
 assert.equal(f.el('products').children.length,1);assert.equal(f.el('confirmation').hidden,true);
 assert.match(f.el('products').children[0].textContent,/1,300/);
 await assert.rejects(f.api.purchase('starter'),/Only the fresh/);
 await assert.rejects(f.api.confirm(id),/disabled/);
 await assert.rejects(f.api.api('/confirm',{orderId:id}),/disabled/);
 await f.api.purchase('growth');
 assert.equal(f.calls.filter(x=>x.route==='/create').length,1);
 assert.equal(f.calls.find(x=>x.route==='/create').body.product,'growth');
 assert.equal(f.cashfreeCalls.length,1);assert.equal(f.cashfreeCalls[0].options.mode,'sandbox');
 await assert.rejects(f.api.purchase('growth'),/Only the fresh/);
 assert.equal(f.calls.filter(x=>x.route==='/confirm').length,0);
 const a=await fixture(testEmail,paid,'?planPayment='+id);
 assert.deepEqual(a.calls.map(x=>x.route),['/status']);assert(a.changed());assert.equal(a.el('products').children.length,0);assert.match(a.el('paymentstate').textContent,/Verified: one/);
 const b=await fixture(testEmail,pending,'?planPayment='+id);
 assert.deepEqual(b.calls.map(x=>x.route),['/status']);assert.equal(b.el('products').children.length,0);assert.match(b.el('paymentstate').textContent,/Waiting/);
 b.setData(paid);await b.api.refresh();assert.match(b.el('paymentstate').textContent,/Verified: one/);assert(b.calls.every(x=>x.route==='/status'));
 const c=await fixture('cashfree-pilot-owner@example.test',fresh);
 assert.equal(c.el('products').children.length,3);assert.equal(c.el('confirmation').hidden,false);
 const d=await fixture('cashfree-pilot-owner@example.test',paid,'?planPayment='+id);
 assert.deepEqual(d.calls.map(x=>x.route),['/confirm','/status']);
 const e=await fixture(testEmail,{...fresh,quotes:[{product:'growth',amountPaise:30000}]});
 assert.equal(e.el('products').children.length,0);await assert.rejects(e.api.purchase('growth'),/Only the fresh/);
 console.log('PASS: fresh controlled purchase, duplicate prevention, amount guard, pending and paid webhook-only returns, refresh-only recovery, ordinary sandbox compatibility');
})().catch(e=>{console.error(e);process.exitCode=1});
