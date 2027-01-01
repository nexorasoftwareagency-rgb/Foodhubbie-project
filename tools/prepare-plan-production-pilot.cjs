#!/usr/bin/env node
/** Prepare only the three scoped live-pilot functions. No deployment, Hosting,
 * database rules, secret values, data enrollment, or outbound WhatsApp sender.
 * The ordinary production pipeline still excludes these exports. */
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../FIREBASE_SERVER_MIGRATION/functions');
const project='foodhubbie-10',database='https://foodhubbie-10-default-rtdb.firebaseio.com';
const [p,d,approval,...rest]=process.argv.slice(2);
if(p!==project||d!==database||approval!=='prepare-disabled-pilot'||rest.length)
  throw Error('Pass the exact production project and database plus prepare-disabled-pilot. This only prepares a package.');
const {productionDatabaseTarget}=require(path.join(root,'lib/shared/billing-v2/pilot.js'));
const env={GCLOUD_PROJECT:project,CASHFREE_MODE:'production',PLAN_BILLING_PRODUCTION_RELEASE:'operator-pilot-v1',
 PLAN_BILLING_PRODUCTION_RETURN_ORIGIN:'https://app.foodhubbie.in',
 PLAN_BILLING_PRODUCTION_DATABASE_URL:database,FIREBASE_DATABASE_URL:database};
assert.equal(productionDatabaseTarget(env),database);
const stage=fs.mkdtempSync(path.join(os.tmpdir(),'foodhubbie-plan-live-pilot-'));
const fn=path.join(stage,'functions');
function write(file,data){const dest=path.join(fn,file);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,data,{mode:0o600});}
function json(file,d){fs.writeFileSync(file,JSON.stringify(d,null,2)+'\n',{mode:0o600});}
for(const file of [
 'lib/api/tenantPlanBilling.js','lib/api/tenantPlanUsage.js','lib/triggers/planUsage.js',
 'lib/shared/billing-v2/cashfree-checkout.js','lib/shared/billing-v2/pilot.js',
 'lib/shared/billing-v2/usage-ledger.js','lib/shared/billing-v2/order-evidence.js','lib/shared/billing-v2/usage-store.js',
 'lib/shared/http/tenant.js','lib/shared/firebase/admin.js','lib/shared/order-finalizer/factory.js'
])write(file,fs.readFileSync(path.join(root,file)));
fs.cpSync(path.join(root,'lib/vendor'),path.join(fn,'lib/vendor'),{recursive:true});
write('lib/shared/config/secrets.js',"exports.getSecret = async () => { throw Error('Secret fallback disabled in live pilot'); };\n");
// Independently stop the shared initializer from selecting a fallback database.
const adminFile=path.join(fn,'lib/shared/firebase/admin.js');
const original=fs.readFileSync(adminFile,'utf8'), anchor='async function doInitialize() {';
assert(original.includes(anchor),'Compiled Admin initializer changed');
fs.writeFileSync(adminFile,original.replace(anchor,anchor+`
    const { productionDatabaseTarget } = require('../billing-v2/pilot.js');
    if (productionDatabaseTarget() !== "${database}") {
        throw Error('Live pilot database binding mismatch');
    }`));
const exportsList=['tenantPlanBilling','tenantPlanUsage','onPlanUsageEvidenceCreated'];
write('index.cjs',[
 "exports.tenantPlanBilling=require('./lib/api/tenantPlanBilling.js').tenantPlanBilling;",
 "exports.tenantPlanUsage=require('./lib/api/tenantPlanUsage.js').tenantPlanUsage;",
 "exports.onPlanUsageEvidenceCreated=require('./lib/triggers/planUsage.js').onPlanUsageEvidenceCreated;"
].join('\n')+'\n');
const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));delete pkg.scripts;pkg.main='index.cjs';
json(path.join(fn,'package.json'),pkg);
write('package-lock.json',fs.readFileSync(path.join(root,'package-lock.json')));
write('.env.'+project,Object.entries(env).filter(([k])=>!['GCLOUD_PROJECT','FIREBASE_DATABASE_URL'].includes(k)).map(([k,v])=>k+'='+v).join('\n')+'\n');
json(path.join(stage,'firebase.json'),{functions:[{source:'functions',codebase:'plan-billing-live-pilot',runtime:'nodejs22'}]});
json(path.join(stage,'production-pilot-manifest.json'),{project,database,mode:'production-reconciler-and-scoped-pilot',
  codebase:'plan-billing-live-pilot',exports:exportsList,notDeployed:true,checkoutEnabledByPackage:false,
  requiredOperatorChecks:['Verify live merchant settlement and credentials','Confirm bound database secret matches exact production URL',
  'Confirm productionCheckoutEnabled is absent or false','Confirm productionUsageEnabled is absent or false before enrollment',
  'Review protected database rules and client builds before enrolling a single outlet','Do not enable WhatsApp purchase/notice in this phase']});
const output=execFileSync(process.execPath,['-e',`
 const Module=require('node:module');Module._initPaths();
 const m=require(process.argv[1]);process.stdout.write(JSON.stringify(Object.keys(m)));
`,path.join(fn,'index.cjs')],{env:{...process.env,NODE_PATH:path.join(root,'node_modules')},encoding:'utf8'});
assert.deepEqual(JSON.parse(output),exportsList);
console.log(stage);
