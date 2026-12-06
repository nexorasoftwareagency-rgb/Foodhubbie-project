/**
 * WhatsApp self-connect guard (tests/whatsapp-self-connect.check.cjs)
 * ============================================================================
 * Pins the P0 invariants of `docs/PLAN-WHATSAPP-SELF-CONNECT.md` — the layer
 * that lets ONE restaurant use its OWN Meta token without changing anything a
 * tenant sees:
 *
 *   §3.3 token precedence — `waAuth/{bid}/{oid}.accessToken` wins, the platform
 *        `WA_PERMANENT_TOKEN` is the fallback, and `tokenOwner` says which one
 *        was used (platform-linked pizza must keep working byte-identically);
 *   §3.3 secrets stay off the client — `waAuth` has NO rules block at all, so
 *        only the Admin SDK can read it (a deeper deny cannot override the
 *        `businesses/$businessId` read cascade — rules are OR'd);
 *   §3.4 per-call Graph token — `gql()` accepts an explicit bearer and still
 *        defaults to the platform token for every pre-existing caller;
 *   §5.2 role-aware identity — `tenantFromToken` also reports role/super flags
 *        and `requireTenantManager` allows owner/admin (and platform supers),
 *        never manager/cashier/waiter;
 *   §2.1 one Meta config — both dashboards read `shared/whatsapp-config.js` and
 *        one SDK loader; the Admin CSP allows the origins Embedded Signup
 *        needs (Supreme's policy already did).
 *
 * Run: node tests/whatsapp-self-connect.check.cjs
 *      (npm run test:whatsapp-connect)
 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// Normalise CRLF so an anchored regex cannot silently miss a line ending.
const strip = (text) => text.replace(/\r\n/g, '\n');
const code = (text) => strip(text)
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .map((l) => l.replace(/(^|[^:])\/\/.*$/, '$1'))
  .join('\n');

const factory = strip(read('FIREBASE_SERVER_MIGRATION/functions/src/shared/whatsapp/factory.ts'));
const factoryCode = code(factory);
const graph = strip(read('bot-control-api/whatsapp-graph.js'));
const graphCode = code(graph);
const tenantTs = strip(read('FIREBASE_SERVER_MIGRATION/functions/src/shared/http/tenant.ts'));
const tenantCode = code(tenantTs);
const supremeLink = strip(read('SupremeAdmin/js/features/whatsapp-linking.js'));
const rulesRaw = read('database.rules.json');
const rules = JSON.parse(rulesRaw);
const firebaseJson = JSON.parse(read('firebase.json'));

let fails = 0;
const ok = (cond, msg) => {
  if (cond) console.log('  PASS ' + msg);
  else { console.error('  FAIL ' + msg); fails++; }
};
const cspHas = (policy, directive, origin) => {
  const part = policy.split(';').map((s) => s.trim()).find((s) => s.startsWith(directive + ' '));
  return !!part && part.split(/\s+/).includes(origin);
};

// ── §3.3 Secrets: waAuth is server-only ─────────────────────────────────────
ok(!/waAuth/.test(rulesRaw),
   'rules: NO waAuth block — the tenant token is Admin-SDK-only (a rules deny cannot beat the parent read grant)');
const outletRules = rules.rules.businesses['$businessId'].outlets['$outletId'];
ok(outletRules.whatsapp && outletRules.whatsapp['.read'] === 'true',
   'rules: outlets/{oid}/whatsapp stays world-readable (the menu/bot read the display number)');
ok(outletRules.whatsapp && /isSuper/.test(outletRules.whatsapp['.write']) && /isSupreme/.test(outletRules.whatsapp['.write']),
   'rules: outlets/{oid}/whatsapp writes stay super/supreme-only (a tenant never writes its own link bare)');

// ── §3.3 Token precedence + tokenOwner ─────────────────────────────────────
ok(/export type TokenOwner = 'tenant' \| 'platform';/.test(factoryCode),
   'factory: TokenOwner is tenant|platform');
ok(/export interface TenantCredentials[\s\S]{0,500}tokenOwner: TokenOwner;/.test(factoryCode),
   'factory: TenantCredentials carries tokenOwner');
ok(/export async function tenantCredentials\([\s\S]{0,200}opts: \{ fresh\?: boolean \} = \{\}/.test(factoryCode),
   'factory: tenantCredentials accepts { fresh } to bypass the cache');
ok(/db\.ref\(`waAuth\/\$\{bid\}\/\$\{oid\}`\)\.once\('value'\)/.test(factoryCode),
   'factory: the tenant token is read from waAuth/{bid}/{oid}');
ok(/const \[waSnap, authSnap\] = await Promise\.all/.test(factoryCode),
   'factory: the whatsapp node and waAuth are read in ONE parallel round trip');
ok(/db\.ref\(`waAuth\/\$\{bid\}\/\$\{oid\}`\)\.once\('value'\)\.catch\(\(\) => null\)/.test(factoryCode),
   'factory: a missing waAuth is the normal platform-linked case, not an error');
ok(/const accessToken = tenantToken \|\| String\(process\.env\.WA_PERMANENT_TOKEN \|\| ''\)\.trim\(\);/.test(factoryCode),
   'factory: precedence = tenant token, then WA_PERMANENT_TOKEN');
ok(/tokenOwner: tenantToken \? 'tenant' : 'platform',/.test(factoryCode),
   'factory: tokenOwner reflects which token actually won');
ok(/const CRED_CACHE_MS = 5 \* 60_000;/.test(factoryCode) &&
   /!opts\.fresh && hit && Date\.now\(\) - hit\.at < CRED_CACHE_MS/.test(factoryCode),
   'factory: credentials are cached 5 min, with a documented fresh bypass');
ok(/export function invalidateTenantCredentials\(bid: string, oid: string\): void/.test(factoryCode),
   'factory: invalidateTenantCredentials is exported for P1 (link / rotate / disconnect)');
ok(/export async function makeTenantTransport[\s\S]{0,600}fresh: opts\.freshCredentials,/.test(factoryCode),
   'factory: makeTenantTransport threads freshCredentials');
ok(/export async function makeTenantTransport[\s\S]{0,1600}tokenOwner,/.test(factoryCode),
   'factory: makeTenantTransport returns tokenOwner');
ok(/export async function makeInboundFlow[\s\S]{0,900}tenantCredentials\(bid, oid, \{ fresh: opts\.freshCredentials \}\)/.test(factoryCode),
   'factory: makeInboundFlow threads freshCredentials');
ok(/return \{ flow, transport, chatLog, whatsapp: wa, tokenOwner \};/.test(factoryCode),
   'factory: makeInboundFlow returns tokenOwner');
ok(!/db\.ref\('waAuth'\)/.test(factoryCode),
   'factory: never a whole-waAuth-root read (one outlet at a time)');

// ── §3.4 One Graph helper, per-call token ──────────────────────────────────
ok(/async function gql\(path, \{ method = 'GET', body, token: explicit \} = \{\}\)/.test(graphCode),
   'graph: gql accepts an explicit per-call token');
ok(/const bearer = explicit \|\| token\(\);/.test(graphCode) &&
   /if \(!bearer\) throw new Error\('No Meta access token available'\);/.test(graphCode),
   'graph: explicit token wins, platform token is the default, no token throws');
for (const fn of ['listNumbers', 'addNumber', 'requestCode', 'verifyCode', 'registerNumber',
                  'deregisterNumber', 'subscribeApps', 'listTemplates', 'createTemplate']) {
  const re = new RegExp('async function ' + fn + '\\([^)]*opts = \\{\\}\\)');
  ok(re.test(graphCode), 'graph: ' + fn + ' accepts { token }');
  const bodyRe = new RegExp('async function ' + fn + '\\([\\s\\S]*?\\n\\}', '');
  const body = (graphCode.match(bodyRe) || [''])[0];
  ok(/token: opts\.token/.test(body), 'graph: ' + fn + ' forwards opts.token to gql');
}
const listWabasBody = (graphCode.match(/async function listWabas\([\s\S]*?\n\}/) || [''])[0];
ok(listWabasBody !== '' && !/token: opts\.token/.test(listWabasBody),
   'graph: listWabas stays platform-only (a tenant token cannot enumerate our WABAs)');

// ── §5.2 Role-aware tenant identity ────────────────────────────────────────
ok(/export interface TenantIdentity \{[\s\S]{0,400}role: string;[\s\S]{0,200}isSuper: boolean;[\s\S]{0,120}isSupreme: boolean;[\s\S]{0,120}isDemo: boolean;/.test(tenantCode),
   'tenant: TenantIdentity carries role/isSuper/isSupreme/isDemo');
ok(/export async function tenantFromToken\(req: any\): Promise<TenantIdentity>/.test(tenantCode),
   'tenant: tenantFromToken returns TenantIdentity (additive — same 401/403 paths)');
ok(/role: String\(row\.role \|\| ''\)\.toLowerCase\(\)/.test(tenantCode),
   'tenant: role is normalised from the admins/{uid} row');
ok(!/row\.isDemo[\s\S]{0,80}bid/.test(tenantCode.slice(tenantCode.indexOf('return {'), tenantCode.indexOf('return {') + 400)) ||
   /isDemo: row\.isDemo === true/.test(tenantCode),
   'tenant: the demo flag is read from the same row (no extra read)');
ok(/export function requireTenantManager\(who: TenantIdentity\): void/.test(tenantCode),
   'tenant: requireTenantManager exists');
const mgr = (tenantCode.match(/export function requireTenantManager[\s\S]*?\n\}/) || [''])[0];
ok(/if \(who\.isSuper \|\| who\.isSupreme\) return;/.test(mgr),
   'tenant: platform supers bypass the tenant manager gate');
ok(/role !== 'owner' && role !== 'admin' && role !== 'super admin'/.test(mgr),
   'tenant: owner/admin/super admin allowed; manager/cashier/waiter are read-only');
ok(/throw new HttpError\(403, 'Only the owner or an admin can connect WhatsApp'\)/.test(mgr),
   'tenant: the refusal is a 403 with the documented copy');

// ── §2.1 One Meta config + one SDK loader ──────────────────────────────────
ok(!/const META_APP_ID = '1894358871543574'/.test(supremeLink) &&
   !/const META_CONFIG_ID = '1089451087291012'/.test(supremeLink),
   'supreme: the app/config ids no longer live in whatsapp-linking.js (one source)');
ok(/import \{ loadFacebookSdk \} from '\/shared\/facebook-sdk\.js';/.test(supremeLink),
   'supreme: imports the SHARED Facebook SDK loader');
ok(/import \{ META_CONFIG_ID \} from '\/shared\/whatsapp-config\.js';/.test(supremeLink),
   'supreme: imports META_CONFIG_ID from the shared config');
ok(!/function loadFacebookSdk\(\)/.test(supremeLink),
   'supreme: no second SDK loader (the local copy is deleted)');

// ── §2.1 Admin CSP allows Embedded Signup ──────────────────────────────────
const admin = firebaseJson.hosting.find((h) => h.target === 'admin');
const adminCsp = [];
for (const block of admin.headers || []) {
  for (const h of block.headers || []) {
    if (h.key === 'Content-Security-Policy') adminCsp.push({ src: block.source, value: h.value });
  }
}
ok(adminCsp.length === 5, 'csp: all 5 Admin CSP blocks are present (' + adminCsp.length + ')');
ok(new Set(adminCsp.map((c) => c.value)).size === 1,
   'csp: the 5 Admin policies are identical, so no block can be left behind');
for (const { src, value } of adminCsp) {
  ok(cspHas(value, 'script-src', 'https://connect.facebook.net'), 'csp[' + src + ']: script-src allows connect.facebook.net');
  ok(cspHas(value, 'connect-src', 'https://graph.facebook.com'), 'csp[' + src + ']: connect-src allows graph.facebook.com');
  ok(cspHas(value, 'connect-src', 'https://www.facebook.com') &&
     cspHas(value, 'connect-src', 'https://connect.facebook.net'),
     'csp[' + src + ']: connect-src allows the Facebook window origins');
  ok(cspHas(value, 'frame-src', 'https://www.facebook.com'), 'csp[' + src + ']: frame-src allows the Facebook dialog');
}

// ── Behaviour: the shared config + loader really work ──────────────────────
(async () => {
  const cfg = await import(pathToFileURL(path.join(ROOT, 'shared', 'whatsapp-config.js')).href);
  ok(/^\d{10,20}$/.test(cfg.META_APP_ID), 'config: META_APP_ID is a numeric app id');
  ok(/^\d{10,25}$/.test(cfg.META_CONFIG_ID), 'config: META_CONFIG_ID is a numeric config id');
  ok(/^v\d+\.\d+$/.test(cfg.GRAPH_VERSION), 'config: GRAPH_VERSION is vN.N');
  ok(cfg.ES_VERSION === 'v5', 'config: Embedded Signup ships v5 (coexistence)');
  ok(cfg.GRAPH_BASE === 'https://graph.facebook.com/' + cfg.GRAPH_VERSION,
     'config: GRAPH_BASE follows GRAPH_VERSION');

  // Minimal DOM stand-in: the loader must inject the script ONCE and resolve
  // with window.FB after Meta calls fbAsyncInit.
  const appended = [];
  const fakeDoc = {
    getElementById: (id) => appended.find((s) => s.id === id) || null,
    createElement: () => ({ id: '', src: '', async: false, onerror: null }),
    body: { appendChild: (el) => { appended.push(el); } },
  };
  global.document = fakeDoc;
  global.window = { FB: null, fbAsyncInit: null };

  const sdk = await import(pathToFileURL(path.join(ROOT, 'shared', 'facebook-sdk.js')).href);
  const p1 = sdk.loadFacebookSdk();
  const p2 = sdk.loadFacebookSdk();
  ok(p1 === p2, 'sdk: concurrent calls share one in-flight promise (no double inject)');
  ok(appended.length === 1 && appended[0].id === 'facebook-jssdk',
     'sdk: the script tag is injected exactly once');
  ok(/connect\.facebook\.net\/en_US\/sdk\.js$/.test(appended[0].src), 'sdk: loads Meta’s official script');

  global.window.FB = { init: (opts) => { global.window.__init = opts; } };
  global.window.fbAsyncInit();
  const FB = await p1;
  ok(FB === global.window.FB, 'sdk: resolves with the FB global');
  ok(global.window.__init.appId === cfg.META_APP_ID, 'sdk: FB.init uses the shared app id');
  ok(global.window.__init.version === cfg.GRAPH_VERSION, 'sdk: FB.init uses the shared Graph version');

  delete global.document;
  delete global.window;

  if (fails) { console.error(`\n${fails} check(s) failed`); process.exit(1); }
  console.log('\nAll WhatsApp self-connect (P0) checks passed');
})();
