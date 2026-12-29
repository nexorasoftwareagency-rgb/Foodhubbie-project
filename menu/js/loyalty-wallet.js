const tabs = { wallet: 'Balance', rewards: 'Rewards', activity: 'Activity' };
const number = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
const display = value => number.format(Number(value) || 0);
const date = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function catalog(rewards, points, enabled) {
    if (!rewards.length) return '<p class="lw-empty">This restaurant has no rewards available yet.</p>';
    return `<ul class="lw-list">${rewards.map(r => {
        const missing = Math.max(0, r.cost - points);
        return `<li><div><strong>${escape(r.label)}</strong><small>${display(r.cost)} points${missing ? ` · ${display(missing)} more needed` : ''}</small></div>
            <button type="button" class="reward-btn" data-reward-id="${escape(r.id)}" ${enabled && !missing ? '' : 'disabled'}>Redeem</button></li>`;
    }).join('')}</ul>`;
}

function balance({ config, points, lifetime, tier, next, lapsed, active, channel, lastOrderAt }) {
    const expires = Number(lastOrderAt) + Number(config?.expiryDays) * 86400000;
    const days = Math.ceil((expires - Date.now()) / 86400000);
    const reminder = !lapsed && points > 0 && lastOrderAt > 0 && config?.expiryDays > 0 && days > 0 && days <= config?.reminderDays
        ? '<p class="lw-note" role="status">Use your points before ' + date.format(expires) + ' or place an eligible order to keep them active.</p>' : '';
    const earn = config?.earnEnabled !== false && (channel !== 'table' || config?.dineInEarnEnabled !== false);
    const timing = channel === 'table' ? 'after the table closes, for paid orders' : 'on eligible completed orders';
    const how = { app: 'Choose the saved reward at checkout.', delivery: 'Use the saved reward at delivery checkout.',
        table: config?.tableRedeemEnabled === true ? 'Choose your saved reward when you request the bill.' : 'Use this saved reward in the app or at delivery checkout.' }[channel];
    return `<div class="lw-balance"><span>Available points</span><strong>${display(points)}</strong><p>${escape(tier)} · ${display(lifetime)} lifetime points</p></div>
        ${next ? `<div class="lw-progress"><span>${display(next.remaining)} lifetime points to ${escape(next.label)}</span>
            <progress max="100" value="${next.percent}" aria-label="Progress to ${escape(next.label)}"></progress></div>` : ''}
        <p class="lw-note">${lapsed ? 'Your points have expired due to inactivity. ' : ''}${earn ? `Earn 1 point for every ₹${display((config?.earnRatePaisePerPoint || 5000) / 100)} of eligible spend ${timing}.` : 'Earning is paused on this channel.'}</p>
        ${reminder}<h3>Saved rewards</h3>${active.length ? `<p class="lw-note">${how}</p><ul class="lw-list">${active.map(r => `<li><div><strong>${escape(r.label)}</strong><small>${display(r.cost)} points redeemed</small></div>${r.code ? `<details><summary>Show at counter</summary><code>${escape(r.code)}</code></details>` : ''}</li>`).join('')}</ul>`
        : '<p class="lw-empty">Rewards you redeem will appear here.</p>'}`;
}

function activity(rows) {
    if (!rows.length) return '<p class="lw-empty">Your recent points and reward activity will appear here.</p>';
    return `<button type="button" data-activity-export>Download recent activity (CSV)</button><ul class="lw-list">${rows.slice(0, 50).map(r => `<li><div><strong>${escape(r.label)}</strong><small>${r.at > 0 ? date.format(r.at) : ''}</small></div><span class="lw-change">${r.change > 0 ? '+' : ''}${display(r.change)} pts</span></li>`).join('')}</ul>`;
}

export function activityCsv(rows) {
    const quote = value => '"' + String(value).replace(/^[=+@\-\t\r]/, c => "'" + c).replace(/"/g, '""') + '"';
    return ['Date (IST),Activity,Points', ...rows.slice(0,50).map(row => [
        quote(row.at > 0 ? date.format(row.at) : ''), quote(row.label), Number(row.change) || 0
    ].join(','))].join('\r\n');
}

export function loyaltyWallet(model) {
    const { view, guest, rewards, points, enabled, rows } = model;
    if (guest) return `<section class="loyalty-wallet"><h2>Loyalty</h2><p class="lw-note">Save your mobile number to see points and redeem rewards at this restaurant.</p><button class="lw-primary" type="button" data-loyalty-account>Open account</button></section>`;
    const navigation = Object.entries(tabs).map(([key, label]) =>
        `<button type="button" data-loyalty-view="${key}" aria-pressed="${key === view}">${label}</button>`).join('');
    const content = view === 'rewards' ? catalog(rewards, points, enabled) : view === 'activity' ? activity(rows) : balance(model);
    return `<section class="loyalty-wallet" aria-label="Loyalty wallet"><nav class="lw-tabs" aria-label="Loyalty sections">${navigation}</nav>${content}</section>`;
}
