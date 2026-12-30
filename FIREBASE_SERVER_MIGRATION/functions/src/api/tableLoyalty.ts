import { onRequest } from 'firebase-functions/v2/https';
import { getAuth, getDB, initializeAdmin } from '../shared/firebase/admin';
import { HttpError, readJsonBody, routeOf, loyaltyTenantFromToken } from '../shared/http/tenant';
import { join } from 'node:path';

const { planState } = require(join(__dirname, '../vendor/shared/plan-access.js'));
const math = require(join(__dirname, '../vendor/shared/loyalty-math.js'));
const paise = (value: unknown) => Math.max(0, Math.round((Number(value) || 0) * 100));

function key(value: unknown) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(value)) throw new HttpError(422, 'Invalid table or reward reference.');
  return value;
}

// Null on the cold RTDB pass requires a server comparison. Do not
// reconstruct a deleted reward or count a missing node as a successful hold.
async function changeExisting(ref: any, change: (value: any) => any) {
  let present = false;
  const result = await ref.transaction((row: any) => {
    present = row != null;
    return present ? change(row) : null;
  });
  return { committed: result.committed && present };
}

async function loadBill({ bid, oid, sessionId, groupId }: { bid: string; oid: string; sessionId: string; groupId: string }) {
  const db = getDB();
  const outletPath = `businesses/${bid}/outlets/${oid}`;
  const sessionPath = `${outletPath}/tableSessions/${sessionId}`;
  const billPath = groupId ? `${sessionPath}/orderGroups/${groupId}` : sessionPath;
  const lock = `tableLoyaltyClaims/${bid}/${oid}/${sessionId}/${groupId || '_'}`;
  const session = (await db.ref(sessionPath).get()).val();
  const bill = groupId ? session?.orderGroups?.[groupId] : session;
  if (!bill || (!groupId && Object.keys(session?.orderGroups || {}).length)) throw new HttpError(404, 'The selected table bill is unavailable.');
  const orderIds = [...new Set(Object.values(bill.orders || {}).map(key))];
  if (!orderIds.length || orderIds.length > 60) throw new HttpError(422, 'This bill cannot use a reward.');
  const orders = await Promise.all(orderIds.map(id => db.ref(`${outletPath}/orders/${id}`).get().then(snap => snap.val())));
  if (orders.some(o => !o || o.sessionId !== sessionId || (o.orderGroupId && groupId && o.orderGroupId !== groupId))) {
    throw new HttpError(409, 'The bill changed. Open it again.');
  }
  const active = orders.filter(o => o.status !== 'Cancelled');
  return { db, outletPath, billPath, lock, session, bill, active, sessionId, groupId };
}

type BillContext = Awaited<ReturnType<typeof loadBill>>;
const paid = ({ groupId, bill }: BillContext) => groupId ? bill.status === 'paid' : bill.status === 'closed' && !!bill.paidAt;

async function calculate(context: Pick<BillContext, 'db' | 'active' | 'outletPath'>, points: number, discountPaise: number) {
  const { db, active, outletPath } = context;
  const config = (await db.ref(`${outletPath}/loyalty/config`).get()).val() || {};
  const grossPaise = active.reduce((total, order) => total + paise(order.total), 0);
  if (discountPaise > grossPaise) throw new HttpError(422, 'The bill discount exceeds the bill amount.');
  const subtotalPaise = active.reduce((total, order) => total + paise(math.computeEarnBase(order)), 0);
  const rule = { points, redeemValuePaisePerPoint: Number(config.redeemValuePaisePerPoint) || 100,
    minSpendAfterRedemptionPaise: paise(config.minSpendAfterRedemption), subtotalPaise,
    maxRedeemPercentOfOrder: Number(config.maxRedeemPercentOfOrder) || 0 };
  const amountPaise = math.computeTenderPaise({ ...rule, totalDuePaise: grossPaise - discountPaise,
    subtotalPaise: Math.max(0, subtotalPaise - discountPaise) });
  return { amountPaise, grossPaise, duePaise: grossPaise - discountPaise - amountPaise, rule };
}

