import { child, get, push, set, update, runTransaction } from '../firebase.js';

const changed = () => Error('Table or bill changed. Choose the table again.');
const options = { applyLocally: false };

function available(t) {
    return t && t.active !== false && t.number != null &&
        ((t.status === 'free' && !t.currentSession) || (t.status === 'occupied' && t.currentSession));
}

function claimTable(seed, sid) {
    let first = true;
    return current => {
        const row = first && current == null ? seed : current;
        first = false;
        if (!available(row) || row.currentSession || row.token !== seed.token || row.number !== seed.number) return;
        return { ...row, status:'occupied', currentSession:sid, updatedAt:Date.now() };
    };
}

function openBill(s, id, sid) {
    return s && s.tableId === id && (!s.sessionId || s.sessionId === sid) &&
        s.status === 'active' && !s.posSettled && (!s.expiresAt || s.expiresAt > Date.now());
}

// Preserve other guests' groups and concurrent additions on every retry.
function amend(s, o, undo = false) {
    const {tableId, sessionId, orderId, orderGroupId:gid} = o;
    if (!openBill(s,tableId,sessionId)) return;
    const group = s.orderGroups?.[gid];
    if (gid ? group?.status !== 'active' : Object.keys(s.orderGroups || {}).length) return;
    const ids = s.orders || [];
    if (ids.includes(orderId) !== undo) return;
    const edit = list => undo ? list.filter(k => k !== orderId) : [...list,orderId];
    const result = {...s, orders:edit(ids)};
    if (gid) result.orderGroups = {...s.orderGroups,[gid]:{...group,orders:edit(group.orders || [])}};
    for (const [key,value] of Object.entries({runningTotal:o.subtotal,tax:o.tax,serviceCharge:o.serviceCharge,grandTotal:o.total})) {
        result[key] = Math.round((Number(s[key] || 0) + (undo ? -value : value))*100)/100;
    }
    if (!undo) {
        result.lastActivityAt = Date.now();
        result.expiresAt = result.lastActivityAt + 86400000;
    }
    return result;
}

async function pick(root, total, hasOffer) {
    const rows = Object.entries((await get(child(root,'tables'))).val() || {})
        .filter(([,t]) => available(t))
        .sort((a,b) => String(a[1].number).localeCompare(String(b[1].number),'en',{numeric:true}));
    if (!rows.length) throw Error('No open tables. Check Tables for setup or bills in progress.');
    const dialog = document.createElement('dialog');
    dialog.id='posTableDialog';
    dialog.setAttribute('aria-labelledby','posTableTitle');
    dialog.style.cssText='margin:auto;width:min(420px,94vw);max-height:85dvh;overflow:auto;padding:20px;border:0;border-radius:18px;background:#fff;color:#182433;box-shadow:0 12px 64px #0004';
    dialog.innerHTML = `<div style="display:flex;align-items:center;justify-content:space-between">
        <strong id="posTableTitle" style="font-size:19px">Send to Table</strong>
        <button type="button" style="min-height:44px;padding:0 10px;background:white;color:#465467;border:0">Cancel</button></div>
        <p style="margin:6px 0 14px">Send to Kitchen now. Collect payment later in Tables.</p>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(96px,1fr));gap:8px;max-height:34dvh;overflow:auto"></div>
        <p role="status" style="margin:12px 0"></p>
        <select aria-label="Choose bill" hidden style="width:100%;min-height:44px;margin-bottom:10px"></select>
        <button type="button" disabled class="btn-primary" style="width:100%;min-height:48px">Choose a table</button>`;
    const [cancel,send] = dialog.querySelectorAll('button');
    const grid = dialog.children[2], status = dialog.querySelector('[role=status]'), select = dialog.querySelector('select');
    if (hasOffer) {
        const notice = document.createElement('p');
        notice.style.cssText='background:#fff2df;color:#843b09;border-radius:8px;padding:10px;margin:8px 0';
        notice.textContent='Counter discounts and rewards will not carry over. This ticket uses full prices.';
        dialog.insertBefore(notice,send);
    }
    let selected, confirmed, revision = 0;
    cancel.onclick = () => dialog.close();
    for (const [id,t] of rows) {
        const button = document.createElement('button');
        button.type='button';
        button.style.cssText='min-height:60px;padding:7px;border-radius:10px;border:1px solid #bac6cc;color:#18344a;font-weight:600;white-space:pre-line;background:'+(t.currentSession?'#fff3de':'#eaf9ef');
        button.textContent='Table '+t.number+'\n'+(t.currentSession?'Add items':'Free');
        grid.append(button);
        button.onclick=async () => {
            const rev=++revision;
            for (const item of grid.children) {
                item.style.borderColor=item===button?'#1255b5':'#bac6cc';
                item.setAttribute('aria-pressed',String(item===button));
            }
            send.disabled=true;
            send.textContent='Choose a table';
            select.hidden=true;
            select.replaceChildren();
            status.textContent='Checking table...';
            try {
                if (t.currentSession) {
                    const s=(await get(child(root,'tableSessions/'+t.currentSession))).val();
                    if (rev!==revision) return;
                    if (!openBill(s,id,t.currentSession)) throw changed();
                    const groups=Object.entries(s.orderGroups || {});
                    for (const [gid,g] of groups) if (g.status==='active') select.add(new Option(g.label || gid,gid));
                    if (groups.length && !select.length) throw changed();
                    if (select.length>1) select.add(new Option('Choose a bill','',true,true),0);
                    select.hidden=!select.length;
                }
                selected={id,t};
                status.textContent=t.currentSession?'Add to the existing bill. Guest details stay unchanged.':'Start a new unpaid bill.';
                send.textContent='Send to Table '+t.number+' · ₹'+total.toFixed(2);
                select.onchange=()=>{send.disabled=!!select.length && !select.value;};
                select.onchange();
            } catch(e) { if (rev===revision) status.textContent=e.message; }
        };
    }
    send.onclick=()=>{confirmed={...selected,gid:select.value || null};dialog.close();};
    document.body.append(dialog);
    try {
        dialog.showModal();
        await new Promise(resolve=>dialog.addEventListener('close',resolve,{once:true}));
        return confirmed;
    } finally { dialog.remove(); }
}

