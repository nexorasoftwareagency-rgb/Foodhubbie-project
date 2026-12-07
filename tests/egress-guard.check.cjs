#!/usr/bin/env node
/**
 * RTDB egress guard (EC2 retirement batch).
 *
 *   node tests/egress-guard.check.cjs
 *
 * The 2026-11-10 RTDB egress incident was caused by `bot/index.js` reading the
 * whole `businesses` tree (5.0 MB) on every Baileys reconnect. Cloud Functions
 * triggers must NEVER read the whole tree — they read single leaf nodes or
 * indexed queries only.
 *
 * Pins for the surviving EC2-retirement functions:
 *   - webhookInbox.ts: reads config flag + single webhookInbox entry
 *   - orderStatusAlert.ts: reads single order + admins root (small)
 *   - dailyReports.ts: reads outletIndex + indexed orders query
 *
 * The M1 prune deleted the Cloud Tasks drafts (`taskqueue/processInboundMessage`
 * + `sendOutboundMessage`) and their shared session/rate-limit/strike modules;
 * the checks at the bottom prove they stay deleted.
 *
 * None may contain `db.ref('businesses')` or `ref('businesses')`.
 * None may read `businesses/{bid}` without `{oid}`.
 *
 * Static source inspection. No network, no credentials.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const FILES = [
  'FIREBASE_SERVER_MIGRATION/functions/src/triggers/webhookInbox.ts',
  'FIREBASE_SERVER_MIGRATION/functions/src/triggers/orderStatusAlert.ts',
  'FIREBASE_SERVER_MIGRATION/functions/src/scheduled/dailyReports.ts',
];

let pass = 0;
const ok = (label, cond, detail) => {
  if (!cond) {
    console.error('  FAIL  ' + label + (detail === undefined ? '' : ' :: ' + JSON.stringify(detail)));
    process.exitCode = 1;
    return;
  }
  pass++;
  console.log('  ok  ' + label);
};

let allClean = true;

for (const file of FILES) {
  const src = read(file);
  const stripped = stripComments(src);

  // Check for whole-tree businesses read
  const wholeTreeRead =
    /db\.ref\(['"]businesses['"]\)/.test(stripped) ||
    /ref\(['"]businesses['"]\)/.test(stripped) ||
    /getDB\(\)\.ref\(['"]businesses['"]\)/.test(stripped);

  // Check for businesses/{bid} without oid (should always be businesses/{bid}/outlets/{oid})
  const bidOnlyRead =
    /db\.ref\([^)]*businesses\/\{[^}]+\}[^)]*\)/.test(stripped) &&
    !/outlets/.test(stripped);

  if (wholeTreeRead) {
    ok(`${file}: no whole businesses tree read`, false, 'contains db.ref("businesses")');
    allClean = false;
  } else {
    ok(`${file}: no whole businesses tree read`, true);
  }

  if (bidOnlyRead) {
    ok(`${file}: businesses/{bid} always has /outlets/{oid}`, false, 'reads businesses/{bid} without oid');
    allClean = false;
  } else {
    ok(`${file}: businesses/{bid} always has /outlets/{oid}`, true);
  }
}

// ---------------------------------------------------------------------------
// Additional: verify index.ts exports the new functions, and that the
// superseded Cloud-Tasks drafts are gone rather than silently shipped.
// ---------------------------------------------------------------------------
const indexSrc = read('FIREBASE_SERVER_MIGRATION/functions/src/index.ts');
ok('index.ts exports onWebhookInboxMessage', /onWebhookInboxMessage/.test(indexSrc));
ok('index.ts exports onOrderStatusAlert', /onOrderStatusAlert/.test(indexSrc));
ok('index.ts exports dailyReports', /dailyReports/.test(indexSrc));
ok('promoScheduler deleted, not exported',
  !/export\s*\{[^}]*promoScheduler/.test(indexSrc) &&
  !fs.existsSync(path.join(ROOT, 'FIREBASE_SERVER_MIGRATION/functions/src/scheduled/promoScheduler.ts')));
ok('the dead shared/orders/handlers.ts module is gone',
  !fs.existsSync(path.join(ROOT, 'FIREBASE_SERVER_MIGRATION/functions/src/shared/orders/handlers.ts')));
ok('no batch-23m/23n drain enqueues a Cloud Task',
  !['FIREBASE_SERVER_MIGRATION/functions/src/triggers/webhookInbox.ts',
    'FIREBASE_SERVER_MIGRATION/functions/src/triggers/orderStatusAlert.ts',
    'FIREBASE_SERVER_MIGRATION/functions/src/scheduled/dailyReports.ts']
    .some((f) => /enqueueTask|sendOutboundMessage/.test(stripComments(read(f)))));

// M1 prune: the Cloud Tasks product and its shared modules stay deleted.
ok('the taskqueue path stays deleted',
  !fs.existsSync(path.join(ROOT, 'FIREBASE_SERVER_MIGRATION/functions/src/taskqueue')));
for (const rel of ['src/shared/session.ts', 'src/shared/rateLimit.ts',
  'src/shared/strikeTracker.ts', 'src/shared/utils/taskQueue.ts',
  'src/shared/types/index.ts', 'src/shared/orders/session.ts']) {
  ok(`${rel} stays deleted`,
    !fs.existsSync(path.join(ROOT, 'FIREBASE_SERVER_MIGRATION/functions', rel)));
}

console.log(`\negress guard ${pass}/${pass} passed${process.exitCode === 1 ? ' — FAILED' : ''}`);
process.exit(process.exitCode || 0);
