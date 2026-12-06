/**
 * FoodHubbie ERP | WHATSAPP CLOUD API CONFIG (pure - no imports)
 *
 * One source for the values both dashboards need to open Meta's Embedded
 * Signup and to talk to the Graph API. Admin and Supreme build the same flow
 * from here, so a config-id or app-id change can never leave one dashboard
 * opening a dead popup.
 *
 * Nothing here is a secret: the app id is public, the config id is public, and
 * the Graph version is a URL segment. The tenant's access token lives at the
 * server-only `waAuth/{bid}/{oid}` node and is never referenced by a client.
 *
 * Runnable self-check: node shared/whatsapp-config.js
 */

/** Meta app id ("Foodhubbie"). */
export const META_APP_ID = '1894358871543574';

/**
 * WhatsApp Embedded Signup configuration id ("Agent Control").
 * Verify in App Dashboard → WhatsApp → Embedded Signup after any Meta-side
 * change; the popup fails with a config error if this id is stale.
 */
export const META_CONFIG_ID = '1089451087291012';

/** Graph API version used by the tenant routes and the ES flow. */
export const GRAPH_VERSION = 'v21.0';

/**
 * Embedded Signup version. `v5` = coexistence available; the popup posts
 * `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING` and carries `is_on_biz_app`.
 */
export const ES_VERSION = 'v5';

/** `https://graph.facebook.com/v21.0` — the base every tenant Graph call uses. */
export const GRAPH_BASE = `https://graph.facebook.com/${GRAPH_VERSION}`;

if (typeof process !== 'undefined' && process.argv?.[1]?.includes('whatsapp-config')) {
    import('node:assert').then(({ default: assert }) => {
        assert.match(META_APP_ID, /^\d{10,20}$/, 'app id is digits');
        assert.match(META_CONFIG_ID, /^\d{10,25}$/, 'config id is digits');
        assert.match(GRAPH_VERSION, /^v\d+\.\d+$/, 'graph version is vN.N');
        assert.strictEqual(ES_VERSION, 'v5', 'coexistence ships on ES v5');
        assert.strictEqual(GRAPH_BASE, `https://graph.facebook.com/${GRAPH_VERSION}`);
        console.log('whatsapp-config OK');
    }).catch(e => { console.error(e); process.exit(1); });
}
