#!/usr/bin/env node
/** Prepare an isolated, deployment-ready Functions bundle. Never contacts Cloud.
 * Run the Functions build first. No secret values or production data are copied.
 * Default database rules deny all client reads/writes; only the test function
 * and a separately authorized sandbox administrator can access the fixture.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const os = require('node:os');
const REPO = path.resolve(__dirname,'..');
const source = path.join(REPO,'FIREBASE_SERVER_MIGRATION/functions');
const [project, database] = process.argv.slice(2);
if (!/^foodhubbie-payment-sandbox(?:-[a-z0-9]{1,4})?$/.test(project || '') ||
   project.length > 30) throw Error('Provide the approved isolated FoodHubbie payment sandbox project ID.');
const config = { GCLOUD_PROJECT:project, PLAN_BILLING_SANDBOX_PROJECT:project,
  CASHFREE_MODE:'sandbox', PLAN_BILLING_SANDBOX_RETURN_ORIGIN:'https://'+project+'.web.app',
  PLAN_BILLING_SANDBOX_DATABASE_URL:database, FIREBASE_DATABASE_URL:database };
const guard = require(path.join(source,'lib/shared/billing-v2/cashfree-checkout.js'));
const dbUrl = guard.sandboxDatabaseTarget(config);
if (!dbUrl) throw Error('Provide the exact default Realtime Database URL of the approved sandbox.');
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'foodhubbie-cashfree-sandbox-'));
const fn = path.join(stage,'functions');
fs.mkdirSync(fn);
function write(file,data) { fs.mkdirSync(path.dirname(file),{recursive:true}); fs.writeFileSync(file,data,{mode:0o600}); }
function json(file,data) { write(file,JSON.stringify(data,null,2)+'\n'); }
// Copy only the checkout runtime modules and the shared pure plan contract.
// Intentionally exclude production index, unrelated exports, source maps, .env,
// credentials and all production Firebase deployment configuration.
const allowlist = [
 'lib/api/tenantPlanBilling.js',
 'lib/shared/billing-v2/cashfree-checkout.js',
 'lib/shared/billing-v2/pilot.js',
 'lib/shared/http/tenant.js',
 'lib/shared/firebase/admin.js',
 'lib/vendor/shared/plan-access.js',
 'lib/vendor/shared/package.json'
];
for(const file of allowlist)write(path.join(fn,file),fs.readFileSync(path.join(source,file)));
// The shared initializer imports a legacy production Secret Manager helper.
// The pilot never needs it: the database URL must be explicitly bound as a
// Firebase secret. Remove that helper from the staged package entirely.
write(path.join(fn,'lib/shared/config/secrets.js'),
 "exports.getSecret = async () => { throw new Error('Secret fallback disabled in isolated checkout'); };\n");
write(path.join(fn,'index.cjs'),"exports.tenantPlanBilling = require('./lib/api/tenantPlanBilling.js').tenantPlanBilling;\n");
const pkg=JSON.parse(fs.readFileSync(path.join(source,'package.json'),'utf8'));
delete pkg.scripts;
pkg.main='index.cjs';
json(path.join(fn,'package.json'),pkg);
write(path.join(fn,'package-lock.json'),fs.readFileSync(path.join(source,'package-lock.json')));
write(path.join(fn,'.env.'+project),Object.entries(config)
 .filter(([k]) => k !== 'GCLOUD_PROJECT' && k !== 'FIREBASE_DATABASE_URL')
 .map(([k,v])=>k+'='+v).join('\n')+'\n');
for (const file of ['index.html','sandbox.css','sandbox.js']) {
 write(path.join(stage,'hosting',file),fs.readFileSync(path.join(REPO,'sandbox/cashfree-checkout',file)));
}
json(path.join(stage,'firebase.json'), {functions:[{source:'functions',codebase:'cashfree-sandbox',runtime:'nodejs22'}],
 database:{rules:'database.rules.json'},hosting:{public:'hosting',ignore:['firebase.json','**/.*','**/node_modules/**'],
 headers:[{source:'**',headers:[{key:'X-Robots-Tag',value:'noindex, nofollow'},{key:'X-Content-Type-Options',value:'nosniff'},
 {key:'Referrer-Policy',value:'same-origin'},{key:'Content-Security-Policy',value:"frame-ancestors 'none'; base-uri 'self'; object-src 'none'"},{key:'Cache-Control',value:'no-store'}]}]}});
json(path.join(stage,'database.rules.json'),{rules:{'.read':false,'.write':false}});
json(path.join(stage,'sandbox-manifest.json'),{project,database:dbUrl,mode:'sandbox',exports:['tenantPlanBilling'],hosting:'https://'+project+'.web.app',
 status:'prepared-not-deployed',note:'Review sandbox resources, secret bindings and disabled flags before any remote deployment.'});
// Validate export discovery under the original installed dependencies, with
// no network or live credentials. Node resolution uses only the local build.
const exported=execFileSync(process.execPath,['-e',`
 const Module=require('node:module'); Module._initPaths();
 const m=require(process.argv[1]); process.stdout.write(JSON.stringify(Object.keys(m)));
`,path.join(fn,'index.cjs')],{env:{...process.env,NODE_PATH:path.join(source,'node_modules')},encoding:'utf8'});
if (exported.trim()!=='["tenantPlanBilling"]') throw Error('Unexpected staged Functions exports.');
console.log(stage);
