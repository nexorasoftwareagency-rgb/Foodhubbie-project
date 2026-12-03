// PUBLISHED ASSETS MUST COME FROM A TRACKED SOURCE FILE.
//
// WHY this guard exists
// ---------------------
// CI publishes from a CLEAN CHECKOUT. A file that exists in a developer's
// working tree but is not TRACKED by git does not exist in CI - so it
// vanishes from the live site, silently.
//
// That is not hypothetical - it happened twice on the same day:
//
//   1. The rider app's three manifest icons (apple-touch-icon.png,
//      icon-192.png, icon-512.png) were real PNGs on disk but untracked,
//      because the root .gitignore has a blanket `*.png` with exceptions
//      only for menu/icons/* and Admin/*. The hand deploys picked them up
//      from the developer's tree, so the rider app looked fine; the CI
//      build served index.html for all three (the SPA rewrite) and the PWA
//      had no icon at all.
//
//   2. The Admin's POS dish-image fallback
//      (Admin/assets/images/placeholder-dish.png) was the same story: an
//      untracked file behind the blanket `*.png`, so every dish without a
//      photo rendered a broken image in the live POS.
//
// The class had already been fixed once for the customer app
// (`!menu/icons/*.png`) and never for the rider or the Admin.
//
// THE INVARIANT
// -------------
// Every file that a CI-published site serves must be produced by a tracked
// source file. Concretely, per hosting target:
//
//   source-published (menu, website): the folder IS the publish root, so
//     every file in it must be tracked - except the generated version.json
//     (the predeploy stamp).
//   built by tools/build.mjs (admin, supreme): the build copies every
//     non-JS/CSS file from the source folder into dist/, so every such file
//     must be tracked.
//   built by vite (rider): vite copies rider-app/public/ verbatim into
//     dist/, so every file in that folder must be tracked.
//
// Plus the sharper, user-facing half: every asset the site references must
// resolve to a tracked file. The reference sites are scanned are the HTML,
// the manifest AND the JS/CSS - a reference that only appears in a JS
// template literal (like the POS placeholder) is exactly how instance 2
// slipped past an HTML-only audit.
//
// A reference that does not resolve to an existing file is a clean-URL
// route (/pricing, /demo), not a missing asset.
//
// Usage:  node tests/published-assets-tracked.check.cjs [--self-test]

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FIREBASE = path.join(ROOT, 'firebase.json');

// the file extensions tools/build.mjs copies verbatim into dist/
const COPY_EXTS = new Set(['.html', '.json', '.txt', '.png', '.jpeg', '.jpg', '.svg', '.ico', '.webp', '.woff', '.woff2']);
// the predeploy stamp (tools/stamp-version.cjs) - generated at deploy time
const GENERATED = new Set(['version.json']);
// asset extensions a page can reference (what must RESOLVE to a file)
const ASSET_EXT = /\.(png|jpe?g|gif|svg|webp|ico|bmp|woff2?|ttf|eot|mp3|wav|ogg|m4a|mp4|webm)$/i;

let pass = 0;
let fail = 0;
const ok = (m) => { pass++; console.log('PASS ' + m); };
const bad = (m) => { fail++; console.error('FAIL ' + m); };

const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');
const isFile = (p) => { try { return fs.existsSync(p) && fs.statSync(p).isFile(); } catch { return false; } };

function trackedFiles() {
  try {
    // late-bound on purpose: the self-test patches child_process.execFileSync
    // to simulate an untracked file, and a destructured binding captured at
    // import time would bypass that patch (the self-test would then pass
    // vacuously).
    const { execFileSync } = require('child_process');
    return new Set(
      execFileSync('git', ['ls-files'], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' })
        .split('\n').filter(Boolean).map((s) => s.replace(/\\/g, '/'))
    );
  } catch (e) {
    bad('could not read the tracked file list from git: ' + e.message);
    return null;
  }
}

// walk a tree, skipping the noise directories. `skipAbs` holds absolute
// paths that must not be descended into (a target's own build output).
function walk(dir, out = [], skipAbs = new Set()) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (skipAbs.has(p)) continue;
      walk(p, out, skipAbs);
    } else out.push(p);
  }
  return out;
}