export async function entitled(bid: string, oid: string) {
  const db = getDB();
  const plan = (await db.ref(`walletBilling/${bid}/${oid}/planAccess`).get()).val();
  if (plan != null && (plan.version === 2 ? !planState(plan).growth : plan.version !== 1 || plan.plan !== 'growth')) return false;
  return (await db.ref(`businesses/${bid}/outlets/${oid}/settings/features/loyalty`).get()).val() !== false;
}

function owner(who: any) {
  return !!(who.isSuper || who.isSupreme || ['owner','admin','super admin'].includes(who.role));
}

async function program(who: any, raw: any) {
  const { bid, oid } = who;
  const db = getDB();
  const ref = db.ref(`businesses/${bid}/outlets/${oid}/loyalty/config`);
  const editable = owner(who);
  if (!editable && who.role !== 'manager') throw new HttpError(403, 'Manager access required.');
  if (raw.fields !== undefined) {
    if (!editable) throw new HttpError(403, 'Administrator access required.');
    const input = raw.fields;
    const fields: any = {};
    for (const flag of ['earnEnabled','dineInEarnEnabled','clawbackEnabled','tableRedeemEnabled']) {
      if (typeof input?.[flag] !== 'boolean') throw new HttpError(422, 'Check all program switches.');
      fields[flag] = input[flag];
    }
    for (const [name, min, max] of [
      ['earnRatePaisePerPoint',1,100000000], ['redeemValuePaisePerPoint',1,100000000],
      ['minSpendAfterRedemption',0,10000000], ['maxRedeemPercentOfOrder',0,100],
      ['expiryDays',0,36500], ['reminderDays',0,365], ['birthdayPoints',0,100000], ['anniversaryPoints',0,100000]
    ] as const) {
      const n = input[name];
      if (!Number.isFinite(n) || n < min || n > max ||
          (!['minSpendAfterRedemption','maxRedeemPercentOfOrder'].includes(name) && !Number.isSafeInteger(n)))
        throw new HttpError(422, 'Check the limits for ' + name + '.');
      fields[name] = n;
    }
    if (fields.reminderDays > fields.expiryDays) throw new HttpError(422, 'Reminder days cannot exceed the expiry period.');
    if (fields.tableRedeemEnabled && (await db.ref(`billingV2Wallet/${bid}/${oid}/enrollment/effectiveAt`).get()).val())
      throw new HttpError(409, 'Table redemption is unavailable on this billing setup.');
    for (const k of ['bronze','silver','gold']) {
      const t = input.tiers?.[k];
      if (!Number.isSafeInteger(t?.min) || t.min < 0 || !Number.isFinite(t.multiplier) || t.multiplier <= 0 || t.multiplier > 100)
        throw new HttpError(422, 'Review tier thresholds and multipliers.');
    }
    const { bronze, silver, gold } = input.tiers;
    if (bronze.min !== 0 || silver.min <= 0 || silver.min >= gold.min) throw new HttpError(422, 'Review tier thresholds.');
    const before = (await ref.get()).val();
    if (JSON.stringify(before) !== raw.snapshot) throw new HttpError(409, 'Program changed. Reopen Loyalty before saving.');
    const result = await ref.transaction(row => {
      if (JSON.stringify(row) !== raw.snapshot) return row === null && before !== null ? null : undefined;
      const tiers: any = {};
      for (const k of ['bronze','silver','gold']) tiers[k] = { ...row?.tiers?.[k], min: input.tiers[k].min, multiplier: input.tiers[k].multiplier };
      return { ...row, ...fields, tiers };
    });
    if (!result.committed) throw new HttpError(409, 'Program changed. Reopen Loyalty before saving.');
  }
  return { config: (await ref.get()).val(), editable, outlet: oid };
}

