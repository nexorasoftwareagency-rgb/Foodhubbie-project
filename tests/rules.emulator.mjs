// Realtime Database rules tests against the local emulator.
//
//   npx -y firebase-tools emulators:exec --only database --project demo-foodhubbie \
//     "node tests/rules.emulator.mjs"
//
// Needs Java 21+ (firebase-tools requirement). Seeds past the rules with the
// emulator's admin bypass (Authorization: Bearer owner) and authenticates test
// requests with unsigned JWTs - the emulator does not verify signatures, but it
// does require standard claims and a non-empty signature segment.
const HOST = process.env.RTDB_EMULATOR_HOST || '127.0.0.1:9000';
const NS = process.env.RTDB_NS || 'demo-foodhubbie-default-rtdb';
const DB = `http://${HOST}`;

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const NOW = Math.floor(Date.now() / 1000);
const jwt = (uid) => [
  b64({ alg: 'HS256', typ: 'JWT' }),
  b64({
    sub: uid, user_id: uid, uid,
    aud: 'demo-foodhubbie', iss: 'https://securetoken.google.com/demo-foodhubbie',
    iat: NOW, exp: NOW + 3600, auth_time: NOW
  }),
  'ZmFrZQ'
].join('.');

// Firebase anonymous-auth token (the restaurant app signs in this way to place orders).
const anonJwt = (uid) => [
  b64({ alg: 'HS256', typ: 'JWT' }),
  b64({
    sub: uid, user_id: uid, uid,
    aud: 'demo-foodhubbie', iss: 'https://securetoken.google.com/demo-foodhubbie',
    iat: NOW, exp: NOW + 3600, auth_time: NOW,
    firebase: { sign_in_provider: 'anonymous', identities: {} }
  }),
  'ZmFrZQ'
].join('.');
const ADMIN = jwt('ADMIN1');
const ANON1 = anonJwt('ANON1');
const ANON2 = anonJwt('ANON2');
const RIDER = jwt('RIDER1');
const OTHER = jwt('RIDER2');

async function call(method, path, token, body, query = {}) {
  const qs = new URLSearchParams({ ns: NS, ...(token ? { auth: token } : {}), ...query });
  const r = await fetch(`${DB}${path}.json?${qs}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return r.status;
}

async function seed(data) {
  const r = await fetch(`${DB}/.json?ns=${encodeURIComponent(NS)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
    body: JSON.stringify(data)
  });
  if (r.status !== 200) throw new Error(`seed failed ${r.status}`);
}

const ack = { settlementId: 'S1', acknowledged: true, acknowledgedAt: 123, riderUid: 'RIDER1' };
const sos = { riderId: 'RIDER1', riderName: 'R', riderPhone: '9999999999', lat: 1, lng: 2, ts: 3, status: 'active' };
const OUT = '/businesses/b1/outlets/pizza';
const CUST = `${OUT}/customers/9876543210`;
const appOrder = (over = {}) => ({
  orderId: 'APP-1', outlet: 'pizza', type: 'Online', orderMode: 'delivery', source: 'APP', channel: 'app', appUid: 'ANON1',
  customerName: 'Rahul', phone: '9876543210', total: 208.95, status: 'Placed', paymentStatus: 'Pending',
  paymentMethod: 'COD', createdAt: new Date().toISOString(), stockDeducted: false,
  items: [{ name: 'Margherita', quantity: 1, unitPrice: 199, total: 199 }], ...over
});

