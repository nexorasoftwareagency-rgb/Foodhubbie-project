/** Only the explicitly enabled pilot asks for a private checkout ticket.
 * Legacy checkout remains the original direct Firebase flow.
 */
import { get, outletRef, BUSINESS_ID, OUTLET, ensureAnonAuth } from './firebase.js';
export async function preparePlanUsage(order, options = {}) {
    const pilot = (await get(outletRef('planBillingPilot'))).val();
    if (pilot !== true) return;
    let user = options.user;
    if (!user && (order.source === 'APP' || (order.source === 'webview_delivery' && order.channel === 'app'))) user = await ensureAnonAuth();
    const headers = {'Content-Type':'application/json'};
    if (user) headers.Authorization = 'Bearer ' + await user.getIdToken();
    const endpoint = window.FOODHUBBIE_PLAN_USAGE_ENDPOINT || 'https://us-central1-foodhubbie-10.cloudfunctions.net/tenantPlanUsage';
    const response = await fetch(endpoint + '/prepare', {
        method:'POST', headers, signal:AbortSignal.timeout(15000),
        body:JSON.stringify({bid:BUSINESS_ID,oid:OUTLET,orderId:order.orderId,order,tableToken:options.tableToken}),
    });
    const data = await response.json();
    if (!response.ok || data.ready !== true) {
        const error = Error(data.error || 'Could not verify ordering channel. Try again.');
        if (response.status === 403 && data.error?.startsWith('Online ordering is temporarily unavailable.')) error.code = 'PLAN_CHANNEL_PAUSED';
        throw error;
    }
}
