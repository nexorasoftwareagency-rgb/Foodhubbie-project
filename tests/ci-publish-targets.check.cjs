// CI PUBLISH TARGETS - every real site must have EXACTLY ONE publisher, and
// that publisher must sit behind the full guard suite.
//
// Why this guard exists
// ---------------------
// The repository used to publish the Admin dashboard from CI and NOTHING else:
// the customer app (menu), the website, Supreme and the rider app were deployed
// by a human, from a dirty working tree, by hand. That is how a live site ended
// up serving content that no commit matched - the version.json stamp recorded
// the git HEAD at deploy time, not the bytes that were uploaded (the live menu
// stamped `c78f54f`, a docs-only commit, while carrying a fix that only landed
// in `a26b7a6`). A site with no publisher drifts; a site with two publishers
// races. So:
//
//   * every hosting target in firebase.json that has a real domain must be
//     published by the push CI,
//   * exactly once (the ledger's "one writer per path" rule),
//   * only from a job that `needs: gate-and-tests` and only on push-to-main,
//   * and the legacy workflow must publish NOTHING to production.
//
// A "real site" is a target that has a custom domain OR that .firebaserc maps
// to a live hosting site. The asset host (foodhubbie-assets) has no domain
// and is still production - the live pizza outlet's WhatsApp greeting image
// is served from it - so the domain-only rule is not enough.
//
// Dependency-free on purpose (the CI job runs it before any npm install of
// extra packages) and it reads the files as text - like the other guards in
// this repo - because the RULE is what matters, not the YAML spelling.
//
// Usage:  node tests/ci-publish-targets.check.cjs [--self-test]

const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.join(__dirname, '..');
// The files under test can be pointed at COPIES (the repo's other mutation
// self-tests use this convention): a guard that temporarily rewrites the
// publish workflow is a guard that can leave the publish workflow broken.
// They are resolved per CALL, not at load time, so the self-test can switch
// them for the duration of one run.
const ciPath = () => process.env.CI_FILE || path.join(ROOT, '.github', 'workflows', 'ci.yml');
const legacyPath = () => process.env.LEGACY_FILE || path.join(ROOT, '.github', 'workflows', 'ci-cd.yml');
const firebasePath = () => process.env.FIREBASE_FILE || path.join(ROOT, 'firebase.json');
// the Service Worker sources live OUTSIDE the hosting dirs (Admin/sw.js,
// menu/sw.js, rider-app/public/sw.js), so their root is overridable too - the
// self-test must be able to hand the guard a MUTATED copy without touching
// the real ones.
const swRoot = () => process.env.SW_ROOT || ROOT;

let pass = 0;
let fail = 0;
function ok(msg) { pass++; console.log('PASS ' + msg); }
function bad(msg) { fail++; console.error('FAIL ' + msg); }

// ── the targets firebase.json knows about ─────────────────────────────────
// A hosting target is a REAL site when it is mapped to a hosting site in
// .firebaserc - that is what `firebase deploy --only hosting:<target>`
// actually writes to. A custom domain is the other, louder signal, but it is
// NOT the only one: foodhubbie-assets has no domain and is still a live
// production site (the WhatsApp greeting image the live pizza outlet points
// at is served from it). The old rule - "a target with a domain is a site, a
// target without one is a static bucket that is not published on its own" -
// is exactly how that site ended up with NO publisher and NO audit: a bare
// `firebase deploy` from a clean checkout would have replaced it and 404'd
// the bot's greeting image.
function hostingTargets() {
  const cfg = JSON.parse(fs.readFileSync(firebasePath(), 'utf8'));
  const list = Array.isArray(cfg.hosting) ? cfg.hosting : [cfg.hosting];
  // the target -> hosting-site mapping (.firebaserc). A mapping without a
  // firebase.json block is dead config (the retired delivery site) and is
  // deliberately NOT a target, so it is not checked here.
  let mapped = {};
  try {
    const rc = JSON.parse(fs.readFileSync(path.join(ROOT, '.firebaserc'), 'utf8'));
    const projects = rc.projects || {};
    // .firebaserc keeps the hosting map under targets[projectId].hosting; the
    // project id is projects.default (or the only project).
    const projectId = projects.default || Object.keys(projects)[0] || Object.keys(rc.targets || {})[0];
    mapped = ((rc.targets || {})[projectId] || {}).hosting || {};
  } catch (e) { /* .firebaserc missing -> fall back to the domain rule */ }
  return list.map((t) => ({
    target: t.target,
    // a real, live site: it has a custom domain OR .firebaserc points a
    // hosting site at it.
    isSite: (Array.isArray(t.domains) && t.domains.length > 0) || !!mapped[t.target],
    public: t.public,
  }));
}

