/**
 * Restaurant site pages — `foodhubbie.in/{outlet-slug}`
 * =========================================================
 * A real, server-rendered page per restaurant outlet, so a restaurant that has no
 * domain of its own still has a public business website: the URL goes into the
 * WhatsApp Business App profile, and a Meta / BSP reviewer can open it and see
 * the name, address, phone, hours and menu that the business documents corroborate.
 *
 *   https://foodhubbie.in/roshani-pizza            (canonical, slugified outlet name)
 *   https://foodhubbie.in/superbiryanirestaurant    (alias: same slug without hyphens)
 *
 * The slug IS the outlet name from `outletIndex/{oid}.name` — one source of truth for
 * "what this outlet is called", no second field to keep in sync and no rules change.
 *
 * READ-ONLY BY CONSTRUCTION: this function never writes. It reads the small outlet
 * registry (never the `businesses` tree — the batch-11/14 egress lesson) and ONE
 * outlet's public menu data, exactly like the customer app's public menu read.
 *
 * The page itself is pure and lives in `shared/restaurant-site.js` (vendored
 * byte-for-byte by `scripts/copy-vendor.cjs`), so it can be node-tested without a
 * build and can never drift from the source of truth.
 *
 * Plan: docs/PLAN-RESTAURANT-SITE-PAGES.md
 */

import { onRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import path from 'path';
import { getDB } from '../shared/firebase/admin';

/* eslint-disable @typescript-eslint/no-var-requires */
// `../vendor`, not `../../vendor`: this file compiles to `lib/api/`.
const site = require(path.join(__dirname, '../vendor/shared/restaurant-site.js'));
/* eslint-enable @typescript-eslint/no-var-requires */

const REGISTRY_TTL_MS = 60_000;

interface OutletRow {
    bid: string;
    oid: string;
    name: string;
    slug: string;
}

interface Registry {
    at: number;
    canonical: Map<string, OutletRow>;
    alias: Map<string, OutletRow>;
}

let registry: Registry | null = null;

/**
 * `outletIndex` is the canonical outlet→business registry and it is small (KB).
 * The `businesses` tree is NEVER read — one outlet's own paths are read per request.
 * The slug rules live in the shared renderer, so the static publisher and this
 * function can never disagree about a path.
 */
async function loadRegistry(): Promise<Registry> {
    const now = Date.now();
    if (registry && now - registry.at < REGISTRY_TTL_MS) return registry;

    const snap = await getDB().ref('outletIndex').get();
    const built = site.buildRegistry(snap.val() || {});

    registry = { at: now, canonical: built.canonical, alias: built.alias };
    return registry;
}

const CSP = [
    "default-src 'self'",
    "img-src 'self' data: https://firebasestorage.googleapis.com https://*.firebasestorage.googleapis.com https://*.firebasestorage.app",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "script-src 'none'",
    "connect-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
].join('; ');

function notFound(res: any): void {
    res
        .status(404)
        .set('Content-Type', 'text/html; charset=utf-8')
        .set('Content-Security-Policy', CSP)
        .set('X-Content-Type-Options', 'nosniff')
        .set('Cache-Control', 'public, max-age=60')
        .send(site.renderNotFound());
}

export const outletSite = onRequest(
    { region: 'us-central1', memory: '256MiB', timeoutSeconds: 20, cors: false },
    async (req, res) => {
        const parts = String(req.path || '')
            .split('?')[0]
            .split('/')
            .filter(Boolean);

        // The restaurant sitemap is rendered from the live registry, so a new
        // tenant is listed the moment it is approved (the static sitemap.xml
        // covers the marketing site).
        if (parts.length === 1 && parts[0].toLowerCase() === 'sitemap-outlets.xml') {
            try {
                const reg = await loadRegistry();
                const xml = site.renderSitemap(Array.from(reg.canonical.values()));
                res
                    .status(200)
                    .set('Content-Type', 'application/xml; charset=utf-8')
                    .set('Content-Security-Policy', CSP)
                    .set('X-Content-Type-Options', 'nosniff')
                    .set('Cache-Control', 'public, max-age=3600')
                    .send(xml);
            } catch (err: any) {
                logger.error('[outletSite] sitemap failed', { error: err?.message });
                res.status(500).set('Content-Type', 'application/xml; charset=utf-8').send('<?xml version="1.0"?><urlset></urlset>');
            }
            return;
        }

        if (parts.length !== 1) {
            notFound(res);
            return;
        }

        const key = decodeURIComponent(parts[0]).toLowerCase();
        if (!/^[a-z0-9-]{2,60}$/.test(key)) {
            notFound(res);
            return;
        }

        try {
            const reg = await loadRegistry();
            const entry = reg.canonical.get(key) || reg.alias.get(key) || null;
            if (!entry) {
                notFound(res);
                return;
            }

            const db = getDB();
            const base = `businesses/${entry.bid}/outlets/${entry.oid}`;
            const [storeSnap, catSnap, dishSnap] = await Promise.all([
                db.ref(`${base}/settings/Store`).get(),
                db.ref(`${base}/categories`).get(),
                db.ref(`${base}/dishes`).get(),
            ]);

            const store = storeSnap.val() || {};
            const menu = site.buildMenu(catSnap.val() || {}, dishSnap.val() || {});
            const html = site.renderPage(entry, store, menu, entry.slug);

            res
                .status(200)
                .set('Content-Type', 'text/html; charset=utf-8')
                .set('Content-Security-Policy', CSP)
                .set('X-Content-Type-Options', 'nosniff')
                .set('Referrer-Policy', 'strict-origin-when-cross-origin')
                .set('Cache-Control', 'public, max-age=0, must-revalidate')
                .send(html);
        } catch (err: any) {
            logger.error('[outletSite] render failed', { key, error: err?.message });
            res
                .status(500)
                .set('Content-Type', 'text/html; charset=utf-8')
                .set('Cache-Control', 'no-store')
                .send('<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>Temporarily unavailable</title></head><body><h1>Temporarily unavailable</h1><p>Please try again in a moment.</p></body></html>');
        }
    },
);