const archived = {actor:'CASH',anchor:'SOLD',issuedAt:{'.sv':'timestamp'},store:{storeName:'Sample'},bill:{total:100,paymentStatus:'Paid'}};
const archivePath='/receiptArchive/b1/pizza';
const sale = key=>({
  [OUT.slice(1)+'/orders/SOLD']:{...appOrder(),orderId:'SOLD',status:'Delivered',source:'POS',total:100,paymentStatus:'Paid',receiptId:key},
  [archivePath.slice(1)+'/'+key]:archived
});
const adjust=(actor,over={})=>({
  'receiptAdjustments/b1/pizza/a':{actor,at:{'.sv':'timestamp'},kind:'refund',reason:'Returned at counter',method:'Cash',...over},
  [OUT.slice(1)+'/orders/SOLD/adjustedReceiptId']:'a',
  [OUT.slice(1)+'/orders/SOLD/paymentStatus']:'Refunded',
  [OUT.slice(1)+'/orders/SOLD/status']:'Refunded'
});
const closeDay='/dailyClosings/b1/pizza/2026-12-31';
const closeRecord=(actor,version=1,note='')=>({actor,version,note,net:10000,at:{'.sv':'timestamp'},entries:1,counts:[{label:'Cash',actual:10000,expected:10000},{label:'UPI',actual:0,expected:0}]});
const principal=OUT.slice(1)+'/orders/PAY';
const deposit=(amount,actor='LOYMGR')=>({
 'orderDeposits/b1/pizza/PAY':{amount,actor,method:'Cash',at:{'.sv':'timestamp'}},
 [principal+'/depositPaise']:amount,[principal+'/paymentEntries']:[{method:'Cash',amount:amount/100}],
 [principal+'/paymentStatus']:'Partial'
});
const partial=(amount,actor='LOYMGR')=>({
 'partialRefunds/b1/pizza/pay':{amount,actor,kind:'partial',reason:'Missing item',method:'UPI',at:{'.sv':'timestamp'}},
 [principal+'/partialRefundPaise']:amount
});
const rest=amount=>({
 'receiptAdjustments/b1/pizza/pay':{amount,actor:'LOYMGR',kind:'refund',reason:'Balance returned',method:'Cash',at:{'.sv':'timestamp'}},
 [principal+'/paymentStatus']:'Refunded',[principal+'/status']:'Refunded',[principal+'/adjustedReceiptId']:'pay'
});
const complete=(depositPaise)=>({
 [archivePath.slice(1)+'/pay']:{...archived,actor:'LOYMGR',anchor:'PAY',keys:['PAY'],bill:{...archived.bill,depositPaise,paymentEntries:[{method:'Cash',amount:20},{method:'UPI',amount:80}]}},
 [principal+'/receiptId']:'pay',[principal+'/paymentStatus']:'Paid'
});
const tableReturn=(actor='LOYMGR',amount=10000,sessionId='CLOSED')=>({
  'receiptAdjustments/b1/pizza/closed':{actor,at:{'.sv':'timestamp'},kind:'refund',reason:'Full table refund',method:'Cash',amount,sessionId},
  [OUT.slice(1)+'/orders/DINE/adjustedReceiptId']:'closed',
  [OUT.slice(1)+'/orders/DINE/paymentStatus']:'Refunded',
  [OUT.slice(1)+'/orders/DINE/status']:'Refunded'
});
function groupRefund(groupId='A',members=['Y','X'],writeBoth=true){
  const patch={'receiptAdjustments/b1/pizza/group':{...tableReturn()['receiptAdjustments/b1/pizza/closed'],sessionId:'SPLIT',groupId,members}};
  for(const key of writeBoth?['X','Y']:['X']){
    const prefix=OUT.slice(1)+'/orders/'+key+'/';
    Object.assign(patch,{[prefix+'status']:'Refunded',[prefix+'paymentStatus']:'Refunded',[prefix+'adjustedReceiptId']:'group'});
  }
  return patch;
}
const cases = [
  ['cannot omit group member',()=>call('PATCH','/',jwt('LOYMGR'),groupRefund('A',['Y'])),'deny'],
  ['cannot replace group member',()=>call('PATCH','/',jwt('LOYMGR'),groupRefund('A',['X','X'])),'deny'],
  ['cannot refund wrong group',()=>call('PATCH','/',jwt('LOYMGR'),groupRefund('B')),'deny'],
  ['require both order updates',()=>call('PATCH','/',jwt('LOYMGR'),groupRefund('A',['Y','X'],false)),'deny'],
  ['cashier denied group refund',()=>call('PATCH','/',jwt('CASH'),groupRefund()),'deny'],
  ['refund whole selected group',()=>call('PATCH','/',jwt('LOYMGR'),groupRefund()),200],
  ['duplicate group refund denied',()=>call('PATCH','/',jwt('LOYMGR'),groupRefund()),'deny'],
  ['cashier cannot refund closed table',()=>call('PATCH','/',jwt('CASH'),tableReturn('CASH')),'deny'],
  ['wrong outlet cannot refund closed table',()=>call('PATCH','/',jwt('OTHERMGR'),tableReturn('OTHERMGR')),'deny'],
  ['table refund must match session',()=>call('PATCH','/',jwt('LOYMGR'),tableReturn('LOYMGR',10000,'OTHER')),'deny'],
  ['partial table return denied',()=>call('PATCH','/',jwt('LOYMGR'),tableReturn('LOYMGR',5000)),'deny'],
  ['full closed table refund',()=>call('PATCH','/',jwt('LOYMGR'),tableReturn()),200],
  ['repeat closed table refund denied',()=>call('PATCH','/',jwt('LOYMGR'),tableReturn()),'deny'],
  ['cashier cannot save closing',()=>call('PUT',closeDay+'/v1',jwt('CASH'),closeRecord('CASH')),'deny'],
  ['manager can save closing',()=>call('PUT',closeDay+'/v1',jwt('LOYMGR'),closeRecord('LOYMGR')),200],
  ['closing cannot be overwritten',()=>call('PUT',closeDay+'/v1',jwt('LOYMGR'),closeRecord('LOYMGR')),'deny'],
  ['cannot skip a revision',()=>call('PUT',closeDay+'/v3',jwt('LOYMGR'),closeRecord('LOYMGR',3,'Rechecked')),'deny'],
  ['require revision reason',()=>call('PUT',closeDay+'/v2',jwt('LOYMGR'),closeRecord('LOYMGR',2)),'deny'],
  ['manager can revise closing',()=>call('PUT',closeDay+'/v2',jwt('LOYMGR'),closeRecord('LOYMGR',2,'Rechecked')),200],
  ['closing history read',()=>call('GET',closeDay,jwt('LOYMGR')),200],
  ['closing history cashier denied',()=>call('GET',closeDay,jwt('CASH')),'deny'],
  ['closing history wrong outlet denied',()=>call('GET',closeDay,jwt('OTHERMGR')),'deny'],
  ['unpaid delivered order',()=>call('PUT','/'+principal,jwt('LOYMGR'),appOrder({orderId:'PAY',status:'Delivered',total:100})),200],
  ['reject oversized deposit',()=>call('PATCH','/',jwt('LOYMGR'),deposit(10001)),'deny'],
  ['reject cashier deposit',()=>call('PATCH','/',jwt('CASH'),deposit(2000,'CASH')),'deny'],
  ['accept deposit',()=>call('PATCH','/',jwt('LOYMGR'),deposit(2000)),200],
  ['reject duplicate deposit',()=>call('PATCH','/',jwt('LOYMGR'),deposit(2000)),'deny'],
  ['reject mismatched deposit on settlement',()=>call('PATCH','/',jwt('LOYMGR'),complete(3000)),'deny'],
  ['reject cashier balance',()=>call('PATCH','/',jwt('CASH'),complete(2000)),'deny'],
  ['reject incorrect balance',()=>{const patch=complete(2000);patch[archivePath.slice(1)+'/pay'].bill.paymentEntries[1].amount=81;return call('PATCH','/',jwt('LOYMGR'),patch)},'deny'],
  ['settle remaining balance',()=>call('PATCH','/',jwt('LOYMGR'),complete(2000)),200],
  ['oversized partial denied',()=>call('PATCH','/',jwt('LOYMGR'),partial(10001)),'deny'],
  ['cashier refund denied',()=>call('PATCH','/',jwt('CASH'),partial(3000,'CASH')),'deny'],
  ['record partial refund',()=>call('PATCH','/',jwt('LOYMGR'),partial(3000)),200],
  ['duplicate partial denied',()=>call('PATCH','/',jwt('LOYMGR'),partial(3000)),'deny'],
  ['oversized remainder denied',()=>call('PATCH','/',jwt('LOYMGR'),rest(10000)),'deny'],
  ['record refund remainder',()=>call('PATCH','/',jwt('LOYMGR'),rest(7000)),200],

  ['receipt without paid order refused',()=>call('PUT',archivePath+'/a',jwt('CASH'),archived),'deny'],
  ['receipt and sale commit together',()=>call('PATCH','/',jwt('CASH'),sale('a')),200],
  ['receipt can be read in outlet',()=>call('GET',archivePath+'/a',jwt('CASH')),200],
  ['archive private to outlet',()=>call('GET',archivePath,jwt('OTHERMGR')),'deny'],
  ['disabled staff blocked',()=>call('GET',archivePath,jwt('OFFMGR')),'deny'],
  ['customer cannot read receipt',()=>call('GET',archivePath+'/a',ANON1),'deny'],
  ['receipt cannot be edited',()=>call('PUT',archivePath+'/a/bill/total',jwt('CASH'),10),'deny'],
  ['receipt cannot be deleted',()=>call('DELETE',archivePath+'/a',jwt('CASH')),'deny'],
  ['second receipt on paid order refused',()=>call('PATCH','/',jwt('CASH'),sale('b')),'deny'],
  ['adjustment cashier denied',()=>call('PATCH','/',jwt('CASH'),adjust('CASH')),'deny'],
  ['adjustment wrong outlet denied',()=>call('PATCH','/',jwt('OTHERMGR'),adjust('OTHERMGR')),'deny'],
  ['adjustment disabled denied',()=>call('PATCH','/',jwt('OFFMGR'),adjust('OFFMGR')),'deny'],
  ['adjustment forged actor denied',()=>call('PATCH','/',jwt('LOYMGR'),adjust('CASH')),'deny'],
  ['adjustment needs reason',()=>call('PATCH','/',jwt('LOYMGR'),adjust('LOYMGR',{reason:'no'})),'deny'],
  ['refund must change order',()=>call('PUT','/receiptAdjustments/b1/pizza/a',jwt('LOYMGR'),adjust('LOYMGR')['receiptAdjustments/b1/pizza/a']),'deny'],
  ['refund approved',()=>call('PATCH','/',jwt('LOYMGR'),adjust('LOYMGR')),200],
  ['duplicate refund denied',()=>call('PATCH','/',jwt('LOYMGR'),adjust('LOYMGR')),'deny'],
  ['refund delete denied',()=>call('DELETE','/receiptAdjustments/b1/pizza/a',jwt('LOYMGR')),'deny'],
  ['settle table for void',()=>call('PATCH','/',jwt('CASH'),{
    [OUT.slice(1)+'/orders/SEAT']:{...appOrder(),orderId:'SEAT',status:'Served',tableId:'t1',paymentStatus:'Paid',receiptId:'seat'},
    [archivePath.slice(1)+'/seat']:{...archived,anchor:'SEAT',keys:['SEAT']}
  }),200],
  ['manager void and reopen',()=>call('PATCH','/',jwt('LOYMGR'),{
    'receiptAdjustments/b1/pizza/seat':{actor:'LOYMGR',at:{'.sv':'timestamp'},reason:'Entered in error',kind:'void'},
    [OUT.slice(1)+'/orders/SEAT/receiptId']:null,[OUT.slice(1)+'/orders/SEAT/adjustedReceiptId']:'seat',
    [OUT.slice(1)+'/orders/SEAT/paymentStatus']:'Unpaid'
  }),200],
  ['settle reopened order with fresh receipt',()=>call('PATCH','/',jwt('CASH'),{
    [OUT.slice(1)+'/orders/SEAT/receiptId']:'next',[OUT.slice(1)+'/orders/SEAT/paymentStatus']:'Paid',
    [archivePath.slice(1)+'/next']:{...archived,anchor:'SEAT',keys:['SEAT']}
  }),200],
  ['original retained',()=>call('GET',archivePath+'/seat',jwt('CASH')),200],
  ['closing receipt dates',()=>call('GET',archivePath,jwt('LOYMGR'),undefined,{orderBy:'"issuedAt"',startAt:'1',endAt:'9999999999999'}),200],
  ['closing adjustment dates',()=>call('GET','/receiptAdjustments/b1/pizza',jwt('LOYMGR'),undefined,{orderBy:'"at"',startAt:'1',endAt:'9999999999999'}),200],
  ['closing payment dates',()=>call('GET',OUT+'/orders',jwt('LOYMGR'),undefined,{orderBy:'"paidAt"',startAt:'1',endAt:'9999999999999'}),200],
  ['closing other outlet denied',()=>call('GET','/receiptAdjustments/b1/pizza',jwt('OTHERMGR'),undefined,{orderBy:'"at"',startAt:'1'}),'deny'],
  // ── restaurant app orders (source APP) ──
  ['app: anon user places a delivery order', () => call('PUT', `${OUT}/orders/APP-1`, ANON1, appOrder()), 200],
  ['app: anon user places a pickup order', () => call('PUT', `${OUT}/orders/APP-P1`, ANON1, appOrder({ orderId: 'APP-P1', type: 'Pickup', orderMode: 'pickup', paymentMethod: null })), 200],
  ['app: unauthenticated order is refused', () => call('PUT', `${OUT}/orders/APP-2`, null, appOrder({ orderId: 'APP-2' })), 'deny'],
  ['app: non-anonymous login is refused', () => call('PUT', `${OUT}/orders/APP-3`, RIDER, appOrder({ orderId: 'APP-3', appUid: 'RIDER1' })), 'deny'],
  ['app: appUid must match the signer', () => call('PUT', `${OUT}/orders/APP-4`, ANON1, appOrder({ orderId: 'APP-4', appUid: 'ANON2' })), 'deny'],
  ['app: order cannot be created Paid', () => call('PUT', `${OUT}/orders/APP-5`, ANON1, appOrder({ orderId: 'APP-5', paymentStatus: 'Paid' })), 'deny'],
  ['app: order cannot start Delivered', () => call('PUT', `${OUT}/orders/APP-6`, ANON1, appOrder({ orderId: 'APP-6', status: 'Delivered' })), 'deny'],
  ['app: order cannot pre-assign a rider', () => call('PUT', `${OUT}/orders/APP-7`, ANON1, appOrder({ orderId: 'APP-7', riderId: 'RIDER1' })), 'deny'],
  ['app: bad phone number refused', () => call('PUT', `${OUT}/orders/APP-8`, ANON1, appOrder({ orderId: 'APP-8', phone: '12345' })), 'deny'],
  ['app: unknown type refused', () => call('PUT', `${OUT}/orders/APP-9`, ANON1, appOrder({ orderId: 'APP-9', type: 'Dine-in' })), 'deny'],
  ['app: stock already deducted refused', () => call('PUT', `${OUT}/orders/APP-10`, ANON1, appOrder({ orderId: 'APP-10', stockDeducted: true })), 'deny'],
  ['app: owner cancels own Placed order', () => call('PUT', `${OUT}/orders/SEED-APP-PLACED/status`, ANON1, 'Cancelled'), 200],
  ['app: another device cannot cancel it', () => call('PUT', `${OUT}/orders/SEED-APP-PLACED2/status`, ANON2, 'Cancelled'), 'deny'],
  ['app: no cancel once Confirmed', () => call('PUT', `${OUT}/orders/SEED-APP-CONFIRMED/status`, ANON1, 'Cancelled'), 'deny'],
  ['app: customer cannot mark own order Delivered', () => call('PUT', `${OUT}/orders/SEED-APP-PLACED3/status`, ANON1, 'Delivered'), 'deny'],
  ['app: public cannot read an app order', () => call('GET', `${OUT}/orders/SEED-APP-CONFIRMED`, null), 'deny'],
  ['app: admin updates status', () => call('PUT', `${OUT}/orders/SEED-APP-CONFIRMED/status`, ADMIN, 'Ready'), 200],
  ['rider acks own existing settlement', () => call('PUT', `${OUT}/settlements/RIDER1/S1/riderAck`, RIDER, ack), 200],
  ['rider acks with serverTimestamp', () => call('PUT', `${OUT}/settlements/RIDER1/S1/riderAck`, RIDER, { ...ack, acknowledgedAt: { '.sv': 'timestamp' } }), 200],
  ['rider edits own amountCollected', () => call('PATCH', `${OUT}/settlements/RIDER1/S1`, RIDER, { amountCollected: 999999 }), 'deny'],
  ['rider acks another rider settlement', () => call('PUT', `${OUT}/settlements/RIDER2/S1/riderAck`, RIDER, { ...ack, riderUid: 'RIDER2' }), 'deny'],
  ['rider acks non-existent settlement', () => call('PUT', `${OUT}/settlements/RIDER1/NEW/riderAck`, RIDER, { ...ack, settlementId: 'NEW' }), 'deny'],
  ['rider ack with extra child', () => call('PUT', `${OUT}/settlements/RIDER1/S1/riderAck`, RIDER, { ...ack, extra: 1 }), 'deny'],
  ['rider ack claiming another riderUid', () => call('PUT', `${OUT}/settlements/RIDER2/S1/riderAck`, OTHER, ack), 'deny'],
  ['admin writes settlement', () => call('PUT', `${OUT}/settlements/RIDER1/S1`, ADMIN, { riderId: 'RIDER1', amountCollected: 5000 }), 200],
  ['admin deletes settlement', () => call('DELETE', `${OUT}/settlements/RIDER1/S1`, ADMIN), 200],
  ['rider raises own SOS', () => call('PUT', '/sosAlerts/RIDER1/A2', RIDER, sos), 200],
  ['rider resolves own SOS', () => call('PATCH', '/sosAlerts/RIDER1/A1', RIDER, { status: 'resolved', resolvedAt: 5 }), 200],
  ['SOS riderId mismatch', () => call('PUT', '/sosAlerts/RIDER1/A3', RIDER, { ...sos, riderId: 'RIDER2' }), 'deny'],
  ['SOS non-numeric lat', () => call('PUT', '/sosAlerts/RIDER1/A4', RIDER, { ...sos, lat: 'x' }), 'deny'],
  ['SOS bad status value', () => call('PUT', '/sosAlerts/RIDER1/A5', RIDER, { ...sos, status: 'weird' }), 'deny'],
  ['non-admin writes rating', () => call('PUT', '/ratings/RIDER1/O1', OTHER, { riderId: 'RIDER1', rating: 5, createdAt: 1 }), 'deny'],
  ['admin writes rating', () => call('PUT', '/ratings/RIDER1/O2', ADMIN, { riderId: 'RIDER1', rating: 5, createdAt: 1 }), 200],
  ['unauthenticated write control', () => call('PUT', `${OUT}/settlements/RIDER1/S1/x`, null, 1), 'deny'],
  ['redeem: device-bound request accepted', () => call('PUT', `${OUT}/bot/redeemQueue/req-1`, ANON1, { phone: '9876543210', rewardId: 'free_fries', requestedAt: 1, outlet: 'pizza', appUid: 'ANON1' }), 200],
  ['redeem: signed-out request refused', () => call('PUT', `${OUT}/bot/redeemQueue/req-1b`, null, { phone: '9876543210', rewardId: 'free_fries', requestedAt: 1, outlet: 'pizza', appUid: 'ANON1' }), 'deny'],
  ['redeem: legacy shape without appUid refused', () => call('PUT', `${OUT}/bot/redeemQueue/req-2`, ANON1, { phone: '9876543210', rewardId: 'free_fries', requestedAt: 1, outlet: 'pizza' }), 'deny'],
  ['redeem: appUid must match the signer', () => call('PUT', `${OUT}/bot/redeemQueue/req-2b`, ANON2, { phone: '9876543210', rewardId: 'free_fries', requestedAt: 1, outlet: 'pizza', appUid: 'ANON1' }), 'deny'],
  ['redeem: unregistered device refused', () => call('PUT', `${OUT}/bot/redeemQueue/req-2c`, ANON2, { phone: '9876543210', rewardId: 'free_fries', requestedAt: 1, outlet: 'pizza', appUid: 'ANON2' }), 'deny'],
  ['redeem request with a bad phone', () => call('PUT', `${OUT}/bot/redeemQueue/req-3`, ANON1, { phone: '123', rewardId: 'free_fries', requestedAt: 1, outlet: 'pizza', appUid: 'ANON1' }), 'deny'],
  ['redeem request for another outlet', () => call('PUT', `${OUT}/bot/redeemQueue/req-4`, ANON1, { phone: '9876543210', rewardId: 'free_fries', requestedAt: 1, outlet: 'cake', appUid: 'ANON1' }), 'deny'],
  ['client deletes a redeem request', () => call('DELETE', `${OUT}/bot/redeemQueue/req-1`, ANON1), 'deny'],
  ['client forges a redemption record', () => call('PUT', `${CUST}/rewards/forged`, null, { rewardId: 'free_fries', label: 'Free Fries', cost: 0, code: 'LOYAL0000', status: 'active', redeemedAt: 1, outlet: 'pizza' }), 'deny'],
  ['client reads its own redemptions', () => call('GET', `${CUST}/rewards`, ANON1), 200],
  // ── phone privacy: customer data is readable only by registered devices ──
  ...['staff','attendance','leave','shifts','payrollRuns','audit/staffChanges'].flatMap(path =>
    ['STAFFADMIN','LOYMGR','LOYOWNER','CASH','FLOOR','CUSTOM','OTHERMGR','OFFMGR'].map(uid =>
      ['staff: '+uid+' reads '+path, () => call('GET', OUT+'/'+path, jwt(uid)),
        ['STAFFADMIN','LOYMGR','LOYOWNER'].includes(uid) ? 200 : 'deny'])),
  ['staff: no parent read', () => call('GET','/businesses/b1',jwt('CASH')), 'deny'],
  ['staff: no outlet read', () => call('GET',OUT,jwt('FLOOR')), 'deny'],
  ['staff: manager cannot grant roles', () => call('PUT',OUT+'/settings/roles/lead',jwt('LOYMGR'),{name:'Lead',level:1,tabs:['staff-management']}),'deny'],
  ['staff: admin creates custom role', () => call('PUT',OUT+'/settings/roles/lead',jwt('STAFFADMIN'),{name:'Lead',level:0,tabs:['live']}),200],
  ['staff: manager records shift', () => call('PUT',OUT+'/shifts/2026-W52',jwt('LOYMGR'),{CASH:[{day:2,startMinute:60,endMinute:120}]}),200],
  ['staff: custom role cannot delete', () => call('DELETE',OUT+'/shifts/2026-W52',jwt('CUSTOM')),'deny'],
  ['staff: cashier cannot alter attendance', () => call('PUT',OUT+'/attendance/2026-12-29/CASH',jwt('CASH'),{inAt:'2026-12-29T11:00:00Z'}),'deny'],
  ['staff: manager can clock in', () => call('PUT',OUT+'/attendance/2026-12-29/CASH',jwt('LOYMGR'),{inAt:'2026-12-29T11:00:00Z'}),200],
  ['staff: manager closes payroll', () => call('PUT',OUT+'/payrollRuns/run1',jwt('LOYMGR'),{periodStart:'2026-12-01',periodEnd:'2026-12-31',lines:[{netPay:10}],closedAt:'2026-12-31'}),200],
  ['staff: payroll cannot be erased', () => call('DELETE',OUT+'/payrollRuns/run1',jwt('STAFFADMIN')),'deny'],
  ['staff: manager provisions login, staff and email index together', () => call('PATCH','/',jwt('LOYMGR'),{
    'admins/junior': {role:'cashier',outlet:'pizza',businessId:'b1',email:'junior@test.in',name:'Junior'},
    'businesses/b1/outlets/pizza/staff/junior':{role:'cashier',isActive:true,displayName:'Junior',discountCeilingPct:0,email:'junior@test.in'},
    'businesses/b1/outlets/pizza/emailIndex/abcd':'junior'
  }),200],
  ['notify log: client cannot forge a delivery', () => call('PUT',OUT+'/notifyLog/fake',jwt('STAFFADMIN'),{sent:true}),'deny'],
  ['staff: manager creates cashier', () => call('PUT',OUT+'/staff/newcash',jwt('LOYMGR'),{role:'cashier',isActive:true,displayName:'Cashier',discountCeilingPct:0,email:'cash@test.in'}),200],
  ['staff: manager cannot promote to admin', () => call('PUT',OUT+'/staff/newcash/role',jwt('LOYMGR'),'admin'),'deny'],
  ['staff: cannot access employee pay', () => call('GET',OUT+'/staff/newcash/rate',jwt('FLOOR')),'deny'],
  ['staff: manager cannot create privileged login', () => call('PUT','/admins/promote',jwt('LOYMGR'),{email:'test@example.org',businessId:'b1',outlet:'pizza',role:'Admin'}),'deny'],
  ['loyalty: owner edits program', () => call('PUT', OUT + '/loyalty/config/expiryDays', jwt('LOYOWNER'), 45), 200],
  ['loyalty: manager cannot edit program', () => call('PUT', OUT + '/loyalty/config/expiryDays', jwt('LOYMGR'), 12), 'deny'],
  ['loyalty: manager cannot adjust points', () => call('PUT', CUST + '/loyalty/pointsAdjustment', jwt('LOYMGR'), 4), 'deny'],
  ['loyalty: manager can still update sale count', () => call('PUT', CUST + '/orderCount', jwt('LOYMGR'), 2), 200],
  ['loyalty: saved rewards require server', () => call('PUT', CUST + '/rewards/test', jwt('LOYMGR'), { status:'active' }), 'deny'],
  ['loyalty: private member dates unavailable to client', () => call('GET','/loyaltyDates/b1/pizza', jwt('LOYMGR')), 'deny'],
  ['privacy: owner device reads own loyalty', () => call('GET', `${CUST}/loyalty`, ANON1), 200],
  ['privacy: stranger device cannot read loyalty', () => call('GET', `${CUST}/loyalty`, ANON2), 'deny'],
  ['privacy: signed-out cannot read loyalty', () => call('GET', `${CUST}/loyalty`, null), 'deny'],
  ['privacy: owner can read own registered device', () => call('GET', `${CUST}/devices/ANON1`, ANON1), 200],
  ['privacy: unregistered client can probe only own device entry', () => call('GET', `${CUST}/devices/ANON2`, ANON2), 200],
  ['privacy: coupon owner can read claims', () => call('GET', `${CUST}/claimedCoupons`, ANON1), 200],
  ['privacy: coupon claims are device-bound', () => call('GET', `${CUST}/claimedCoupons`, ANON2), 'deny'],
  ['privacy: coupon owner can read the selected usage count', () => call('GET', `${CUST}/discountUsage/sample`, ANON1), 200],
  ['privacy: coupon usage count is device-bound', () => call('GET', `${CUST}/discountUsage/sample`, ANON2), 'deny'],
  ['privacy: full coupon usage object stays private', () => call('GET', `${CUST}/discountUsage`, ANON1), 'deny'],
  ['privacy: owner profile can still hydrate', () => call('GET', `${CUST}/app`, ANON1), 200],
  ['privacy: outlet admin can still read entire customer record', () => call('GET', CUST, ADMIN), 200],
  ['privacy: stranger cannot read profile', () => call('GET', `${CUST}/app`, ANON2), 'deny'],
  ['privacy: stranger cannot read orders (delivery code)', () => call('GET', `${CUST}/orders`, ANON2), 'deny'],
  ['privacy: stranger cannot read rewards', () => call('GET', `${CUST}/rewards`, ANON2), 'deny'],
  ['privacy: stranger cannot list devices', () => call('GET', `${CUST}/devices`, ANON2), 'deny'],
  ['privacy: stranger cannot read link code', () => call('GET', `${CUST}/link`, ANON2), 'deny'],
  ['privacy: stranger cannot write profile', () => call('PUT', `${CUST}/app`, ANON2, { name: 'Evil', phone: '9876543210', consent: { offers: true, orderUpdates: true }, updatedAt: 2 }), 'deny'],
  ['privacy: owner writes own profile', () => call('PUT', `${CUST}/app`, ANON1, { name: 'Rahul', phone: '9876543210', consent: { offers: true, orderUpdates: true }, updatedAt: 3 }), 200],
  ['privacy: stranger cannot claim an owned number', () => call('PUT', `${CUST}/devices/ANON2`, ANON2, { at: Date.now() }), 'deny'],
  ['privacy: stranger cannot add device with wrong code', () => call('PUT', `${OUT}/customers/9000000001/devices/ANON1`, ANON1, { at: Date.now(), code: '00000000' }), 'deny'],
  ['privacy: device joins with the right code', () => call('PUT', `${OUT}/customers/9000000001/devices/ANON1`, ANON1, { at: Date.now(), code: '12345678' }), 200],
  ['privacy: first device claims a fresh number', () => call('PUT', `${OUT}/customers/9123456780/devices/ANON1`, ANON1, { at: Date.now() }), 200],
  ['privacy: cannot register someone else\'s uid', () => call('PUT', `${OUT}/customers/9111111111/devices/ANON2`, ANON1, { at: Date.now() }), 'deny'],
  ['privacy: signed-out cannot claim', () => call('PUT', `${OUT}/customers/9222222222/devices/X`, null, { at: Date.now() }), 'deny'],
  ['privacy: restaurant admin reads customer', () => call('GET', `${CUST}/orders`, ADMIN), 200],
  ['privacy: restaurant admin resets the lock', () => call('DELETE', `${OUT}/customers/9000000001/devices`, ADMIN), 200],
  ['privacy: owner makes a link code', () => call('PUT', `${CUST}/link`, ANON1, { code: '87654321', exp: Date.now() + 600000 }), 200],
  ['privacy: stranger cannot make a link code', () => call('PUT', `${CUST}/link`, ANON2, { code: '87654321', exp: Date.now() + 600000 }), 'deny'],
];

