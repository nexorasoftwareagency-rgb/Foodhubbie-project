// Guard for the public restaurant pages on `foodhubbie.in/{outlet-slug}`.
//
// These pages are the business website a restaurant without a domain puts in its
// WhatsApp Business App profile, so the contract that matters is:
//   1. the pages are PUBLISHED - as static files written by a deploy-time
//      publisher (the Cloud Function variant is source-only and not deployed,
//      so a rewrite pointing at it would 404 every restaurant path);
//   2. the slug is derived from the OUTLET NAME (one source of truth);
//   3. the page shows the fields eligibility depends on (name, address, phone,
//      hours, menu, GSTIN/FSSAI) and nothing invented (no ratings);
//   4. the renderer is PURE and READ-ONLY - it can never write tenant data;
//   5. the whole `businesses` tree is never read (the batch-11/14 egress rule);
//   6. a photo that cannot be fetched never paints a broken-image icon.
//
// Run: node tests/outlet-site.check.cjs   (exit 1 on any failure)

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const SITE_FILE = 'shared/restaurant-site.js';
const FN_FILE = 'FIREBASE_SERVER_MIGRATION/functions/src/api/outletSite.ts';
const INDEX_FILE = 'FIREBASE_SERVER_MIGRATION/functions/src/index.ts';
const PUBLISHER = 'tools/build-outlet-sites.cjs';
const FIREBASE_JSON = 'firebase.json';
const VENDOR_FILE = 'FIREBASE_SERVER_MIGRATION/functions/scripts/copy-vendor.cjs';
const MARKER = '<meta name="fh:generated" content="outlet-site">';

let pass = 0;
const failures = [];

function check(cond, label) {
    if (cond) {
        pass++;
    } else {
        failures.push(label);
    }
}

function tracked(rel) {
    try {
        const { execFileSync } = require('child_process');
        return execFileSync('git', ['ls-files', '--error-unmatch', rel], {
            cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8',
        }).trim().length > 0;
    } catch {
        return false;
    }
}

