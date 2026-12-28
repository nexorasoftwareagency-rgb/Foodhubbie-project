/**
 * bot/logger.js
 *
 * Tiny structured logger for the WhatsApp bot. One JSON line per call:
 *   {"ts":"2026-12-27T…Z","level":"info","event":"admin_command","cmd":"report","from":"91****4997@s.whatsapp.net"}
 *
 * Design goals:
 *   - level + timestamp + event + fields (structured, machine-parseable)
 *   - phone / WhatsApp JID values are masked (maskJid) so customer numbers
 *     never land in plain-text logs
 *   - level filtering via LOG_LEVEL env (default: info)
 *   - no new dependency; plain console.log underneath
 */
const { maskJid } = require('./utils.js');

const LEVELS = { error: 0, warn: 1, info: 2, debug: 4 };
let minLevel = LEVELS[String(process.env.LOG_LEVEL || 'info').toLowerCase()] || LEVELS.info;

/** Mask a WhatsApp JID or a raw phone number (keeps only the last 4 digits). */
function mask(value) {
    if (typeof value === 'string') {
        if (value.includes('@')) return maskJid(value);
        const digits = value.replace(/[^0-9]/g, '');
        if (digits.length >= 6) return '****' + digits.slice(-4);
        return value;
    }
    if (Array.isArray(value)) return value.map(mask);
    if (value && typeof value === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(value)) out[k] = mask(v);
        return out;
    }
    return value;
}

function log(level, event, fields = {}) {
    if (LEVELS[level] === undefined || LEVELS[level] > minLevel) return;
    console.log(JSON.stringify({ ts: new Date().toISOString(), level, event, ...mask(fields) }));
}

module.exports = {
    log,
    info: (event, fields) => log('info', event, fields),
    warn: (event, fields) => log('warn', event, fields),
    error: (event, fields) => log('error', event, fields),
    debug: (event, fields) => log('debug', event, fields),
    setLevel: (level) => { minLevel = LEVELS[level] || LEVELS.info; },
    maskJid,
};
