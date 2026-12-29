import { auth, Outlet } from '../firebase.js';
import { canEditTab, canAccessTab, switchTab } from '../ui.js';
import { cloneConfig, formFromConfig, validateForm, esc } from './loyalty-view.js';

const groups = [
    ['Earning', 'Points are based on eligible spend after discounts. Tax and service charges are excluded.', [
        ['earnOn','Earn points on completed sales'], ['dineOn','Credit paid table orders after closure'],
        ['clawOn','Reverse points on cancellation, refund or void'], ['earnRs','Spend per point (Rs)',0.01]]],
    ['Tiers', 'Thresholds use lifetime points. A multiplier of 1.5 earns 50% more.', [
        ['bronzeMult','Bronze multiplier',0.01], ['silverMin','Silver starts at (points)',1], ['silverMult','Silver multiplier',0.01],
        ['goldMin','Gold starts at (points)',1], ['goldMult','Gold multiplier',0.01]]],
    ['Redemption', 'Set a cap of 0 for no percentage limit. Counter and inter-branch controls are in Branches.', [
        ['tableRedeemEnabled','Allow guests to select a reward before requesting a QR bill'],
        ['redeemRs','Value per point (Rs)',0.01], ['maxPct','Maximum share of bill (%)',0.01],
        ['minSpend','Minimum remaining spend (Rs)',0.01]]],
    ['Expiry & occasions', 'Use 0 to disable a rule. Reminders appear in the wallet. Special dates earn bonus points on the first qualifying order that day (India time).', [
        ['expiry','Days of inactivity before expiry',1], ['reminderDays','Days of advance notice',1],
        ['birthdayPoints','Birthday bonus (points)',1], ['anniversaryPoints','Anniversary bonus (points)',1]]]
];

const styles = `#programSettings .lp-nav{display:flex;flex-wrap:wrap;gap:4px;margin:18px 0;border-bottom:1px solid #cbd5e1}
#programSettings .lp-nav button{background:transparent;color:inherit;border:0;padding:10px 12px;min-height:44px;font:inherit;cursor:pointer}
#programSettings .lp-nav [aria-pressed=true]{border-bottom:3px solid #16805d;font-weight:700}
#programSettings fieldset{padding:0;min-width:0;border:0;margin:0}
#programSettings .lp-row{display:flex;gap:14px;align-items:center;justify-content:space-between;min-height:56px;padding:8px 0;border-bottom:1px solid #dbe3e8}
#programSettings input:not([type=checkbox]){width:9rem;max-width:45%;font-size:16px;min-height:44px;padding:8px;border-radius:6px;border:1px solid #94a3b8}
#programSettings input[type=checkbox]{width:20px;height:20px;flex-shrink:0;accent-color:#146c54}
#programSettings p{line-height:1.55;margin:10px 0}
#programSettings button{min-height:44px}
#programSettings :focus-visible{outline:3px solid #14795b;outline-offset:2px}
#programSettings [hidden]{display:none!important}`;

