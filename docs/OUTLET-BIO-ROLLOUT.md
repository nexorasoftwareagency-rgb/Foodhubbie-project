# Dynamic restaurant websites (deployment checklist)

## Restaurant owner workflow

* Restaurant Admin > Settings > General > Restaurant website: open the private preview. It uses the current Store inputs (including unsaved values) and the outlet's saved Menu. The preview is a sandboxed browser frame and is not a public URL.
* Save Store details via Save Settings. Update categories/dishes using Menu and Inventory as usual. The public site uses an allowlist of restaurant name, public contact/location/hours, tagline and social URLs; it does not emit tax or license IDs, internal settings, or customer/order data.
* Restaurant owner/manager cannot publish or disable the website. When active, saved edits to these public fields/menu reflect on the next request.

## Supreme publication workflow

Restaurant profile > Restaurant website. A user must already hold Supreme console super access (`isSuper`) and separately have the `admins/{uid}.isSupreme === true` mirror flag or the granted Firebase custom claim `canPublishOutletSite === true`. Ordinary super, support, standalone publication claim, restaurant and anonymous roles do not get the capability. Console sign-in is unchanged. This is enforced by the database, not just the UI.

The first activation reserves the slug derived from the registered name. It retains the same address after a display or registered name change and after deactivation. Resolve collisions before activating; one outlet cannot replace another outlet at the existing slug. Every toggle updates operator UID and server timestamp. Website state is separate from the outlet's disabled, locked, or billing state. It never closes tables, changes orders or deactivates the business. Inactive/unknown/mismatched public addresses are 404. With no-store, new requests won't retain the prior response; a browser tab already open before deactivation can show what it already received.

## Deploy and migrate in two phases

1. Use the **current live** published Rules export as the base; add only the top-level `rules.outletSitePublications` branch from this change and compare two parsed JSON documents before deploying. RTDB deploy replaces the whole ruleset, so never use a dirty working tree rules file. Use `node tools/prepare-outlet-site-rules.cjs <live-export.json> <new-output.json>` for the isolated structural overlay. There is no need to add any child rule under `businesses`.
2. Deploy only the existing `outletSite` Function with the updated handler and its two vendored shared modules. Add only the narrow `/restaurant/**` rewrite to the current live website Hosting configuration. Keep the legacy pages, publisher and sitemap in this first phase.
3. Roll the Admin and Supreme files onto exact deployed source baselines, not the complete branch. From authorized Supreme, explicitly verify the two existing outlet identities and publish only those approved for migration. Check public `/restaurant/roshani-pizza` and `/restaurant/apex-anjani` match their expected name and Menu, keep Order app links, render on desktop/mobile, and make sure a test draft/inactive route is a non-cacheable 404. Do not enable every legacy outlet automatically. No live retesting is required for an unknown tenant: a confirmed unpublished fixture is sufficient.
4. Only after verification, remove the predeploy generator and legacy generated pages; ship the four one-time legacy redirects and remove the outlet sitemap and its robots entry. Keep the marketing sitemap, `/demo`, PWA URLs, printed QR URLs, and other Hosting targets unchanged. Migrate one outlet at a time. Roshani owns the only redirects in this tree. Apex Anjani retains its static page and legacy sitemap entry until separately activated and verified. New sites do not add sitemap entries.

Local verification:
```text
node tests/outlet-site.check.cjs
node tests/outlet-site.browser.mjs
node shared/restaurant-site.js
```

The HTTP suite opens the actual Function callback against synthetic paths only and tests HTTP status, tenant scoping, public output, disabled state, and no-store. Browser tests use an in-memory Firebase stand-in. Neither test contacts production. Firebase Emulator rules tests and both live URL checks should gate release.
