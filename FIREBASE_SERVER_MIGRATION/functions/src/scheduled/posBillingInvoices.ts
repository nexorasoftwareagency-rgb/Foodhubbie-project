import { onSchedule } from 'firebase-functions/v2/scheduler';
import { logger } from 'firebase-functions/v2';
import { getDB, initializeAdmin } from '../shared/firebase/admin';
import { issueCurrentPosInvoice } from '../shared/billing-v2/pos-invoices';

export const posBillingInvoices = onSchedule({
  schedule: '23 * * * *',
  timeZone: 'Asia/Kolkata',
  region: 'us-central1',
  memory: '256MiB',
  timeoutSeconds: 300,
  maxInstances: 1,
  secrets: ['FIREBASE_DATABASE_URL'],
}, async () => {
  await initializeAdmin();
  const db = getDB();
  const asOf = Date.now();
  // The activation service adds an outlet here once its POS plan is enabled.
  // This index avoids reading order or ledger history on every scheduler run.
  const accounts = (await db.ref('billingPosAccounts').get()).val() as Record<string, Record<string, boolean>> | null;
  let issued = 0;
  let errors = 0;
  for (const [bid, outlets] of Object.entries(accounts || {})) {
    for (const [oid, enabled] of Object.entries(outlets)) {
      if (enabled !== true) continue;
      try {
        if (await issueCurrentPosInvoice(db, bid, oid, asOf) === 'issued') issued++;
      } catch (error) {
        errors++;
        logger.error('[POSBilling] invoice failed', { bid, oid, error: (error as Error).message });
      }
    }
  }
  logger.info('[POSBilling] invoice run completed', { issued, errors });
  if (errors > 0) throw new Error('One or more POS invoices could not be issued');
});
