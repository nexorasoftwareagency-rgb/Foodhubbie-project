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

// ── §2.2 Embedded Signup v5 envelope ────────────────────────────────────────
// The old client looked for `data.wa_embedded_signup` + a top-level `status`.
// Meta v4/v5 send `{ type:'WA_EMBEDDED_SIGNUP', event:…, data:{…} }`, possibly
// as a JSON string, before or after the FB.login callback — so the capture
// parser is the single place that knows the shape.
const esShared = strip(read('shared/embedded-signup.js'));
const esSharedCode = code(esShared);
const supremeLinkCode = code(supremeLink);
const tenantWa = strip(read('FIREBASE_SERVER_MIGRATION/functions/src/api/tenantWhatsapp.ts'));
const tenantWaCode = code(tenantWa);

ok(/import \{ parseSignupEnvelope, signupExtras, isFinishEvent \} from '\/shared\/embedded-signup\.js';/.test(supremeLink),
   'supreme: imports the shared v5 envelope parser');
ok(/extras: signupExtras\(\)/.test(supremeLink),
   'supreme: the popup is launched with the shared v5 extras');
ok(!/sessionInfoVersion/.test(supremeLinkCode),
   'supreme: no sessionInfoVersion (v5 ignores it — always session info v5)');
ok(!/featureType/.test(supremeLinkCode),
   'supreme: no featureType (v5 selects products from the Login-for-Business config; Business App onboarding is on by default)');
ok(!/data\.wa_embedded_signup/.test(supremeLink),
   'supreme: the legacy `data.wa_embedded_signup` shape is no longer read here (the parser owns every shape)');
ok(/parseSignupEnvelope\(event\.data\)/.test(supremeLink),
   'supreme: the message handler parses through the shared parser');
ok(/await waitForCapture\(CAPTURE_TIMEOUT_MS\)/.test(supremeLink),
   'supreme: the session-info capture is AWAITED (it can arrive after the login callback)');
ok(/isOnBizApp: isOnBizApp === true,/.test(supremeLink),
   'supreme: the coexistence flag is sent to the exchange route');

ok(/export function parseSignupEnvelope\(raw\)/.test(esShared),
   'es: the envelope parser is exported');
ok(/outer\.type === 'WA_EMBEDDED_SIGNUP'/.test(esShared),
   'es: the parser keys off Meta\'s `type: WA_EMBEDDED_SIGNUP`');
ok(/JSON\.parse\(s\)/.test(esShared),
   'es: a JSON-STRING payload is parsed (Meta may post the message as a string)');
ok(/data\.messaging_account_ids/.test(esShared) && /ids\[0\] \|\| str\(data\.waba_id\)/.test(esShared),
   'es: the WABA id = messaging_account_ids[0] with the legacy waba_id alias');
ok(/data\.is_on_biz_app === true/.test(esShared),
   'es: the coexistence flag is read from is_on_biz_app');
ok(/COEXISTENCE_FINISH: 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING'/.test(esSharedCode),
   'es: the coexistence finish event is understood');
const extrasFn = (esSharedCode.match(/export function signupExtras\(\)\s*\{[\s\S]*?\n\}/) || [''])[0];
ok(extrasFn !== '' && !/sessionInfoVersion/.test(extrasFn) && !/featureType/.test(extrasFn),
   'es: the extras carry no sessionInfoVersion');

ok(/const \{ bid, oid, code, wabaId, phoneNumberId, isOnBizApp \} = body \|\| \{\};/.test(tenantWa),
   'fn: the exchange route accepts the v5 payload (isOnBizApp included)');
