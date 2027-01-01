/**
 * BOT Pure utilities — string helpers, date, formatting, delivery geo.
 * Zero external dependencies.
 */

// ── String helpers ─────────────────────────────────────────────────────────

// Unified order ID → display string. Callers add "#".
// Same logic as Admin/js/utils.js, menu/js/order.js, SupremeAdmin, rider utils.
function formatOrderId(o) {
    const id = typeof o === 'string' ? o : (o && (o.orderId || o.id)) || '';
    if (!id) return 'N/A';
    if (/^(?:.+-)?\d{6}-\d+$/.test(id)) return id;
    const m = String(id).match(/^(\d{4})(\d{2})(\d{2})-(\d+)$/);
    if (m) return `${m[3]}${m[2]}${m[1].slice(2)}-${Number(m[4])}`;
    return String(id).slice(-6).toUpperCase();
}

function formatJid(phone) {
    if (!phone) return null;
    let clean = String(phone).replace(/\D/g, '');
    if (clean.startsWith('0')) clean = clean.substring(1);
    if (clean.length === 10) clean = '91' + clean;
    return (clean.length >= 10) ? (clean + "@s.whatsapp.net") : null;
}

// Dine-in classification — exactly the gate notifyCustomerApp has always used
// (proven live). sessionId alone does NOT mean dine-in: webview delivery orders
// carry a chat sessionId. Lives here because BOTH bot/index.js (loyalty) and
// bot/order-finalizer.js (stock restore) gate on it — one definition, no drift.
function isDineInOrder(order) {
    return !!order && (order.type === 'dine-in' || order.isDineIn || !!order.tableId);
}

function maskJid(jid) {
    if (!jid || !jid.includes('@')) return jid;
    const [phone, domain] = jid.split('@');
    if (phone.length <= 4) return `****@${domain}`;
    return `${phone.substring(0, 2)}****${phone.slice(-4)}@${domain}`;
}

// ── Blocklist check ──────────────────────────────────────────────────────

function isBlockedJid(jid, blockedSet) {
    if (!blockedSet || blockedSet.size === 0) return false;
    const phone = (jid || '').replace(/[^0-9]/g, '');
    return blockedSet.has(jid) || blockedSet.has(phone) ||
        [...blockedSet].some(bn => phone.endsWith(bn) || bn.endsWith(phone));
}

// ── Date / IST helpers ─────────────────────────────────────────────────────

function getISTDateInfo(customDate = null) {
    const now = customDate ? new Date(customDate) : new Date();
    const IST_OFFSET = 5.5 * 60 * 60 * 1000;
    const istTime = new Date(now.getTime() + IST_OFFSET);
    return {
        dateStr: istTime.toISOString().split('T')[0],
        hour: istTime.getUTCHours(),
        minute: istTime.getUTCMinutes(),
        istObject: istTime
    };
}

function getISTDateString(isoString) {
    if (!isoString) return "";
    const date = new Date(isoString);
    const IST_OFFSET = 5.5 * 60 * 60 * 1000;
    const istTime = new Date(date.getTime() + IST_OFFSET);
    return istTime.toISOString().split('T')[0];
}

function parseTime(timeStr) {
    if (!timeStr) return 0;
    const cleanStr = String(timeStr).trim().toUpperCase();
    const isPM = cleanStr.includes('PM');
    const isAM = cleanStr.includes('AM');
    const parts = cleanStr.replace(/AM|PM/i, '').trim().split(':');
    let hours = parseInt(parts[0], 10) || 0;
    const minutes = parseInt(parts[1], 10) || 0;
    if (isPM && hours < 12) hours += 12;
    if (isAM && hours === 12) hours = 0;
    return hours * 60 + minutes;
}

function isShopOpen(openTime, closeTime, statusOverride) {
    if (statusOverride === 'FORCE_OPEN') return true;
    if (statusOverride === 'FORCE_CLOSED') return false;
    if (!openTime || !closeTime) return true;

    const now = new Date();
    const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Kolkata',
        hour: 'numeric',
        minute: 'numeric',
        hourCycle: 'h23'
    });
    const parts = formatter.formatToParts(now);
    const h = parseInt(parts.find(p => p.type === 'hour').value);
    const m = parseInt(parts.find(p => p.type === 'minute').value);
    const currentTime = h * 60 + m;

    const start = parseTime(openTime);
    const end = parseTime(closeTime);

    if (end < start) {
        return currentTime >= start || currentTime <= end;
    }
    return currentTime >= start && currentTime <= end;
}