async function memberDates(who: any, raw: any) {
  if (!owner(who)) throw new HttpError(403, 'Administrator access required.');
  if (!/^[6-9]\d{9}$/.test(raw.phone) || typeof raw.phone !== 'string') throw new HttpError(422, 'Enter a valid mobile number.');
  const db = getDB();
  const { bid, oid } = who;
  const ref = db.ref(`loyaltyDates/${bid}/${oid}/${raw.phone}`);
  if (raw.remove === true) { await ref.remove(); return { removed: true }; }
  if (raw.consent !== true || !(raw.birthday || raw.anniversary)) throw new HttpError(422, 'Confirm consent and enter at least one date.');
  for (const d of [raw.birthday, raw.anniversary]) {
    if (d === '') continue;
    if (typeof d !== 'string' || !/^\d\d-\d\d$/.test(d) || !Number.isFinite(Date.parse('2000-' + d)) ||
        new Date('2000-' + d).toISOString().slice(5,10) !== d) throw new HttpError(422, 'Use MM-DD for each date.');
  }
  if (!(await db.ref(`businesses/${bid}/outlets/${oid}/customers/${raw.phone}/loyalty`).get()).exists())
    throw new HttpError(404, 'No loyalty membership at this branch.');
  await ref.set({ birthday: raw.birthday, anniversary: raw.anniversary, consentAt: Date.now(), by: who.uid });
  return { saved: true };
}

async function requestBill(req: any, raw: any) {
  const token = String(req.headers.authorization || '').match(/^Bearer (.+)$/)?.[1];
  if (!token) throw new HttpError(401, 'Sign in on this device to apply a reward.');
  const auth = await getAuth().verifyIdToken(token).catch(() => null);
  if (!auth) throw new HttpError(401, 'Sign in on this device to apply a reward.');
  const phone = raw.phone;
  if (typeof phone !== 'string' || !/^[6-9]\d{9}$/.test(phone)) throw new HttpError(422, 'Check your mobile number.');
  const bid = key(raw.bid);
  const oid = key(raw.oid);
  if (!(await entitled(bid, oid))) throw new HttpError(403, 'Loyalty requires an enabled Growth program.');
  const { db, outletPath, billPath, lock, session, active, bill } = await loadBill({
    bid, oid, sessionId: key(raw.sessionId), groupId: raw.groupId ? key(raw.groupId) : '',
  });
  const rewardKey = key(raw.rewardKey);
  const rewardRef = db.ref(`${outletPath}/customers/${phone}/rewards/${rewardKey}`);
  const [tableSnap, device, rewardSnap, disabled, enabled] = await Promise.all([
    db.ref(`${outletPath}/tables/${key(session.tableId)}`).get(),
    db.ref(`${outletPath}/customers/${phone}/devices/${auth.uid}`).get(), rewardRef.get(), db.ref(`${outletPath}/disabled`).get(),
    db.ref(`${outletPath}/loyalty/config/tableRedeemEnabled`).get(),
  ]);
  const table = tableSnap.val();
  if (!device.exists() || !table || !raw.tableToken || table.token !== raw.tableToken || table.currentSession !== raw.sessionId
      || table.active === false || disabled.val() === true) throw new HttpError(403, 'This device or table session could not be verified.');
  if (enabled.val() !== true) throw new HttpError(403, 'Table rewards are unavailable at this restaurant.');
  const [effective, captured] = await Promise.all([
    db.ref(`billingV2Wallet/${bid}/${oid}/enrollment/effectiveAt`).get(),
    db.ref(`billingV2Wallet/${bid}/${oid}/legacyCapturedAt`).get(),
  ]);
  const start = effective.val();
  if (Number.isSafeInteger(start) && start > 0 && start <= Date.now() && captured.val() === start) {
    throw new HttpError(409, 'Rewards on this table bill require billing review. Use the Customer App or delivery checkout.');
  }
  if (['paid', 'expired', 'closed', 'cancelled'].includes(bill.status) || !active.length || active.some(o => !['Served', 'Delivered'].includes(o.status) || o.paymentStatus === 'Paid')) {
    throw new HttpError(409, 'Wait until the orders on this bill are served.');
  }
  const reward = rewardSnap.val();
  if (!reward || !['active', 'table-held'].includes(reward.status) || (reward.tableClaim && reward.tableClaim !== lock)) {
    throw new HttpError(409, 'This reward is already used or held for another bill.');
  }
  const quote = await calculate({ db, outletPath, active }, Number(reward.cost), 0);
  if (quote.amountPaise <= 0) throw new HttpError(422, 'This bill does not meet the reward terms.');
  const at = Date.now();
  const claimRef = db.ref(lock);
  const identity = { phone, rewardKey, requestedBy: auth.uid, requestedAt: at, state: 'held' };
  const claim = await claimRef.transaction(current => {
    if (!current) return identity;
    if (current.phone === phone && current.rewardKey === rewardKey && current.state === 'held') return current;
    return undefined;
  });
  if (!claim.committed) throw new HttpError(409, 'This bill already has a reward.');
  const held = await changeExisting(rewardRef, current => {
    const row = current;
    if (!row || !['active', 'table-held'].includes(row.status) || (row.tableClaim && row.tableClaim !== lock)) return undefined;
    return { ...row, status: 'table-held', tableClaim: lock };
  });
  if (!held.committed) {
    await changeExisting(claimRef, current => current?.requestedAt === at && current.phone === phone ? null : undefined);
    throw new HttpError(409, 'The reward is no longer available.');
  }
  const requestKey = `loyalty_${raw.sessionId}_${raw.groupId || 'whole'}`;
  await db.ref().update({ [`${billPath}/loyaltyPending`]: true,
    [`${outletPath}/tableRequests/${requestKey}`]: { tableId: session.tableId, tableNumber: table.number, type: 'bill', status: 'pending', createdAt: at,
      ...(raw.groupId ? { groupId: raw.groupId } : {}) } });
  return { amountPaise: quote.amountPaise };
}

