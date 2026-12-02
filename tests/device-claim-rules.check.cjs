// Guard: the customer phone lock must be ENFORCED by the rules, not by the app.
//
// "First phone wins" means: a device may register itself under
// customers/{phone}/devices/{uid} only when that phone has NO device yet, or
// when it carries the 8-digit link code the owner made. The reads (loyalty,
// order history, reward codes) are granted to any uid that has a device row,
// so a permissive device write is a customer-data breach: knowing a phone
// number was enough to read someone else's orders and redeem codes.
//
// The rules emulator (tests/rules.emulator.mjs) is the real guard; this is the
// fast, dependency-free tripwire that runs on every push without Java.
//
//   node tests/device-claim-rules.check.cjs            -> the guard
//   node tests/device-claim-rules.check.cjs --self-test -> + the mutations
'use strict';
const fs = require('fs');
const path = require('path');

const RULES = path.join(__dirname, '..', 'database.rules.json');
let failed = 0;
function ok(name) { console.log('  ok  ' + name); }
function bad(name, why) { console.log('FAIL  ' + name + ' - ' + why); failed++; }

const rules = JSON.parse(fs.readFileSync(RULES, 'utf8')).rules;
const cust = rules.businesses.$businessId.outlets.$outletId.customers.$phone;
const deviceWrite = cust.devices.$uid['.write'];

// Every read of a customer's private data is granted to a REGISTERED device.
const READS = [
  ['loyalty', cust.loyalty['.read']],
  ['orders', cust.orders['.read']],
  ['ratings', cust.ratings['.read']],
  ['rewards', cust.rewards['.read']]
];

// Is there an "||" outside every parenthesis? (the rule language has no
// grouping other than parentheses, so depth 0 == top level)
function hasTopLevelOr(expr) {
  let depth = 0;
  for (let i = 0; i < expr.length - 1; i++) {
    const c = expr[i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (depth === 0 && c === '|' && expr[i + 1] === '|') return true;
  }
  return false;
}

// Returns the list of problems with a device-write expression (empty = sound).
function writeProblems(expr) {
  const problems = [];
  const must = [
    ['anonymous only', "auth.token.firebase.sign_in_provider == 'anonymous'"],
    ['own uid only', 'auth.uid == $uid'],
    ['a real 10-digit phone', '$phone.matches(/^[6-9][0-9]{9}$/)'],
    ['a NEW device row', '!data.exists()'],
    ['the phone must not be claimed yet', '!data.parent().exists()'],
    ['or a valid link code', "newData.child('code').val() == data.parent().parent().child('link').child('code').val()"],
    ['and the code must not be expired', "data.parent().parent().child('link').child('exp').val() > now"]
  ];
  for (const [what, needle] of must) {
    if (!expr.includes(needle)) problems.push('the rule does not contain (' + what + '): ' + needle);
  }
  // A second TOP-LEVEL clause is exactly how the hole was shipped: the old rule
  // was "(... permissive ...) || (... link-code ...)", and the permissive half
  // won for every phone that already had a device. An "||" inside parentheses
  // is fine (the rule itself uses one for "fresh phone OR valid link code").
  if (hasTopLevelOr(expr)) {
    problems.push('the write is a top-level disjunction; a permissive half can bypass the phone-claimed check');
  }
  return problems;
}

console.log('device-claim rules guard');
for (const p of writeProblems(deviceWrite)) bad('device registration', p);
if (!failed) ok('the device registration rule has no permissive half');
for (const [what, expr] of READS) {
  if (!expr || !expr.includes("child('devices').child(auth.uid).exists()")) {
    bad('the ' + what + ' read is device-bound', 'the grant does not require a registered device');
  } else ok('the ' + what + ' read is device-bound');
}

if (process.argv.includes('--self-test')) {
  // The permissive rule that shipped (2026-11-15 .. 2026-12-02) must FAIL.
  const old = "(auth != null && auth.token.firebase.sign_in_provider == 'anonymous' && auth.uid == $uid && !data.exists() && newData.exists()) || (auth != null && auth.token.firebase.sign_in_provider == 'anonymous' && auth.uid == $uid && $phone.matches(/^[6-9][0-9]{9}$/) && !data.exists() && newData.exists() && (!data.parent().exists() || (newData.hasChild('code') && newData.child('code').val() == data.parent().parent().child('link').child('code').val() && data.parent().parent().child('link').child('exp').val() > now)))";
  const problems = writeProblems(old);
  if (!problems.length) bad('self-test', 'the old permissive rule passed the guard - the guard cannot fail');
  else ok('the old permissive rule is rejected by this guard (' + problems.length + ' problem(s))');

  // A rule that lets anyone claim a number must also be rejected.
  const wide = "auth != null && auth.uid == $uid && !data.exists() && newData.exists()";
  if (!writeProblems(wide).length) bad('self-test', 'a rule with no phone check passed the guard');
  else ok('a rule without the phone/link-code conditions is rejected');
}

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);