// ── how each target is published ──────────────────────────────────────────
// A target is "source-published" when its folder IS the publish root, and
// "built" when a build step assembles dist/ from a source folder.
function publishShape(target) {
  const pubRel = target.public.replace(/\\/g, '/');
  const srcDir = path.join(ROOT, path.dirname(pubRel));
  const pubDir = path.join(ROOT, pubRel);
  if (/\/(dist|build)$/.test(pubRel)) {
    // built: the copy-source is <target>/public when it exists (vite copies
    // it verbatim), otherwise the source folder itself (tools/build.mjs
    // copies every non-JS/CSS file from there).
    const pubFolder = path.join(srcDir, 'public');
    if (fs.existsSync(pubFolder) && fs.statSync(pubFolder).isDirectory()) {
      return { kind: 'built-public', copySrc: pubFolder, srcDir, html: [path.join(srcDir, 'index.html')] };
    }
    return {
      kind: 'built-mjs',
      copySrc: srcDir,
      srcDir,
      // the build copies the non-JS/CSS files; the JS/CSS are bundled from
      // the same tracked sources, so they need no separate check.
      filter: (f) => COPY_EXTS.has(path.extname(f).toLowerCase()),
      html: [path.join(srcDir, 'index.html')].filter((f) => fs.existsSync(f)),
      skip: new Set([pubDir]),   // never descend into the build output
    };
  }
  return {
    kind: 'source',
    copySrc: pubDir,
    srcDir: pubDir,
    html: walk(pubDir).filter((f) => /\.html$/.test(f)),
  };
}