function randomBetween(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
}

// ── Delivery / Geo ─────────────────────────────────────────────────────────

function calculateDistance(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
}

function getFeeFromSlabs(distance, slabs) {
    if (!slabs || slabs.length === 0) return 0;
    for (const slab of slabs) {
        if (distance <= slab.km) return slab.fee;
    }
    return slabs[slabs.length - 1].fee;
}

// ── Formatting ─────────────────────────────────────────────────────────────

function formatCartSummary(cart) {
    if (!cart || cart.length === 0) return { lines: '_Your cart is empty_', subtotal: 0 };
    let lines = '';
    let subtotal = 0;
    cart.forEach((item, i) => {
        const itemTotal = item.total || 0;
        subtotal += itemTotal;
        lines += `${i + 1}. *${item.name}* (${item.size})\n`;
        if (item.addons && item.addons.length > 0) {
            lines += `   + ${item.addons.map(a => a.name).join(', ')}\n`;
        }
        lines += `   Qty: ${item.quantity} x ₹${item.unitPrice + (item.addons?.reduce((s, a) => s + a.price, 0) || 0)} = ₹${itemTotal}\n`;
        if (i < cart.length - 1) lines += `------------------------\n`;
    });
    return { lines, subtotal };
}

function formatOrderInvoice(orderId, order) {
    const cents=value=>Math.round(Number(value)*100);
    const money=p=>Number.isSafeInteger(p)?'₹'+(p/100).toFixed(2):'Check amount';
    let subtotal=0;
    let itemsText = "";
    Object.values(order.items || order.cart || {}).forEach((item) => {
        const qty = item.quantity || item.qty || 1;
        const price = cents(item.lineTotal ?? item.total ?? ((item.price ?? item.unitPrice ?? 0) * qty));
        subtotal+=price;
        itemsText += `• *${item.name}* (${item.size || 'Regular'}) x${qty} - ${money(price)}\n`;
        if (item.addons && item.addons.length > 0) {
            const addonNames = Array.isArray(item.addons)
                ? item.addons.map(a => a.name).join(", ")
                : Object.keys(item.addons).join(", ");
            itemsText += `  _Addons: ${addonNames}_\n`;
        }
    });
    const displayId = formatOrderId(orderId || order);
    let msg = `🧾 *ORDER SUMMARY*\n`;
    msg += `━━━━━━━━━━━━━━━━━━━━\n`;
    msg += `🆔 *Order ID:* #${displayId}\n`;
    msg += `👤 *Customer:* ${order.customerName || "Guest"}\n`;
    msg += `📍 *Type:* ${order.type || "Online"}\n`;
    msg += `━━━━━━━━━━━━━━━━━━━━\n`;
    msg += `📦 *ITEMS:*\n${itemsText}`;
    msg += `━━━━━━━━━━━━━━━━━━━━\n`;
    msg += `💰 *Subtotal:* ${money(order.subtotal!=null || order.itemTotal!=null?cents(order.subtotal??order.itemTotal):subtotal)}\n`;
    if (order.distanceKm) msg += `📍 *Distance:* ${order.distanceKm} km\n`;
    if (order.deliveryFee) msg += `🚚 *Shipping:* ${money(cents(order.deliveryFee))}\n`;
    if (order.discount) {
        const pctInfo = order.discountMode === 'percent' && order.discountValue ? ` (${order.discountValue}% off)` : '';
        msg += `🎁 *Discount${pctInfo}:* -${money(cents(order.discount))}\n`;
    }
    if (order.tax) msg += `*Tax:* ${money(cents(order.tax))}\n`;
    if (order.serviceCharge) msg += `*Service charge:* ${money(cents(order.serviceCharge))}\n`;
    const total=cents(order.total);
    const reward=Number(order.loyaltyTender?.amountPaise ?? cents(order.loyaltyTender?.amount ?? 0));
    const due=order.totalDue==null?total-reward:cents(order.totalDue);
    msg += `💵 *TOTAL AMOUNT: ${money(total)}*\n`;
    if (![total,reward,due].every(n=>Number.isSafeInteger(n)&&n>=0) || due+reward!==total || order.settlementReview) {
        msg += 'Please confirm the payment record with the restaurant.\n';
    } else {
        if (reward) msg += `🎁 *Loyalty redeemed:* -${money(reward)}\n`;
        if (/^paid$/i.test(order.paymentStatus)) msg += `*PAID*\n`;
        else if (reward && due && !order.paidAt && !order.paymentCollected && !order.paymentEntries &&
            /^(unpaid|pending|)$/i.test(order.paymentStatus||'') && !/cancel|refund|void|walkout/i.test(order.status||'')) {
            msg += `💵 *PAYABLE: ${money(due)}*\n`;
        }
    }
    msg += `━━━━━━━━━━━━━━━━━━━━\n`;
    return msg;
}

