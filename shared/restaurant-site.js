/**
 * FoodHubbie | RESTAURANT SITE PAGE (pure — no imports but the app-link helper)
 *
 * Renders the public page a restaurant publishes at
 *
 *     https://foodhubbie.in/{outlet-slug}
 *
 * The slug IS the outlet name (slugified), so the path always says which outlet
 * the page belongs to. The page carries the fields a business website must show
 * for WhatsApp / Meta / BSP eligibility and for a customer: name, address,
 * phone, hours, the real menu with real photos, the map, the social links and
 * the two order paths (WhatsApp and the customer app).
 *
 * Nothing here is invented: every value comes from the tenant's own RTDB rows,
 * and no rating, review count or testimonial is ever emitted.
 *
 * Runnable self-check: node shared/restaurant-site.js
 */

import { appLink } from './app-link.js';

export const SITE_ORIGIN = 'https://foodhubbie.in';

/* ------------------------------------------------------------------ helpers */

/** Slug rules: lowercase, a-z0-9 only, every other run becomes one `-`, trimmed, max 60. */
export function slugify(input) {
    return String(input || '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .slice(0, 60)
        .replace(/^-+|-+$/g, '');
}

export function esc(v) {
    return String(v == null ? '' : v)
        .replace(/&/g, '\u0026amp;')
        .replace(/</g, '\u0026lt;')
        .replace(/>/g, '\u0026gt;')
        .replace(/"/g, '\u0022quot;')
        .replace(/'/g, '\u0026#39;');
}

/** Only http(s) URLs from the database may reach an href/src. */
export function safeUrl(v) {
    const s = String(v == null ? '' : v).trim();
    return /^https?:\/\//i.test(s) ? s : '';
}

/**
 * A URL safe to put inside a CSS `url("...")`.
 *
 * The URL reaches the page through an inline `style` attribute, so it must not be
 * able to close the CSS string. `%` is left alone on purpose (an existing
 * `%20` must not become `%2520`); only the characters that can break out of a
 * quoted CSS string or a declaration are percent-encoded.
 */
export function cssUrl(v) {
    const s = safeUrl(v);
    if (!s) return '';
    return s.replace(/["'()\\<>\s]/g, (c) => '%' + c.charCodeAt(0).toString(16));
}

export function digits(v) {
    return String(v == null ? '' : v).replace(/\D/g, '');
}

/** WhatsApp needs a bare country+number. A 10-digit local number becomes +91. */
export function waDigits(v) {
    const d = digits(v);
    return d.length === 10 ? `91${d}` : d;
}

export function money(n) {
    const v = Number(n);
    if (!isFinite(v)) return '';
    const s = Number.isInteger(v)
        ? v.toLocaleString('en-IN')
        : v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `₹${s}`;
}

/**
 * Build the outlet registry from the `outletIndex` rows.
 *
 * The slug IS the outlet name (slugified), so the path always says which outlet
 * the page belongs to. The same slug without hyphens is an ALIAS that answers
 * 200 as well (the owner's own example URL was `foodhubbie.in/superbiryanirestaurant`).
 * A disabled (soft-deleted) outlet gets no page at all.
 *
 * @param {Record<string, any>} rows `outletIndex` as a plain object
 * @returns {{canonical: Map<string, object>, alias: Map<string, object>}}
 */
export function buildRegistry(rows) {
    const canonical = new Map();
    const alias = new Map();
    const val = rows || {};

    for (const oid of Object.keys(val).sort()) {
        const row = val[oid] || {};
        const bid = String(row.bid || '');
        const name = String(row.name || '');
        if (!bid || !name) continue;
        if (row.disabled === true) continue; // soft-deleted outlet → no public page

        let slug = slugify(name);
        if (!slug) continue;
        if (canonical.has(slug)) {
            // Two outlets, one name: the second keeps a unique path.
            slug = `${slug}-${slugify(oid).slice(-6)}`;
            if (canonical.has(slug)) continue;
        }
        const entry = { bid, oid, name, slug };
        canonical.set(slug, entry);

        const compact = slug.replace(/-/g, '');
        if (compact !== slug && !canonical.has(compact) && !alias.has(compact)) {
            alias.set(compact, entry);
        }
    }
    return { canonical, alias };
}

/* ------------------------------------------------------------------- menu */

/**
 * Visibility mirrors the customer app (`menu/js/app.js` `loadMenu`):
 * a category shows when `visible !== false`, a dish when `visible !== false`
 * and `stock !== false` AND its category shows.
 */
export function buildMenu(categories, dishes, maxDishes = 60) {
    const catMap = new Map();
    for (const id of Object.keys(categories || {})) {
        const c = categories[id] || {};
        if (c.visible === false) continue;
        const name = String(c.name || '').trim();
        if (!name) continue;
        catMap.set(name, {
            name,
            image: safeUrl(c.image),
            order: Number.isFinite(Number(c.order)) ? Number(c.order) : 999,
        });
    }

    const groups = new Map();
    for (const [name, meta] of catMap) groups.set(name, { name, image: meta.image, dishes: [] });

    const list = Object.keys(dishes || {}).map((id) => ({ id, d: dishes[id] || {} }));
    list.sort((a, b) => {
        const ao = Number.isFinite(Number(a.d.order)) ? Number(a.d.order) : 999;
        const bo = Number.isFinite(Number(b.d.order)) ? Number(b.d.order) : 999;
        if (ao !== bo) return ao - bo;
        return String(a.d.name || '').localeCompare(String(b.d.name || ''));
    });

    let shown = 0;
    for (const { id, d } of list) {
        if (shown >= maxDishes) break;
        if (d.visible === false || d.stock === false) continue;
        const cat = String(d.category || '').trim();
        const group = groups.get(cat);
        if (!group) continue; // a dish in a hidden category stays hidden
        const prices = [];
        const base = Number(d.price);
        if (isFinite(base) && base > 0) prices.push(base);
        if (d.sizes && typeof d.sizes === 'object') {
            for (const key of Object.keys(d.sizes)) {
                const p = Number(d.sizes[key]);
                if (isFinite(p) && p > 0) prices.push(p);
            }
        }
        if (!prices.length) continue;
        group.dishes.push({
            id,
            name: String(d.name || '').trim(),
            category: cat,
            image: safeUrl(d.image),
            veg: d.veg === true,
            min: Math.min(...prices),
            max: Math.max(...prices),
        });
        shown++;
    }

    return Array.from(groups.values())
        .filter((g) => g.dishes.length > 0)
        .sort((a, b) => {
            const ao = catMap.get(a.name)?.order ?? 999;
            const bo = catMap.get(b.name)?.order ?? 999;
            if (ao !== bo) return ao - bo;
            return a.name.localeCompare(b.name);
        });
}

/* ------------------------------------------------------------------- style */

export const PAGE_CSS = `
:root{
  --bg:#ffffff; --surface:#f6f4ef; --ink:#212529; --muted:#5f6368;
  --accent:#E84908; --accent-ink:#ffffff; --line:#e5e7eb;
  /* The brand orange as a BUTTON FILL: white on #E84908 is 3.9:1, which is
     below WCAG AA for 16px text. One step darker is the same hue and reaches
     5.1:1, so every action on this page is readable. */
  --accent-strong:#c93b05;
  --radius:14px;
  --font:"Inter",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font-family:var(--font);font-size:17px;line-height:1.6;-webkit-font-smoothing:antialiased}
img{max-width:100%;display:block}
a{color:inherit}
.wrap{max-width:1080px;margin:0 auto;padding:0 clamp(1rem,4vw,2rem)}
h1,h2,h3{margin:0;letter-spacing:-0.02em;line-height:1.1}
p{margin:0}
:focus-visible{outline:3px solid var(--accent);outline-offset:3px;border-radius:4px}

.head{position:sticky;top:0;z-index:20;background:rgba(255,255,255,.94);backdrop-filter:blur(8px)}
.head .wrap{display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:64px}
.wordmark{font-weight:800;font-size:18px;text-decoration:none;letter-spacing:-0.02em}
.head nav{display:flex;align-items:center;gap:20px}
.head nav a{font-size:15px;color:var(--muted);text-decoration:none}
.head nav a:not(.btn):hover{color:var(--accent)}
.head nav a.btn{color:var(--accent-ink)}
.head nav a.btn:hover{color:var(--accent-ink)}

.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;background:var(--accent-strong);color:var(--accent-ink);text-decoration:none;font-weight:700;font-size:16px;padding:13px 22px;border-radius:12px;border:0;cursor:pointer}
.btn:hover{background:#ad3104}
.btn.ghost{background:transparent;color:var(--ink);box-shadow:inset 0 0 0 2px var(--line)}
.btn.ghost:hover{color:var(--accent);box-shadow:inset 0 0 0 2px var(--accent)}

.hero{padding:clamp(2.5rem,7vw,5rem) 0 clamp(2rem,5vw,3.5rem)}
.hero-grid{display:grid;grid-template-columns:1.05fr .95fr;gap:clamp(1.5rem,4vw,3.5rem);align-items:center}
.hero h1{font-size:clamp(2.2rem,5.4vw,4rem);font-weight:800;max-width:16ch}
.hero .lead{font-size:clamp(1.05rem,1.6vw,1.25rem);color:var(--muted);margin-top:14px;max-width:46ch}
.hero-outlet{color:var(--muted);font-size:15px;margin-top:10px}
.hero-ctas{display:flex;flex-wrap:wrap;gap:12px;margin-top:26px}
.hero-media{border-radius:var(--radius);overflow:hidden;aspect-ratio:4/3}
.hero-facts{display:flex;flex-wrap:wrap;gap:8px 26px;margin-top:26px;color:var(--muted);font-size:15px}
.hero-facts b{color:var(--ink);font-weight:600}

/* A photo is a CSS background layer over a name tile.
   A photo that cannot be fetched (the image host is down, the object was
   deleted, the link expired) paints NOTHING and the tile stays - there is no
   broken-image icon and no empty box. The photo comes back by itself on the
   next page load as soon as the host serves it again. */
.media{position:relative;overflow:hidden;background:linear-gradient(135deg,#f7f4ee,#e9e2d4)}
.media-label{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:12px;text-align:center;font-weight:700;font-size:15px;line-height:1.3;color:#6f6558}
.media-photo{position:absolute;inset:0;background-size:cover;background-position:center;background-repeat:no-repeat}
.hero-media .media-label{font-size:clamp(1.15rem,2.2vw,1.6rem);color:#4f483d}

.section{padding:clamp(2.5rem,6vw,4.5rem) 0}
.section.surface{background:var(--surface)}
.section h2{font-size:clamp(1.5rem,3vw,2.2rem);font-weight:800;max-width:22ch}
.section .section-lead{color:var(--muted);margin-top:10px;max-width:60ch}

.facts{display:grid;grid-template-columns:repeat(2,1fr);gap:28px 40px;margin-top:34px}
.facts div dt{font-size:15px;color:var(--muted);margin-bottom:4px}
.facts div dd{margin:0;font-size:17px;font-weight:600}
.facts div dd a{color:var(--ink)}
.links{display:flex;flex-wrap:wrap;gap:10px;margin-top:12px}

.menu-group{margin-top:36px}
.menu-group h3{font-size:1.2rem;font-weight:700}
.menu-group[id]{scroll-margin-top:80px}
.menu-categories{display:flex;flex-wrap:wrap;gap:8px;margin-top:16px}
.menu-categories a{display:inline-flex;align-items:center;min-height:44px;padding:6px 12px;border:1px solid var(--line);border-radius:999px;background:var(--surface);color:var(--ink);font-size:.875rem;font-weight:600;text-decoration:none}
.menu-categories a:hover{text-decoration:underline}
.menu-categories a:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.dishes{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:18px;margin-top:16px}
.dish{background:var(--bg);border-radius:var(--radius);overflow:hidden}
.dish-media{aspect-ratio:16/10}
.dish-body{padding:14px 16px 16px}
.dish-name{font-weight:700;font-size:16px}
.dish-veg{color:#0f7a3d;font-size:13px;font-weight:700;margin-left:6px}
.dish-price{color:var(--muted);font-size:15px;margin-top:4px}

.order{background:var(--ink);color:#fff}
.order h2{color:#fff}
.order p{color:rgba(255,255,255,.72);margin-top:10px;max-width:52ch}
.order .ctas{display:flex;flex-wrap:wrap;gap:12px;margin-top:26px}
.order .btn.ghost{color:#fff;box-shadow:inset 0 0 0 2px rgba(255,255,255,.28)}
.order .btn.ghost:hover{color:#fff;box-shadow:inset 0 0 0 2px #fff}

footer{background:var(--surface);padding:40px 0;color:var(--muted);font-size:15px}
footer .wrap{display:flex;flex-wrap:wrap;gap:12px;justify-content:space-between;align-items:center}
footer a{color:var(--muted)}

.notfound{padding:clamp(3rem,10vw,6rem) 0;text-align:center}
.notfound h1{font-size:clamp(2rem,5vw,3rem);font-weight:800}
.notfound p{color:var(--muted);margin-top:12px}
.notfound .btn{margin-top:24px}

@media(max-width:820px){
  .hero-grid{grid-template-columns:1fr}
  .hero-media{order:-1;aspect-ratio:16/10}
  .facts{grid-template-columns:1fr;gap:20px}
  .head nav a.head-link{display:none}
}

@media(max-width:600px){
  .dishes{grid-template-columns:minmax(0,1fr);gap:8px;margin-top:10px}
  .dish{display:flex;align-items:center;gap:12px;min-height:80px;padding:9px}
  .dish-media{flex:none;width:64px;height:64px;aspect-ratio:1;border-radius:9px}
  .dish-media .media-label{display:none}
  .dish-body{min-width:0;padding:0 4px;overflow-wrap:anywhere}
  .dish-price{margin-top:3px}
}
`;

const RESTAURANT_WEBSITE_THEMES = new Set(['forest', 'navy', 'burgundy', 'tangerine', 'burnt-orange', 'brick-red']);

export function restaurantWebsiteTheme(value) {
    return RESTAURANT_WEBSITE_THEMES.has(value) ? value : 'forest';
}

export const RESTAURANT_WEBSITE_CSS = `

/* The dynamic outlet website is a restaurant-first storefront. */
.restaurant-website{
  --ink:#163629;--muted:#456154;--surface:#f3f7ef;--line:#cddad1;--bg:#fffefa;
  --accent:#a33b13;--accent-strong:#9c3610;
  --hero:#173e32;--hero-ink:#fffdf5;--hero-muted:#e1eddf;--hero-border:#b6c8b9;--hero-focus:#ffb992;
  --hero-action:#a83d16;--hero-action-hover:#8b2f0d;--hero-action-ink:#ffffff;
}
.restaurant-website[data-website-theme="navy"]{
  --ink:#172a45;--muted:#465771;--surface:#eef3fa;--line:#cbd5e4;--bg:#fffdf8;
  --accent:#855200;--accent-strong:#784a00;
  --hero:#132743;--hero-ink:#fff8e8;--hero-muted:#dce8fa;--hero-border:#a6b9d4;--hero-focus:#ffdf96;
  --hero-action:#efc470;--hero-action-hover:#ffdb95;--hero-action-ink:#2a1b04;
}
.restaurant-website[data-website-theme="burgundy"]{
  --ink:#432232;--muted:#704b5d;--surface:#faedf1;--line:#e5ccd5;--bg:#fffafa;
  --accent:#94334f;--accent-strong:#892d49;
  --hero:#511b31;--hero-ink:#fff5f8;--hero-muted:#f5dce5;--hero-border:#dfafc2;--hero-focus:#ffc1d4;
  --hero-action:#f6b8ca;--hero-action-hover:#ffd2e0;--hero-action-ink:#42162a;
}
.restaurant-website[data-website-theme="tangerine"]{
  --ink:#262428;--muted:#59505a;--surface:#f5efea;--line:#ded2c9;--bg:#fffaf5;
  --accent:#9e420b;--accent-strong:#913809;
  --hero:#272229;--hero-ink:#fff7ef;--hero-muted:#ebddd3;--hero-border:#c7aca1;--hero-focus:#ffbe86;
  --hero-action:#ff9a4f;--hero-action-hover:#ffb176;--hero-action-ink:#311505;
}
.restaurant-website[data-website-theme="burnt-orange"]{
  --ink:#492b1e;--muted:#6e4d3d;--surface:#fff0dc;--line:#ead0b6;--bg:#fff9ec;
  --accent:#96370f;--accent-strong:#83300b;
  --hero:#71320f;--hero-ink:#fff8e7;--hero-muted:#ffebd1;--hero-border:#edbc94;--hero-focus:#ffd2a5;
  --hero-action:#ffe0b6;--hero-action-hover:#fff0d5;--hero-action-ink:#552508;
}
.restaurant-website[data-website-theme="brick-red"]{
  --ink:#482322;--muted:#704745;--surface:#f9ece6;--line:#e8ccc5;--bg:#fffbf2;
  --accent:#a12225;--accent-strong:#912124;
  --hero:#8f2426;--hero-ink:#fff9ed;--hero-muted:#ffe5df;--hero-border:#edb5ad;--hero-focus:#ffd0b8;
  --hero-action:#fff2d8;--hero-action-hover:#fffaf0;--hero-action-ink:#642023;
}
.restaurant-website .head{position:static;background:var(--bg);border-bottom:1px solid var(--line)}
.restaurant-website .head .wrap{min-height:58px}
.restaurant-website .wordmark{font-weight:800;overflow-wrap:anywhere}
.restaurant-website .hero{background:var(--hero);color:var(--hero-ink);padding:clamp(1.35rem,4vw,3.5rem) 0}
.restaurant-website .hero-grid{display:block}
.restaurant-about{white-space:pre-line;overflow-wrap:anywhere}
.restaurant-website .hero h1{font-size:clamp(2.4rem,7vw,4.75rem);max-width:20ch;overflow-wrap:anywhere}
.restaurant-website .hero .lead,.restaurant-website .hero-outlet{color:var(--hero-muted)}
.restaurant-website .hero-ctas{gap:8px;margin-top:19px}
.restaurant-website .hero-ctas .btn{min-height:44px;padding:9px 14px}
.restaurant-website .hero-ctas .btn:not(.ghost){background:var(--hero-action);color:var(--hero-action-ink)}
.restaurant-website .hero-ctas .btn:not(.ghost):hover{background:var(--hero-action-hover)}
.restaurant-website .hero-ctas .btn.ghost{color:var(--hero-ink);box-shadow:inset 0 0 0 1px var(--hero-border)}
.restaurant-website .hero-ctas a:focus-visible{outline-color:var(--hero-focus)}
.restaurant-website .hero-facts{margin-top:16px;color:var(--hero-muted)}
.restaurant-website .hero-facts b{color:var(--hero-ink)}
.restaurant-website .dish{border:1px solid var(--line)}
.restaurant-website .order{background:var(--hero)}
.restaurant-website .section{padding:clamp(1.7rem,4vw,3.5rem) 0}
.restaurant-website .menu-group{margin-top:22px}
.restaurant-website .facts{margin-top:20px}
@media(max-width:430px){
  .restaurant-website .hero-ctas{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}
  .restaurant-website .hero-ctas .btn{font-size:.92rem}
}
`;

/* ----------------------------------------------------------------- render */

/**
 * The photo layer of a media tile.
 *
 * The photo is a CSS background, never an `<img>`: an image that cannot be
 * fetched would render a broken-image icon, and a page full of broken icons is
 * the opposite of what a business website has to look like when a Meta / BSP
 * reviewer opens it. A background that fails paints nothing, so the name tile
 * below it simply stays - and the photo returns on the next page load as soon
 * as the host serves it again.
 *
 * `cssUrl` keeps the URL from closing the CSS string.
 *
 * The `style` attribute is delimited with **single quotes**: the CSS string
 * around the URL uses double quotes, and a double quote inside a double-quoted
 * HTML attribute ends the attribute (the value would be truncated to
 * `background-image:url(` and no photo would ever paint). `esc` keeps `&` as
 * `&`, which the HTML parser decodes back to `&` before the CSS sees it.
 */
function mediaLayer(url, label) {
    const bg = cssUrl(url);
    return `<span class="media-label" aria-hidden="true">${esc(label)}</span>`
        + (bg ? `<span class="media-photo" aria-hidden="true" style='background-image:url("${esc(bg)}")'></span>` : '');
}

function dishCard(d) {
    const price = d.min === d.max ? money(d.min) : `${money(d.min)} – ${money(d.max)}`;
    const media = d.image
        ? `<div class="dish-media media" aria-hidden="true">${mediaLayer(d.image, d.name)}</div>`
        : '';
    return `<article class="dish">${media}<div class="dish-body"><div class="dish-name">${esc(d.name)}${d.veg ? '<span class="dish-veg">Veg</span>' : ''}</div><div class="dish-price">${esc(price)}</div></div></article>`;
}

/**
 * @param {object} entry  {bid, oid, name, slug}
 * @param {object} store  settings/Store row
 * @param {Array}  menu   buildMenu() output
 * @param {string} canonicalSlug the canonical path segment
 */
export function renderPage(entry, store, catalog, canonicalSlug, options = {}) {
    const s = store || {};
    const storeName = String(s.storeName || '').trim() || entry.name;
    const entityName = String(s.entityName || '').trim();
    const address = String(s.address || '').trim();
    const tagline = String(s.tagline || '').trim();
    const openTime = String(s.shopOpenTime || '').trim();
    const closeTime = String(s.shopCloseTime || '').trim();
    const hours = openTime && closeTime ? `${openTime} – ${closeTime}` : (openTime || closeTime);
    const gstin = String(s.gstin || '').trim();
    const fssai = String(s.fssai || '').trim();
    const lat = String(s.lat || '').trim();
    const lng = String(s.lng || '').trim();
    const facebook = safeUrl(s.facebook);
    const instagram = safeUrl(s.instagram);
    const reviewUrl = safeUrl(s.googleReviewLink) || safeUrl(s.reviewUrl);
    const website = options.restaurantWebsite === true;
    const about = website && typeof s.websiteAbout === 'string' ? s.websiteAbout.trim().slice(0, 800) : '';
    const showMenu = !website || s.websiteShowMenu !== false;
    const menu = showMenu ? catalog : [];
    const contact = waDigits(s.whatsappNumber);
    const wa = !website || /^\d{10,15}$/.test(contact) ? contact : '';
    const canonical = options.canonicalUrl || `${SITE_ORIGIN}/${canonicalSlug}`;
    const orderApp = appLink(entry.bid, entry.oid);
    const mapQuery = (lat && lng && Number.isFinite(Number(lat)) && Number.isFinite(Number(lng)) &&
        Math.abs(Number(lat)) <= 90 && Math.abs(Number(lng)) <= 180) ? `${lat},${lng}` : website ? address : '';
    const mapsUrl = mapQuery ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapQuery)}` : '';
    const waUrl = wa ? `https://wa.me/${wa}?text=${encodeURIComponent(`Hi ${storeName}, I would like to place an order.`)}` : '';

    const heroImage = menu.flatMap((g) => g.dishes).find((d) => d.image)?.image || '';
    const cuisines = menu.map((g) => g.name).slice(0, 3);
    const description = [tagline || cuisines.join(', '), address].filter(Boolean).join(' — ').slice(0, 175);

    const facts = [];
    if (address) facts.push(`<div><dt>Address</dt><dd>${mapsUrl ? `<a href="${esc(mapsUrl)}" target="_blank" rel="noopener">${esc(address)}</a>` : esc(address)}</dd></div>`);
    if (hours) facts.push(`<div><dt>Open daily</dt><dd>${esc(hours)}</dd></div>`);
    if (wa) facts.push(`<div><dt>Phone & WhatsApp</dt><dd><a href="tel:+${esc(wa)}">+${esc(wa)}</a></dd></div>`);
    if (gstin) facts.push(`<div><dt>GSTIN</dt><dd>${esc(gstin)}</dd></div>`);
    if (fssai) facts.push(`<div><dt>FSSAI licence</dt><dd>${esc(fssai)}</dd></div>`);

    const socialLinks = [];
    if (facebook) socialLinks.push(`<a class="btn ghost" href="${esc(facebook)}" target="_blank" rel="noopener">Facebook</a>`);
    if (instagram) socialLinks.push(`<a class="btn ghost" href="${esc(instagram)}" target="_blank" rel="noopener">Instagram</a>`);
    if (reviewUrl) socialLinks.push(`<a class="btn ghost" href="${esc(reviewUrl)}" target="_blank" rel="noopener">Read our reviews</a>`);

    const categoryNav = menu.length > 1
        ? `<nav class="menu-categories" aria-label="Menu categories">${menu.map((group, index) =>
            `<a href="#menu-category-${index + 1}">${esc(group.name)}</a>`).join('')}</nav>`
        : '';
    const menuHtml = menu.length
        ? menu.map((g, index) => `
            <div class="menu-group" id="menu-category-${index + 1}">
              <h3>${esc(g.name)}</h3>
              <div class="dishes">${g.dishes.map(dishCard).join('')}</div>
            </div>`).join('')
        : '<p class="section-lead">The menu is being updated. Call or WhatsApp us for today&rsquo;s dishes.</p>';

    const jsonLd = {
        '@context': 'https://schema.org',
        '@type': 'Restaurant',
        name: storeName,
        url: canonical,
        priceRange: '₹₹',
    };
    if (heroImage) jsonLd.image = heroImage;
    if (wa) jsonLd.telephone = `+${wa}`;
    if (address) jsonLd.address = { '@type': 'PostalAddress', streetAddress: address, addressCountry: 'IN' };
    if (lat && lng) jsonLd.geo = { '@type': 'GeoCoordinates', latitude: lat, longitude: lng };
    if (hours) jsonLd.openingHours = hours.replace(/\s*[–-]\s*/, '-');
    if (cuisines.length) jsonLd.servesCuisine = cuisines;
    if (facebook || instagram) jsonLd.sameAs = [facebook, instagram].filter(Boolean);
    if (menu.length) {
        jsonLd.hasMenu = {
            '@type': 'Menu',
            name: `${storeName} menu`,
            hasMenuSection: menu.map((g) => ({
                '@type': 'MenuSection',
                name: g.name,
                hasMenuItem: g.dishes.map((d) => ({
                    '@type': 'MenuItem',
                    name: d.name,
                    offers: { '@type': 'Offer', price: d.min, priceCurrency: 'INR' },
                })),
            })),
        };
    }

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="fh:generated" content="outlet-site">
${options.privatePreview ? '<meta name="robots" content="noindex,nofollow">' : ''}
<title>${esc(storeName)} — ${esc(entry.name)} | Menu, Hours & Order on WhatsApp</title>
<meta name="description" content="${esc(description || `${storeName} menu, hours and ordering on WhatsApp.`)}">
<link rel="canonical" href="${esc(canonical)}">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(storeName)} — ${esc(entry.name)}">
<meta property="og:description" content="${esc(description || `${storeName} menu, hours and ordering on WhatsApp.`)}">
<meta property="og:url" content="${esc(canonical)}">
${heroImage ? `<meta property="og:image" content="${esc(heroImage)}">` : ''}
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/favicon.png" type="image/png" sizes="any">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>${PAGE_CSS}${website ? RESTAURANT_WEBSITE_CSS : ''}</style>
<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>
</head>
<body${website ? ` class="restaurant-website" data-website-theme="${restaurantWebsiteTheme(s.websiteTheme)}"` : ''}>

<header class="head">
  <div class="wrap">
    <a class="wordmark" href="${esc(canonical)}">${esc(storeName)}</a>
    <nav aria-label="Page">
      ${showMenu ? '<a class="head-link" href="#menu">Menu</a>' : ''}
      <a class="head-link" href="#visit">Visit us</a>
      ${!website && waUrl ? `<a class="btn" href="${esc(waUrl)}" target="_blank" rel="noopener">Order on WhatsApp</a>` : ''}
    </nav>
  </div>
</header>

<main>
  <section class="hero">
    <div class="wrap">
      <div class="hero-grid">
        <div>
          <h1>${esc(storeName)}</h1>
          ${entry.name && entry.name !== storeName ? `<p class="hero-outlet">${esc(entry.name)}</p>` : ''}
          <p class="lead">${esc(tagline || (website ? 'Explore our menu or plan your visit.' : (cuisines.length ? `Fresh ${cuisines.join(', ').toLowerCase()} served daily.` : 'Order your favourite dishes on WhatsApp.')))}</p>
          <div class="hero-ctas">
            ${website ? `
              ${orderApp ? `<a class="btn" href="${esc(orderApp)}">Order online</a>` : ''}
              ${mapsUrl ? `<a class="btn ghost" href="${esc(mapsUrl)}" target="_blank" rel="noopener">Directions</a>` : ''}
              ${wa ? `<a class="btn ghost" href="tel:+${esc(wa)}">Call</a>` : ''}
              ${waUrl ? `<a class="btn ghost" href="${esc(waUrl)}" target="_blank" rel="noopener">WhatsApp</a>` : ''}` : `
              ${waUrl ? `<a class="btn" href="${esc(waUrl)}" target="_blank" rel="noopener">Order on WhatsApp</a>` : ''}
              ${orderApp ? `<a class="btn ghost" href="${esc(orderApp)}">Open the ordering app</a>` : ''}`}
          </div>
          <div class="hero-facts">
            ${address ? `<span><b>Where:</b> ${esc(address)}</span>` : ''}
            ${hours ? `<span><b>Open:</b> ${esc(hours)}</span>` : ''}
            ${wa ? `<span><b>Call:</b> +${esc(wa)}</span>` : ''}
          </div>
        </div>
        ${!website && heroImage ? `<div class="hero-media media" role="img" aria-label="${esc(storeName)}">${mediaLayer(heroImage, storeName)}</div>` : ''}
      </div>
    </div>
  </section>

  <section class="section surface" id="visit">
    <div class="wrap">
      <h2>Visit ${esc(storeName)}</h2>
      <p class="section-lead">${esc(entityName ? `Run by ${entityName}. ` : '')}${esc(address || (website ? 'Address not yet listed.' : 'Call us for the exact location.'))}</p>
      ${facts.length ? `<dl class="facts">${facts.join('')}</dl>` : ''}
      ${socialLinks.length ? `<div class="links">${socialLinks.join('')}</div>` : ''}
    </div>
  </section>

  ${about ? '<section class="section"><div class="wrap"><h2>About us</h2><p class="restaurant-about">' + esc(about) + '</p></div></section>' : ''}

  ${showMenu ? `<section class="section" id="menu">
    <div class="wrap">
      <h2>Our menu</h2>
      <p class="section-lead">${website ? 'Browse the dishes currently on our menu.' : 'Prices include the sizes we offer. Order on WhatsApp or through the app and we will confirm the bill before delivery.'}</p>
      ${categoryNav}
      ${website && !menu.length ? '<p>The menu is being updated.</p>' : menuHtml}
    </div>
  </section>` : ''}

  <section class="section order">
    <div class="wrap">
      <h2>${website ? 'Order online' : `Order ${esc(storeName)} on WhatsApp`}</h2>
      <p>${website ? 'Open our ordering menu to see the available options.' : 'Send us your order on WhatsApp and the kitchen will start on it. Prefer the app? The ordering app shows live prices and lets you track the order.'}</p>
      <div class="ctas">
        ${waUrl ? `<a class="btn" href="${esc(waUrl)}" target="_blank" rel="noopener">Order on WhatsApp</a>` : ''}
        ${orderApp ? `<a class="btn ghost" href="${esc(orderApp)}">${website ? 'Open ordering menu' : 'Open the ordering app'}</a>` : ''}
      </div>
    </div>
  </section>
</main>

<footer>
  <div class="wrap">
    <span>${esc(storeName)} — ${esc(entry.name)}</span>
    <span>Powered by <a href="${SITE_ORIGIN}" rel="noopener">Foodhubbie</a></span>
  </div>
</footer>

</body>
</html>`;
}

export function renderNotFound() {
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Page not found — Foodhubbie</title>
<meta name="robots" content="noindex">
<link rel="icon" href="/favicon.png" type="image/png" sizes="any">
<style>${PAGE_CSS}</style>
</head>
<body>
<div class="notfound wrap">
  <h1>No restaurant at this address</h1>
  <p>The link may be mistyped, or this restaurant&rsquo;s page may not be published yet.</p>
  <a class="btn" href="${SITE_ORIGIN}">Go to Foodhubbie</a>
</div>
</body>
</html>`;
}

/**
 * Sitemap for the restaurant pages. Rendered from the LIVE registry, so a new
 * tenant is listed the moment it is approved — the static `sitemap.xml` covers
 * the marketing site, this one covers the restaurants.
 */
export function renderSitemap(entries) {
    const urls = (entries || [])
        .map((e) => `  <url><loc>${SITE_ORIGIN}/${esc(e.slug)}</loc><changefreq>weekly</changefreq><priority>0.7</priority></url>`)
        .join('\n');
    return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;
}

/* ------------------------------------------------------------- self-check */

if (typeof process !== 'undefined' && process.argv?.[1]?.includes('restaurant-site')) {
    const assert = (cond, msg) => {
        if (!cond) {
            console.error('FAIL:', msg);
            process.exitCode = 1;
        }
    };
    /**
     * Read a `style` attribute the way an HTML parser would: the value ends at
     * the matching quote of the delimiter that opened it. A CSS `url("...")`
     * inside a double-quoted attribute truncates the value at the first inner
     * quote - which is exactly how the photo layer silently stopped painting
     * (the attribute became `background-image:url(`).
     */
    const styleValue = (html, marker) => {
        const at = html.indexOf(marker);
        if (at < 0) return null;
        const eq = html.indexOf('style=', at);
        if (eq < 0) return null;
        const open = eq + 'style='.length;
        const quote = html[open];
        if (quote !== '"' && quote !== "'") return null;
        const close = html.indexOf(quote, open + 1);
        if (close < 0) return null;
        // Decode the HTML entities the parser would decode, so the value is
        // compared the way the browser sees it.
        const ENTITIES = [
            ['&' + 'amp;', '&'],
            ['&' + 'quot;', '"'],
            ['&' + '#39;', "'"],
            ['&' + 'lt;', '<'],
            ['&' + 'gt;', '>'],
        ];
        let value = html.slice(open + 1, close);
        for (const [entity, plain] of ENTITIES) value = value.split(entity).join(plain);
        return value;
    };

    assert(slugify('Roshani Pizza') === 'roshani-pizza', 'slugify keeps words separated');
    assert(slugify('  Super Biryani Restaurant! ') === 'super-biryani-restaurant', 'slugify trims punctuation');
    assert(slugify('Café Momo') === 'cafe-momo', 'slugify folds accents');
    assert(slugify('Apex-Anjani') === 'apex-anjani', 'slugify normalises dashes');

    const reg = buildRegistry({
        pizza: { bid: 'b1', name: 'Roshani Pizza' },
        apex: { bid: 'b2', name: 'Apex-Anjani' },
        off: { bid: 'b3', name: 'Closed Place', disabled: true },
        nobiz: { bid: '', name: 'No Business' },
    });
    assert(reg.canonical.has('roshani-pizza'), 'buildRegistry: the slug is the outlet name');
    assert(reg.alias.has('roshanipizza'), 'buildRegistry: the compact alias is registered');
    assert(!reg.canonical.has('closed-place'), 'buildRegistry: a disabled outlet gets no page');
    assert(!reg.canonical.has('no-business'), 'buildRegistry: an outlet without a business is skipped');

    const menu = buildMenu(
        { c1: { name: 'Pizza', order: 1 }, c2: { name: 'Hidden', visible: false } },
        {
            d1: { name: 'Cheese Pizza', category: 'Pizza', price: 69, sizes: { Medium: 119 }, image: 'https://x.test/a.jpg', veg: true },
            d2: { name: 'Sold out', category: 'Pizza', price: 10, stock: false },
            d3: { name: 'In hidden cat', category: 'Hidden', price: 10 },
        },
    );
    assert(menu.length === 1 && menu[0].dishes.length === 1, 'hidden categories/dishes stay hidden');
    assert(menu[0].dishes[0].min === 69 && menu[0].dishes[0].max === 119, 'price range uses base + sizes');

    // A real Storage URL carries a query string (`?alt=media&token=...`). The
    // token must survive the trip through the style attribute.
    const tokenMenu = buildMenu(
        { c1: { name: 'Pizza', order: 1 } },
        {
            d1: {
                name: 'Cheese Pizza', category: 'Pizza', price: 69,
                image: 'https://firebasestorage.googleapis.com/v0/b/bucket/o/dishes%2Fd1%2Fimage.jpg?alt=media&token=6e53038c-6078-43fc-8ee4-1ab623a46f14',
            },
        },
    );
    const tokenHtml = renderPage(
        { bid: 'b1', oid: 'o1', name: 'Roshani Pizza', slug: 'roshani-pizza' },
        { storeName: 'Roshani Pizza' },
        tokenMenu,
        'roshani-pizza',
    );
    const tokenStyle = styleValue(tokenHtml, 'class="media-photo"');
    assert(
        tokenStyle === 'background-image:url("https://firebasestorage.googleapis.com/v0/b/bucket/o/dishes%2Fd1%2Fimage.jpg?alt=media&token=6e53038c-6078-43fc-8ee4-1ab623a46f14")',
        'renderPage: the photo layer keeps the WHOLE url (query + download token) inside one style attribute',
    );

    const html = renderPage(
        { bid: 'b1', oid: 'o1', name: 'Roshani Pizza', slug: 'roshani-pizza' },
        { storeName: 'Roshani Pizza', address: '14 Hill Road', whatsappNumber: '919724649971', shopOpenTime: '07:00', shopCloseTime: '23:00', gstin: '27AAAAA0000A1Z5', lat: '25.88', lng: '85.02' },
        menu,
        'roshani-pizza',
    );
    assert(html.includes('<h1>Roshani Pizza</h1>'), 'the page names the restaurant');
    assert(html.includes('14 Hill Road'), 'the page shows the address');
    assert(html.includes('wa.me/919724649971'), 'the page links the WhatsApp number');
    assert(html.includes('27AAAAA0000A1Z5'), 'the page shows the GSTIN');
    assert(html.includes('menu.foodhubbie.in/?b=b1') && html.includes('o=o1'), 'the page links the tenant app');
    assert(html.includes('"@type":"Restaurant"'), 'the page emits Restaurant JSON-LD');
    assert(html.includes('rel="canonical" href="https://foodhubbie.in/roshani-pizza"'), 'the canonical URL is the slug path');
    assert(!/rating|reviewCount|stars/i.test(html), 'no invented ratings');

    // The photo is a CSS layer, never an <img>: a photo that cannot be fetched
    // would paint a broken-image icon, and the name tile has to stay instead.
    assert(!/<img\b/i.test(html), 'renderPage: no <img> element (a dead photo paints no broken icon)');
    assert(html.includes('background-image:url("https://x.test/a.jpg")'), 'renderPage: the photo is a CSS background layer');
    assert(
        styleValue(html, 'class="media-photo"') === 'background-image:url("https://x.test/a.jpg")',
        'renderPage: the style attribute keeps the whole url (a quote inside it must not truncate the attribute)',
    );
    assert(!/style="background-image:url\("/.test(html), 'renderPage: the CSS url quotes cannot close a double-quoted style attribute');
    assert(html.includes('class="media-label" aria-hidden="true">Cheese Pizza</span>'), 'renderPage: the tile carries the dish name');
    assert(html.includes('role="img" aria-label="Cheese Pizza"'), 'renderPage: the tile is labelled for screen readers');
    assert(cssUrl('https://x.test/a.jpg') === 'https://x.test/a.jpg', 'cssUrl: a normal URL is untouched');
    assert(cssUrl('https://x.test/a%20b.jpg') === 'https://x.test/a%20b.jpg', 'cssUrl: an existing percent-escape is not double-encoded');
    assert(cssUrl('https://x.test/a")b.jpg') === 'https://x.test/a%22%29b.jpg', 'cssUrl: a quote or bracket cannot close the CSS string');
    assert(cssUrl('javascript:alert(1)') === '', 'cssUrl: a non-http URL is refused');

    const sm = renderSitemap([{ slug: 'roshani-pizza' }, { slug: 'super-biryani-restaurant' }]);
    assert(sm.includes('<loc>https://foodhubbie.in/roshani-pizza</loc>'), 'the sitemap lists every restaurant page');
    assert(sm.includes('<loc>https://foodhubbie.in/super-biryani-restaurant</loc>'), 'the sitemap lists the second outlet');

    if (!process.exitCode) console.log('restaurant-site self-check OK');
}
