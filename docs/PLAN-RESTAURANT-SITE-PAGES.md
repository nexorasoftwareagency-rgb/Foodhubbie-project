# PLAN — Restaurant site pages on `foodhubbie.in/{outlet}`

**Status:** AS BUILT (Phase 1) — 2026-12-12 · **revised 2026-12-17** to the static publisher
**Owner:** Foodhubbie
**Why now:** every restaurant that onboards its own WhatsApp number (coexistence) needs a
public "business website" to put in the WhatsApp Business App profile and to show a Meta /
BSP reviewer. Most restaurants have no domain. A page on our own domain is enough.

---

## 1. Goal

One real, server-rendered page per restaurant outlet, at a stable public URL:

```
https://foodhubbie.in/{outlet-slug}          e.g. https://foodhubbie.in/roshani-pizza
```

The page shows the restaurant's own details (name, address, phone/WhatsApp, hours, menu with
real photos, map + social links, GSTIN/FSSAI when the tenant has them) and offers the two
order paths we already run (WhatsApp ordering, customer app).

Phase 1 is deliberately **basic**: enough content to be credible to a reviewer and to a
customer, nothing more. Improvements (gallery, reviews, reservation, per-dish deep links,
analytics) are Phase 2+ and are listed in §8.

---

## 2. Why a path, not a subdomain

| | Path `foodhubbie.in/roshani-pizza` | Subdomain `roshani-pizza.foodhubbie.in` |
|---|---|---|
| DNS + TLS | none (one domain already live) | one A/CNAME **and one certificate per restaurant** |
| Firebase Hosting | one static file | wildcard custom domains are **not supported** — every subdomain is its own cert |
| Meta / BSP | a valid `https://` URL | identical |
| Cost of 100 restaurants | 0 extra | 100 certificates + 100 DNS records + renewal risk |

A path wins on every axis. The `www` host already 301s to the apex, so the canonical URL is
always `https://foodhubbie.in/{slug}`.

---

## 3. URL contract

### 3.1 The slug IS the outlet name

The path is derived from the outlet's registered name (`outletIndex/{oid}.name`), slugified:

| Outlet name | URL |
|---|---|
| `Roshani Pizza` | `https://foodhubbie.in/roshani-pizza` |
| `Super Biryani Restaurant` | `https://foodhubbie.in/super-biryani-restaurant` |
| `Apex-Anjani` | `https://foodhubbie.in/apex-anjani` |

Rules: lowercase; letters/digits only; every other run of characters becomes a single `-`;
leading/trailing `-` trimmed; max 60 characters; accents folded (`Café` → `cafe`).

**No new database field, no rules change, no admin UI** — the path follows the outlet name
that Supreme already shows, so there is one source of truth for "what this outlet is called".

### 3.2 Alias

The same slug without hyphens also answers **200** (not a redirect), because the owner's own
example URL was `foodhubbie.in/superbiryanirestaurant`:

```
/super-biryani-restaurant   → 200 (canonical)
/superbiryanirestaurant      → 200 (same page, <link rel="canonical"> points at the hyphenated form)
```

### 3.3 Collisions

Two outlets with the same name would fight over one slug. The second one (sorted by outlet id)
gets the outlet id appended: `padmavati`, `padmavati-padmavati`. In practice every tenant
names its outlet, so this is a safety net, not a feature.

### 3.4 Disabled outlets

`outletIndex/{oid}.disabled === true` (soft-delete) → the outlet gets **no page at all** and
the publisher deletes the file it wrote for it. A deleted outlet must not keep a public
website.

### 3.5 Reserved paths

The pages are **static files** in the website publish root (`website/<slug>.html`), and
Firebase Hosting serves exact static files first, then redirects, then rewrites — so
`/pricing`, `/signup`, `/demo`, `/assets/...`, `/robots.txt`, `/sitemap.xml` are untouched by
construction. A hand-written marketing page keeps its path: the publisher refuses to write
over a file that does not carry its own `fh:generated` marker. Unknown paths fall through to
the site's own `404.html`.

---

## 4. Data source (read-only, Admin SDK)