async function staffAction(context: BillContext, route: string, raw: any) {
  const { db, lock, bill, active, outletPath, billPath } = context;
  const ref = db.ref(lock);
  const claim = (await ref.get()).val();
  if (!claim) return { reward: null };
  const rewardRef = db.ref(`${outletPath}/customers/${claim.phone}/rewards/${claim.rewardKey}`);
  const reward = (await rewardRef.get()).val();
  if (route === '/void') {
    if (paid(context) || active.some(row => row.paymentStatus === 'Paid')) throw new HttpError(409, 'Void the table payment before releasing its reward.');
    const lease = await changeExisting(ref, current => current?.requestedAt === claim.requestedAt ? { ...current, state: 'releasing' } : undefined);
    if (!lease.committed) return { reward: null };
    const released = await changeExisting(rewardRef, current => current?.tableClaim === lock
      ? { ...current, status: 'active', tableClaim: null, usedAt: null, lastTableRelease: lock } : undefined);
    if (!released.committed && reward?.lastTableRelease !== lock) throw new HttpError(409, 'The reserved reward needs review.');
    await db.ref().update({ [`${billPath}/loyaltyPending`]: null, [`${billPath}/loyaltyTender`]: null });
    await changeExisting(ref, current => current?.requestedAt === claim.requestedAt && current.state === 'releasing' ? null : undefined);
    return { reward: null };
  }
  if (!reward || reward.tableClaim !== lock) throw new HttpError(409, 'The reserved reward needs review.');
  if (route === '/settled') {
    const collected = Object.values(bill.paymentEntries || {}).reduce<number>((sum, entry: any) => sum + paise(entry?.amount), 0);
    if (!paid(context) || claim.amountPaise !== bill.loyaltyTender?.amountPaise || !claim.amountPaise
      || collected + claim.amountPaise !== paise(bill.paidAmount)) throw new HttpError(409, 'The recorded bill and reward do not match.');
    const settled = await changeExisting(rewardRef, current => current?.tableClaim === lock
      ? { ...current, status: 'used', usedAt: current.usedAt || Date.now() } : undefined);
    if (!settled.committed) throw new HttpError(409, 'The reward changed during settlement. Review its status.');
    const saved = await changeExisting(ref, current => current?.requestedAt === claim.requestedAt && current.state !== 'releasing'
      ? { ...current, state: 'settled' } : undefined);
    if (saved.committed) await db.ref(`${billPath}/loyaltyPending`).remove();
    return { ok: true };
  }
  if (paid(context) || reward.status !== 'table-held') throw new HttpError(409, 'This bill or reward is already settled.');
  const discountPaise = route === '/prepare' ? Number(raw.discountPaise) : 0;
  if (!Number.isSafeInteger(discountPaise) || discountPaise < 0) throw new HttpError(422, 'Invalid bill discount.');
  const quote = await calculate(context, Number(reward.cost), discountPaise);
  if (route === '/prepare') {
    if (quote.amountPaise <= 0 || raw.amountPaise !== quote.amountPaise || raw.grossPaise !== quote.grossPaise) {
      throw new HttpError(409, 'The reward or bill total changed. Open the bill again before taking payment.');
    }
    const result = await changeExisting(ref, current => current && current.state === 'held'
      && (!current.amountPaise || (current.amountPaise === quote.amountPaise && current.discountPaise === discountPaise))
      ? { ...current, amountPaise: quote.amountPaise, discountPaise } : undefined);
    if (!result.committed) throw new HttpError(409, 'The reward was prepared for a different total. Review the bill.');
  }
  return { reward: { label: reward.label || 'Loyalty reward', ...quote } };
}

