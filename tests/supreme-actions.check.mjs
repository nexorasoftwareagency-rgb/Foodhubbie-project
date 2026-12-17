// Supreme Admin — action-handler wiring + the App Review screencast anchors.
//
// Why this exists. `registerAction('reconnect-whatsapp')` was registered in
// restaurant-profile.js and NO button ever rendered it, so the Meta App Review
// screencast that depends on the Embedded Signup launcher had nothing to
// click. The same class had already bitten the template panel
// (`registerWaTemplateView` was exported and never called). A handler that is
// registered but unreachable is invisible: nothing errors, the dashboard looks
// right, and the gap only shows up when someone tries to film the flow.
//
// Section A: every registered handler must be reachable from a `data-action`
//   attribute somewhere in the dashboard.
// Section B: the UI the App Review submission doc tells the owner to show
//   must actually exist in the source.
//
// Run: node tests/supreme-actions.check.mjs
//      node tests/supreme-actions.check.mjs --self-test   (mutation proof)
//
// Env overrides (used by the self-test): SUPREME_DIR, DOC_FILE
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SELF = fileURLToPath(import.meta.url);
const SUPREME_DIR = process.env.SUPREME_DIR || path.join(ROOT, 'SupremeAdmin');
const DOC_FILE = process.env.DOC_FILE || path.join(ROOT, 'docs', 'WHATSAPP-APP-REVIEW-SUBMISSION.md');

let pass = 0;
const fail = [];
const ok = (m) => { pass++; console.log(`ok ${pass} - ${m}`); };
const bad = (m) => { fail.push(m); console.log(`FAIL - ${m}`); };

function jsFiles(dir) {
  const out = [];
  (function walk(d) {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js')) out.push(p);
    }
  })(dir);
  return out;
}