| Path | Used for |
|---|---|
| `outletIndex/{oid}` | slug, outlet name, business id, disabled flag |
| `businesses/{bid}/outlets/{oid}/settings/Store` | store name, entity name, address, `whatsappNumber`, open/close time, GSTIN, FSSAI, lat/lng, Facebook, Instagram, Google review link, tagline |
| `businesses/{bid}/outlets/{oid}/categories` | menu grouping (order, name, image) |
| `businesses/{bid}/outlets/{oid}/dishes` | dish name, price, sizes, image, veg, category |

**Nothing is written.** The publisher never touches tenant data — no live-pizza write, no demo
write, no audit row. It is a pure reader, exactly like the customer app's public menu read.

Visibility rules mirror the customer app (`menu/js/app.js` `loadMenu`):

* a category is shown when `c.visible !== false`;
* a dish is shown when `d.visible !== false && d.stock !== false` and its category is shown;
* the base64 `customerMenuBgImage` is never inlined (legacy demo SVG / old photos) — the page
  uses the real Storage photos.

---

## 5. What the page shows (and why)

| Section | Content | Eligibility role |
|---|---|---|
| Header | restaurant wordmark, `Menu` + `Visit us` links, one action: **Order on WhatsApp** | a real site has navigation |
| Hero | **h1 = restaurant name**, one-line description (tagline / category + address), address, hours, phone, two actions (Order on WhatsApp, Call), one real food photograph | the first screen answers "what is this and what do I do" |
| Visit us | full address (links to Google Maps), opening hours, phone + WhatsApp, GSTIN, FSSAI, Facebook, Instagram, Google reviews link | the fields Meta corroborates against the business documents |
| Menu | every visible dish grouped by category: photo, name, veg mark, price (`₹69 – ₹119` when sizes exist) | proves it is a real operating restaurant |
| Order | **Order on WhatsApp** + **Open the ordering app** (the live customer-app link for that outlet) | the page must be useful, not a wall of text |
| Footer | canonical URL, "Powered by Foodhubbie" | the platform is the publisher |

Also emitted: `<title>`, meta description, canonical link, Open Graph / Twitter tags, and a
`Restaurant` JSON-LD block (name, image, telephone, PostalAddress, geo, openingHours,
priceRange, servesCuisine, sameAs, hasMenu).

**Never emitted:** invented ratings, review counts, testimonials or awards. Only the
tenant's own data appears.

### 5.1 A photo that cannot be fetched never breaks the page

The dish photo is a **CSS background layer** over a name tile — never an `<img>` element.
A failed `<img>` paints a broken-image icon, and a page of 22 broken icons is the opposite
of what a business website has to look like when a reviewer opens it. A background that
cannot be fetched paints **nothing**, so the name tile simply stays.

Three consequences, all deliberate:

* the page needs **no JavaScript** at all, so it also works under the strict
  `script-src 'none'` CSP of the future dynamic variant;
* the photo comes back **by itself** on the next page load as soon as the image host serves
  it again — no rebuild, no redeploy;
* the CSS string is built by `cssUrl()`, which percent-encodes the characters that could
  close the quoted `url("…")`, so a tenant-supplied URL cannot inject CSS.

Cost: the photos are no longer lazily loaded (a CSS background is fetched when the element
is painted). For a 22-dish page that is ~0.5 MB — acceptable for a business page that a
reviewer opens a handful of times.

### 5.2 Legibility

* The action button uses one step darker than the brand orange (`#c93b05`): white on
  `#E84908` is 3.9:1, below WCAG AA for 16px text; the darker tone of the same hue is 5.1:1.
* The header CTA keeps white text — `.head nav a` is more specific than `.btn`, so without
  an explicit rule the button inherited the muted nav colour (about 1.4:1 on orange).
* The media tile's name colour (`#6f6558`) reaches 4.5:1 on its own background.

---

## 6. Architecture — AS BUILT (static publisher)

```
foodhubbie.in/{slug}
    │  Firebase Hosting: static file website/<slug>.html  (cleanUrls → a real 200)
    ▼
tools/build-outlet-sites.cjs   (runs in the website target's predeploy hook)
    │  outletIndex (small, canonical registry — never the `businesses` tree)
    │  settings/Store + categories + dishes for ONE outlet
    ▼
website/<slug>.html  +  website/sitemap-outlets.xml
```