ok(/if \(!isOnBizApp\) \{/.test(tenantWa),
   'fn: phone-number registration is SKIPPED for a coexistence number');
ok(/registerNumber\(phoneNumberId, pin, \{ token: userToken \}\)/.test(tenantWa),
   'fn: registration uses the tenant\'s own token');
ok(/waAuth\/\$\{bid\}\/\$\{oid\}/.test(tenantWa),
   'fn: the tenant token is stored in the server-only waAuth node');
ok(/tokenOwner: 'tenant',/.test(tenantWa),
   'fn: the link records tokenOwner=tenant');
ok(!/v4 exchange requires wabaId and phoneNumberId/.test(tenantWa),
   'fn: the stale "v4 exchange" 400 is gone');
ok(/Embedded Signup did not return a WhatsApp number/.test(tenantWa),
   'fn: a missing number id is a clear, actionable 400');

// ── Behaviour: the shared config + loader really work ──────────────────────
(async () => {
  const cfg = await import(pathToFileURL(path.join(ROOT, 'shared', 'whatsapp-config.js')).href);
  ok(/^\d{10,20}$/.test(cfg.META_APP_ID), 'config: META_APP_ID is a numeric app id');
  ok(/^\d{10,25}$/.test(cfg.META_CONFIG_ID), 'config: META_CONFIG_ID is a numeric config id');
  ok(/^v\d+\.\d+$/.test(cfg.GRAPH_VERSION), 'config: GRAPH_VERSION is vN.N');
  ok(cfg.ES_VERSION === 'v5', 'config: Embedded Signup ships v5 (coexistence)');
  ok(cfg.GRAPH_BASE === 'https://graph.facebook.com/' + cfg.GRAPH_VERSION,
     'config: GRAPH_BASE follows GRAPH_VERSION');

  // ── Behaviour: the v5 envelope parser really understands Meta's shapes ──
  const es = await import(pathToFileURL(path.join(ROOT, 'shared', 'embedded-signup.js')).href);
  const v5Finish = {
    data: {
      phone_number_id: '111',
      is_on_biz_app: true,
      messaging_account_ids: ['222'],
      primary_waac_ids: [],
      business_id: '333',
    },
    type: 'WA_EMBEDDED_SIGNUP',
    event: 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING',
  };
  const parsed = es.parseSignupEnvelope(v5Finish);
  ok(parsed && parsed.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING',
     'es: the coexistence finish event parses');
  ok(parsed && parsed.phoneNumberId === '111', 'es: phone_number_id is captured');
  ok(parsed && parsed.wabaId === '222', 'es: messaging_account_ids[0] is the waba id');
  ok(parsed && parsed.isOnBizApp === true, 'es: is_on_biz_app is captured');
  ok(parsed && parsed.businessId === '333', 'es: business_id is captured');
  ok(es.isFinishEvent('FINISH') && es.isFinishEvent('FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') &&
     !es.isFinishEvent('CANCEL'),
     'es: only the two finish events count as a completed signup');
  const asString = es.parseSignupEnvelope(JSON.stringify(v5Finish));
  ok(asString && asString.wabaId === '222' && asString.phoneNumberId === '111',
     'es: the same payload parses when Meta posts it as a JSON STRING');
  const legacy = es.parseSignupEnvelope({
    type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH', data: { phone_number_id: '111', waba_id: '999' },
  });
  ok(legacy && legacy.wabaId === '999', 'es: the legacy waba_id alias still resolves');
  ok(es.parseSignupEnvelope({ type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH', data: { phone_number_id: '111', is_on_biz_app: false } }).isOnBizApp === false,
     'es: a non-Business-App number is NOT flagged as coexistence');
  ok(es.parseSignupEnvelope({ hello: 'world' }) === null &&
     es.parseSignupEnvelope('not json') === null &&
     es.parseSignupEnvelope(null) === null,
     'es: a non-signup message is ignored (never mistaken for a capture)');
  const cancelled = es.parseSignupEnvelope({ type: 'WA_EMBEDDED_SIGNUP', event: 'CANCEL', data: {} });
  ok(cancelled && cancelled.event === 'CANCEL' && !es.isFinishEvent(cancelled.event),
     'es: a cancel is reported as a cancel');
  const extras = es.signupExtras();
  ok(extras.version === 'v5' && !('sessionInfoVersion' in extras) && !('featureType' in extras),
     'es: the launch extras are exactly what Meta documents for v5');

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
