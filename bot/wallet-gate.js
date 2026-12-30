/**
 * D4 wallet gate read — the public `outlets/{oid}/walletGate` flag.
 * bot-control-api publishes it ONLY while `billing.wallet.enforce` is armed
 * ('low' | 'closed', '' when healthy); absent = no gate.
 *
 * Read fresh, not via getData: its 30 s cache would keep handing out order
 * links after the owner flips the flag. Fail open — a DB hiccup must never
 * take ordering down. The decision table lives in utils.walletGateBlocks().
 */
const { db, resolvePath, billingPath } = require('./firebase');

const knownV2 = new Set();
async function getWalletGate(outlet = 'pizza') {
    try {
        const access = (await db.ref(billingPath('planAccess', outlet)).once('value')).val();
        if (access?.version === 2) {
            knownV2.add(outlet);
            const credit = (await db.ref(billingPath('planCredits/whatsappPaise', outlet)).once('value')).val();
            if (access.whatsappActive !== true || access.whatsappFunded !== true || !(credit > 0) || access.stoppedChannels?.whatsapp === true) return 'closed';
            return null;
        }
        const snap = await db.ref(resolvePath('walletGate', outlet)).once('value');
        return String(snap.val() || '').trim().toLowerCase() || null;
    } catch (e) {
        console.warn('[WALLET] gate read failed:', e.message);
        return knownV2.has(outlet) ? 'closed' : null;
    }
}

module.exports = { getWalletGate };
