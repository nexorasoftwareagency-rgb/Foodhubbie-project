#!/usr/bin/env node
/** Owner-run pilot fixture. Never defaults to the active CLI project.
 * Create once, preserve existing purchases, and never enable checkout on seed.
 * Password is read through stdin (not argv, Git, chat, env, or output).
 */
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname,'..','FIREBASE_SERVER_MIGRATION/functions');
const {sandboxDatabaseTarget,sandboxBillingView} = require(path.join(root,'lib/shared/billing-v2/cashfree-checkout.js'));
const {createTrial} = require(path.join(root,'lib/vendor/shared/plan-access.js'));
const [project, database, action = 'seed'] = process.argv.slice(2);
if(!/^foodhubbie-payment-sandbox(?:-[a-z0-9]{1,4})?$/.test(project||'') || !['seed','status','enable','pause','dry-run'].includes(action))
 throw Error('Use only the approved isolated FoodHubbie payment sandbox.');
const dbUrl=sandboxDatabaseTarget({GCLOUD_PROJECT:project,PLAN_BILLING_SANDBOX_PROJECT:project,CASHFREE_MODE:'sandbox',
 PLAN_BILLING_SANDBOX_RETURN_ORIGIN:'https://'+project+'.web.app',PLAN_BILLING_SANDBOX_DATABASE_URL:database,FIREBASE_DATABASE_URL:database});
if(!dbUrl)throw Error('Invalid isolated database URL.');
const bid='cashfree-pilot-business',oid='cashfree-pilot-outlet',uid='cashfree-pilot-owner';
const email='cashfree-pilot-owner@example.test';
const billingPath=`walletBilling/${bid}/${oid}`;
function fixture(now){
 return {
  [`admins/${uid}`]:{role:'owner',businessId:bid,outlet:oid,isDemo:false,name:'Sandbox Restaurant Owner'},
  [`outletIndex/${oid}`]:{bid},
  [`businesses/${bid}`]:{name:'Sandbox Restaurant',outlets:{[oid]:{name:'Sandbox Restaurant',outletNo:'1',contactPhone:'9999999999',disabled:false}}},
  [billingPath]:{planAccess:{...createTrial(now),ledgerEnabled:true},planCredits:{growthPaise:0,whatsappPaise:0}},
  'config/planBilling/checkoutEnabled':false,'config/planBilling/usagePilotEnabled':false
 };
}
async function main(){
 if(action==='dry-run'){
  const data=fixture(Date.now()); if(data['config/planBilling/checkoutEnabled']!==false||data[billingPath].planAccess.ledgerEnabled!==true)throw Error('Unsafe fixture');
  console.log(JSON.stringify({project,database:dbUrl,email,fixturePaths:Object.keys(data),checkoutEnabled:false,dryRun:true}));return;
 }
 const admin=require(path.join(root,'node_modules/firebase-admin'));
 const app=admin.initializeApp({credential:admin.credential.applicationDefault(),projectId:project,databaseURL:dbUrl});
 try{
  const db=app.database(),auth=app.auth();
  if(String(db.ref()).replace(/\/$/,'')!==dbUrl)throw Error('Runtime database does not match isolated sandbox.');
  if(action==='pause'){
   await db.ref('config/planBilling/checkoutEnabled').set(false);console.log('Sandbox checkout paused.');return;
  }
  let user; try{user=await auth.getUser(uid);}catch(e){if(e.code!=='auth/user-not-found')throw e;}
  const [profile,business,billing,config]=await Promise.all([db.ref(`admins/${uid}`).get(),db.ref(`businesses/${bid}`).get(),db.ref(billingPath).get(),db.ref('config/planBilling').get()]);
  const complete=user?.email===email&&profile.val()?.businessId===bid&&profile.val()?.outlet===oid&&business.val()?.outlets?.[oid]&&billing.val()?.planAccess?.ledgerEnabled===true;
  if(action==='status'||action==='enable'){
   if(!complete)throw Error('Create and verify the sandbox fixture first.');
   if(action==='enable'){
    // Enables only the isolated payment project after owner reviews deployment/keys.
    await db.ref('config/planBilling').update({usagePilotEnabled:true,checkoutEnabled:true});
    console.log('Sandbox-only checkout enabled.');
   }else{
    console.log(JSON.stringify(sandboxBillingView(billing.val(),config.val()?.checkoutEnabled===true&&config.val()?.usagePilotEnabled===true),null,2));
   }return;
  }
  if(complete){console.log('Existing test fixture retained. Sign in as '+email+' with the original password.');return;}
  if(user||profile.exists()||business.exists()||billing.exists()||config.val()?.checkoutEnabled===true)throw Error('Partial or active fixture found; review instead of overwriting.');
  const password=fs.readFileSync(0,'utf8').replace(/\r?\n$/,'');
  if(password.length<12||password.length>128)throw Error('Use a unique sandbox test password of 12–128 characters.');
  await auth.createUser({uid,email,password,displayName:'Sandbox Restaurant Owner',emailVerified:false});
  await db.ref().update(fixture(Date.now()));
  console.log('Created isolated test restaurant. Checkout remains paused.');
  console.log('Test email: '+email);
 }finally{await app.delete();}
}
main().catch(e=>{console.error('Sandbox operation stopped: '+(e.code||e.message));process.exitCode=1;});