function getFunnyFoodJoke() {
    const jokes = [
        "Why did the pizza go to the doctor? It was feeling a bit 'cheesy'! 🍕",
        "What's a pizza's favorite movie? 'Slice of life'! 🎬",
        "What do you call a fake pizza? A 'pepper-phoney'! 🍕",
        "How do you fix a broken pizza? With tomato paste! 🍅",
        "Why did the baker go to jail? He was caught 'kneading' the dough too much! 🍞",
        "What's a pizza's favorite song? 'Slice, Slice, Baby'! 🎵",
        "Why did the pizza delivery guy get a promotion? He always 'delivered' on time! 🚲",
        "What do you call a sleepy pizza? A 'doze-za'! 😴",
        "Why did the tomato turn red? Because it saw the pizza dressing! 🍅",
        "What's the best way to eat pizza? With your mouth! 😋"
    ];
    return jokes[Math.floor(Math.random() * jokes.length)];
}

function getFoodFunnyProgress(status, name = "") {
    const bars = {
        "Confirmed": "✅⬜⬜⬜⬜",
        "Ready": "✅👨‍🍳🔥📦",
        "Out for Delivery": "✅👨‍🍳🔥📦🚀",
        "Delivered": "✅👨‍🍳🔥📦🍕"
    };
    const bar = bars[status] || "⬜⬜⬜⬜⬜";
    return `\n------------------------\n*Progress:* [ ${bar} ]\n`;
}

// ── Warm-up-aware broadcast pacing ──────────────────────────────────────────
// A freshly-linked WhatsApp number is the most ban-prone state there is.
// Multi-recipient loops (rider broadcasts) are the one place we can safely
// slow down without touching customer-facing order replies. This always
// adds *some* delay between recipients (there was none before), and adds
// more during a number's first week since its first-ever successful pairing.
const WARMUP_DAYS = 7;
const WARMUP_DELAY_RANGE_MS = [3000, 5000];
const NORMAL_DELAY_RANGE_MS = [800, 1500];