export async function synchronizeTableReward(bid: string, oid: string, order: any) {
  const marker = order?.loyaltyTableSession;
  if (!marker || marker.sessionId !== order.sessionId) return;
  const context = await loadBill({ bid, oid, sessionId: key(marker.sessionId), groupId: marker.groupId ? key(marker.groupId) : '' });
  if (paid(context)) await staffAction(context, '/settled', {});
  else if (context.bill.loyaltyTender && !context.active.some(row => row.paymentStatus === 'Paid')) await staffAction(context, '/void', {});
}

// A cancelled session can already have cleared its order list. Release only
// unprepared holds. A prepared amount may represent an interrupted payment.
export async function releaseUnusedTableRewards(bid: string, oid: string, sid: string, session: any) {
  if (!['closed', 'expired', 'cancelled'].includes(session?.status)) return;
  const db = getDB();
  const base = `tableLoyaltyClaims/${bid}/${oid}/${sid}`;
  const claims = (await db.ref(base).get()).val() || {};
  for (const [group, claim] of Object.entries<any>(claims)) {
    const bill = group === '_' ? session : session.orderGroups?.[group];
    if (!bill || bill.status === 'paid' || bill.paidAt || bill.loyaltyTender || claim.amountPaise ||
        !['held','releasing'].includes(claim.state)) continue;
    const lock = base + '/' + group;
    const ref = db.ref(lock);
    const lease = await changeExisting(ref, row => row?.requestedAt === claim.requestedAt &&
      !row.amountPaise && ['held', 'releasing'].includes(row.state) ? { ...row, state: 'releasing' } : undefined);
    if (!lease.committed) continue;
    const outlet = `businesses/${bid}/outlets/${oid}`;
    const reward = db.ref(`${outlet}/customers/${key(claim.phone)}/rewards/${key(claim.rewardKey)}`);
    const prior = (await reward.get()).val();
    const released = await changeExisting(reward, row => row?.tableClaim === lock && row.status === 'table-held'
      ? { ...row, status: 'active', tableClaim: null, lastTableRelease: lock } : undefined);
    if (!released.committed && prior?.lastTableRelease !== lock) continue;
    const path = outlet + '/tableSessions/' + sid + (group === '_' ? '' : '/orderGroups/' + group);
    await db.ref(path + '/loyaltyPending').remove();
    await changeExisting(ref, row => row?.requestedAt === claim.requestedAt && row.state === 'releasing' ? null : undefined);
  }
}

// Settings live outside business-level grants. Each branch must opt in independently.
async function branchSettings(who: any, raw: any) {
  const ref = getDB().ref(`loyaltyBranches/${who.bid}/${who.oid}`);
  const editable = who.isSuper || who.isSupreme || ['owner', 'admin', 'super admin'].includes(who.role);
  if (raw.share !== undefined) {
    if (!editable) throw new HttpError(403, 'Only an owner or administrator can change branch settings.');
    if (typeof raw.share !== 'boolean' || typeof raw.counter !== 'boolean') throw new HttpError(422, 'Select both options.');
    await ref.set({ share: raw.share, counter: raw.counter, updatedBy: who.uid, updatedAt: Date.now() });
  }
  const row = (await ref.get()).val();
  return { share: row?.share === true, counter: row?.counter === true, editable, outlet: who.oid };
}

