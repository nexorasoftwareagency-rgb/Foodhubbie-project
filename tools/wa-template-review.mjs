#!/usr/bin/env node
/**
 * wa-template-review.mjs - poll Meta's review status for the submitted
 * WhatsApp template catalog and record it in the audit trail.
 *
 *   node tools/wa-template-review.mjs --waba 2633598573747371
 *   node tools/wa-template-review.mjs --waba 2633598573747371 --record
 *
 * Reads WA_PERMANENT_TOKEN from the environment (preferred) or repo-root .env
 * (that copy is the blind `foodhubbiebot` token - pull the working one with
 *   gcloud secrets versions access latest --secret=WA_PERMANENT_TOKEN --project foodhubbie-10 ).
 *
 * Dry run by default. `--record` writes a `review` block into
 * docs/wa-template-submission-<bid>.json: checkedAt, counts, per-template
 * status and what changed since the previous poll. `results[]` stays the
 * create record; `review` is the current truth.
 *
 * Exit 0 always - this is a recorder, not a gate.
 * The gate is `node tools/check-wa-templates.cjs` (asserts APPROVED + parity).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GRAPH = 'https://graph.facebook.com/v21.0';

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const has = (name) => args.includes(name);

const waba = arg('--waba');
const bid = arg('--bid') || 'roshani-pizza';
const record = has('--record');

if (!waba) {
  console.error('Missing --waba (the live WABA id, e.g. 2633598573747371)');
  process.exit(2);
}

function readToken() {
  if (process.env.WA_PERMANENT_TOKEN) {
    return { token: process.env.WA_PERMANENT_TOKEN.trim(), source: 'env' };
  }
  const envPath = path.join(ROOT, '.env');
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*WA_PERMANENT_TOKEN\s*=\s*(.+)$/);
      if (m) return { token: m[1].trim(), source: '.env' };
    }
  }
  console.error('No WA_PERMANENT_TOKEN (env or .env). Pull it from Secret Manager:');
  console.error('  gcloud secrets versions access latest --secret=WA_PERMANENT_TOKEN --project foodhubbie-10');
  process.exit(2);
}

const { token, source } = readToken();
const auditPath = path.join(ROOT, 'docs', `wa-template-submission-${bid}.json`);
const audit = fs.existsSync(auditPath) ? JSON.parse(fs.readFileSync(auditPath, 'utf8')) : null;
const expected = (audit?.results || []).map((r) => r.name);

const res = await fetch(
  `${GRAPH}/${waba}/message_templates?fields=name,status,category,rejected_reason&limit=100`,
  { headers: { Authorization: `Bearer ${token}` } }
);
const json = await res.json();
if (!res.ok) {
  console.error(`Graph ${res.status}:`, JSON.stringify(json.error || json));
  process.exit(2);
}

const live = new Map((json.data || []).map((t) => [t.name, t]));
const names = expected.length ? expected : [...live.keys()].sort();
const prev = audit?.review?.statuses || {};

console.log(`WABA ${waba}  ·  audit ${path.relative(ROOT, auditPath)}`);
console.log(`token ${source} (${token.length} chars)  ·  ${names.length} tracked template(s)\n`);

const counts = { APPROVED: 0, PENDING: 0, REJECTED: 0, OTHER: 0 };
const statuses = {};
const changed = [];
const rows = [];

for (const name of names) {
  const t = live.get(name);
  const status = t?.status || 'MISSING';
  statuses[name] = status;
  counts[status] = (counts[status] ?? 0) + 1;
  if (prev[name] && prev[name] !== status) changed.push(`${name}: ${prev[name]} -> ${status}`);
  rows.push({
    name,
    prev: prev[name] || '-',
    status,
    category: t?.category || '-',
    reason: t?.rejected_reason && t.rejected_reason !== 'NONE' ? t.rejected_reason : '',
  });
}

const w = Math.max(10, ...rows.map((r) => r.name.length));
for (const r of rows) {
  console.log(
    `${r.name.padEnd(w)}  ${r.prev.padEnd(9)} -> ${r.status.padEnd(9)} ${r.category.padEnd(10)} ${r.reason}`
  );
}
console.log(
  `\nAPPROVED ${counts.APPROVED}  PENDING ${counts.PENDING}  REJECTED ${counts.REJECTED}` +
    (counts.OTHER ? `  OTHER ${counts.OTHER}` : '') +
    (counts.MISSING ? `  MISSING ${counts.MISSING}` : '')
);
if (changed.length) {
  console.log('\nChanged since the previous poll:');
  changed.forEach((c) => console.log('  ' + c));
}

if (!record) {
  console.log('\nDry run - audit report unchanged (pass --record to write the review block).');
  process.exit(0);
}
if (!audit) {
  console.error('\nNo audit file to update - run tools/submit-wa-templates.mjs --apply first.');
  process.exit(2);
}

audit.review = {
  checkedAt: new Date().toISOString(),
  counts,
  statuses,
  changed,
};
fs.writeFileSync(auditPath, JSON.stringify(audit, null, 2) + '\n');
console.log(`\nRecorded review block in ${path.relative(ROOT, auditPath)}.`);