* **Why static and not the Cloud Function.** The first build was a Hosting rewrite to a
  `outletSite` function. The project's Google Cloud billing account was closed on
  2026-12-12, so a Functions deploy is refused (403) — a rewrite to a function that is not
  deployed would 404 every restaurant path. The static publisher needs nothing but a
  database **read** (RTDB public reads still work) and a Hosting deploy (still works).
  The function source is kept as the future dynamic variant and shares the one pure
  renderer, so the slug rules and the page content cannot drift between the two paths.
* **One publisher, not one page per restaurant** — every approved tenant is published by
  the next website deploy.
* **No `businesses` tree read** — the outlet registry is the only index read (the batch-11 /
  batch-14 egress lesson: never download the whole tree).
* **Self-contained CSS** (no external stylesheet dependency) — one request, no broken layout
  if a static asset path changes. Brand tokens are copied from `website/shared.css`
  (`#E84908` accent, `#f6f4ef` surface, `#212529` ink, Inter).
* **The generated pages are committed.** A CI checkout publishes the committed pages and the
  predeploy hook then refreshes them; if the refresh cannot run (no database credential in
  CI), the committed pages are still published instead of a site with no restaurant page at
  all. Every generated page carries `<meta name="fh:generated" content="outlet-site">`, so
  the publisher can recognise and clean up the pages it wrote and a human can tell a
  generated page from a hand-written marketing page.
* **A deploy is never blocked** by the optional refresh: `--deploy` mode warns and keeps the
  committed pages.

---

## 7. What this does NOT do

* It does **not** replace business verification documents (GST/Udyam/shop licence/utility
  bill). A website corroborates; documents decide.
* It does **not** make coexistence onboarding succeed — that depends on the number already
  being active on the WhatsApp Business App.
* It does not yet let a restaurant choose its own slug (see Phase 2).
* It does not send anything to WhatsApp by itself.

---

## 8. Phases

**Phase 1 — AS BUILT (2026-12-12, static publisher 2026-12-17)**
`shared/restaurant-site.js` (pure renderer) + `tools/build-outlet-sites.cjs` (publisher) +
the website predeploy hook + this plan + a static guard.

**Phase 2 — explicit slug + UI (owner-requested later)**
`outletIndex/{oid}.slug` (server-written), a "Website" card in the Admin settings and the
Supreme restaurant profile with copy + QR, a slug change table for 301s, and the page URL
shown next to the "add to WhatsApp profile" instructions.

**Phase 3 — richer page**
Gallery, Google review summary (read-only, opt-in), dish deep links into the customer app,
opening-hours exceptions, `Reserve a table` link, per-page analytics.

---

## 9. Verification gates

1. `node shared/restaurant-site.js` — the renderer's self-check (slug rules, registry,
   menu visibility, price range, eligibility fields, no invented ratings, the CSS URL
   encoder).
2. `npm --prefix FIREBASE_SERVER_MIGRATION/functions run build` — copy-vendor + tsc green,
   with the load check proving the vendored renderer and `app-link.js` really load.
3. `npm run test:outlet-site` — static guard: the website predeploy runs the publisher,
   **no rewrite points at the undeployed function**, the publisher is read-only and never
   reads the `businesses` tree, the disabled-outlet rule lives in the shared renderer, the
   generated pages are tracked, the page carries the eligibility fields and never an
   `<img>` (no broken-image icon).
4. `node tests/published-assets-tracked.check.cjs` — every file the website publishes comes
   from a tracked source file.
5. Live: `/roshani-pizza` → 200 with the restaurant's real name, address, phone and menu;
   the alias form → 200; a disabled outlet → 404; an unknown path → the branded 404;
   `/pricing`, `/signup`, `/demo`, `/robots.txt`, `/sitemap.xml` unchanged;
   `/sitemap-outlets.xml` lists every published restaurant.
6. Browser (390 / 768 / 1440): no horizontal scroll, no console errors, the order CTA
   resolves to the right tenant's app link, and no broken image anywhere.
7. No tenant write of any kind (the publisher is read-only by construction).
