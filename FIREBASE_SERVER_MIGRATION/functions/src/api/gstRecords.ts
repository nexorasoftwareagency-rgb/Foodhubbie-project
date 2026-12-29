import { isDeepStrictEqual } from 'node:util';
import { onRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { getDB, initializeAdmin, outletRef } from '../shared/firebase/admin';
import { HttpError, readJsonBody, requireTenantManager, routeOf, TenantIdentity, tenantFromToken } from '../shared/http/tenant';
import { documentKey, documentNumber, normalizeDocument, normalizeMovement, recordDate, states } from '../shared/gst-records';

const todayIST = () => new Date(Date.now() + 19800000).toISOString().slice(0, 10);
const outlet = ({ bid, oid }: TenantIdentity) => `${bid}/${oid}`;
const books = (who: TenantIdentity) => `gstBooks/${outlet(who)}`;
const ownRecord = (doc: any, who: TenantIdentity) => doc?.scope === outlet(who);
const same = (a: any, b: any) => isDeepStrictEqual(a, b);
const INDEX_LIMIT = 800;
const PAGE_SIZE = 40;
const MAX_REGISTER_BYTES = 6 * 1024 * 1024;
const DAY = 86400000;
const REGISTER_PAGE_BYTES = 768 * 1024;

function documentId(raw: unknown): string {
  if (typeof raw !== 'string' || !/^[A-Z0-9_~-]{8,180}$/i.test(raw)) throw new HttpError(422, 'Invalid document reference.');
  return raw;
}

async function archiveAt(id: string, who: TenantIdentity) {
  const data = (await getDB().ref(`${books(who)}/documentArchive/${id}`).get()).val();
  if (!ownRecord(data, who)) throw new HttpError(404, 'Document is unavailable for this outlet.');
  return data;
}

async function storeDocument(who: TenantIdentity, raw: any) {
  const db = getDB();
  const settings = (await outletRef(who.bid, who.oid, 'settings', 'Store').get()).val();
  const document = normalizeDocument(raw, settings, todayIST());
  const issuer = document.eco?.gstin || document.supplier.gstin || `LOCAL~${who.bid}~${who.oid}`;
  const typeSuffix = document.kind.endsWith('-note') ? `~${document.kind}` : '';
  const id = documentId(documentKey(issuer, document.date, document.number) + typeSuffix);

  if (document.original) {
    const originalId = documentId(documentKey(document.supplier.gstin, document.original.date, document.original.number));
    const prior = await archiveAt(originalId, who);
    if (prior.record.kind !== 'tax-invoice' || prior.record.cancelled || prior.cancellation || prior.record.date !== document.original.date) {
      throw new HttpError(422, 'Link to a recorded, active original tax invoice.');
    }
    if (prior.record.customer.gstin !== document.customer.gstin || prior.record.pos !== document.pos
      || prior.record.reverseCharge !== document.reverseCharge) {
      throw new HttpError(422, 'The recipient GSTIN, place of supply and reverse-charge treatment must match the original.');
    }
  }

  const record = Object.fromEntries(Object.entries({ id, ...document }).filter(([, value]) => value !== null));
  const now = Date.now();
  const archived = await db.ref(`${books(who)}/documentArchive/${id}`).transaction(current => current === null ? {
    scope: outlet(who), record, recordedAt: now, recordedBy: who.uid,
  } : undefined);
  const saved = archived.snapshot.val();
  if (!ownRecord(saved, who) || !same(saved.record, record)) {
    throw new HttpError(409, 'This issuer already has a different record for that number in this financial year.');
  }
  // The immutable archive is the source of truth. Retrying the same input repairs a missing register entry.
  await db.ref(`${books(who)}/documents/${document.date}/${id}`).update({ ...saved.record, recordedAt: saved.recordedAt });
  return saved.record;
}

async function recordCancellation(who: TenantIdentity, raw: any) {
  const id = documentId(raw?.id);
  const archived = await archiveAt(id, who);
  const doc = archived.record;
  const date = recordDate(raw.date, todayIST());
  const reason = typeof raw.reason === 'string' ? raw.reason.trim() : '';
  if (!reason || reason.length > 300 || date < doc.date || date.slice(0, 7) !== doc.month || doc.cancelled) {
    throw new HttpError(422, 'Record the source cancellation in the same tax period, with its reason. For other periods review the correction with your accountant.');
  }
  const db = getDB();
  const saved = await db.ref(`${books(who)}/documentArchive/${id}/cancellation`).transaction(current => current === null
    ? { date, reason, recordedAt: Date.now(), recordedBy: who.uid } : undefined);
  const cancellation = saved.snapshot.val();
  if (cancellation?.date !== date || cancellation?.reason !== reason) throw new HttpError(409, 'A different cancellation is already recorded.');
  await db.ref(`${books(who)}/documents/${doc.date}/${id}/cancellation`).set({ date, reason, recordedAt: cancellation.recordedAt });
  return { id, date, reason };
}

async function storePayment(who: TenantIdentity, raw: any) {
  const db = getDB();
  const movement = normalizeMovement(raw, todayIST());
  const archived = await archiveAt(documentId(raw.documentId), who);
  const invoice = archived.record;
  if (((invoice.cancelled || archived.cancellation) && movement.kind === 'receipt')
    || ['credit-note', 'debit-note'].includes(invoice.kind) || movement.date < invoice.date) {
    throw new HttpError(422, 'Link the payment to an active sale on or before the payment date.');
  }
  const key = movement.method === 'cash' ? movement.key
    : Buffer.from(`${movement.kind}|${movement.method}|${movement.reference.toUpperCase()}`).toString('base64url');
  const record = { ...movement, key, documentId: invoice.id, invoiceNumber: invoice.number,
    invoiceDate: invoice.date, supplierGstin: invoice.supplier.gstin, channel: invoice.source };
  const recordedAt = Date.now();
  const saved = await db.ref(`${books(who)}/paymentArchive/${invoice.id}/${key}`).transaction(current => current === null
    ? { record, recordedAt, recordedBy: who.uid } : undefined);
  const item = saved.snapshot.val();
  if (!same(item?.record, record)) throw new HttpError(409, 'This payment entry was already saved with different details.');
  await db.ref(`${books(who)}/payments/${movement.date}/${invoice.id}~${key}`).set({ ...item.record, recordedAt: item.recordedAt });
  return item.record;
}

function dateRange(rawFrom: unknown, rawTo: unknown) {
  const today = todayIST();
  const from = recordDate(rawFrom, today);
  const to = recordDate(rawTo, today);
  const start = Date.parse(from);
  const count = (Date.parse(to) - start) / 86400000 + 1;
  if (count < 1 || count > 31) throw new HttpError(422, 'Choose a date range of up to 31 days.');
  return Array.from({ length: count }, (_, index) => new Date(start + index * 86400000).toISOString().slice(0, 10));
}

async function register(who: TenantIdentity, from: unknown, to: unknown) {
  const db = getDB();
  const dates = dateRange(from, to);
  const read = async (part: string) => {
    const rows: unknown[] = [];
    let bytes = 0;
    for (const date of dates) {
      const ordered = db.ref(`${books(who)}/${part}/${date}`).orderByKey();
      let after = '';
      do {
        const page = after ? ordered.startAfter(after) : ordered;
        const values = Object.entries((await page.limitToFirst(PAGE_SIZE).get()).val() || {});
        for (const [, row] of values) {
          bytes += Buffer.byteLength(JSON.stringify(row));
          if (rows.length >= INDEX_LIMIT || bytes > MAX_REGISTER_BYTES) {
            throw new HttpError(422, 'This register exceeds the export limit. Choose a shorter period.');
          }
          rows.push(row);
        }
        after = values.length === PAGE_SIZE ? values[values.length - 1][0] : '';
      } while (after);
    }
    return rows;
  };
  const [documents, payments] = await Promise.all([read('documents'), read('payments')]);
  return { documents, payments };
}

// The existing monthly endpoint stays available for an already-open Admin tab.
// Each report page advances in RTDB key order and reads only bounded date buckets.
async function registerPage(who: TenantIdentity, query: Record<string, unknown>) {
  const today = todayIST();
  const from = recordDate(query.from, today);
  const to = recordDate(query.to, today);
  if (from > to || (Date.parse(to) - Date.parse(from)) / DAY >= 366) {
    throw new HttpError(422, 'Choose a valid period of up to 366 days.');
  }
  const part = query.part;
  if (part !== 'documents' && part !== 'payments') throw new HttpError(422, 'Choose a valid register.');
  let date = query.date === undefined ? from : recordDate(query.date, today);
  const cursorKey = query.after === undefined ? '' : query.after;
  if (date < from || date > to || typeof cursorKey !== 'string' || !/^[A-Za-z0-9_~-]{0,510}$/.test(cursorKey)) {
    throw new HttpError(422, 'Invalid report page.');
  }
  let after = cursorKey;
  const now = Date.now();
  const asOf = query.asOf === undefined ? now : Number(query.asOf);
  if (!Number.isSafeInteger(asOf) || asOf > now + 10000 || asOf < now - 30 * 60 * 1000) {
    throw new HttpError(422, 'This report session expired. Apply the period again.');
  }
  const rows: unknown[] = [];
  let bytes = 0;
  const db = getDB();
  for (let scan = 0; date <= to && scan < 31 && (scan === 0 || Date.now() - now < 8000); scan++) {
    const ordered = db.ref(`${books(who)}/${part}/${date}`).orderByKey();
    const snapshot = await (after ? ordered.startAfter(after) : ordered).limitToFirst(PAGE_SIZE).get();
    const entries: [string, any][] = [];
    snapshot.forEach(entry => { if (entry.key) entries.push([entry.key, entry.val()]); });
    for (const [key, record] of entries) {
      if (!(record.recordedAt > asOf)) {
        const { cancellation, ...rest } = record;
        const row = cancellation && !(cancellation.recordedAt > asOf) ? { ...rest, cancellation } : rest;
        const size = Buffer.byteLength(JSON.stringify(row));
        if (rows.length >= 160 || bytes + size > REGISTER_PAGE_BYTES) return { rows, next: { date, after }, asOf };
        rows.push(row);
        bytes += size;
      }
      after = key;
    }
    if (entries.length < PAGE_SIZE) {
      date = new Date(Date.parse(date) + DAY).toISOString().slice(0, 10);
      after = '';
    }
  }
  return { rows, next: date <= to ? { date, after } : null, asOf };
}

async function sourceOrders(who: TenantIdentity, rawDate: unknown) {
  const date = recordDate(rawDate, todayIST());
  const start = new Date(`${date}T00:00:00+05:30`).getTime();
  const snap = await outletRef(who.bid, who.oid, 'orders').orderByChild('createdAt')
    .startAt(new Date(start).toISOString()).endBefore(new Date(start + 86400000).toISOString()).limitToFirst(301).get();
  if (snap.numChildren() > 300) throw new HttpError(422, 'Over 300 order records for this day. Use the order screen to look up a reference.');
  const orders: any[] = [];
  snap.forEach(row => {
    const o = row.val() || {};
    orders.push({ id: row.key, date, label: String(o.orderId || o.orderNo || row.key).slice(0, 80),
      channel: String(o.source || o.type || '').slice(0, 30), status: String(o.status || '').slice(0, 30),
      paymentStatus: String(o.paymentStatus || '').slice(0, 30), paymentMethod: String(o.paymentMethod || '').slice(0, 30),
      total: Number.isFinite(Number(o.total)) ? Number(o.total) : null });
  });
  return { orders };
}

export const gstRecords = onRequest({
  region: 'us-central1', timeoutSeconds: 45, memory: '256MiB', maxInstances: 4,
  cors: ['https://app.foodhubbie.in', 'https://foodhubbie-admins.web.app'], secrets: ['FIREBASE_DATABASE_URL'],
}, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const route = routeOf(req, 'gstRecords');
  if (route === '/health' && req.method === 'GET') { res.json({ ok: true }); return; }
  try {
    await initializeAdmin();
    const who = await tenantFromToken(req);
    requireTenantManager(who);
    if (who.isDemo) throw new HttpError(403, 'GST records require a live restaurant account.');
    if (req.method === 'GET') {
      if (route === '/setup') {
        const s = (await outletRef(who.bid, who.oid, 'settings', 'Store').get()).val() || {};
        res.json({ supplier: { name: s.entityName || s.storeName || '', address: s.address || '', gstin: s.gstin || '' }, states, today: todayIST() });
        return;
      }
      if (route === '/register') { res.json(await register(who, req.query.from, req.query.to)); return; }
      if (route === '/register-page') { res.json(await registerPage(who, req.query)); return; }
      if (route === '/orders') { res.json(await sourceOrders(who, req.query.date)); return; }
      if (route === '/document') {
        const issuer = String(req.query.issuer || '').trim().toUpperCase();
        if (issuer && !/^[0-9A-Z]{15}$/.test(issuer)) throw new HttpError(422, 'Enter the issuing GSTIN.');
        const date = recordDate(req.query.date, todayIST());
        const id = documentId(documentKey(issuer || `LOCAL~${who.bid}~${who.oid}`, date, documentNumber(req.query.number)));
        const found = await archiveAt(id, who);
        if (found.record.date !== date) throw new HttpError(404, 'Check the invoice date.');
        res.json({ ...found.record, ...(found.cancellation ? { cancellation: { date: found.cancellation.date, reason: found.cancellation.reason } } : {}) });
        return;
      }
    }
    if (req.method === 'POST' && ['/document', '/payment', '/cancel'].includes(route)) {
      const body = await readJsonBody(req, 64000, 'The record is too large.');
      const result = route === '/document' ? await storeDocument(who, body)
        : route === '/cancel' ? await recordCancellation(who, body) : await storePayment(who, body);
      res.json(result);
      return;
    }
    throw new HttpError(404, 'Route unavailable.');
  } catch (error) {
    if (error instanceof HttpError) { res.status(error.status).json({ error: error.message }); return; }
    logger.error('[gstRecords] request failed', { route, code: (error as any)?.code || 'internal' });
    res.status(500).json({ error: 'Could not complete the request. Retry the same entry or check the register.' });
  }
});