function getBroadcastDelayRangeMs(firstLinkedAt) {
    if (!firstLinkedAt) return WARMUP_DELAY_RANGE_MS; // unknown age — be conservative
    const daysSinceLink = (Date.now() - firstLinkedAt) / (24 * 60 * 60 * 1000);
    return daysSinceLink < WARMUP_DAYS ? WARMUP_DELAY_RANGE_MS : NORMAL_DELAY_RANGE_MS;
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

// ── Rate Limiter (order notifications) ──────────────────────────────────────
// Sliding-window rate limiter: caps sends per minute to prevent WhatsApp
// rate-limit bans during order bursts (e.g. 100 simultaneous orders).
const ORDER_RATE_LIMIT = 20; // max sends per window
const ORDER_RATE_WINDOW_MS = 60_000; // 1 minute window

class RateLimiter {
    constructor(maxPerWindow = ORDER_RATE_LIMIT, windowMs = ORDER_RATE_WINDOW_MS) {
        this.maxPerWindow = maxPerWindow;
        this.windowMs = windowMs;
        this.timestamps = []; // timestamps of recent sends
    }

    async wait() {
        const now = Date.now();
        // Purge timestamps outside the window
        this.timestamps = this.timestamps.filter(t => now - t < this.windowMs);
        if (this.timestamps.length >= this.maxPerWindow) {
            // Wait until the oldest send expires
            const oldest = this.timestamps[0];
            const waitMs = this.windowMs - (now - oldest) + 50; // +50ms buffer
            console.log(`[RateLimiter] ⏳ Rate limit hit (${this.timestamps.length}/${this.maxPerWindow}). Waiting ${(waitMs / 1000).toFixed(1)}s...`);
            await sleep(waitMs);
            // Purge again after wait
            this.timestamps = this.timestamps.filter(t => Date.now() - t < this.windowMs);
        }
        this.timestamps.push(Date.now());
    }
}

// ── Coupon ─────────────────────────────────────────────────────────────────

// ── Baileys Send Tracker (per-recipient jitter) ────────────────────────────
// Mimics human sending patterns: 2-5s gap between distinct recipients,
// no delay for same-recipient (likely order updates to same customer).
const BAILLEYS_SEND_DELAY_MIN_MS = 2000;
const BAILLEYS_SEND_DELAY_MAX_MS = 5000;
const BAILLEYS_SAME_RECIPIENT_MIN_MS = 2000;

class BaileysSendTracker {
    constructor() {
        this._lastSendByPhone = new Map(); // phone → timestamp
    }

    async waitBeforeSend(phoneNumber) {
        if (!phoneNumber) return;
        const phone = String(phoneNumber).replace(/\D/g, '');
        const lastSend = this._lastSendByPhone.get(phone);
        if (lastSend) {
            const elapsed = Date.now() - lastSend;
            if (elapsed < BAILLEYS_SAME_RECIPIENT_MIN_MS) {
                return; // same recipient, skip delay
            }
        }
        // Different recipient or first send — add jitter
        await sleep(randomBetween(BAILLEYS_SEND_DELAY_MIN_MS, BAILLEYS_SEND_DELAY_MAX_MS));
    }

    trackSend(phoneNumber) {
        if (!phoneNumber) return;
        const phone = String(phoneNumber).replace(/\D/g, '');
        this._lastSendByPhone.set(phone, Date.now());
        // Evict entries older than 5 minutes to prevent memory leak
        const cutoff = Date.now() - 5 * 60 * 1000;
        for (const [p, ts] of this._lastSendByPhone) {
            if (ts < cutoff) this._lastSendByPhone.delete(p);
        }
    }
}

// ── Socket health ──────────────────────────────────────────────────────────

function isSocketDead(sock) {
    if (!sock) return true;
    if (!sock.ws) return true;
    // Baileys 6.x uses custom WebSocketClient (not standard ws library):
    // .isOpen (bool), .isClosing (bool), .isClosed (bool) — NOT .readyState
    if (sock.ws.isClosed || sock.ws.isClosing) return true;
    return false;
}

// ── Outbound Tracker ──────────────────────────────────────────────────
// Tracks daily outbound message counts per outlet in Firebase.
// Path: businesses/{bid}/outlets/{oid}/bot/usage/{IST-date}
// { total, order_notification, rider_broadcast, promo, admin_alert, updatedAt }

class OutboundTracker {
    constructor(dbRef, resolvePath) {
        this._db = dbRef;
        this._resolvePath = resolvePath;
    }

    _istDate() {
        return new Date(Date.now() + 5.5 * 3600000).toISOString().split('T')[0];
    }

    async trackSend(outlet, type) {
        const today = this._istDate();
        const ref = this._db.ref(this._resolvePath(`bot/usage/${today}`, outlet));
        try {
            await ref.transaction((cur) => {
                cur = cur || {};
                cur.total = (cur.total || 0) + 1;
                cur[type] = (cur[type] || 0) + 1;
                cur.updatedAt = Date.now();
                return cur;
            });
        } catch (e) {
            // Best-effort — never crash the bot over analytics
        }
    }
}

// ── Ban-proofing: outbound pacing + wrong-message freeze ──────────────
// Spec: (a) random 4–8s break between bot sends to the same chat;
// (b) 3 continuous non-order-intent messages while the bot waits for
// "menu"/"order" → the bot goes silent toward that JID for 30 minutes
// (chat replies + promos/generic dropped; transactional order notices
// keep flowing — approved utility templates, and dropping them would
// mark a real order "sent" when it wasn't). Admins never accumulate
// strikes (gated at the call site in index.js).
// ponytail: in-memory per-JID state — a restart clears freezes/strikes;
// move to Redis (status:* pattern) only if freezes must survive restarts.
const FREEZE_STRIKES = 3;
const FREEZE_MS = 30 * 60 * 1000;
const STRIKE_CONTINUOUS_MS = 15 * 60 * 1000;
const OUTBOUND_GAP_MIN_MS = 4000;
const OUTBOUND_GAP_MAX_MS = 8000;
const _jidStrikes = new Map();     // last-10-digits → { strikes, lastAt, frozenUntil }
const _lastOutboundAt = new Map(); // jid → last-send timestamp

function freezeKeyOf(jid) {
    const digits = String(jid || '').replace(/[^0-9]/g, '');
    return digits.length >= 10 ? digits.slice(-10) : null;
}

function isJidFrozen(jid) {
    const key = freezeKeyOf(jid);
    const s = key ? _jidStrikes.get(key) : null;
    if (!s || !s.frozenUntil) return false;
    if (s.frozenUntil <= Date.now()) { _jidStrikes.delete(key); return false; }
    return true;
}

// Count a wrong message; returns true when the 30-min freeze just triggered
// (caller must stop replying — this is the 3rd strike).
function recordWrongMessage(jid) {
    const key = freezeKeyOf(jid);
    if (!key) return false;
    const now = Date.now();
    const s = _jidStrikes.get(key) || { strikes: 0 };
    if (s.strikes && now - (s.lastAt || 0) > STRIKE_CONTINUOUS_MS) s.strikes = 0;
    s.strikes += 1;
    s.lastAt = now;
    if (s.strikes >= FREEZE_STRIKES) {
        s.strikes = 0;
        s.frozenUntil = now + FREEZE_MS;
        console.log(`[FREEZE] 🔇 ${maskJid(jid)} hit ${FREEZE_STRIKES} wrong messages — silent for 30 min`);
        _jidStrikes.set(key, s);
        return true;
    }
    _jidStrikes.set(key, s);
    if (_jidStrikes.size > 500) _jidStrikes.clear(); // ponytail: blunt eviction, fine at this scale
    return false;
}

function clearWrongStrikes(jid) {
    const key = freezeKeyOf(jid);
    if (key) _jidStrikes.delete(key);
}

// Random 4–8s minimum gap before the next send to the same person.
async function paceOutboundTo(jid) {
    try {
        const key = String(jid || '');
        if (!key || key.includes('@g.us') || key.includes('@broadcast') || key.includes('@newsletter')) return;
        const now = Date.now();
        const last = _lastOutboundAt.get(key) || 0;
        const gap = OUTBOUND_GAP_MIN_MS + Math.floor(Math.random() * (OUTBOUND_GAP_MAX_MS - OUTBOUND_GAP_MIN_MS + 1));
        const wait = last + gap - now;
        if (wait > 0) {
            console.log(`[PACER] ⏳ ${wait}ms before next send to ${maskJid(key)}`);
            await new Promise((r) => setTimeout(r, wait));
        }
        _lastOutboundAt.set(key, Date.now());
        if (_lastOutboundAt.size > 1000) _lastOutboundAt.clear();
    } catch (_) { /* pacing must never break a send */ }
}

// Promotional bulk sends are OFFICIAL-API (meta) only — on Baileys (unofficial
// WhatsApp Web) they are the top account-ban trigger, so they are hard-blocked.
function isMetaTransport(sock) {
    return !!(sock && sock.user && String(sock.user.id).startsWith('meta:'));
}

// D4 wallet gate: Admin publishes `outlets/{oid}/walletGate` ('low' | 'closed')
// only while billing.wallet.enforce is armed; '' / absent = no gate. 'low' and
// 'closed' both stop the bot handing out a NEW order link (QR/webview clients
// gate themselves). Returns the blocking value, or null when open.
function walletGateBlocks(gate) {
    const g = String(gate || '').trim().toLowerCase();
    return (g === 'low' || g === 'closed') ? g : null;
}

module.exports = {
    formatJid, maskJid, isBlockedJid, isDineInOrder,
    formatOrderId,
    getISTDateInfo, getISTDateString, isShopOpen, randomBetween,
    calculateDistance, getFeeFromSlabs,
    formatCartSummary, formatOrderInvoice, getFunnyFoodJoke, getFoodFunnyProgress,
    isSocketDead,
    getBroadcastDelayRangeMs, sleep,
    RateLimiter, OutboundTracker, BaileysSendTracker,
    isJidFrozen, recordWrongMessage, clearWrongStrikes, paceOutboundTo,
    isMetaTransport, walletGateBlocks
};
