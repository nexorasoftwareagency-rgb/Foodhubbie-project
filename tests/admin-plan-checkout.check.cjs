const assert = require('node:assert/strict');
const vm = require('node:vm');
const plan = require('node:fs').readFileSync(require('node:path').join(__dirname,'../shared/plan-access.js'),'utf8');
const src = require('node:fs').readFileSync(require('node:path').join(__dirname,'../Admin/js/features/plan-billing.js'),'utf8');
const id = 'fh_' + 'a'.repeat(32);
const trial = {planAccess:{version:2,plan:'trial',trialEndsAt:Date.now()+432000000,ledgerEnabled:true},planCredits:{growthPaise:0,whatsappPaise:0}};
function el(){return {textContent:'',disabled:true,children:[],addEventListener(_,fn){this.click=fn},append(x){this.children.push(x)}}}
async function setup({project='foodhubbie-10',billing=trial,checkout=true,search='',mode='production',quote=130000,createAmount=130000,createMode=mode,pending=null,failStatus=false,override,confirmStatus='PAID'}={}){
 const calls=[], sdkCalls=[], status=el(), notice=el(), buttons=['starter','growth','growth-credit','whatsapp'].map(x=>({...el(),dataset:{planBuy:x}}));
 let replaced=null;
 const endpoint='https://us-central1-'+project+'.cloudfunctions.net/tenantPlanBilling';
 const context={console,URLSearchParams,Date,Map,Number,Error,ensurePlanExperienceStyles:()=>{},auth:{currentUser:{getIdToken:async()=> 'mock-token'}},
  window:{firebaseConfig:{projectId:project},FOODHUBBIE_PLAN_BILLING_ENDPOINT:override||endpoint,location:{search,pathname:'/index.html',hash:'#costs'},Cashfree:(o)=>({checkout:async(b)=>sdkCalls.push({o,b})})},
  document:{createElement:()=>el()},history:{replaceState:(_,__,u)=>replaced=u},
  fetch:async(url,opts)=>{let route=url.split('/tenantPlanBilling')[1];calls.push({url,route,body:JSON.parse(opts.body)});
   if(route==='/status')return {ok:!failStatus,json:async()=>({plan:'trial',checkoutEnabled:checkout,quotes:[{product:'growth',amountPaise:quote},{product:'starter',amountPaise:30000}],pendingOrderId:pending?.orderId||null,purchases:pending?[pending]:[]})};
   if(route==='/create')return {ok:true,json:async()=>({status:'ACTIVE',mode:createMode,amountPaise:createAmount,orderId:id,paymentSessionId:'mock-session'})};
   if(route==='/confirm')return {ok:true,json:async()=>({status:confirmStatus})};
   throw Error('Unexpected route');
  }};
 vm.createContext(context);vm.runInContext(plan.replace(/\bexport\s+/g,'')+'\n'+src.replace(/^import .*;\n/gm,'').replace(/\bexport\s+/g,'')+'\nglobalThis.render=renderPlanBilling;',context);
 const host={innerHTML:'',querySelector:s=>s==='[data-plan-status]'?status:notice,querySelectorAll:()=>buttons,contains:x=>x===status};
 assert(context.render(host,billing));await new Promise(r=>setImmediate(r));
 return {calls,sdkCalls,status,notice,buttons,growth:buttons[1],starter:buttons[0],replaced:()=>replaced};
}
(async()=>{
 let t=await setup({checkout:false});assert(t.buttons.every(b=>b.disabled));assert.deepEqual(t.calls.map(c=>c.route),['/status']);
 t=await setup({failStatus:true});assert(t.buttons.every(b=>b.disabled));
 t=await setup({billing:{...trial,planAccess:{...trial.planAccess,ledgerEnabled:false}}});assert.equal(t.calls.length,0);assert(t.buttons.every(b=>b.disabled));
 t=await setup({checkout:false,search:'?planPayment='+id+'&keep=1'});assert.deepEqual(t.calls.map(c=>c.route),['/confirm','/status']);assert(t.buttons.every(b=>b.disabled));assert.equal(t.replaced(),'/index.html?keep=1#costs');
 t=await setup();assert.equal(t.growth.disabled,false);await t.growth.click();assert.equal(t.sdkCalls.length,1);assert.equal(t.sdkCalls[0].o.mode,'production');assert.equal(t.calls.find(c=>c.route==='/create').body.product,'growth');
 t=await setup({createMode:'sandbox'});await t.growth.click();assert.equal(t.sdkCalls.length,0);assert.match(t.status.textContent,/changed/);
 t=await setup({createAmount:30000});await t.growth.click();assert.equal(t.sdkCalls.length,0);
 t=await setup({project:'foodhubbie-payment-sandbox',mode:'sandbox',override:'https://untrusted.invalid/tenantPlanBilling'});assert.equal(t.calls.length,0);assert(t.buttons.every(b=>b.disabled));
 t=await setup({project:'foodhubbie-payment-sandbox',mode:'sandbox'});await t.growth.click();assert.equal(t.sdkCalls.length,1);assert.equal(t.sdkCalls[0].o.mode,'sandbox');
 t=await setup({pending:{orderId:id,product:'growth',amountPaise:130000,status:'PENDING'}});assert(t.starter.disabled);assert.equal(t.growth.disabled,false);assert.match(t.growth.textContent,/Resume/);
 console.log('PASS: production fail-closed status, paused return recovery, exact mode and amount, trusted endpoint, sandbox compatibility, pending-order isolation');
})().catch(e=>{console.error(e);process.exitCode=1});