let generation = 0;
export async function mountProgram(host, tab) {
    const run = ++generation;
    const user = auth.currentUser;
    const outlet = Outlet.current;
    const current = () => run === generation && outlet === Outlet.current && user === auth.currentUser;
    const find = id => host.querySelector('#' + id);
    const branches = tab === 'branches';
    host.querySelector('[data-register]')?.remove();
    const status = branches ? find('branchStatus') : host;
    if (!user || !canAccessTab('loyalty')) {
        status.textContent = 'Ask your administrator for Loyalty access.';
        return;
    }
    async function request(path, data = {}) {
        if (!current()) throw new Error('Reopen settings for the current branch.');
        const response = await fetch('https://us-central1-foodhubbie-10.cloudfunctions.net/tableLoyalty/' + path, {
            method:'POST', headers:{ 'Content-Type':'application/json', Authorization:'Bearer ' + await user.getIdToken() },
            body:JSON.stringify({ outlet, ...data }), signal:AbortSignal.timeout(15000)
        });
        const result = await response.json();
        if (!current() || (result.outlet && result.outlet !== outlet)) throw new Error('Branch changed. Reopen settings.');
        if (!response.ok) throw new Error(result.error || 'Please retry.');
        return result;
    }
    let saved;
    try { saved = await request(branches ? 'branches' : 'program'); }
    catch (error) { if (current()) status.textContent = error.message; return; }
    const edit = saved.editable && canEditTab('loyalty');
    const ready = edit ? 'Editing branch ' + outlet : 'View only. An owner or administrator can make changes.';
    if (branches) {
        const fields = find('branchFields');
        fields.disabled = !edit;
        status.textContent = ready;
        find('branchShare').checked = saved.share;
        find('branchCounter').checked = saved.counter;
        if (edit) {
            const box = document.createElement('details');
            host.querySelector('[data-register]')?.remove();
            box.dataset.register = 'true';
            box.innerHTML = '<summary style="padding:14px 0;cursor:pointer">Counter settlement register</summary>' +
                '<p>Newest 100 reservations first. Recheck compares the stored sale and reward without taking another payment.</p>' +
                '<div role="status"></div><div data-list></div><button type="button" class="btn" data-export>Export this page</button> ' +
                '<button type="button" class="btn" data-more>Older entries</button> <button type="button" class="btn" data-first>Latest</button>';
            host.appendChild(box);
            const list = box.querySelector('[data-list]');
            const feedback = box.querySelector('[role=status]');
            let entries = [];
            let loading = false;
            const more = box.querySelector('[data-more]');
            const download = box.querySelector('[data-export]');
            const money = amount => 'Rs ' + (amount / 100).toFixed(2);
            async function refresh(before) {
                if (loading) return;
                loading = true;
                feedback.textContent = 'Loading register...';
                download.disabled = more.disabled = true;
                list.replaceChildren();
                try {
                    const result = await request('register', { before });
                    entries = result.entries;
                    for (const row of entries) {
                        const line = document.createElement('div');
                        line.style.cssText = 'padding:14px 0;border-bottom:1px solid #cbd5e1;overflow-wrap:anywhere';
                        const title = document.createElement('strong');
                        title.textContent = row.orderId + ' / ' + row.state;
                        const note = document.createElement('p');
                        note.textContent = new Date(row.at).toLocaleString('en-IN',{ timeZone:'Asia/Kolkata' }) + ' IST. Issued by ' + row.source +
                            '. Gross ' + money(row.gross) + ', reward ' + money(row.amount) + ', due ' + money(row.due) + '.';
                        line.append(title,note);
                        if (!['reversed','released'].includes(row.state)) {
                            const retry = document.createElement('button');
                            retry.type = 'button';
                            retry.className = 'btn';
                            retry.textContent = 'Recheck sale';
                            retry.onclick = async () => {
                                retry.disabled = true;
                                try {
                                    const result = await request('register',{ entry:row.entry });
                                    row.state = result.state;
                                    title.textContent = row.orderId + ' / ' + row.state;
                                    feedback.textContent = 'Sale verified.';
                                } catch (error) { feedback.textContent = error.message; }
                                finally { retry.disabled = false; }
                            };
                            line.appendChild(retry);
                        }
                        list.appendChild(line);
                    }
                    more.disabled = !result.more;
                    download.disabled = !entries.length;
                    feedback.textContent = entries.length ? entries.length + ' entries' : 'No counter rewards recorded yet.';
                } catch (error) { feedback.textContent = error.message; }
                finally { loading = false; }
            }
            box.ontoggle = () => { if (box.open) refresh(); };
            box.querySelector('[data-first]').onclick = () => refresh();
            more.onclick = () => refresh(entries.at(-1)?.entry);
            download.onclick = () => {
                if (!current()) return;
                const quote = v => '"' + String(v).replace(/^[=+@\\-]/, c => "'" + c).replace(/"/g,'""') + '"';
                const lines = entries.map(r => [quote(new Date(r.at).toISOString()), quote(outlet), quote(r.source), quote(r.orderId),
                    quote(r.state), (r.gross/100).toFixed(2), (r.amount/100).toFixed(2), (r.due/100).toFixed(2)].join(','));
                const csv = ['Reserved UTC,Receiving branch,Issuing branch,Order,Status,Gross INR,Reward INR,Due INR', ...lines].join('\r\n');
                const a = document.createElement('a');
                a.href = URL.createObjectURL(new Blob([csv], { type:'text/csv;charset=utf-8' }));
                a.download = 'counter-settlements.csv';
                a.click();
                setTimeout(() => URL.revokeObjectURL(a.href), 1000);
            };
        }
        find('branchSave').onclick = async () => {
            if (!edit || fields.disabled) return;
            fields.disabled = true;
            try {
                await request('branches', { share:find('branchShare').checked, counter:find('branchCounter').checked });
                status.textContent = 'Branch settings saved.';
            } catch (error) { if (current()) status.textContent = error.message; }
            finally { if (current()) fields.disabled = false; }
        };
        return;
    }
    const config = cloneConfig(saved.config);
    const values = { ...config, ...formFromConfig(config) };
    const row = ([key,label,step]) => '<label class="lp-row"><span>' + label + '</span><input id="lp-' + key + '" ' +
        (step ? 'type="number" min="0" step="' + step + '" value="' + esc(values[key]) + '"' :
        'type="checkbox" ' + (values[key] ? 'checked' : '')) + '></label>';
    host.innerHTML = '<style>' + styles + '</style><div style="max-width:46rem"><h3>Loyalty program</h3><p>' + esc(ready) + '</p>' +
        '<nav aria-label="Loyalty settings" class="lp-nav">' + groups.map(([label],i) =>
        '<button type="button" data-group="' + i + '" aria-pressed="' + (i===0) + '">' + label + '</button>').join('') + '</nav>' +
        '<fieldset id="lp-fields" ' + (edit ? '' : 'disabled') + '>' + groups.map(([,hint,fields],i) =>
        '<div id="lp-page' + i + '" ' + (i ? 'hidden' : '') + '><p>' + hint + '</p>' + fields.map(row).join('') + '</div>').join('') +
        '<p><button type="button" class="btn btn-primary" id="lp-save">Save loyalty rules</button></p></fieldset>' +
        '<p id="lp-status" role="status"></p><button type="button" class="btn" id="lp-catalog">Open reward catalogue</button>' +
        (edit ? '<details style="margin-top:18px"><summary>Member dates</summary><p>Enter the dates the guest agreed to share. Saving replaces both dates. No birth year is stored.</p>' +
        '<fieldset id="lp-dates"><label class="lp-row">Mobile number<input id="lp-phone" type="tel" maxlength="10" autocomplete="off"></label>' +
        '<label class="lp-row">Birthday<input id="lp-birthday" placeholder="MM-DD" maxlength="5"></label>' +
        '<label class="lp-row">Anniversary<input id="lp-anniversary" placeholder="MM-DD" maxlength="5"></label>' +
        '<label class="lp-row">Guest agreed to these dates<input type="checkbox" id="lp-consent"></label>' +
        '<button type="button" class="btn" id="lp-record">Save dates</button> <button type="button" class="btn" id="lp-remove">Remove dates</button></fieldset><p role="status" id="lp-result"></p></details>' : '') +
        '</div>';
    const buttons = host.querySelectorAll('[data-group]');
    buttons.forEach((btn,i) => { btn.onclick = () => buttons.forEach((b,j) => {
        b.setAttribute('aria-pressed', String(i===j));
        find('lp-page'+j).hidden = i!==j;
    }); });
    const message = find('lp-status');
    const controls = find('lp-fields');
    let dirty = false;
    controls.oninput = () => { dirty = true; message.textContent = 'Unsaved changes across loyalty rules.'; };
    find('lp-catalog').onclick = async () => {
        if (dirty) { message.textContent = 'Save your rules before opening the catalogue.'; return; }
        if (!current()) return;
        await switchTab('loyalty');
        document.querySelector('#loyaltyApp [data-view="rewards"]')?.click();
    };
    if (!edit) return;
    find('lp-save').onclick = async () => {
        if (controls.disabled) return;
        const form = {};
        for (const [, , fields] of groups) for (const [key,,step] of fields) {
            const input = find('lp-' + key);
            form[key] = step ? input.value : input.checked;
        }
        const result = validateForm(form,config);
        if (!result.ok) { message.textContent = result.errors[0].msg; return; }
        const fields = { ...result.fields, tableRedeemEnabled:form.tableRedeemEnabled };
        for (const k of ['reminderDays','anniversaryPoints','birthdayPoints']) fields[k] = Number(form[k]);
        controls.disabled = true;
        message.textContent = 'Saving...';
        try {
            saved = await request('program', { fields, snapshot:JSON.stringify(saved.config) });
            dirty = false;
            message.textContent = 'Loyalty rules saved for ' + outlet + '.';
        } catch (error) { message.textContent = error.message; }
        finally { controls.disabled = false; }
    };
    for (const remove of [true,false]) find(remove ? 'lp-remove' : 'lp-record').onclick = async () => {
        const phone = find('lp-phone').value.trim();
        if (remove && !window.confirm('Remove both dates for this member?')) return;
        find('lp-dates').disabled = true;
        try {
            await request('dates', { phone, remove, birthday:find('lp-birthday').value, anniversary:find('lp-anniversary').value, consent:find('lp-consent').checked });
            find('lp-result').textContent = remove ? 'Dates removed.' : 'Dates saved.';
            find('lp-dates').querySelectorAll('input').forEach(el => { el.checked = false; el.value = ''; });
        } catch (error) { find('lp-result').textContent = error.message; }
        finally { find('lp-dates').disabled = false; }
    };
}