// ── the publish commands in a workflow file ───────────────────────────────
// Returns [{ job, targets: [...], needs: [...], if: '...' }]
function publishJobs(file) {
  const src = fs.readFileSync(file, 'utf8');  const lines = src.split(/\r?\n/);
  const jobs = [];
  let cur = null;
  for (const line of lines) {
    const jobHeader = line.match(/^  ([A-Za-z0-9_-]+):\s*$/);
    if (jobHeader) {
      cur = { name: jobHeader[1], body: [] };
      jobs.push(cur);
      continue;
    }
    if (cur) cur.body.push(line);
  }
  const out = [];
  for (const j of jobs) {
    const body = j.body.join('\n');
    const targets = [];
    for (const m of body.matchAll(/--only\s+([^\n]+)/g)) {
      // the list is comma- OR space-separated: `hosting:menu,hosting:website`
      for (const raw of m[1].trim().split(/[,\s]+/)) {
        if (!raw.startsWith('hosting:')) continue;
        const t = raw.slice('hosting:'.length);
        if (/^[a-z][a-z0-9-]*$/i.test(t)) targets.push(t);
      }
    }
    if (!targets.length) continue;
    const needsLine = (body.match(/^\s*needs:\s*(.+)$/m) || [])[1] || '';
    const needs = needsLine.replace(/[[\]]/g, '').split(',').map((s) => s.trim()).filter(Boolean);
    const ifLine = (body.match(/^\s*if:\s*(.+)$/m) || [])[1] || '';
    out.push({ name: j.name, targets, needs, if: ifLine, concurrency: parseConcurrency(body), body });
  }
  return out;
}

// The concurrency block of a job: { group, cancel-in-progress }.
// Two runs of the SAME publish job must not overlap - the guard can see two
// jobs in one file, but never two RUNS of one job.
function parseConcurrency(body) {
  const lines = body.split('\n');
  const i = lines.findIndex((l) => /^\s{4}concurrency:\s*$/.test(l));
  if (i === -1) return null;
  const out = {};
  for (let j = i + 1; j < lines.length; j++) {
    const l = lines[j];
    if (/^\s{4}\S/.test(l)) break;          // back at the job's own level
    const m = l.match(/^\s+([A-Za-z0-9_-]+):\s*(.+)$/);
    if (m) out[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, '');
  }
  return out;
}