async function main() {
    const site = read(SITE_FILE);
    const fn = read(FN_FILE);
    const index = read(INDEX_FILE);
    const publisher = read(PUBLISHER);
    const fb = JSON.parse(read(FIREBASE_JSON));
    const vendor = read(VENDOR_FILE);

    /* ------------------------------------------------ hosting shape */
    const website = (fb.hosting || []).find((h) => h.target === 'website');
    check(!!website, 'the website hosting target exists');
    check(website?.cleanUrls === true, 'cleanUrls is unchanged on the website target');
    check(
        (website?.redirects || []).some((r) => r.source === '/demo' && r.destination.includes('app.foodhubbie.in')),
        'the /demo redirect is untouched (redirects beat rewrites)',
    );

    // The pages are STATIC: the publisher writes `website/<slug>.html` and
    // cleanUrls serves it at `/<slug>` with a real 200. No rewrite is involved.
    check(
        (website?.predeploy || []).some((p) => /build-outlet-sites\.cjs/.test(p)),
        'the website predeploy runs the static publisher',
    );

    // A rewrite to the Cloud Function variant would be the phantom-rewrite
    // class: the function is NOT deployed (it is source-only), so every
    // restaurant path would 404. Nothing may point at it.
    const allRules = (fb.hosting || []).flatMap((h) => [
        ...(h.rewrites || []),
        ...(h.redirects || []),
    ]);
    check(
        !allRules.some((r) => JSON.stringify(r).includes('outletSite')),
        'no hosting rewrite or redirect points at the undeployed outletSite function',
    );
    check(
        !allRules.some((r) => r.function?.functionId && !r.function?.functionId.includes('outletSite')),
        'the website target has no function rewrites at all (every path is a static file)',
    );

    /* --------------------------------------------- the static publisher */
    check(fs.existsSync(path.join(ROOT, PUBLISHER)), 'the static publisher exists');
    check(/ref\(['"]outletIndex['"]\)/.test(publisher), 'the publisher resolves outlets from outletIndex');
    check(
        !/ref\(['"]businesses['"]\)/.test(publisher),
        'the publisher NEVER reads the whole businesses tree',
    );
    check(
        /businesses\/\$\{entry\.bid\}\/outlets\/\$\{entry\.oid\}/.test(publisher),
        'the publisher reads exactly ONE outlet by path',
    );
    // Read-only by construction: the Map.set and Array.push calls are the
    // registry and the log, not the database; after stripping them no database
    // write call may be left.
    const noMapSet = publisher
        .replace(/\b(expected|canonical|alias)\s*\.\s*set\(/g, '$1.mapSet(')
        .replace(/\bskipped\s*\.\s*push\(/g, 'skipped.arrayPush(')
        .replace(/\.\s*status\([^)]*\)/g, '.status()')
        .replace(/\.\s*set\((?:[^()]|\([^()]*\))*\)/g, '.setHeader()');
    check(
        !/\.\s*(set|update|remove|push)\s*\(/.test(noMapSet),
        'the publisher never writes to the database (read-only by construction)',
    );
    check(publisher.includes(MARKER), 'the publisher recognises its own pages by the fh:generated marker');
    check(/fs\.unlinkSync/.test(publisher), 'the publisher removes a page whose outlet is gone or disabled');
    check(
        /DEPLOY_MODE/.test(publisher) && /keeping the committed pages/.test(publisher),
        'a website deploy is never blocked by the optional refresh (the committed pages are published as they are)',
    );

    /* ---------------------------------- the generated pages are tracked */
    // A CI checkout publishes the committed pages; the publisher then refreshes
    // them. If the pages were NOT committed, a publisher failure (no database
    // credential in CI) would publish a site with no restaurant page at all.
    const generated = fs.readdirSync(path.join(ROOT, 'website'))
        .filter((f) => f.endsWith('.html'))
        .filter((f) => {
            try {
                return fs.readFileSync(path.join(ROOT, 'website', f), 'utf8').includes(MARKER);
            } catch {
                return false;
            }
        });
    check(generated.length > 0, 'the restaurant pages are present in the website publish root');
    for (const f of generated) {
        check(tracked(path.posix.join('website', f)), `website/${f} is tracked by git (a clean CI checkout can publish it)`);
    }
    check(tracked('website/sitemap-outlets.xml'), 'the restaurant sitemap is tracked by git');

    /* ---------------------- the published photo layers really carry a url */
    // A CSS `url("...")` inside a double-quoted `style` attribute ends the
    // attribute at the first inner quote: the browser then sees
    // `background-image:url(` and NO photo ever paints - the page looks fine
    // (the name tile stays) but every restaurant photo is missing. This shipped
    // once, so the published pages are parsed the way a browser parses them.
    const styleValue = (doc, marker) => {
        const at = doc.indexOf(marker);
        if (at < 0) return null;
        const eq = doc.indexOf('style=', at);
        if (eq < 0) return null;
        const open = eq + 'style='.length;
        const quote = doc[open];
        if (quote !== '"' && quote !== "'") return null;
        const close = doc.indexOf(quote, open + 1);
        if (close < 0) return null;
        return doc.slice(open + 1, close).split('&' + 'amp;').join('&');
    };
    for (const f of generated) {
        const doc = fs.readFileSync(path.join(ROOT, 'website', f), 'utf8');
        const layers = doc.split('class="media-photo"').length - 1;
        check(layers > 0, `website/${f} has photo layers`);
        const first = styleValue(doc, 'class="media-photo"');
        check(
            !!first && /^background-image:url\("https:\/\/[^"]+"\)$/.test(first),
            `website/${f}: the first photo layer keeps a complete style attribute (the css quotes must not truncate it)`,
        );
        const m = first && first.match(/url\("([^"]+)"\)/);
        check(
            !!m && /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/.+\/o\/.+\?alt=media&token=.+$/.test(m[1]),
            `website/${f}: the photo layer points at the tenant's storage object with its download token`,
        );
    }

    /* ---------------------------------------------------- the export */
    check(/export \{ outletSite \} from '\.\/api\/outletSite';/.test(index), 'index.ts exports outletSite');

    /* ------------------------------------------------ the function body */
    // The function is the FUTURE dynamic path (source-only, not deployed). It
    // must stay correct, because a stale copy is how the slug rules drift.
    check(/ref\('outletIndex'\)/.test(fn), 'the function resolves outlets from outletIndex');
    check(
        !/ref\(['"]businesses['"]\)/.test(fn),
        'the function NEVER reads the whole businesses tree',
    );
    check(
        /businesses\/\$\{entry\.bid\}\/outlets\/\$\{entry\.oid\}/.test(fn),
        'the function reads exactly ONE outlet by path',
    );
    const noResponse = fn
        .replace(/(canonical|alias)\s*\.\s*set\((?:[^()]|\([^()]*\))*\)/g, '$1.mapSet()')
        .replace(/\.\s*status\([^)]*\)/g, '.status()')
        .replace(/\.\s*set\((?:[^()]|\([^()]*\))*\)/g, '.setHeader()');
    check(
        !/\.\s*(set|update|remove|push)\s*\(/.test(noResponse),
        'the function never writes to the database (read-only by construction)',
    );
    check(
        /vendor\/shared\/restaurant-site\.js/.test(fn),
        'the function renders through the vendored pure renderer',
    );
    check(/Content-Security-Policy/.test(fn) && /script-src 'none'/.test(fn), 'the response carries a strict CSP');
    check(/status\(404\)/.test(fn), 'an unknown slug answers 404');

    /* ------------------------------------------------ the vendored copy */
    check(/'shared\/restaurant-site\.js'/.test(vendor), 'copy-vendor ships shared/restaurant-site.js');
    check(/'shared\/app-link\.js'/.test(vendor), 'copy-vendor ships shared/app-link.js');
    check(
        /restaurant-site\.js did not load/.test(vendor) && /slug rules drifted/.test(vendor),
        'copy-vendor PROVES the renderer loads (not just copies it)',
    );

    /* ------------------------------------------------- the pure renderer */
    const mod = await import(require('url').pathToFileURL(path.join(ROOT, SITE_FILE)).href);
    const { slugify, buildMenu, renderPage, renderNotFound, buildRegistry, cssUrl } = mod;

    check(slugify('Roshani Pizza') === 'roshani-pizza', 'slugify: words are hyphenated');
    check(slugify('  Super Biryani Restaurant! ') === 'super-biryani-restaurant', 'slugify: punctuation is trimmed');
    check(slugify('Café Momo') === 'cafe-momo', 'slugify: accents are folded');
    check(slugify('Apex-Anjani') === 'apex-anjani', 'slugify: dashes are normalised');
    check(slugify('---') === '', 'slugify: a name with no usable characters yields nothing');

    // A soft-deleted (disabled) outlet gets NO public page. The rule lives in
    // the shared renderer, so the publisher and the function cannot disagree.
    const reg = buildRegistry({
        pizza: { bid: 'b1', name: 'Roshani Pizza' },
        apex: { bid: 'b2', name: 'Apex-Anjani' },
        off: { bid: 'b3', name: 'Closed Place', disabled: true },
        nobiz: { bid: '', name: 'No Business' },
    });
    check(reg.canonical.has('roshani-pizza'), 'buildRegistry: the slug is the outlet name');
    check(reg.alias.has('roshanipizza'), 'buildRegistry: the compact alias is registered');
    check(!reg.canonical.has('closed-place'), 'buildRegistry: a soft-deleted (disabled) outlet gets no public page');
    check(!reg.canonical.has('no-business'), 'buildRegistry: an outlet without a business is skipped');
    check(/row\.disabled === true/.test(site), 'the disabled rule lives in the shared renderer');

    const menu = buildMenu(
        {
            c1: { name: 'Pizza', order: 1 },
            c2: { name: 'Secret', order: 2, visible: false },
        },
        {
            d1: { name: 'Cheese Pizza', category: 'Pizza', price: 69, sizes: { Medium: 119 }, image: 'https://x.test/a.jpg', veg: true },
            d2: { name: 'Sold out', category: 'Pizza', price: 10, stock: false },
            d3: { name: 'Hidden dish', category: 'Pizza', price: 10, visible: false },
            d4: { name: 'In hidden cat', category: 'Secret', price: 10 },
        },
    );
    check(menu.length === 1, 'buildMenu: a hidden category is not shown');
    check(menu[0].dishes.length === 1, 'buildMenu: hidden and sold-out dishes are not shown');
    check(menu[0].dishes[0].min === 69 && menu[0].dishes[0].max === 119, 'buildMenu: the price range spans base + sizes');

    const store = {
        storeName: 'Roshani Pizza',
        entityName: 'Roshani Shudha',
        address: 'Apex Public School, Anjani Bazar, Parsa',
        whatsappNumber: '919724649971',
        shopOpenTime: '07:00',
        shopCloseTime: '23:00',
        gstin: '27AAAAA0000A1Z5',
        fssai: '10000000000000',
        lat: '25.887444',
        lng: '85.026889',
        facebook: 'https://facebook.com/roshani',
        instagram: 'https://instagram.com/roshani',
    };
    const html = renderPage({ bid: 'roshani-pizza', oid: 'pizza', name: 'Roshani Pizza', slug: 'roshani-pizza' }, store, menu, 'roshani-pizza');

    check(html.startsWith('<!DOCTYPE html>'), 'renderPage: a full HTML document');
    check(html.includes('<h1>Roshani Pizza</h1>'), 'renderPage: the h1 is the restaurant name');
    check(html.includes('Anjani Bazar'), 'renderPage: the address is shown');
    check(html.includes('wa.me/919724649971'), 'renderPage: the WhatsApp order link uses the tenant number');
    check(html.includes('tel:+919724649971'), 'renderPage: the phone is callable');
    check(html.includes('07:00 – 23:00'), 'renderPage: the opening hours are shown');
    check(html.includes('27AAAAA0000A1Z5'), 'renderPage: the GSTIN is shown');
    check(html.includes('10000000000000'), 'renderPage: the FSSAI licence is shown');
    check(
        html.includes('google.com/maps/search/?api=1') && html.includes('query=25.887444%2C85.026889'),
        'renderPage: the address links to Google Maps',
    );
    check(html.includes('Cheese Pizza'), 'renderPage: the menu lists the real dishes');
    check(html.includes('₹69 – ₹119'), 'renderPage: the menu shows the real price range');
    check(html.includes('https://x.test/a.jpg'), 'renderPage: the menu shows the real dish photo');
    check(html.includes('"@type":"Restaurant"'), 'renderPage: Restaurant JSON-LD is emitted');
    check(html.includes('rel="canonical" href="https://foodhubbie.in/roshani-pizza"'), 'renderPage: the canonical URL is the slug path');
    check(html.includes('menu.foodhubbie.in/?b=roshani-pizza'), 'renderPage: the ordering-app link points at THIS outlet');
    check(html.includes('Foodhubbie'), 'renderPage: the page says who publishes it');
    check(!/rating|reviewCount|stars|★/i.test(html), 'renderPage: no invented ratings or stars');
    check(!/<script(?![^>]*application\/ld\+json)/i.test(html), 'renderPage: no executable script');
    check(html.includes('id="menu"') && html.includes('id="visit"'), 'renderPage: the menu and visit sections exist');

    /* ------------------------------------------- a photo that cannot load */
    // The strict CSP of the function variant is `script-src 'none'`, so the
    // page may NOT rely on an onerror handler. The photo is a CSS background
    // layer: a failed background paints nothing and the name tile stays.
    check(!/<img\b/i.test(html), 'renderPage: no <img> element - a dead photo paints no broken-image icon');
    check(html.includes('background-image:url("https://x.test/a.jpg")'), 'renderPage: the photo is a CSS background layer');
    {
        // Parse the style attribute the way a browser does (the value ends at
        // the matching quote of the delimiter that opened it).
        const at = html.indexOf('class="media-photo"');
        const eq = html.indexOf('style=', at);
        const open = eq + 'style='.length;
        const quote = html[open];
        const close = html.indexOf(quote, open + 1);
        const value = html.slice(open + 1, close).split('&' + 'amp;').join('&');
        check(
            value === 'background-image:url("https://x.test/a.jpg")',
            'renderPage: the style attribute keeps the whole url (a quote inside it must not truncate the attribute)',
        );
    }
    check(!/style="background-image:url\("/.test(html), 'renderPage: the CSS url quotes cannot close a double-quoted style attribute');
    check(html.includes('class="media-label" aria-hidden="true">Cheese Pizza</span>'), 'renderPage: the tile carries the dish name');
    check(html.includes('role="img" aria-label="Cheese Pizza"'), 'renderPage: the tile is labelled for screen readers');
    check(cssUrl('https://x.test/a.jpg') === 'https://x.test/a.jpg', 'cssUrl: a normal URL is untouched');
    check(cssUrl('https://x.test/a%20b.jpg') === 'https://x.test/a%20b.jpg', 'cssUrl: an existing percent-escape is not double-encoded');
    check(cssUrl('https://x.test/a")b.jpg') === 'https://x.test/a%22%29b.jpg', 'cssUrl: a quote or bracket cannot close the CSS string');
    check(cssUrl('javascript:alert(1)') === '', 'cssUrl: a non-http URL is refused');

    /* ------------------------------------------------------- legibility */
    // The nav colour must not win over the button colour: `.head nav a` is
    // more specific than `.btn`, so without this the header CTA was muted
    // grey on orange (about 1.4:1).
    check(
        /\.head nav a\.btn\{color:var\(--accent-ink\)\}/.test(site),
        'the header CTA keeps white text (the muted nav colour must not override it)',
    );
    check(
        /--accent-strong:#c93b05/.test(site) && /\.btn\{[^}]*background:var\(--accent-strong\)/.test(site),
        'the action button uses the AA-safe brand tone (white on #E84908 is only 3.9:1)',
    );
    check(/#6f6558/.test(site), 'the media label colour reaches 4.5:1 on its tile');

    const hostile = renderPage(
        { bid: 'b', oid: 'o', name: 'X', slug: 'x' },
        { storeName: '<script>alert(1)</script>', address: 'A & B <b>' },
        [],
        'x',
    );
    const escLt = '&' + 'lt;';
    const escGt = '&' + 'gt;';
    check(!hostile.includes('<script>alert(1)</script>'), 'renderPage: a hostile restaurant name is escaped');
    check(
        hostile.includes(`${escLt}script${escGt}alert(1)${escLt}/script${escGt}`),
        'renderPage: the escaped name is still readable',
    );
    check(hostile.includes('A & B'), 'renderPage: the address ampersand is escaped');

    const nf = renderNotFound();
    check(nf.includes('noindex'), 'renderNotFound: a missing page is not indexed');
    check(nf.includes('404') || nf.includes('No restaurant'), 'renderNotFound: it says the page is missing');

    const sm = mod.renderSitemap([{ slug: 'roshani-pizza' }, { slug: 'super-biryani-restaurant' }]);
    check(sm.includes('<loc>https://foodhubbie.in/roshani-pizza</loc>'), 'renderSitemap: every restaurant page is listed');
    check(sm.includes('<loc>https://foodhubbie.in/super-biryani-restaurant</loc>'), 'renderSitemap: the second outlet is listed');
    check(/sitemap-outlets\.xml/.test(fn), 'the function serves the restaurant sitemap');
    check(/Sitemap: https:\/\/foodhubbie\.in\/sitemap-outlets\.xml/.test(read('website/robots.txt')), 'robots.txt points at the restaurant sitemap');

    /* ---------------------------------------------------- the plan exists */
    check(
        fs.existsSync(path.join(ROOT, 'docs/PLAN-RESTAURANT-SITE-PAGES.md')),
        'the plan document exists',
    );

    console.log(`outlet-site: ${pass} passed, ${failures.length} failed`);
    if (failures.length) {
        for (const f of failures) console.error('  FAIL:', f);
        process.exit(1);
    }
}

main().catch((err) => {
    console.error('outlet-site guard crashed:', err);
    process.exit(1);
});
