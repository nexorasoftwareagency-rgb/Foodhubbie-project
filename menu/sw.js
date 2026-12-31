const CACHE_NAME = 'menu-shell-v81';
const ASSETS = [
  './index.html',
  './delivery.html',
  './css/app.css',
  './js/app.js',
  './js/ui.js',
  './js/session.js',
  './js/order.js',
  './js/plan-usage.js',
  './js/firebase.js',
  './js/discount.js',
  './js/cart.js',
  './js/delivery.js',
  './js/delivery-order.js',
  './js/geo.js',
  './js/customer.js',
  './js/loyalty-wallet.js',
  './css/loyalty.css',
  './js/app-checkout.js',
  './js/pwa-install.js',
  './shared/app-update.js',
  './shared/combo-math.js',
  './shared/format-order-id.js',
  './shared/discount-rules.js',
  './shared/money-math.js',
  './shared/dish-pricing.js',
  './shared/fcm-support.js',
  './shared/config/vapid.js',
  './manifest.json',
  './icons/icon-192.png',
  './sw.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      for (const url of ASSETS) {
        try { await cache.add(url); } catch (e) { console.warn('[SW] Failed to cache:', url); }
      }
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.map((k) => k !== CACHE_NAME ? caches.delete(k) : null)))
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET' || !event.request.url.startsWith('http')) return;
  if (new URL(event.request.url).origin !== location.origin) return; // ponytail: app-shell caching only — CDN (gstatic) is out of CSP connect-src
  if (event.request.url.includes('firebaseio.com')) return;
  if (event.request.url.includes('identitytoolkit.googleapis.com')) return;
  if (event.request.url.includes('securetoken.googleapis.com')) return;
  if (new URL(event.request.url).pathname.endsWith('/version.json')) return; // deploy watcher: never cache

  event.respondWith(
    // ponytail: network-first — cache is only the offline fallback, never the
    // served answer. Cache-first (`cached || fetch`) made deploys invisible
    // for a visit or two.
    fetch(event.request).then((response) => {
      if (response.status === 200) {
        const clone = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
      }
      return response;
    }).catch(() => caches.match(event.request))
  );
});
