/**
 * FoodHubbie ERP | FACEBOOK JS SDK LOADER (browser only)
 *
 * One loader for Meta's Embedded Signup popup, shared by the Admin and Supreme
 * dashboards. Extracted from Supreme's `whatsapp-linking.js` so both surfaces
 * open the same SDK with the same app id and Graph version instead of keeping
 * two copies that can drift.
 *
 * The app id is public; nothing secret belongs in this file. The tenant's
 * access token is written server-side to `waAuth/{bid}/{oid}` and is never
 * referenced by a client.
 *
 * Usage:
 *   import { loadFacebookSdk } from '/shared/facebook-sdk.js';
 *   await loadFacebookSdk();          // resolves with window.FB
 *   window.FB.login(...)
 */

import { META_APP_ID, GRAPH_VERSION } from './whatsapp-config.js';

const SDK_SRC = 'https://connect.facebook.net/en_US/sdk.js';

let sdkLoaded = false;
let inFlight = null;

/**
 * Inject Meta's JS SDK once per page and resolve with `window.FB`.
 * Concurrent callers share one promise, so a double click cannot inject the
 * script twice or hang on a stale `fbAsyncInit`.
 *
 * @param {{ appId?: string, version?: string }} [opts]
 * @returns {Promise<any>} the `FB` global
 */
export function loadFacebookSdk(opts = {}) {
  if (sdkLoaded && window.FB) return Promise.resolve(window.FB);
  if (inFlight) return inFlight;

  const appId = String(opts.appId || META_APP_ID);
  const version = String(opts.version || GRAPH_VERSION);

  inFlight = new Promise((resolve, reject) => {
    window.fbAsyncInit = function () {
      window.FB.init({ appId, cookie: true, xfbml: false, version });
      sdkLoaded = true;
      resolve(window.FB);
    };

    const existing = document.getElementById('facebook-jssdk');
    if (existing) {
      // A tag from an earlier load is already in the document. If FB is up we
      // are done; otherwise the `fbAsyncInit` above fires when it finishes.
      if (window.FB) {
        sdkLoaded = true;
        resolve(window.FB);
      }
      return;
    }

    const script = document.createElement('script');
    script.id = 'facebook-jssdk';
    script.src = SDK_SRC;
    script.async = true;
    script.onerror = () => {
      inFlight = null;
      reject(new Error('Facebook SDK script failed to load'));
    };
    document.body.appendChild(script);
  });

  return inFlight;
}
