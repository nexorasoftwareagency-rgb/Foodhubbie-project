/**
 * FoodHubbie ERP | WEB PUSH SUPPORT (pure — no imports, runnable in node or browser)
 * Can THIS browser do web push at all?
 *
 * Firebase Messaging does not fail politely when it cannot: getMessaging()
 * RETURNS an instance, and the SDK's own support check then rejects as an
 * UNHANDLED promise ("messaging/unsupported-browser"). That is an uncaught
 * error on EVERY page load for a browser without PushManager - iOS Safari in a
 * tab (push only works in an installed PWA there), an in-app webview, and the
 * Playwright WebKit the mobile-agent testers drive. It was found by an agent
 * run on 2026-11-30: "Page error: FirebaseError: Messaging: This browser
 * doesn't support the API's required to use the Firebase SDK."
 *
 * A try/catch around getMessaging() cannot catch it (the rejection is
 * asynchronous), so the capability is checked BEFORE the SDK is ever asked for
 * a Messaging instance. The check mirrors Firebase's own isSupported()
 * (service worker + PushManager + IndexedDB) and adds Notification, because
 * getToken() reads Notification.permission and a browser without it throws a
 * bare ReferenceError.
 *
 * Consumers:
 *   Admin/js/fcm-init.js       (the admin's order alerts)
 *   menu/js/pwa-install.js     (the customer app's notifications)
 *
 * menu/shared/fcm-support.js must stay byte-identical to this file
 * (tools/check-shared-twins.cjs guards it).
 */

/**
 * @param {Object} env  the environment to inspect (globalThis by default)
 * @returns {boolean} true when this browser can actually subscribe to push
 */
export function isPushSupported(env = globalThis) {
    if (!env) return false;
    const nav = env.navigator;
    if (!nav || !('serviceWorker' in nav)) return false;
    // Presence is not enough: a browser that DEFINES the global as undefined
    // still cannot push, so the value has to be there.
    if (!env.PushManager) return false;
    if (!env.Notification) return false;
    if (!env.indexedDB) return false;
    return true;
}

// check: node shared/fcm-support.js
if (typeof process !== 'undefined' && process.argv?.[1]?.includes('fcm-support')) {
    import('node:assert').then(({ default: assert }) => {
        const full = {
            navigator: { serviceWorker: {} },
            PushManager: function () { },
            Notification: function () { },
            indexedDB: {},
        };
        assert.strictEqual(isPushSupported(full), true, 'a modern browser can push');

        // the Playwright WebKit / iOS Safari tab case: no PushManager
        const noPush = { ...full, PushManager: undefined };
        assert.strictEqual(isPushSupported(noPush), false, 'no PushManager → no push');

        // a browser that DEFINES the global as undefined still cannot push
        const undefGlobal = { ...full, PushManager: undefined };
        assert.strictEqual('PushManager' in undefGlobal, true, 'the key is present');
        assert.strictEqual(isPushSupported(undefGlobal), false, 'an undefined global is not support');

        // no Notification (the SDK reads Notification.permission)
        const noNotif = { ...full, Notification: undefined };
        assert.strictEqual(isPushSupported(noNotif), false, 'no Notification → no push');

        // no service worker
        assert.strictEqual(isPushSupported({ ...full, navigator: {} }), false, 'no service worker → no push');

        // no IndexedDB
        assert.strictEqual(isPushSupported({ ...full, indexedDB: null }), false, 'no IndexedDB → no push');

        // nothing at all
        assert.strictEqual(isPushSupported(null), false);
        assert.strictEqual(isPushSupported({}), false);

        console.log('fcm-support OK');
    }).catch(e => { console.error(e); process.exit(1); });
}