function run() {
  const targets = hostingTargets();
  const sites = targets.filter((t) => t.isSite).map((t) => t.target);
  const ci = publishJobs(ciPath());
  const legacy = publishJobs(legacyPath());

  if (!sites.length) { bad('firebase.json lists no hosting target with a domain'); return; }
  ok('firebase.json lists ' + sites.length + ' real sites: ' + sites.join(', '));

  // 1) every site has a publisher
  for (const site of sites) {
    const pubs = ci.filter((j) => j.targets.includes(site));
    if (!pubs.length) bad('the site "' + site + '" has NO publisher in ci.yml - it can only ship by hand');
    else ok('the site "' + site + '" is published by ci.yml (' + pubs.map((p) => p.name).join(', ') + ')');
  }

  // 2) exactly one publisher per site (no racing writers)
  for (const site of sites) {
    const n = ci.filter((j) => j.targets.includes(site)).length;
    if (n > 1) bad('the site "' + site + '" has ' + n + ' publishers in ci.yml - two writers race');
    else if (n === 1) ok('the site "' + site + '" has exactly one publisher');
  }

  // 3) every publisher waits for the guard suite
  for (const j of ci) {
    if (!j.needs.includes('gate-and-tests')) {
      bad('the publish job "' + j.name + '" does not need gate-and-tests - it could publish a build the guards rejected');
    } else ok('the publish job "' + j.name + '" waits for gate-and-tests');
  }

  // 4) every publisher is push-to-main only
  for (const j of ci) {
    const cond = j.if; // the quotes matter: the condition quotes 'push'
    const okPush = /github\.event_name\s*==\s*['"]push['"]/.test(cond);
    const okBranch = /refs\/heads\/main/.test(cond);
    if (!okPush || !okBranch) {
      bad('the publish job "' + j.name + '" is not restricted to push-to-main (if: ' + (j.if.trim() || 'none') + ')');
    } else ok('the publish job "' + j.name + '" publishes only on push-to-main');
  }

  // 5) the legacy workflow publishes nothing to production
  if (legacy.length) {
    bad('ci-cd.yml still publishes to production (' + legacy.map((j) => j.name + ': ' + j.targets.join(',')).join(' | ') + ') - there must be ONE writer');
  } else ok('ci-cd.yml publishes nothing - the push CI is the only writer');

  // 5b) the publish jobs must not OVERLAP with each other or with a second
  //     run of themselves. The checks above can only see two jobs in ONE
  //     file; two pushes in quick succession are two RUNS of the same job,
  //     and without a concurrency group they deploy at the same moment -
  //     two writers for the same site, and a rules deploy that can roll the
  //     security surface back to an older commit.
  const publishJobList = ci;
  const groups = new Set();
  for (const j of publishJobList) {
    const c = j.concurrency;
    if (!c || !c.group) {
      bad('the publish job "' + j.name + '" has no concurrency group - two runs could publish at the same time');
      continue;
    }
    groups.add(c.group);
    if (String(c['cancel-in-progress']).toLowerCase() === 'true') {
      bad('the publish job "' + j.name + '" cancels an in-progress publish - a killed deploy leaves a half-published site');
    } else {
      ok('the publish job "' + j.name + '" queues behind the group "' + c.group + '" (never cancels a live publish)');
    }
  }
  if (groups.size > 1) {
    bad('the publish jobs use ' + groups.size + ' different concurrency groups (' + [...groups].join(', ') + ') - they can still publish at the same time');
  } else if (groups.size === 1) {
    ok('every publish job shares the one concurrency group "' + [...groups][0] + '"');
  }

  // 6) the customer app is covered (the surface that silently went manual)
  if (sites.includes('menu') && ci.some((j) => j.targets.includes('menu'))) ok('the customer app (menu) is published by CI');
  else bad('the customer app (menu) is NOT published by CI');

  // 7) a published site's stamp must stay OBSERVABLE.
  //    Now that CI publishes every site on every push, the version.json stamp
  //    changes constantly, and the cross-site "Update app" popup
  //    (shared/app-update.js) is the only thing that tells a user their
  //    cached shell is stale. If a site's Service Worker caches
  //    /version.json, the popup compares against a stale stamp and never
  //    fires - and a returning user silently runs the old app for ever.
  //    The Admin SW already had this tripwire; the customer app and the
  //    rider app did not.
  const SW_SOURCES = {
    admin: 'Admin/sw.js',
    menu: 'menu/sw.js',
    rider: 'rider-app/public/sw.js',
  };
  let swCovered = 0;
  for (const [site, rel] of Object.entries(SW_SOURCES)) {
    const abs = path.join(swRoot(), rel);
    if (!fs.existsSync(abs)) { bad('the ' + site + ' Service Worker source (' + rel + ') is missing'); continue; }
    swCovered++;
    const sw = fs.readFileSync(abs, 'utf8');
    const precache = (sw.match(/ASSETS(?:_TO_CACHE)?\s*=\s*\[([\s\S]*?)\]/) || [])[1] || '';
    if (/version\.json/.test(precache)) {
      bad('the ' + site + ' Service Worker precaches version.json - the Update-app prompt would never fire');
    } else if (!/endsWith\(\s*['"]\/version\.json['"]\s*\)/.test(sw)) {
      bad('the ' + site + ' Service Worker has no explicit /version.json bypass - a stale stamp would hide the Update-app prompt');
    } else {
      ok('the ' + site + ' Service Worker never caches version.json (the Update-app prompt stays honest)');
    }
  }
  if (swCovered < 3) bad('only ' + swCovered + ' Service Worker(s) were checked - the map has gone stale');
}

// ── self-test: the guard must fail on the shapes it exists to catch ───────
function selfTest() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-publish-selftest-'));
  const ciCopy = path.join(tmp, 'ci.yml');
  const legacyCopy = path.join(tmp, 'ci-cd.yml');
  const fbCopy = path.join(tmp, 'firebase.json');
  const real = fs.readFileSync(ciPath(), 'utf8');
  const realLegacy = fs.readFileSync(legacyPath(), 'utf8');
  const realFb = fs.readFileSync(firebasePath(), 'utf8');

  const cases = [
    {
      name: 'a site with no publisher (menu removed from ci.yml)',
      ci: real.replace(/hosting:menu[, ]?/g, '').replace(/hosting:website[, ]?/g, 'hosting:website '),
      legacy: realLegacy,
      wantFail: true,
    },
    {
      // The asset host has NO custom domain, so the old "a target with a
      // domain is a site" rule left it outside the guard entirely - and it
      // serves the WhatsApp greeting image the live pizza outlet points at.
      name: 'the asset host has no publisher (assets removed from ci.yml)',
      ci: real.replace(/hosting:assets[, ]?/g, ''),
      legacy: realLegacy,
      wantFail: true,
    },
    {
      name: 'a second publisher for the same site (the legacy workflow publishes admin too)',
      ci: real,
      legacy: realLegacy + [
        '',
        '  deploy-legacy:',
        '    name: Deploy Legacy',
        '    runs-on: ubuntu-latest',
        '    needs: gate-and-tests',
        "    if: github.event_name == 'push' && github.ref == 'refs/heads/main'",
        '    steps:',
        '      - run: npx -y firebase-tools deploy --only hosting:admin --project x --non-interactive',
        '',
      ].join('\n'),
      wantFail: true,
    },
    {
      name: 'a publisher that skips the guard suite',
      ci: real.replace(/needs: gate-and-tests/g, 'needs: lint'),
      legacy: realLegacy,
      wantFail: true,
    },
    {
      name: 'a publisher that is not restricted to push-to-main',
      ci: real.replace(/if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/g, 'if: always()'),
      legacy: realLegacy,
      wantFail: true,
    },
    {
      name: 'a publish job with no concurrency group (two runs could overlap)',
      // the workflow file is CRLF, so the pattern has to tolerate \r
      ci: real.replace(/^[ \t]{4}concurrency:\r?\n[ \t]{6}group: production-publish\r?\n[ \t]{6}cancel-in-progress: false\r?\n/gm, ''),
      legacy: realLegacy,
      wantFail: true,
    },
    {
      name: 'a publish job that cancels an in-progress publish',
      ci: real.replace(/cancel-in-progress: false/g, 'cancel-in-progress: true'),
      legacy: realLegacy,
      wantFail: true,
    },
    {
      name: 'two publish jobs on two different concurrency groups (they can overlap)',
      // only the FIRST group is renamed, so the two jobs end up on different
      // groups and can publish at the same time
      ci: real.replace('group: production-publish', 'group: some-other-group'),
      legacy: realLegacy,
      wantFail: true,
    },
    {
      name: 'the REAL tree (must pass)',
      ci: real,
      legacy: realLegacy,
      wantFail: false,
    },
  ];

  // A mutated copy of the Service Workers: the customer app's SW caching
  // /version.json is the regression this check exists to catch (it would
  // silently freeze every returning user's app shell).
  const swTmp = path.join(tmp, 'sw');
  const SW_SOURCES = {
    admin: 'Admin/sw.js',
    menu: 'menu/sw.js',
    rider: 'rider-app/public/sw.js',
  };
  for (const rel of Object.values(SW_SOURCES)) {
    const dest = path.join(swTmp, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(ROOT, rel), dest);
  }
  const menuSw = path.join(swTmp, SW_SOURCES.menu);
  const menuSwReal = fs.readFileSync(menuSw, 'utf8');
  fs.writeFileSync(menuSw, menuSwReal.replace(
    "if (new URL(event.request.url).pathname.endsWith('/version.json')) return; // deploy watcher: never cache",
    "// (mutation) the customer app now caches its stamp"
  ), 'utf8');
  cases.push({
    name: "the customer app's Service Worker caches version.json",
    ci: real,
    legacy: realLegacy,
    sw: swTmp,
    wantFail: true,
  });

  const savedEnv = { CI_FILE: process.env.CI_FILE, LEGACY_FILE: process.env.LEGACY_FILE, FIREBASE_FILE: process.env.FIREBASE_FILE, SW_ROOT: process.env.SW_ROOT };
  try {
    for (const c of cases) {
      // the mutations happen in a TEMP COPY - the real publish workflow is
      // never touched.
      fs.writeFileSync(ciCopy, c.ci);
      fs.writeFileSync(legacyCopy, c.legacy);
      fs.writeFileSync(fbCopy, realFb);
      process.env.CI_FILE = ciCopy;
      process.env.LEGACY_FILE = legacyCopy;
      process.env.FIREBASE_FILE = fbCopy;
      if (c.sw) process.env.SW_ROOT = c.sw; else delete process.env.SW_ROOT;

      const out = [];
      const origLog = console.log, origErr = console.error;
      console.log = (m) => out.push(String(m));
      console.error = (m) => out.push(String(m));
      // the mutated run() reports its own FAILs - they are the SIGNAL, not a
      // failure of the self-test, so the counters are isolated here.
      const before = { pass, fail };
      run();
      pass = before.pass; fail = before.fail;
      console.log = origLog; console.error = origErr;
      const failed = out.some((l) => l.startsWith('FAIL'));
      if (failed === c.wantFail) ok('self-test: ' + c.name + ' -> ' + (failed ? 'caught' : 'passed'));
      else bad('self-test: ' + c.name + ' -> ' + (failed ? 'caught' : 'passed') + ' (expected ' + (c.wantFail ? 'caught' : 'passed') + ')');
    }
  } finally {
    if (savedEnv.CI_FILE === undefined) delete process.env.CI_FILE; else process.env.CI_FILE = savedEnv.CI_FILE;
    if (savedEnv.LEGACY_FILE === undefined) delete process.env.LEGACY_FILE; else process.env.LEGACY_FILE = savedEnv.LEGACY_FILE;
    if (savedEnv.FIREBASE_FILE === undefined) delete process.env.FIREBASE_FILE; else process.env.FIREBASE_FILE = savedEnv.FIREBASE_FILE;
    if (savedEnv.SW_ROOT === undefined) delete process.env.SW_ROOT; else process.env.SW_ROOT = savedEnv.SW_ROOT;
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* best effort */ }
  }
  // the REAL files must be untouched
  if (fs.readFileSync(ciPath(), 'utf8') === real && fs.readFileSync(legacyPath(), 'utf8') === realLegacy && fs.readFileSync(firebasePath(), 'utf8') === realFb) {
    ok('self-test: the real workflow files were never modified');
  } else bad('self-test: a real workflow file was left modified');
  if (fs.readFileSync(path.join(ROOT, SW_SOURCES.menu), 'utf8') === menuSwReal) {
    ok('self-test: the real Service Worker was never modified');
  } else bad('self-test: a real Service Worker was left modified');
}

if (process.argv.includes('--self-test')) {
  console.log('--- self-test ---');
  selfTest();
} else {
  run();
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
