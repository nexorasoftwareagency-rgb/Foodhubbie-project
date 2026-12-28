// Guard for bot/logger.js: structured logging (level + timestamp + event +
// fields) with phone/JID masking and level filtering.
const assert = require('node:assert/strict');

const { info, warn, error, debug, setLevel } = require('../bot/logger.js');

const logs = [];
const origLog = console.log;
console.log = (m) => logs.push(String(m));

try {
    // Default level is 'info': debug must be suppressed.
    setLevel('info');
    info('admin_command', { cmd: 'report', from: '919724649971@s.whatsapp.net' });
    warn('retry', { to: '918899887766@s.whatsapp.net', attempt: 3 });
    debug('should_not_appear', { from: '919724649971' });

    assert.strictEqual(logs.length, 2, 'info + warn logged, debug suppressed');

    const first = JSON.parse(logs[0]);
    assert.strictEqual(first.level, 'info');
    assert.strictEqual(first.event, 'admin_command');
    assert.ok(first.ts, 'timestamp present');
    assert.strictEqual(first.cmd, 'report');
    // Phone/JID masked: last 4 digits only.
    assert.strictEqual(first.from, '91****9971@s.whatsapp.net', 'jid masked');

    const second = JSON.parse(logs[1]);
    assert.strictEqual(second.level, 'warn');
    assert.strictEqual(second.to, '91****7766@s.whatsapp.net', 'jid masked');
    assert.strictEqual(second.attempt, 3);

    // Plain phone numbers (no @) are also masked.
    logs.length = 0;
    info('inbound', { from: '919724649971' });
    assert.strictEqual(JSON.parse(logs[0]).from, '****9971', 'plain phone masked');

    // Debug shown when level lowered.
    setLevel('debug');
    logs.length = 0;
    debug('debug_event', { from: '919724649971@s.whatsapp.net' });
    assert.strictEqual(logs.length, 1, 'debug logged when level=debug');
    assert.strictEqual(JSON.parse(logs[0]).level, 'debug');
} finally {
    console.log = origLog;
}

console.log('bot/logger guard OK');
