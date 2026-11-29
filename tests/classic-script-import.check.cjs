// Scan every HTML page for a STATIC import inside a CLASSIC script.
// A classic <script> cannot contain `import x from '...'`: it is a parse error
// that kills the WHOLE block (found live: the public signup page was dead).
const fs = require('fs');
const path = require('path');

const ROOTS = ['website', 'Admin', 'SupremeAdmin', 'menu', 'rider-app/public'];
const SKIP = new Set(['node_modules', 'dist', '.git', 'vendor', 'PLAN', 'FIREBASE_SERVER_MIGRATION']);
let bad = 0;

function walk(dir, out = []) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return out; }
  for (const e of ents) {
    if (SKIP.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.html?$/i.test(e.name) || e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

const files = [];
for (const r of ROOTS) if (fs.existsSync(r)) walk(r, files);

for (const f of files) {
  const src = fs.readFileSync(f, 'utf8');
  if (f.endsWith('.js')) {
    // a .js file loaded as a classic script (no <script type=module>) must not
    // use static imports; check how the HTML loads it.
    continue;
  }
  // walk the <script> blocks
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(src))) {
    const attrs = m[1] || '';
    const body = m[2] || '';
    const isModule = /type\s*=\s*["']module["']/i.test(attrs);
    const isSrc = /\bsrc\s*=/i.test(attrs);
    if (isModule || isSrc) continue;
    const lines = body.split(/\r?\n/);
    lines.forEach((ln, i) => {
      if (/^\s*import\s+[^;]*\s+from\s+['"]/.test(ln) || /^\s*export\s+(default|const|function|\{)/.test(ln)) {
        console.log(`FAIL  ${f}:${i + 1}  classic <script> with a static module statement: ${ln.trim().slice(0, 90)}`);
        bad++;
      }
    });
  }
}

// .js files referenced by a classic <script src=...> must not use static imports
for (const f of files.filter(x => x.endsWith('.html'))) {
  const src = fs.readFileSync(f, 'utf8');
  const re = /<script\b([^>]*)src\s*=\s*["']([^"']+)["']([^>]*)>/gi;
  let m;
  while ((m = re.exec(src))) {
    const attrs = (m[1] || '') + (m[3] || '');
    if (/type\s*=\s*["']module["']/i.test(attrs)) continue;
    const rel = m[2];
    if (/^https?:/i.test(rel)) continue;
    const target = path.resolve(path.dirname(f), rel.split('?')[0]);
    if (!fs.existsSync(target)) continue;
    const body = fs.readFileSync(target, 'utf8');
    const bad2 = body.split(/\r?\n/).findIndex(ln => /^\s*import\s+[^;]*\s+from\s+['"]/.test(ln) || /^\s*export\s+(default|const|function|\{)/.test(ln));
    if (bad2 >= 0) {
      console.log(`FAIL  ${f} loads ${rel} as a CLASSIC script but that file has a static import on line ${bad2 + 1}`);
      bad++;
    }
  }
}

console.log(bad ? `\n${bad} broken classic script(s)` : '\nno static import in any classic script');
process.exit(bad ? 1 : 0);