async function counterReward(who: any, raw: any, hold: boolean) {
  const db = getDB();
  const { bid, oid } = who;
  const outletPath = `businesses/${bid}/outlets/${oid}`;
  const phone = String(raw.phone || '');
  if (!/^[6-9]\d{9}$/.test(phone) || !/^LOYAL\d{6}$/.test(raw.code)) throw new HttpError(422, 'Enter the customer phone and reward code.');
  const settings = (await db.ref(`loyaltyBranches/${bid}`).get()).val() || {};
  if (settings[oid]?.counter !== true || (await db.ref(outletPath + '/disabled').get()).val() === true)
    throw new HttpError(403, 'Counter rewards are off for this branch.');
  if ((await db.ref(`billingV2Wallet/${bid}/${oid}/enrollment/effectiveAt`).get()).val())
    throw new HttpError(409, 'Counter rewards require mixed payment billing support.');
  const sources = [oid, ...Object.keys(settings).filter(id => id !== oid && settings[oid].share === true && settings[id]?.share === true)];
  const matches: any[] = [];
  for (const id of sources) {
    const source = `businesses/${bid}/outlets/${key(id)}`;
    if (id !== oid && !(await entitled(bid, id))) continue;
    if (id !== oid && (await db.ref(source + '/disabled').get()).val() === true) continue;
    const path = source + '/customers/' + phone + '/rewards';
    const rows = (await db.ref(path).orderByChild('code').equalTo(raw.code).limitToFirst(2).get()).val() || {};
    for (const [rewardKey, reward] of Object.entries<any>(rows)) {
      if (reward?.code === raw.code && reward.status === 'active') matches.push({ id, rewardKey, reward, path });
    }
  }
  if (matches.length !== 1) throw new HttpError(409, 'No unique active reward found. Check the phone, code and participating branches.');
  const { id, rewardKey, reward, path } = matches[0];
  const active = [{ total: raw.total, subtotal: raw.subtotal, discount: raw.discount }];
  if (![raw.total, raw.subtotal, raw.discount].every(v => Number.isFinite(v) && v >= 0) || raw.discount > raw.subtotal)
    throw new HttpError(422, 'Invalid sale amounts.');
  const quote = await calculate({ db, outletPath, active }, Number(reward.cost), 0);
  if (!(quote.amountPaise > 0)) throw new HttpError(409, 'This sale does not qualify.');
  const tender = { channel: 'pos', sourceOutlet: id, rewardKey, amountPaise: quote.amountPaise, entry: '' };
  if (hold) {
    const orderId = key(raw.orderId);
    if (raw.amountPaise !== quote.amountPaise || raw.sourceOutlet !== id || raw.rewardKey !== rewardKey ||
        (await db.ref(outletPath + '/orders/' + orderId).get()).exists()) throw new HttpError(409, 'Review the sale again.');
    const at = Date.now();
    tender.entry = String(at) + '-' + orderId;
    key(tender.entry);
    const ledger = db.ref(`loyaltyCounterLedger/${bid}/${oid}/${tender.entry}`);
    const start = await ledger.transaction(current => current ? undefined :
      { orderId, at, staff: who.uid, source: id, amount: quote.amountPaise, gross: quote.grossPaise, due: quote.duePaise, state: 'checking' });
    if (!start.committed) throw new HttpError(409, 'This order is already being checked.');
    const result = await changeExisting(db.ref(path + '/' + key(rewardKey)), row =>
      row?.status === 'active' && row.code === raw.code && row.cost === reward.cost
        ? { ...row, status: 'pos-held', posOrder: orderId, posOutlet: oid, posAmount: quote.amountPaise, posAt: at, posEntry: tender.entry, posStaff: who.uid }
        : undefined);
    if (!result.committed) {
      await ledger.remove();
      throw new HttpError(409, 'This reward is no longer available.');
    }
    await changeExisting(ledger, row => ({ ...row, state: 'reserved' }));
  }
  return { tender, duePaise: quote.duePaise };
}

