#!/usr/bin/env node
/** Stage ONLY the isolated order-evidence API and usage trigger. No Hosting,
 * Cashfree checkout, outbound messaging, rules, or production exports. */
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../FIREBASE_SERVER_MIGRATION/functions');
const project='foodhubbie-payment-sandbox',database='https://foodhubbie-payment-sandbox-default-rtdb.firebaseio.com';
const [p,d,...extra]=process.argv.slice(2);
if(p!==project||d!==database||extra.length)throw Error('Use only the exact isolated payment sandbox target.');
const {sandboxDatabaseTarget}=require(path.join(root,'lib/shared/billing-v2/cashfree-checkout.js'));
const env={GCLOUD_PROJECT:project,PLAN_BILLING_SANDBOX_PROJECT:project,CASHFREE_MODE:'sandbox',
 PLAN_BILLING_SANDBOX_RETURN_ORIGIN:'https://'+project+'.web.app',PLAN_BILLING_SANDBOX_DATABASE_URL:database,FIREBASE_DATABASE_URL:database};
assert.equal(sandboxDatabaseTarget(env),database);
const stage=fs.mkdtempSync(path.join(os.tmpdir(),'foodhubbie-order-usage-sandbox-'));
const fn=path.join(stage,'functions');
function write(file,data){const dest=path.join(fn,file);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,data)}
function json(file,d){fs.writeFileSync(file,JSON.stringify(d,null,2)+'\n')}
for(const file of [
 'lib/api/tenantPlanUsage.js','lib/triggers/planUsage.js',
 'lib/shared/billing-v2/pilot.js','lib/shared/billing-v2/usage-ledger.js',
 'lib/shared/billing-v2/order-evidence.js','lib/shared/billing-v2/usage-store.js',
 'lib/shared/http/tenant.js','lib/shared/firebase/admin.js',
 'lib/shared/order-finalizer/factory.js'
])write(file,fs.readFileSync(path.join(root,file)));
fs.cpSync(path.join(root,'lib/vendor'),path.join(fn,'lib/vendor'),{recursive:true});
write('lib/shared/config/secrets.js',"exports.getSecret = async () => { throw Error('Secret fallback disabled in isolated usage stage'); };\n");
// Force the exact bound URL before Admin SDK initialization. Do not let
// the legacy default Firebase config or secret fallback select a database.
const adminFile=path.join(fn,'lib/shared/firebase/admin.js');
const original=fs.readFileSync(adminFile,'utf8');
const anchor='async function doInitialize() {';
assert(original.includes(anchor),'Compiled Admin initializer changed');
fs.writeFileSync(adminFile,original.replace(anchor,anchor+`
    if ((process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT) !== "${project}" ||
        process.env.FIREBASE_DATABASE_URL !== "${database}") {
        throw Error('Usage sandbox database binding mismatch');
    }`));
write('index.cjs',"exports.tenantPlanUsage=require('./lib/api/tenantPlanUsage.js').tenantPlanUsage;\nexports.onPlanUsageEvidenceCreated=require('./lib/triggers/planUsage.js').onPlanUsageEvidenceCreated;\n");
const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));delete pkg.scripts;pkg.main='index.cjs';
json(path.join(fn,'package.json'),pkg);
write('package-lock.json',fs.readFileSync(path.join(root,'package-lock.json')));
write('.env.'+project,Object.entries(env).filter(([k])=>!['GCLOUD_PROJECT','FIREBASE_DATABASE_URL'].includes(k)).map(([k,v])=>k+'='+v).join('\n')+'\n');
json(path.join(stage,'firebase.json'),{functions:[{source:'functions',codebase:'usage-sandbox',runtime:'nodejs22'}]});
json(path.join(stage,'sandbox-manifest.json'),{project,database,mode:'isolated-usage',exports:['tenantPlanUsage','onPlanUsageEvidenceCreated']});
const output=execFileSync(process.execPath,['-e',`
 const Module=require('node:module');Module._initPaths();
 const m=require(process.argv[1]);process.stdout.write(JSON.stringify(Object.keys(m)));
`,path.join(fn,'index.cjs')],{env:{...process.env,NODE_PATH:path.join(root,'node_modules')},encoding:'utf8'});
assert.deepEqual(JSON.parse(output),['tenantPlanUsage','onPlanUsageEvidenceCreated']);
console.log(stage);