// ── reference extraction ──────────────────────────────────────────────────
const HTML_REF = /(?:src|href)\s*=\s*["']([^"']+)["']/gi;
// a quoted string in JS that points at an asset file
const JS_REF = /["'`]([./A-Za-z0-9_@()-]+\.[A-Za-z0-9]{2,5})["'`]/g;
// a url(...) in CSS
const CSS_REF = /url\(\s*['"]?([^'")]+)['"]?\s*\)/gi;

function references(shape) {
  const refs = new Map();
  const add = (u, from) => {
    if (!u) return;
    if (/^(https?:|data:|#|mailto:|tel:|\/\/)/i.test(u)) return;
    const clean = u.split('?')[0].split('#')[0];
    if (!clean) return;
    refs.set(clean, from);
  };

  // HTML
  for (const f of shape.html) {
    let body = '';
    try { body = fs.readFileSync(f, 'utf8'); } catch { continue; }
    let m; HTML_REF.lastIndex = 0;
    while ((m = HTML_REF.exec(body))) add(m[1], rel(f));
  }

  // JS + CSS (the POS placeholder is referenced ONLY from a JS template
  // literal - an HTML-only scan missed it)
  const codeFiles = walk(shape.srcDir, [], shape.skip || new Set())
    .filter((f) => /\.(js|mjs|cjs|css)$/.test(f) && !f.includes(path.join('node_modules')));
  for (const f of codeFiles) {
    let body = '';
    try { body = fs.readFileSync(f, 'utf8'); } catch { continue; }
    const from = rel(f);
    let m;
    if (/\.css$/.test(f)) {
      CSS_REF.lastIndex = 0;
      while ((m = CSS_REF.exec(body))) add(m[1], from);
    } else {
      JS_REF.lastIndex = 0;
      while ((m = JS_REF.exec(body))) {
        // only asset-looking paths, and not an import of a module
        if (!ASSET_EXT.test(m[1])) continue;
        add(m[1], from);
      }
    }
  }

  // a manifest declares its own icons
  const manifest = path.join(shape.copySrc, 'manifest.json');
  if (isFile(manifest)) {
    try {
      const j = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      for (const ic of j.icons || []) if (ic.src) add(ic.src, rel(manifest));
    } catch { /* not json */ }
  }
  return refs;
}

function run() {
  const tracked = trackedFiles();
  if (!tracked) return;
  const cfg = JSON.parse(fs.readFileSync(FIREBASE, 'utf8'));
  const targets = (Array.isArray(cfg.hosting) ? cfg.hosting : [cfg.hosting])
    // a target with a domain is a real, public site; a target without one is
    // a static bucket (assets) that is not published on its own.
    .filter((t) => Array.isArray(t.domains) && t.domains.length > 0);

  if (!targets.length) { bad('firebase.json lists no hosting target with a domain'); return; }
  ok('checking ' + targets.length + ' published site(s): ' + targets.map((t) => t.target).join(', '));

  let checked = 0;
  for (const t of targets) {
    const shape = publishShape(t);
    console.log('\n--- hosting:' + t.target + ' (' + shape.kind + ') ---');

    // 1) every file the build/site copies verbatim must be tracked
    let untracked = 0;
    for (const f of walk(shape.copySrc, [], shape.skip || new Set())) {
      if (shape.filter && !shape.filter(f)) continue;
      const r = rel(f);
      if (GENERATED.has(path.basename(f))) continue;   // the predeploy stamp
      checked++;
      if (!tracked.has(r)) {
        bad('hosting:' + t.target + ' would lose ' + r + ' in a clean CI checkout (it is not tracked by git)');
        untracked++;
      }
    }
    if (!untracked) ok('hosting:' + t.target + ': every copied file is tracked by git');

    // 2) every asset the site references must resolve to a tracked file
    let badRefs = 0;
    for (const [ref, from] of [...references(shape).entries()].sort()) {
      const candidates = ref.startsWith('/')
        ? [path.join(shape.copySrc, ref)]
        : [path.join(path.dirname(path.join(ROOT, from)), ref), path.join(shape.copySrc, ref)];
      const hit = candidates.find(isFile);
      if (!hit) continue;                 // a clean-URL route, not an asset
      if (GENERATED.has(path.basename(hit))) continue;
      if (!tracked.has(rel(hit))) {
        bad('hosting:' + t.target + ' references ' + ref + ' (-> ' + rel(hit) + ') but that file is NOT tracked by git');
        badRefs++;
      }
    }
    if (!badRefs) ok('hosting:' + t.target + ': every referenced asset comes from a tracked file');
  }

  if (checked < 5) bad('only ' + checked + ' copied file(s) were checked - the publish shapes have gone stale');
  else ok(checked + ' copied files checked across ' + targets.length + ' site(s)');
}

// ── self-test ─────────────────────────────────────────────────────────────
// The guard must catch the exact class it exists for: a shipped asset that
// is not tracked. The mutation is applied to a COPY of the tracked-file
// list, never to the real repo.
function selfTest() {
  const real = trackedFiles();
  if (!real) return;
  const victim = 'rider-app/public/icon-192.png';
  if (!real.has(victim)) {
    console.log('self-test: ' + victim + ' is not tracked (already fixed) - the mutation cannot be built');
    return;
  }
  const before = { pass, fail };
  const out = [];
  const origLog = console.log, origErr = console.error;
  console.log = (m) => out.push(String(m));
  console.error = (m) => out.push(String(m));

  // pretend the icon is untracked
  const patched = new Set(real);
  patched.delete(victim);
  const cp = require('child_process');
  const origLs = cp.execFileSync;
  try {
    cp.execFileSync = (cmd, args, opts) => {
      if (cmd === 'git' && args[0] === 'ls-files') {
        return [...patched].join('\n') + '\n';
      }
      return origLs(cmd, args, opts);
    };
    run();
  } finally {
    cp.execFileSync = origLs;
    console.log = origLog; console.error = origErr;
    pass = before.pass; fail = before.fail;
  }
  const caught = out.some((l) => l.startsWith('FAIL'));
  if (caught) ok('self-test: an untracked shipped asset is caught');
  else bad('self-test: an untracked shipped asset was NOT caught');
}

if (process.argv.includes('--self-test')) {
  console.log('--- self-test ---');
  selfTest();
} else {
  run();
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