await seed({
  admins: { ADMIN1: { email: 'a@b.c', outlet: 'pizza' },
    STAFFADMIN: { outlet:'pizza', role:'Admin', businessId:'b1' },
    CASH: { outlet:'pizza', role:'cashier', businessId:'b1' },
    FLOOR: { outlet:'pizza', role:'waiter', businessId:'b1' },
    CUSTOM: { outlet:'pizza', role:'lead', businessId:'b1' },
    OTHERMGR: { outlet:'cake', role:'manager', businessId:'b1' },
    OFFMGR: { outlet:'pizza', role:'manager', businessId:'b1' },
    LOYOWNER: { outlet: 'pizza', role:'Owner', businessId:'b1' },
    LOYMGR: { outlet:'pizza', role:'Manager', businessId:'b1' } },
  receiptArchive:{b1:{pizza:{group:{...archived,issuedAt:100,anchor:'X',keys:['Y','X'],bill:{...archived.bill,tableNo:'07',orderId:'SPLIT / A'}},closed:{...archived,issuedAt:100,anchor:'DINE',keys:['DINE'],bill:{...archived.bill,tableNo:'07',orderId:'CLOSED'}}}}},
  riderIndex: { RIDER1: { bid: 'b1', outlet: 'pizza' } },
  sosAlerts: { RIDER1: { A1: { riderId: 'RIDER1', riderName: 'R', lat: 1, lng: 2, ts: 3, status: 'active' } } },
  businesses: {
    b1: {
      outlets: {
        pizza: {
          staff: { OFFMGR:{ role:'manager', isActive:false }, CASH:{ role:'cashier', isActive:true } },
          tableSessions:{SPLIT:{tableId:'T7',status:'closed',orderGroups:{A:{status:'paid',paidAmount:100,orders:['Y','X']},B:{status:'paid',paidAmount:100,orders:['Z']}}},CLOSED:{tableId:'T7',status:'closed',paidAmount:100,orders:['DINE']}},
          orders: {
            ...Object.fromEntries(['X','Y','Z'].map(key=>[key,{...appOrder(),source:'QR',type:'Dine-in',tableId:'T7',sessionId:'SPLIT',receiptId:key==='Z'?'other':'group',paymentStatus:'Paid',status:'Served',total:50}])),
            DINE:{...appOrder(),source:'QR',type:'Dine-in',tableId:'T7',sessionId:'CLOSED',receiptId:'closed',paymentStatus:'Paid',status:'Served',total:100},
            'SEED-APP-PLACED': appOrder({ orderId: 'SEED-APP-PLACED' }),
            'SEED-APP-PLACED2': appOrder({ orderId: 'SEED-APP-PLACED2' }),
            'SEED-APP-PLACED3': appOrder({ orderId: 'SEED-APP-PLACED3' }),
            'SEED-APP-CONFIRMED': appOrder({ orderId: 'SEED-APP-CONFIRMED', status: 'Confirmed' })
          },
          settlements: { RIDER1: { S1: { riderId: 'RIDER1', amountCollected: 5000, createdAt: 1 } } },
          loyalty: { config: { earnRatePaisePerPoint: 2000, tiers: { bronze: { min: 0 }, silver: { min: 500 }, gold: { min: 1000 } }, rewards: [{ id: 'free_fries', label: 'Free Fries', cost: 200 }] } },
          customers: { 9000000001: { devices: { ANON2: { at: 1 } }, link: { code: '12345678', exp: 4102444800000 } }, 9876543210: { devices: { ANON1: { at: 1 } }, app: { name: 'Rahul', phone: '9876543210', consent: { offers: true, orderUpdates: true }, updatedAt: 1 }, loyalty: { phone: '9876543210', outlet: 'pizza', business: 'b1', lifetimePoints: 500, pointsSpent: 100, totalSpent: 1, orderCount: 1, tier: 'silver', updatedAt: 1 } } }
        }
      }
    }
  }
});