export async function synchronizeCounterReward(bid: string, oid: string, orderId: string, order: any) {
  const tender = order.loyaltyTender;
  if (order.source !== 'POS' || tender?.channel !== 'pos' || !/^[6-9]\d{9}$/.test(order.phone)) return;
  const reverse = ['cancelled','canceled','refunded'].includes(String(order.status).toLowerCase());
  if (!reverse && (order.status !== 'Delivered' || order.paymentStatus !== 'Paid' ||
      paise(order.totalDue) + tender.amountPaise !== paise(order.total))) return;
  const ref = getDB().ref(`businesses/${bid}/outlets/${key(tender.sourceOutlet)}/customers/${order.phone}/rewards/${key(tender.rewardKey)}`);
  const entry = key(tender.entry);
  const ledger = getDB().ref(`loyaltyCounterLedger/${bid}/${oid}/${entry}`);
  const record = (await ledger.get()).val();
  if (!record || record.orderId !== orderId || record.source !== tender.sourceOutlet ||
      record.amount !== tender.amountPaise || (!reverse && (record.gross !== paise(order.total) || record.due !== paise(order.totalDue)))) return;
  const result = await changeExisting(ref, row => {
    if (row.posEntry !== entry) return undefined;
    if (!row || row.posOrder !== orderId || row.posOutlet !== oid || row.posAmount !== tender.amountPaise) return undefined;
    if (reverse) return { ...row, status: 'active', posOrder: null, posOutlet: null, posAmount: null, posAt: null, posEntry: null, lastPosReversal: entry, posStaff: null, usedAt: null };
    return ['pos-held','used'].includes(row.status) ? { ...row, status: 'used', usedAt: row.usedAt || Date.now() } : undefined;
  });
  if (!result.committed && !(reverse && (await ref.get()).val()?.lastPosReversal === entry)) return;
  await changeExisting(ledger, row => row.state === 'reversed' ? undefined :
    { ...row, state: reverse ? 'reversed' : 'settled', checkedAt: Date.now() });
}

async function cancelBeforeCollection(who: any, raw: any) {
  const { bid, oid } = who;
  const db = getDB();
  const entry = key(raw.entry);
  const phone = key(raw.phone);
  if (!/^[6-9]\d{9}$/.test(phone)) throw new HttpError(422, 'Invalid mobile number.');
  const ledger = db.ref(`loyaltyCounterLedger/${bid}/${oid}/${entry}`);
  const record = (await ledger.get()).val();
  if (!record || !['reserved','released'].includes(record.state) || record.orderId !== raw.orderId ||
      (record.staff && record.staff !== who.uid) ||
      (await db.ref(`businesses/${bid}/outlets/${oid}/orders/${key(raw.orderId)}`).get()).exists())
    throw new HttpError(409, 'Check the settlement register. This reservation cannot be released.');
  const reward = db.ref(`businesses/${bid}/outlets/${key(record.source)}/customers/${phone}/rewards/${key(raw.rewardKey)}`);
  const released = await changeExisting(reward, row => record.state === 'reserved' && row.status === 'pos-held' && row.posEntry === entry &&
      row.posOrder === record.orderId && row.posOutlet === oid && row.posStaff === who.uid
      ? { ...row, status:'active', lastPosRelease:entry, posOrder:null, posOutlet:null, posAmount:null, posAt:null, posEntry:null, posStaff:null }
      : undefined);
  // The reward write may have succeeded before a lost response or interrupted ledger write.
  // A retry may finish that entry only. Never clear a subsequent hold.
  if (!released.committed && (!record.staff || record.staff !== who.uid ||
      (await reward.get()).val()?.lastPosRelease !== entry))
    throw new HttpError(409, 'Review the reservation with your administrator.');
  const saved = await changeExisting(ledger, row => row.state === 'reserved'
    ? { ...row, state:'released', checkedAt:Date.now() } : undefined);
  if (!saved.committed && (await ledger.get()).val()?.state !== 'released')
    throw new HttpError(409, 'Review the settlement register with your administrator.');
  return { released:true };
}

