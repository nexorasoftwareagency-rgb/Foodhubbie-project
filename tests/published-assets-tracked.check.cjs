// PUBLISHED ASSETS MUST COME FROM A TRACKED SOURCE FILE.
//
// WHY this guard exists
// ---------------------
// CI publishes from a CLEAN CHECKOUT. A file that exists in a developer's
// working tree but is not TRACKED by git does not exist in CI - so it
// vanishes from the live site, silently.
//
// That is not hypothetical - it happened three times:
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
//   3. The asset host (foodhubbie-assets) - the publish root of the repo-root
//      assets/ folder, which serves the WhatsApp greeting/menu images that
//      live tenants point at - had 11 of its 19 files untracked behind the
//      same blanket `*.png`. It had no publisher either, so the site only
//      ever changed by hand; a clean-checkout publish would have REPLACED it
//      and 404'd the greeting image.
//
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
// A path segment that means "this is a file, not a route". A reference under
// one of these is an ASSET even when it does not resolve - which is exactly
// the half of the defect class the reference scan used to skip.
const ASSET_DIRS = /\/(assets|icons?|images?|img|fonts?|sounds?|media)\//i;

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
  const add = (u, from, isManifestIcon) => {
    if (!u) return;
    if (/^(https?:|data:|#|mailto:|tel:|\/\/)/i.test(u)) return;
    const clean = u.split('?')[0].split('#')[0];
    if (!clean) return;
    const prev = refs.get(clean);
    refs.set(clean, { from: prev ? prev.from : from, manifestIcon: isManifestIcon || !!(prev && prev.manifestIcon) });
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

  // a manifest declares its own icons - those are assets by definition
  const manifest = path.join(shape.copySrc, 'manifest.json');
  if (isFile(manifest)) {
    try {
      const j = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      for (const ic of j.icons || []) if (ic.src) add(ic.src, rel(manifest), true);
    } catch { /* not json */ }
  }
  return refs;
}

function run() {
  const tracked = trackedFiles();
  if (!tracked) return;
  const cfg = JSON.parse(fs.readFileSync(FIREBASE, 'utf8'));
  // A target is a PUBLISHED site when it has a custom domain OR when
  // .firebaserc maps a hosting site to it. The asset host
  // (foodhubbie-assets) has no domain and is still live production: the
  // WhatsApp greeting image the live pizza outlet points at is served from
  // it. The old "domain only" filter left that folder OUT of this guard -
  // and 11 of its 19 files were untracked behind the blanket `*.png`, so a
  // clean-checkout publish would have deleted them.
  const mapped = (() => {
    try {
      const rc = JSON.parse(fs.readFileSync(path.join(ROOT, '.firebaserc'), 'utf8'));
      const projects = rc.projects || {};
      // .firebaserc keeps the hosting map under targets[projectId].hosting.
      const projectId = projects.default || Object.keys(projects)[0] || Object.keys(rc.targets || {})[0];
      return ((rc.targets || {})[projectId] || {}).hosting || {};
    } catch { return {}; }
  })();
  const targets = (Array.isArray(cfg.hosting) ? cfg.hosting : [cfg.hosting])
    .filter((t) => (Array.isArray(t.domains) && t.domains.length > 0) || !!mapped[t.target]);

  if (!targets.length) { bad('firebase.json lists no published hosting target'); return; }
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
    for (const [ref, info] of [...references(shape).entries()].sort()) {
      const from = info.from;
      const candidates = ref.startsWith('/')
        ? [path.join(shape.copySrc, ref)]
        : [path.join(path.dirname(path.join(ROOT, from)), ref), path.join(shape.copySrc, ref)];
      const hit = candidates.find(isFile);
      if (!hit) {
        // A reference that resolves to nothing is usually a clean-URL route
        // (/pricing, /demo) - but NOT when it is unmistakably a FILE: a
        // manifest icon, or a path under an asset directory. Those used to be
        // skipped here, so an asset that was never committed at all (the
        // other half of this defect class) sailed through.
        const assetLike = info.manifestIcon
          || (ASSET_EXT.test(ref) && ASSET_DIRS.test(ref));
        if (assetLike) {
          bad('hosting:' + t.target + ' references ' + ref + ' (from ' + from + ') but NO SUCH FILE EXISTS - it would 404 (or fall through to the SPA rewrite) on the live site');
          badRefs++;
        }
        continue;
      }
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
// is not tracked, and an asset the site references that does not exist at
// all. Each mutation is applied to a COPY of the tracked-file list / to the
// filesystem VIEW - never to the real repo.
function runCaptured(mutate) {
  const before = { pass, fail };
  const out = [];
  const origLog = console.log, origErr = console.error;
  console.log = (m) => out.push(String(m));
  console.error = (m) => out.push(String(m));
  try {
    mutate();
    run();
  } finally {
    console.log = origLog; console.error = origErr;
    pass = before.pass; fail = before.fail;
  }
  return out;
}

function selfTest() {
  const real = trackedFiles();
  if (!real) return;
  const victim = 'rider-app/public/icon-192.png';
  if (!real.has(victim)) {
    console.log('self-test: ' + victim + ' is not tracked (already fixed) - the mutation cannot be built');
    return;
  }

  // MUTATION 1 - the file exists but is NOT tracked (the original class)
  const patched = new Set(real);
  patched.delete(victim);
  const cp = require('child_process');
  const origLs = cp.execFileSync;
  const out1 = runCaptured(() => {
    cp.execFileSync = (cmd, args, opts) => {
      if (cmd === 'git' && args[0] === 'ls-files') return [...patched].join('\n') + '\n';
      return origLs(cmd, args, opts);
    };
    try { run(); } finally { cp.execFileSync = origLs; }
  });
  if (out1.some((l) => l.startsWith('FAIL'))) ok('self-test: an untracked shipped asset is caught');
  else bad('self-test: an untracked shipped asset was NOT caught');

  // MUTATION 2 - the file was never committed at all: the manifest and the
  // HTML reference an icon that DOES NOT EXIST. Before this half existed the
  // reference scan skipped every unresolved path, so this sailed through.
  const absVictim = path.join(ROOT, 'rider-app', 'public', 'icon-192.png');
  const origExists = fs.existsSync;
  const out2 = runCaptured(() => {
    fs.existsSync = (p) => (String(p) === absVictim ? false : origExists(p));
    try { run(); } finally { fs.existsSync = origExists; }
  });
  if (out2.some((l) => l.startsWith('FAIL') && /NO SUCH FILE EXISTS/.test(l))) {
    ok('self-test: a referenced asset that does not exist is caught');
  } else {
    bad('self-test: a referenced asset that does not exist was NOT caught');
  }

  // MUTATION 3 - the asset host's publish root: a file the live site serves
  // that is NOT tracked. This is the half that matters for
  // foodhubbie-assets - a clean-checkout publish DELETES it (Firebase
  // replaces the whole site), which 404s the WhatsApp greeting image the
  // live pizza outlet points at.
  const assetVictim = 'assets/bot/greetingImage.jpg';
  if (!real.has(assetVictim)) {
    bad('self-test: ' + assetVictim + ' is not tracked - the mutation cannot be built');
    return;
  }
  const patchedAssets = new Set(real);
  patchedAssets.delete(assetVictim);
  const out3 = runCaptured(() => {
    cp.execFileSync = (cmd, args, opts) => {
      if (cmd === 'git' && args[0] === 'ls-files') return [...patchedAssets].join('\n') + '\n';
      return origLs(cmd, args, opts);
    };
    try { run(); } finally { cp.execFileSync = origLs; }
  });
  if (out3.some((l) => l.startsWith('FAIL') && l.indexOf(assetVictim) !== -1)) {
    ok('self-test: an untracked file in the asset host publish root is caught');
  } else {
    bad('self-test: an untracked file in the asset host publish root was NOT caught');
  }
}

if (process.argv.includes('--self-test')) {
  console.log('--- self-test ---');
  selfTest();
} else {
  run();
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