let failed = 0;
for (const [name, run, want] of cases) {
  let got;
  try {
    got = await run();
  } catch (e) {
    console.log(`FAIL ${name.padEnd(38)} request error: ${e.message}`);
    failed++;
    continue;
  }
  const ok = want === 'deny' ? got === 401 || got === 403 : got === want;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name.padEnd(38)} got ${got} want ${want}`);
}

// The exact outlet query lets owners read their link while the collection stays private.
await seed({
  admins: { ADMIN1: { outlet: 'pizza' } },
  outletSitePublications: {
    'reserved-pizza': { bid: 'b1', oid: 'pizza', active: true },
    'other-store': { bid: 'b2', oid: 'cake', active: true },
  },
});
const publicationPath = '/outletSitePublications';
const outletQuery = oid => ({ orderBy: '"oid"', equalTo: JSON.stringify(oid) });
for (const [name, token, query, allowed] of [
  ['assigned outlet publication query', ADMIN, outletQuery('pizza'), true],
  ['unscoped publication read', ADMIN, {}, false],
  ['another outlet publication query', ADMIN, outletQuery('cake'), false],
  ['anonymous publication query', ANON1, outletQuery('pizza'), false],
]) {
  const result = await call('GET', publicationPath, token, undefined, query);
  const ok = allowed ? result === 200 : result === 401 || result === 403;
  if (!ok) failed++;
  console.log((ok ? 'ok   ' : 'FAIL ') + name + ', got ' + result);
}

console.log(failed ? `\n${failed} of ${cases.length + 4} failed` : `\nall ${cases.length + 4} cases passed`);
process.exit(failed ? 1 : 0);
