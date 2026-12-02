#!/usr/bin/env node
// Verify the AWS guard in BOTH states:
//   A) the owner's checkout  -> the template EXISTS locally
//   B) a fresh CI checkout   -> the template is ABSENT
// and prove it can still FAIL (a guard that cannot fail is decoration).
'use strict';
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const REPO = path.resolve(__dirname, '..');
const TEMPLATE = 'Credentials/AWS-NEW-ACCOUNT-CREDENTIALS.md';
const abs = path.join(REPO, TEMPLATE);

function run() {
  try {
    const out = execFileSync('node', ['tests/aws-credential-retirement.check.cjs'], {
      cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, out };
  } catch (e) {
    return { code: e.status ?? 1, out: (e.stdout || '') + (e.stderr || '') };
  }
}

let fail = 0;
function check(name, cond, extra) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) fail++;
}

// A) the owner's checkout: the template is present.
console.log('--- A) local checkout (template present) ---');
let r = run();
check('guard passes', r.code === 0, `exit ${r.code}`);
check('reports the present template', /exists locally, is untracked, gitignored and documented/.test(r.out));

// B) a fresh CI checkout: move the ignored template aside.
console.log('\n--- B) fresh checkout (template absent) ---');
const stash = abs + '.guardtest-stash';
if (!fs.existsSync(abs)) { console.log('SKIP  template absent already'); }
else {
  fs.renameSync(abs, stash);
  try {
    r = run();
    check('guard passes with the template absent', r.code === 0, `exit ${r.code}`);
    check('explains why absence is correct', /absent \(fresh checkout\) but gitignored and documented/.test(r.out));
    console.log(r.out.split('\n').filter(l => /PASS|FAIL|guard:/.test(l)).join('\n'));
  } finally {
    fs.renameSync(stash, abs);
  }
}

// C) mutation: TRACK the template -> the guard MUST fail.
console.log('\n--- C) mutation: the template is tracked ---');
execFileSync('git', ['add', '-f', '--', TEMPLATE], { cwd: REPO, stdio: 'ignore' });
try {
  r = run();
  check('guard FAILS when the template is tracked', r.code !== 0, `exit ${r.code}`);
  check('names the tracked template', /is TRACKED/.test(r.out));
} finally {
  execFileSync('git', ['rm', '--cached', '-q', '--', TEMPLATE], { cwd: REPO, stdio: 'ignore' });
}

// D) mutation: drop the `Credentials/` ignore rule -> the guard MUST fail.
console.log('\n--- D) mutation: .gitignore loses Credentials/ ---');
const gi = path.join(REPO, '.gitignore');
const giText = fs.readFileSync(gi, 'utf8');
fs.writeFileSync(gi, giText.split(/\r?\n/).filter(l => l.trim() !== 'Credentials/').join('\n'));
try {
  r = run();
  check('guard FAILS without the ignore rule', r.code !== 0, `exit ${r.code}`);
} finally {
  fs.writeFileSync(gi, giText);
}

console.log('');
console.log(fail ? `FAILED (${fail})` : 'ALL PASSED');
process.exit(fail ? 1 : 0);
