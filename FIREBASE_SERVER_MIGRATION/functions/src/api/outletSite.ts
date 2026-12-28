/** Public restaurant websites: one read-only SSR template with fail-closed publication. */
import { onRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import path from 'path';
import { getDB, initializeAdmin } from '../shared/firebase/admin';

const site = require(path.join(__dirname, '../vendor/shared/restaurant-site.js'));
const publication = require(path.join(__dirname, '../vendor/shared/restaurant-publication.js'));
const CSP = [
  "default-src 'none'", "img-src 'self' https: data:", "style-src 'unsafe-inline' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com", "connect-src 'none'", "script-src 'none'",
  "frame-ancestors 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'",
].join('; ');

export const outletSite = onRequest(
  { region: 'us-central1', memory: '256MiB', timeoutSeconds: 15, cors: false, secrets: ['FIREBASE_DATABASE_URL'] },
  async (req, res) => {
    res.set('Cache-Control', 'no-store').set('Content-Type', 'text/html; charset=utf-8')
      .set('Content-Security-Policy', CSP).set('X-Content-Type-Options', 'nosniff')
      .set('Referrer-Policy', 'no-referrer');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.set('Allow', 'GET, HEAD').status(405).send('Method not allowed');
      return;
    }
    try {
      const page = await publication.resolveRestaurantPage(req.path, async (key: string) => {
        await initializeAdmin();
        return (await getDB().ref(key).get()).val();
      });
      res.status(page.status);
      if (req.method === 'HEAD') res.end();
      else res.send(page.html);
    } catch {
      logger.error('[outletSite] Failed to read restaurant website');
      res.status(503).set('Retry-After', '60').send('Restaurant website temporarily unavailable');
    }
  },
);
