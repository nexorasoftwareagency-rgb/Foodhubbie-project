/**
 * BigQuery billing-export readiness check (read-only).
 *
 *   node tools/check-billing-export.cjs
 *
 * Why this exists: enabling the Cloud Billing → BigQuery export is a
 * console-only setting (there is no public API — the billingDataExports route
 * 404s), so the click cannot be automated or verified from `firebase deploy`.
 * This script is how we prove the click landed, without opening the console:
 *
 *   Cloud Billing adds `billing-export-bigquery@system.gserviceaccount.com` as an
 *   OWNER of the dataset the moment an export is saved. That ACL entry is the
 *   definitive signal — a dataset can exist for days and still never have been
 *   attached to an export.
 *
 * Credentials: the owner's `firebase login` refresh token (the Firebase CLI
 * config). The admin SDK service account has no Cloud Billing or BigQuery IAM,
 * so it cannot answer any of this. Run it on the dev machine only.
 *
 * Exit codes: 0 = export attached, 1 = not attached yet, 2 = could not check.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

const PROJECT = process.env.FH_PROJECT || 'foodhubbie-10';
const DATASET = process.env.FH_DATASET || 'billing_export_us';
const BILLING = process.env.FH_BILLING || '015AD6-4B5D4F-657177';
// gcp_billing_export_v1_<billing account id with dashes -> underscores>
const TABLE = `gcp_billing_export_v1_${BILLING.replace(/-/g, '_')}`;
const EXPORT_SA = 'billing-export-bigquery@system.gserviceaccount.com';
const REPORT_DAYS = 30;
const MAX_BYTES_BILLED = '134217728';

function cliRefreshToken() {
    const p = path.join(os.homedir(), '.config', 'configstore', 'firebase-tools.json');
    if (!fs.existsSync(p)) throw new Error(`Firebase CLI config not found at ${p} — run "firebase login" first`);
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    const token = j.tokens && j.tokens.refresh_token;
    if (!token) throw new Error('No refresh token in the Firebase CLI config — run "firebase login"');
    return token;
}

async function accessToken() {
    const body = new URLSearchParams({
        // The public firebase-tools OAuth client — same one `firebase login` used.
        client_id: '563584335869-fgrhgmd47bqnekij5i8b5pr03ho849e6.apps.googleusercontent.com',
        client_secret: 'j9iVZfS8kkCEFUPaAeJV0sAi',
        refresh_token: cliRefreshToken(),
        grant_type: 'refresh_token'
    });
    const r = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body
    });
    const j = await r.json();
    if (!r.ok) throw new Error('Token refresh failed: ' + JSON.stringify(j).slice(0, 200));
    return j.access_token;
}

async function api(token, url, method = 'GET', payload) {
    const r = await fetch(url, {
        method,
        headers: { Authorization: 'Bearer ' + token, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
        body: payload ? JSON.stringify(payload) : undefined
    });
    return { status: r.status, body: await r.json().catch(() => null) };
}

const money = (n, currency) => Number(n).toLocaleString('en-IN', { style: 'currency', currency });

async function readCostRows(token, location) {
    const queriesUrl = `https://bigquery.googleapis.com/bigquery/v2/projects/${PROJECT}/queries`;
    const first = await api(token, queriesUrl, 'POST', {
        location,
        useLegacySql: false,
        maximumBytesBilled: MAX_BYTES_BILLED,
        maxResults: 1000,
        query: `
            WITH usage_rows AS (
                SELECT DATE(usage_start_time, 'Asia/Kolkata') AS day,
                       service.description AS service, sku.description AS sku, currency,
                       CAST(cost AS NUMERIC) AS gross,
                       IFNULL((SELECT SUM(CAST(c.amount AS NUMERIC)) FROM UNNEST(credits) AS c), 0) AS credits
                FROM \`${PROJECT}.${DATASET}.${TABLE}\`
                WHERE project.id = @project AND cost_type = 'regular'
                  AND usage_start_time >= TIMESTAMP(DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL ${REPORT_DAYS} DAY), 'Asia/Kolkata')
                  AND usage_start_time < TIMESTAMP(CURRENT_DATE('Asia/Kolkata'), 'Asia/Kolkata')
            )
            SELECT IF(GROUPING(day) = 0, 'day', IF(GROUPING(service) = 0, 'sku', 'total')) AS period,
                   day, service, sku, currency, SUM(gross) AS gross, SUM(credits) AS credits,
                   SUM(gross) + SUM(credits) AS net, COUNT(*) AS billing_rows
            FROM usage_rows
            GROUP BY GROUPING SETS ((day, currency), (service, sku, currency), (currency))
            ORDER BY period, day DESC, net DESC`,
        parameterMode: 'NAMED',
        queryParameters: [{ name: 'project', parameterType: { type: 'STRING' }, parameterValue: { value: PROJECT } }],
    });
    if (first.status !== 200) throw new Error(`Cost query failed: HTTP ${first.status} ${first.body?.error?.message || ''}`);
    let current = first.body;
    const result = [];
    const job = current.jobReference;
    for (let attempt = 0; attempt < 12; attempt++) {
        if (current.jobComplete) {
            result.push(...(current.rows || []));
            if (!current.pageToken) return result;
        }
        const params = new URLSearchParams({ location, maxResults: '1000', timeoutMs: '4000' });
        if (current.pageToken) params.set('pageToken', current.pageToken);
        const next = await api(token, `${queriesUrl}/${encodeURIComponent(job.jobId)}?${params}`);
        if (next.status !== 200) throw new Error(`Could not read cost query results: HTTP ${next.status}`);
        current = next.body;
    }
    throw new Error('Cost query results could not be read in time. Run the report again.');
}

(async () => {
    const token = await accessToken();

    const acct = await api(token, `https://cloudbilling.googleapis.com/v1/billingAccounts/${BILLING}`);
    if (acct.status !== 200) {
        console.error(`  cannot read billing account ${BILLING}: HTTP ${acct.status}`);
        process.exit(2);
    }
    console.log(`billing account  ${acct.body.displayName} (${BILLING})  ${acct.body.currencyCode}  open=${acct.body.open}`);

    const ds = await api(token, `https://bigquery.googleapis.com/bigquery/v2/projects/${PROJECT}/datasets/${DATASET}`);
    if (ds.status === 404) {
        console.error(`  dataset ${PROJECT}.${DATASET} does not exist — create it first (US multi-region for backfill)`);
        process.exit(2);
    }
    if (ds.status !== 200) {
        console.error(`  cannot read dataset: HTTP ${ds.status}`);
        process.exit(2);
    }

    const sa = (ds.body.access || []).find((a) => String(a.userByEmail || '').includes('billing-export-bigquery'));
    console.log(`dataset          ${PROJECT}.${DATASET}  location=${ds.body.location}`);
    console.log(`export attached  ${sa ? 'YES — ' + EXPORT_SA + ' is ' + sa.role : 'NO — the export has never been saved'}`);

    const tables = await api(token, `https://bigquery.googleapis.com/bigquery/v2/projects/${PROJECT}/datasets/${DATASET}/tables`);
    if (tables.status !== 200) throw new Error(`Cannot list billing export tables: HTTP ${tables.status}`);
    const names = (tables.body && tables.body.tables || []).map((t) => t.tableReference.tableId);
    console.log(`tables           ${names.length ? names.join(', ') : '(none yet)'}`);

    if (!names.includes(TABLE)) {
        console.log(`\nexpected table   ${TABLE}  (appears a few hours after Save)`);
        if (sa) console.log('export is wired — data is still propagating. Re-run later.');
        else console.log('nothing to query: enable the export in the console (see FIREBASE_SERVER_MIGRATION/21_BILLING_EXPORT.md)');
        process.exit(sa ? 0 : 1);
    }

    const meta = await api(token, `https://bigquery.googleapis.com/bigquery/v2/projects/${PROJECT}/datasets/${DATASET}/tables/${TABLE}`);
    console.log(`rows             ${meta.body.numRows}   bytes=${meta.body.numBytes}`);

    if (meta.status !== 200) throw new Error(`Cannot read billing export table: HTTP ${meta.status}`);
    const rows = await readCostRows(token, ds.body.location);
    console.log(`\nCloud usage for ${PROJECT}, last ${REPORT_DAYS} complete days (IST)`);
    if (!rows.length) console.log('  No exported usage records for the period yet.');
    for (const row of rows) {
        const [period, day, service, sku, currency, gross, credits, net, count] = row.f.map((cell) => cell.v);
        const name = period === 'total' ? 'TOTAL' : period === 'day' ? day : `${service} / ${sku}`;
        console.log(`  ${name}: ${money(net, currency)} net (${money(gross, currency)} usage, ${money(credits, currency)} credits, ${count} lines)`);
    }

    process.exit(0);
})().catch((e) => {
    console.error('CHECK FAILED —', e.message);
    process.exit(2);
});
