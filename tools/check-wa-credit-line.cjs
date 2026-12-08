// Checks the Solution Partner credit-line gate (plan P-1) in one command.
//
// What "done" means for D1 (Foodhubbie pays Meta): an extended credit line exists on the
// business portfolio, so it can be attached to each client's Messaging account with
//   POST /{creditLineId}/whatsapp_credit_sharing_and_attach?waba_currency=INR&waba_id={account}
// Until this prints a line, "Foodhubbie pays Meta" is not possible - Tech Provider status
// cannot pay for a client-owned WABA.
//
// Usage (repo root): node tools/check-wa-credit-line.cjs
// Token: WA_PERMANENT_TOKEN from the environment (preferred), else
// Credentials/WA_PERMANENT_TOKEN_NEW.txt; read, never printed.
// Exit 0 = credit line present, 1 = no line yet, 2 = could not check.

const fs = require('fs');
const https = require('https');
const path = require('path');

const ROOT = path.join(__dirname, '..');
// Foodhubbie business portfolio (verified 2026-12-08). Not a secret; never hard-code a WABA.
const BUSINESS = '1544720177433286';
// Must match GRAPH_VERSION in shared/whatsapp-config.js.
const GRAPH = 'v21.0';

function readToken() {
  const env = (process.env.WA_PERMANENT_TOKEN || '').trim();
  if (env) return env;
  try {
    return fs
      .readFileSync(path.join(ROOT, 'Credentials', 'WA_PERMANENT_TOKEN_NEW.txt'), 'utf8')
      .trim();
  } catch {
    return '';
  }
}

function get(pathname, token) {
  const url = new URL(`https://graph.facebook.com/${GRAPH}/${pathname}`);
  return new Promise((resolve) => {
    https
      .get(url, { headers: { Authorization: `Bearer ${token}` } }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          let json = null;
          try {
            json = JSON.parse(body);
          } catch {}
          resolve({ status: res.statusCode, json, body });
        });
      })
      .on('error', (e) => resolve({ status: 0, json: null, body: e.message }));
  });
}

function explain(r) {
  const err = r.json && r.json.error;
  if (err) return `Graph ${r.status} - ${err.message} (code ${err.code}${err.error_subcode ? '/' + err.error_subcode : ''})`;
  return r.status ? `HTTP ${r.status}` : r.body;
}

(async () => {
  const token = readToken();
  if (!token) {
    console.log('NO TOKEN - set WA_PERMANENT_TOKEN or place Credentials/WA_PERMANENT_TOKEN_NEW.txt');
    process.exit(2);
  }

  const business = await get(`${BUSINESS}?fields=id,name,verification_status`, token);
  if (business.status !== 200) {
    console.log(`business ${BUSINESS}: ${explain(business)}`);
    console.log('Cannot read the portfolio with this token - it does not own it. Exit 2.');
    process.exit(2);
  }
  console.log(`business ${BUSINESS}: "${business.json.name}" - verification ${business.json.verification_status}`);

  const credits = await get(`${BUSINESS}/extendedcredits`, token);
  if (credits.status !== 200) {
    console.log(`extendedcredits: ${explain(credits)} - exit 2.`);
    process.exit(2);
  }

  const lines = (credits.json && credits.json.data) || [];
  if (!lines.length) {
    console.log('extendedcredits: none. Solution Partner status + the line are still the external gate.');
    console.log('Next: Meta Business Partner application -> Solution Partner -> line on this portfolio ->');
    console.log('business Visa/Mastercard as settlement (UPI is excluded for credit-line accounts).');
    process.exit(1);
  }

  for (const l of lines) {
    console.log(
      `extendedcredits: ${l.id} - currency ${l.currency || '?'}, ` +
        `total ${l.total_credit_available ?? '?'}, remaining ${l.remaining_credit ?? '?'}`,
    );
  }
  console.log('Gate open. Record creditLineId, then prove one attach on a real client-owned account');
  console.log('(never the Foodhubbie test WABA - a line cannot be changed after attach).');
  process.exit(0);
})();
