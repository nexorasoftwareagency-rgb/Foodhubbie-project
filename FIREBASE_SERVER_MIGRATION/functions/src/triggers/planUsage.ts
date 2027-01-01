/** Server-only receipt ingestion, never a trigger on mutable order fields. */
import { onValueCreated } from 'firebase-functions/v2/database';
import { logger } from 'firebase-functions/v2';
import { getDB, initializeAdmin } from '../shared/firebase/admin';
import { postUsageReceipt } from '../shared/billing-v2/usage-store';
import { planUsageAllowed, productionDatabaseTarget, PRODUCTION_PLAN_PROJECT } from '../shared/billing-v2/pilot';
export const onPlanUsageEvidenceCreated = onValueCreated({
  ref: 'planUsageEvidence/{bid}/{oid}/{receiptId}', region: 'us-central1',
  memory: '256MiB', timeoutSeconds: 60, retry: true, secrets: ['FIREBASE_DATABASE_URL'],
}, async event => {
  const { bid, oid, receiptId } = event.params;
  if (bid === 'foodhubbie-demo') return;
  const live = [process.env.GCLOUD_PROJECT, process.env.GOOGLE_CLOUD_PROJECT].includes(PRODUCTION_PLAN_PROJECT);
  if (live && (!productionDatabaseTarget() || event.instance !== 'foodhubbie-10-default-rtdb' ||
    event.firebaseDatabaseHost !== 'foodhubbie-10-default-rtdb.firebaseio.com')) return;
  await initializeAdmin();
  const db = getDB();
  if (!(await planUsageAllowed(db, bid, oid))) return;
  const receipt = event.data.val();
  const outcome = receipt?.id === receiptId
    ? await postUsageReceipt(db, bid, oid, receipt, Date.now())
    : { status: 'quarantined', reason: 'receipt_path_mismatch' };
  await db.ref(`planUsageResults/${bid}/${oid}/${receiptId}`).set({ ...outcome, checkedAt: Date.now() });
  // Order and refund may arrive in different trigger order. A confirmed refund
  // will be retried until the original charge lands (deduplicated in the journal).
  if (outcome.status === 'skipped' && outcome.reason === 'original_charge_not_found') throw new Error('Awaiting original verified charge');
  logger.info('[PlanUsage] receipt processed', { bid, oid, receiptId, status: outcome.status });
});