async function register(who: any, raw: any) {
  if (!owner(who)) throw new HttpError(403, 'Administrator access required.');
  const { bid, oid } = who;
  const db = getDB();
  const base = `loyaltyCounterLedger/${bid}/${oid}`;
  if (raw.entry) {
    const entry = key(raw.entry);
    const ref = db.ref(base + '/' + entry);
    const record = (await ref.get()).val();
    if (!record) throw new HttpError(404, 'Reservation not found.');
    const order = (await db.ref(`businesses/${bid}/outlets/${oid}/orders/${key(record.orderId)}`).get()).val();
    if (!order || order.loyaltyTender?.entry !== entry) throw new HttpError(409, 'No matching sale. Check for pending sync before contacting support. Reward left unchanged.');
    await synchronizeCounterReward(bid, oid, record.orderId, order);
    const state = (await ref.get()).val()?.state;
    if (!['settled','reversed'].includes(state)) throw new HttpError(409, 'Amounts or reward do not match. Check the receipt.');
    return { state };
  }
  let query = db.ref(base).orderByKey();
  if (raw.before) query = query.endBefore(key(raw.before));
  const rows = Object.entries((await query.limitToLast(101).get()).val() || {}).sort(([a],[b]) => b.localeCompare(a));
  return { more: rows.length > 100, entries: rows.slice(0,100).map(([entry, row]: [string, any]) => ({
    entry, orderId: row.orderId, source: row.source, at: row.at, amount: row.amount, due: row.due, gross: row.gross, state: row.state
  })) };
}

export const tableLoyalty = onRequest({ region: 'us-central1', timeoutSeconds: 30, memory: '256MiB', maxInstances: 4,
  cors: ['https://app.foodhubbie.in', 'https://menu.foodhubbie.in', 'https://foodhubbie-admins.web.app', 'https://foodhubbie-menu.web.app'],
  secrets: ['FIREBASE_DATABASE_URL'] }, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const route = routeOf(req, 'tableLoyalty');
  if (req.method === 'GET' && route === '/health') { res.json({ ok: true }); return; }
  try {
    await initializeAdmin();
    if (req.method !== 'POST' || !['/request', '/quote', '/prepare', '/settled', '/void', '/branches', '/counter', '/reserve', '/program', '/dates', '/register', '/release'].includes(route)) throw new HttpError(404, 'Unavailable.');
    const raw = await readJsonBody(req, route === '/program' ? 65536 : 4000, 'The table request is too large.');
    if (route === '/request') { res.json(await requestBill(req, raw)); return; }
    const who = await loyaltyTenantFromToken(req);
    if (who.isDemo || !['admin', 'owner', 'manager', 'cashier', 'super admin'].includes(who.role) && !who.isSuper && !who.isSupreme) {
      throw new HttpError(403, 'A staff account with table payment access is required.');
    }
    if (raw.outlet && raw.outlet !== who.oid) throw new HttpError(403, 'Switch to your assigned outlet.');
    if (['/branches','/counter','/reserve','/program','/dates'].includes(route) && !(route === '/dates' && raw.remove === true)
        && !(await entitled(who.bid, who.oid))) throw new HttpError(403, 'Loyalty requires Growth. Check Settings > Features or upgrade your plan.');
    if (route === '/release') { res.json(await cancelBeforeCollection(who, raw)); return; }
    if (route === '/register') { res.json(await register(who, raw)); return; }
    if (route === '/program') { res.json(await program(who, raw)); return; }
    if (route === '/dates') { res.json(await memberDates(who, raw)); return; }
    if (route === '/branches') { res.json(await branchSettings(who, raw)); return; }
    if (route === '/counter' || route === '/reserve') { res.json(await counterReward(who, raw, route === '/reserve')); return; }
    const context = await loadBill({ bid: who.bid, oid: who.oid, sessionId: key(raw.sessionId), groupId: raw.groupId ? key(raw.groupId) : '' });
    res.json(await staffAction(context, route, raw));
  } catch (error) {
    if (error instanceof HttpError) { res.status(error.status).json({ error: error.message }); return; }
    res.status(500).json({ error: 'The loyalty request could not be completed. Retry with the same bill and reward.' });
  }
});