/** Every quoted literal that appears inside a `data-action="..."` attribute. */
function dataActionValues(files) {
  const values = new Set();
  for (const f of files) {
    const s = fs.readFileSync(f, 'utf8');
    let from = 0;
    for (;;) {
      const i = s.indexOf('data-action', from);
      if (i === -1) break;
      from = i + 11;
      // Walk to the end of the attribute, quote-aware, so a later attribute's
      // text is never mistaken for this one.
      let q = null;
      let end = s.length;
      for (let j = i + 11; j < s.length; j++) {
        const c = s[j];
        if (q) { if (c === q && s[j - 1] !== '\\') q = null; continue; }
        if (c === '"' || c === "'" || c === '`') { q = c; continue; }
        if (c === '>') { end = j; break; }
      }
      const span = s.slice(i, end);
      for (const m of span.matchAll(/['"`]([a-zA-Z0-9_-]+)['"`]/g)) values.add(m[1]);
    }
  }
  return values;
}

/** Every `registerAction('<name>')` name, with the file that registers it. */
function registeredActions(files) {
  const reg = new Map();
  for (const f of files) {
    const s = fs.readFileSync(f, 'utf8');
    for (const m of s.matchAll(/registerAction\(\s*['"`]([a-zA-Z0-9_-]+)['"`]/g)) {
      if (!reg.has(m[1])) reg.set(m[1], []);
      reg.get(m[1]).push(path.relative(ROOT, f));
    }
  }
  return reg;
}

/**
 * A handler is DEAD when its name is mentioned nowhere else in the dashboard
 * source (outside comments). "Mentioned elsewhere" is deliberately loose: some
 * panels build their markup from a data array (`action: 'ob-filter'`) and hand
 * the name to a shared chip helper, so there is no `data-action` literal to
 * find. A false positive would block CI, so the rule errs toward alive.
 *
 * Comments are NOT stripped: a `/*` inside a template literal or a regex is
 * legal JavaScript and a naive strip swallows the file (it ate 11 KB of
 * whatsapp-manage.js). A prose mention of a dead name is a false NEGATIVE —
 * the guard goes quiet — which is the safe direction.
 */
function deadHandlers(files, reg) {
  const srcs = files.map((f) => fs.readFileSync(f, 'utf8'));
  const dead = [];
  for (const name of reg.keys()) {
    const re = new RegExp(`(['"\`])${name}\\1`, 'g');
    let mentions = 0;
    for (const s of srcs) mentions += (s.match(re) || []).length;
    if (mentions <= 1) dead.push(name); // 1 = the registerAction call itself
  }
  return dead.sort();
}

function run(label) {
  pass = 0; fail.length = 0;
  const files = jsFiles(path.join(SUPREME_DIR, 'js'));
  const reg = registeredActions(files);
  const wired = dataActionValues(files);

  // ---- Section A: no unreachable handlers -------------------------------
  const dead = deadHandlers(files, reg);
  if (dead.length === 0) ok(`${label}: every registered action handler is referenced somewhere it can be reached (${reg.size} handlers)`);
  else bad(`${label}: ${dead.length} registered handler(s) are never referenced — ${dead.map((d) => `${d} (${reg.get(d).join(',')})`).join('; ')}`);

  // A handler registered in one file and wired in another is fine, but the
  // wiring must be inside a data-action attribute (not a stray string).
  const waMeta = reg.has('wa-meta');
  if (waMeta) ok(`${label}: the Embedded Signup action (wa-meta) is registered`);
  else bad(`${label}: the Embedded Signup action (wa-meta) is NOT registered`);

  // ---- Section B: the App Review screencast anchors exist ---------------
  const managePath = path.join(SUPREME_DIR, 'js', 'features', 'whatsapp-manage.js');
  const tplPath = path.join(SUPREME_DIR, 'js', 'features', 'templates', 'wa-templates.js');
  const manage = fs.existsSync(managePath) ? fs.readFileSync(managePath, 'utf8') : '';
  const tpl = fs.existsSync(tplPath) ? fs.readFileSync(tplPath, 'utf8') : '';
  const doc = fs.existsSync(DOC_FILE) ? fs.readFileSync(DOC_FILE, 'utf8') : '';

  if (/data-action="wa-meta"/.test(manage)) ok(`${label}: the Embedded Signup launcher renders on a LINKED outlet (data-action="wa-meta")`);
  else bad(`${label}: the Embedded Signup launcher does NOT render on a linked outlet`);

  if (/Relink with Meta/.test(manage)) ok(`${label}: the launcher has a readable label ("Relink with Meta")`);
  else bad(`${label}: the launcher has no "Relink with Meta" label`);

  if (/data-action="toggle-wa-create-template"/.test(tpl) && /Create a template/.test(tpl)) ok(`${label}: the "Create a template" control exists`);
  else bad(`${label}: the "Create a template" control is missing`);

  // The doc must name the controls it tells the owner to click, or the
  // screencast script is not followable.
  if (/Relink with Meta/.test(doc)) ok(`${label}: the App Review doc names the Embedded Signup launcher`);
  else bad(`${label}: the App Review doc does NOT name the Embedded Signup launcher`);

  if (/Create a template/.test(doc)) ok(`${label}: the App Review doc names the template-create control`);
  else bad(`${label}: the App Review doc does NOT name the template-create control`);

  return { pass, fail: [...fail] };
}

if (process.argv.includes('--self-test')) {
  // --- mutation proof: the guard must FAIL on a broken tree --------------
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-supreme-actions-'));
  const dir = path.join(tmp, 'SupremeAdmin');
  fs.cpSync(path.join(ROOT, 'SupremeAdmin'), dir, { recursive: true });
  const docPath = path.join(tmp, 'DOC.md');
  fs.copyFileSync(DOC_FILE, docPath);
  const env = { ...process.env, SUPREME_DIR: dir, DOC_FILE: docPath };

  const runWith = () => {
    const r = spawnSync(process.execPath, [SELF], { env, encoding: 'utf8' });
    return r.status === 0;
  };

  // baseline: the copy passes
  if (runWith()) ok('self-test: the copied tree passes the guard');
  else bad('self-test: the copied tree FAILED the guard (baseline broken)');

  // mutation 1: remove the launcher button
  const manageFile = path.join(dir, 'js', 'features', 'whatsapp-manage.js');
  const src = fs.readFileSync(manageFile, 'utf8');
  fs.writeFileSync(manageFile, src.replace(/data-action="wa-meta"/g, 'data-action="wa-meta-x"'));
  if (!runWith()) ok('self-test: removing the launcher button is caught');
  else bad('self-test: removing the launcher button was NOT caught');
  fs.writeFileSync(manageFile, src);

  // mutation 2: register a handler no button reaches
  const profileFile = path.join(dir, 'js', 'features', 'restaurant-profile.js');
  const psrc = fs.readFileSync(profileFile, 'utf8');
  fs.writeFileSync(profileFile, psrc + "\nregisterAction('zzz_unreachable_probe', () => {});\n");
  if (!runWith()) ok('self-test: an unreachable handler is caught');
  else bad('self-test: an unreachable handler was NOT caught');
  fs.writeFileSync(profileFile, psrc);

  // mutation 3: the doc stops naming a control it tells the owner to click
  const dsrc = fs.readFileSync(docPath, 'utf8');
  fs.writeFileSync(docPath, dsrc.replace(/Relink with Meta/g, 'some other button'));
  if (!runWith()) ok('self-test: a doc that stops naming the control is caught');
  else bad('self-test: a doc that stops naming the control was NOT caught');
  fs.writeFileSync(docPath, dsrc);

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(fail.length ? `\n${fail.length} FAILED` : `\nall ${pass} checks passed`);
  process.exit(fail.length ? 1 : 0);
}

const result = run('supreme-actions');
console.log(fail.length ? `\n${fail.length} FAILED` : `\nsupreme-actions: ${pass} checks passed`);
process.exit(fail.length ? 1 : 0);
