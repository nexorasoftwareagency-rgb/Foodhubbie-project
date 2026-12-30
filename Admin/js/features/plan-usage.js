/** Staff attests collection AFTER the existing operational order update.
 * Usage failures never roll back customer payment or fulfillment; no legacy
 * requests, no amount or rate passed from the browser.
 */
import { auth, BUSINESS_ID, Outlet } from '../firebase.js';
import { state } from '../state.js';
import { showToast } from '../utils.js';
export async function confirmPlanUsage(orderId, action = 'settle') {
    if (state.planAccess?.ledgerEnabled !== true) return;
    const user = auth.currentUser;
    if (!user) return;
    try {
        const endpoint = window.FOODHUBBIE_PLAN_USAGE_ENDPOINT || 'https://us-central1-foodhubbie-10.cloudfunctions.net/tenantPlanUsage';
        const response = await fetch(endpoint+'/'+action, { method:'POST', headers:{'Content-Type':'application/json',Authorization:'Bearer '+await user.getIdToken()},
            body:JSON.stringify({bid:BUSINESS_ID(),oid:Outlet.current,orderId}),signal:AbortSignal.timeout(15000)});
        const data = await response.json();
        if (!response.ok) throw Error(data.error || 'Usage confirmation unavailable');
    } catch (e) {
        console.warn('[PlanUsage] collection evidence pending', orderId, e.message);
        showToast('Payment saved. Usage billing needs review; contact FoodHubbie if this persists.','warning');
    }
}