async function place(root, choice, data, phone, check) {
    const {id,t} = choice;
    const table = child(root,'tables/'+id);
    const current = (await get(table)).val();
    if (!available(current) || current.number!==t.number || current.token!==t.token ||
        (current.currentSession || null)!==(t.currentSession || null)) throw changed();
    const sid=t.currentSession || push(child(root,'tableSessions')).key;
    const session=child(root,'tableSessions/'+sid);
    const gid=t.currentSession ? choice.gid : push(child(session,'orderGroups')).key;
    const now=Date.now();
    const o={...data,tableId:id,table:String(t.number),tableNo:String(t.number),sessionId:sid,orderGroupId:gid,
        source:'POS',type:'Dine-in',paymentStatus:'Pending',status:'Placed',timestamp:now,
        createdAt:new Date(now).toISOString(),updatedAt:new Date(now).toISOString()};
    const path='orders/'+o.orderId;
    check();
    if (!t.currentSession) {
        const fresh=amend({sessionId:sid,tableId:id,tableNumber:t.number,status:'active',openedAt:now,
            guestCount:1,discount:0,orderGroups:{[gid]:{label:'Group A',status:'active',createdAt:now}}},o);
        const writes={[path]:o,['tableSessions/'+sid]:fresh};
        if (phone) writes['tableSessionsContact/'+sid]={customerPhone:phone,guestPhone:phone,customerName:o.customerName};
        if (!(await runTransaction(table,claimTable(t,sid),options)).committed) throw changed();
        try {
            check();
            await update(root,writes);
        } catch(e) {
            await runTransaction(table,row=>row?.currentSession===sid ? {...row,currentSession:null,status:'free'} : undefined,options);
            throw e;
        }
    } else {
        const ref=child(root,path);
        const seed=(await get(session)).val();
        if (!amend(seed,o)) throw changed();
        check();
        await set(ref,{...o,status:'Pending'});
        let attached=false;
        try {
            check();
            let first=true;
            attached=(await runTransaction(session,s=>{
                const base=first && s==null ? seed : s;
                first=false;
                return amend(base,o);
            },options)).committed;
            if (!attached) throw changed();
            await update(ref,{status:'Placed'});
        } catch(e) {
            if (attached && !(await runTransaction(session,s=>amend(s,o,true),options)).committed)
                throw Error('Check table '+t.number+' and ticket '+o.orderId+' before retrying.');
            await set(ref,null);
            throw e;
        }
    }
    return t.number;
}

export async function sendTicket({root,data,phone,hasOffer,nextId,check}) {
    const choice=await pick(root,data.total,hasOffer);
    if (!choice) return null;
    check();
    const orderId=await nextId();
    const number=await place(root,choice,{...data,orderId},phone,check);
    return {orderId,number};
}
