import { onValueCreated } from 'firebase-functions/v2/database';
import { defineSecret } from 'firebase-functions/params';
import { logger } from 'firebase-functions/v2';
import { initializeAdmin, getDB } from '../shared/firebase/admin';
import { planUsagePilotEnabled } from '../shared/billing-v2/pilot';
import { deliverExhaustionNotice } from '../shared/billing-v2/exhaustion-notice';
const senderToken = defineSecret('PLAN_BILLING_NOTICE_META_TOKEN');
/** Isolated pilot only. Approved utility template on FoodHubbie's own sender,
 * never the restaurant's WhatsApp credentials. Single test-number allowlist.
 */
export const onPlanExhaustionNotice = onValueCreated({
  ref: 'walletBilling/{bid}/{oid}/planNoticeOutbox/{noticeId}', region: 'us-central1', memory:'256MiB',
  timeoutSeconds: 60, secrets: ['FIREBASE_DATABASE_URL', senderToken],
}, async event => {
  const { bid, oid, noticeId } = event.params;
  if (bid === 'foodhubbie-demo') return;
  await initializeAdmin();
  const db = getDB();
  if (!(await planUsagePilotEnabled(db))) return;
  const config = (await db.ref('config/planBilling/noticePilot').get()).val() || {};
  if (config.enabled !== true || !/^\d+$/.test(config.foodHubbiePhoneNumberId || '') ||
      !/^[a-z0-9_]+$/.test(config.approvedTemplate || '') || !/^91[6-9]\d{9}$/.test(config.testRecipient || '') ||
      !/^[a-z]{2}(?:_[A-Z]{2})?$/.test(config.language || '')) return;
  const version = String(process.env.PLAN_BILLING_META_API_VERSION || '');
  if (!/^v\d+\.\d+$/.test(version)) return;
  const result = await deliverExhaustionNotice(db, bid, oid, noticeId, async recipient => {
    // Do not use a tenant token or fall back to free-form text. The exact
    // template must be approved for this sender before the pilot is enabled.
    const reply = await fetch(`https://graph.facebook.com/${version}/${config.foodHubbiePhoneNumberId}/messages`, {
      method: 'POST', headers: { Authorization: 'Bearer ' + senderToken.value(), 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ messaging_product: 'whatsapp', to: recipient, type: 'template',
        template: { name: config.approvedTemplate, language: { code: config.language } } }),
    });
    if (!reply.ok) throw new Error('Provider rejected notice');
    const payload = await reply.json() as any;
    return { providerId: String(payload?.messages?.[0]?.id || '') };
  }, Date.now(), config.testRecipient);
  logger.info('[PlanNotice] exhaustion delivery', { bid, oid, noticeId, result });
});
