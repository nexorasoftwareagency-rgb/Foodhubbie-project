// Build the public restaurant pages for `foodhubbie.in/{outlet-slug}`.
//
//   node tools/build-outlet-sites.cjs            # write the pages
//   node tools/build-outlet-sites.cjs --deploy   # same, but NEVER block a website deploy on a missing credential
//
// WHY THIS EXISTS
// ---------------
// A restaurant that has no domain of its own still needs a business website: the
// URL goes into its WhatsApp Business App profile, and a Meta / BSP reviewer opens
// it and checks the name, address, phone, hours and menu against the business
// documents. The page is the SAME HTML the customer app shows - it is rendered by
// the one pure renderer in `shared/restaurant-site.js`, so the page can never
// drift from the tenant's own data.
//
// The pages are written into the website publish root as `<slug>.html`; Firebase
// Hosting's `cleanUrls` serves them at `/<slug>` with a real 200 (no redirect, no
// JavaScript shell). Every generated page carries
//   <meta name="fh:generated" content="outlet-site">
// so this tool can find (and clean up) the pages it wrote, and so a human can
// tell a generated page from a hand-written marketing page.
//
// READ-ONLY: it reads the registry and one outlet's public rows and writes NOTHING
// to the database.

'use strict';

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..');
const SITE_DIR = path.join(ROOT, 'website');
const MARKER = '<meta name="fh:generated" content="outlet-site">';
const DEPLOY_MODE = process.argv.includes('--deploy');

function loadAdmin() {
    // The owner tool uses the repo's own service account; CI uses the
    // FIREBASE_SERVICE_ACCOUNT secret through GOOGLE_APPLICATION_CREDENTIALS.
    try {
        return require(path.join(ROOT, 'bot', 'node_modules', 'firebase-admin'));
    } catch {
        return require('firebase-admin');
    }
}

function credentialFor(admin) {
    const envPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    if (envPath && fs.existsSync(envPath)) {
        return { credential: admin.credential.applicationDefault(), source: envPath };
    }
    const local = path.join(ROOT, 'bot', 'service-account.json');
    if (fs.existsSync(local)) {
        return { credential: admin.credential.cert(JSON.parse(fs.readFileSync(local, 'utf8'))), source: local };
    }
    return null;
}

(async () => {
    const admin = loadAdmin();
    const cred = credentialFor(admin);
    if (!cred) {
        const msg = '[outlet-sites] no database credentials (GOOGLE_APPLICATION_CREDENTIALS or bot/service-account.json)';
        if (DEPLOY_MODE) {
            // A website deploy must NEVER be blocked by this optional step: the
            // committed pages are published as they are.
            console.warn(`${msg} - keeping the committed pages, skipping the refresh`);
            return;
        }
        console.error(`${msg} - cannot build the restaurant pages`);
        process.exit(1);
    }

    const site = await import(pathToFileURL(path.join(ROOT, 'shared', 'restaurant-site.js')).href);

    const dbUrl = process.env.FIREBASE_DATABASE_URL
        || 'https://foodhubbie-10-default-rtdb.firebaseio.com';
    admin.initializeApp({ ...cred, databaseURL: dbUrl });
    const db = admin.database();

    const idx = (await db.ref('outletIndex').get()).val() || {};
    const reg = site.buildRegistry(idx);

    // The marketing pages of the site are hand-written; a restaurant must never
    // take one of their paths (a restaurant named "pricing" would otherwise
    // overwrite the pricing page).
    const handWritten = new Set(
        fs.readdirSync(SITE_DIR)
            .filter((f) => f.endsWith('.html'))
            .filter((f) => {
                try {
                    return !fs.readFileSync(path.join(SITE_DIR, f), 'utf8').includes(MARKER);
                } catch {
                    return true;
                }
            })
            .map((f) => f.replace(/\.html$/, '')),
    );

    // file name -> html. Both the canonical slug and its compact alias are here,
    // so the cleanup below knows exactly which pages must exist.
    const expected = new Map();
    const skipped = [];

    for (const [slug, entry] of reg.canonical) {
        if (handWritten.has(slug)) {
            skipped.push(`${entry.oid} -> /${slug} (the path belongs to a hand-written site page)`);
            continue;
        }
        const base = `businesses/${entry.bid}/outlets/${entry.oid}`;
        const [store, cats, dishes] = await Promise.all([
            db.ref(`${base}/settings/Store`).get(),
            db.ref(`${base}/categories`).get(),
            db.ref(`${base}/dishes`).get(),
        ]);
        const menu = site.buildMenu(cats.val() || {}, dishes.val() || {});
        const html = site.renderPage(entry, store.val() || {}, menu, slug);
        const count = menu.reduce((n, g) => n + g.dishes.length, 0);
        expected.set(`${slug}.html`, html);
        console.log(`[outlet-sites]   /${slug}  (${entry.oid}, ${count} dishes)`);
    }

    for (const [alias, entry] of reg.alias) {
        if (handWritten.has(alias) || expected.has(`${alias}.html`)) continue;
        const canonicalHtml = expected.get(`${entry.slug}.html`);
        if (!canonicalHtml) continue;
        expected.set(`${alias}.html`, canonicalHtml);
        console.log(`[outlet-sites]   /${alias}  (alias of /${entry.slug})`);
    }

    for (const [file, html] of expected) {
        fs.writeFileSync(path.join(SITE_DIR, file), html, 'utf8');
    }

    // The restaurant sitemap is written from the same registry, so a new tenant
    // is listed as soon as the site is published.
    const sitemap = site.renderSitemap(
        Array.from(reg.canonical.values())
            .filter((e) => !handWritten.has(e.slug) && expected.has(`${e.slug}.html`))
            .map((e) => ({ slug: e.slug })),
    );
    fs.writeFileSync(path.join(SITE_DIR, 'sitemap-outlets.xml'), sitemap, 'utf8');

    // Clean up: a page whose outlet is gone (or was disabled) must not stay
    // published. The marker is how we recognise our own pages.
    for (const f of fs.readdirSync(SITE_DIR)) {
        if (!f.endsWith('.html')) continue;
        if (expected.has(f)) continue;
        const full = path.join(SITE_DIR, f);
        let content;
        try {
            content = fs.readFileSync(full, 'utf8');
        } catch {
            continue;
        }
        if (!content.includes(MARKER)) continue;
        fs.unlinkSync(full);
        console.log(`[outlet-sites] removed ${f} (the outlet is gone or disabled)`);
    }

    console.log(`[outlet-sites] ${expected.size} page(s) written to website/`);
    for (const s of skipped) console.log(`[outlet-sites]   skipped ${s}`);
    process.exit(0);
})().catch((err) => {
    console.error('[outlet-sites] failed:', err && err.message ? err.message : err);
    process.exit(1);
});
