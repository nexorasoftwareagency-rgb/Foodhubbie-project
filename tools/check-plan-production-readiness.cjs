#!/usr/bin/env node
'use strict';
// Read-only production inventory. Never reads secret values, writes RTDB,
// deploys functions, creates a payment, or contacts the Cashfree API.
const { spawnSync } = require('node:child_process');
const PROJECT = 'foodhubbie-10';
const INSTANCE = PROJECT + '-default-rtdb';
if (process.argv.length !== 3 || process.argv[2] !== PROJECT) {
  console.error('Refused: pass the exact production project foodhubbie-10.');
  process.exit(2);
}
function read(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 120000,
    maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  if (result.error || result.status !== 0) return { ok: false };
  try { return { ok: true, value: JSON.parse(result.stdout) }; }
  catch { return { ok: false }; }
}
function gcloud(args, format) {
  return read('gcloud', [...args, '--project=' + PROJECT, '--quiet', '--format=' + format]);
}
const project = gcloud(['projects', 'describe', PROJECT], 'json(projectId,lifecycleState)');
if (!project.ok || project.value?.projectId !== PROJECT || project.value?.lifecycleState !== 'ACTIVE') {
  console.error('Cannot verify the exact active production project. No further reads were attempted.');
  process.exit(3);
}
const billing = gcloud(['billing', 'projects', 'describe', PROJECT], 'json(billingEnabled)');
const services = gcloud(['services','list','--enabled'], 'json(config.name)');
const requiredApis = ['cloudfunctions.googleapis.com','cloudbuild.googleapis.com',
  'artifactregistry.googleapis.com','run.googleapis.com','eventarc.googleapis.com',
  'pubsub.googleapis.com','secretmanager.googleapis.com','firebasedatabase.googleapis.com'];
const enabledApis = new Set(services.ok && Array.isArray(services.value)
  ? services.value.map(x => x.config?.name) : []);
const functions = gcloud(['functions','list','--v2','--regions=us-central1'], 'json(name,state)');
const names = ['tenantPlanBilling','tenantPlanUsage','onPlanUsageEvidenceCreated','onPlanExhaustionNotice'];
const deployed = new Map((functions.ok && Array.isArray(functions.value) ? functions.value : [])
  .map(x => [String(x.name || '').split('/').pop(), x.state || 'state unknown']));
const secrets = {};
for (const name of ['CASHFREE_CLIENT_ID','CASHFREE_CLIENT_SECRET','FIREBASE_DATABASE_URL']) {
  const metadata = gcloud(['secrets','describe',name], 'json(name)');
  if (!metadata.ok) { secrets[name] = 'not found or metadata access denied'; continue; }
  const versions = gcloud(['secrets','versions','list',name,'--filter=state=ENABLED'], 'json(state)');
  secrets[name] = versions.ok && Array.isArray(versions.value)
    ? (versions.value.some(v => v.state === 'ENABLED') ? 'enabled version exists (contents not checked)' : 'no enabled version')
    : 'version metadata unavailable';
}
const config = read('npx', ['--yes','firebase-tools','database:get','/config/planBilling',
  '--project',PROJECT,'--instance',INSTANCE,'--non-interactive']);
const flags = {};
for (const name of ['checkoutEnabled','usagePilotEnabled','productionCheckoutEnabled','productionUsageEnabled']) {
  const v = config.value?.[name];
  flags[name] = !config.ok ? 'unavailable' : typeof v === 'boolean' ? v : v == null ? 'not set' : 'unexpected type';
}
console.log(JSON.stringify({
  mode: 'read-only production inventory', project: PROJECT, active: true,
  billingEnabled: billing.ok && typeof billing.value?.billingEnabled === 'boolean' ? billing.value.billingEnabled : 'unavailable',
  requiredApis: Object.fromEntries(requiredApis.map(x => [x, services.ok ? enabledApis.has(x) : 'unavailable'])),
  deployedFunctions: Object.fromEntries(names.map(x => [x, functions.ok ? deployed.get(x) || 'not deployed in us-central1' : 'unavailable'])),
  secretMetadata: secrets,
  database: INSTANCE, flags,
  livePaymentsOrMessagesSent: false,
  productionWrites: false,
  note: 'Metadata only. This is not payment activation approval or verification of Cashfree credentials, merchant settlement readiness, rules, or enrolled outlets.'
}, null, 2));
