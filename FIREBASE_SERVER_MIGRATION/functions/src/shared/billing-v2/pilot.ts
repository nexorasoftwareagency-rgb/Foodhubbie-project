/** Hard isolation boundary until a production release is independently reviewed.
 * Merely setting a feature flag in the existing production database cannot
 * enable the pilot, and a wrong database secret in a sandbox project is denied.
 */
export function isolatedPlanDatabase(db: any): boolean {
  const project = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
  const expectedProject = process.env.PLAN_BILLING_SANDBOX_PROJECT;
  const expectedUrl = process.env.PLAN_BILLING_SANDBOX_DATABASE_URL;
  if (!project || !expectedProject || project !== expectedProject || project === 'foodhubbie-10' || !expectedUrl) return false;
  const actual = String(db.ref().toString()).replace(/\/$/, '');
  const expected = expectedUrl.replace(/\/$/, '');
  if (actual !== expected || /foodhubbie-10/i.test(actual)) return false;
  try {
    const url = new URL(actual);
    const loopback = ['127.0.0.1','localhost'].includes(url.hostname);
    return loopback ? /^demo-foodhubbie-/.test(project) : url.protocol === 'https:' && url.hostname.startsWith(project + '-');
  } catch { return false; }
}
export async function planUsagePilotEnabled(db: any): Promise<boolean> {
  return isolatedPlanDatabase(db) && (await db.ref('config/planBilling/usagePilotEnabled').get()).val() === true;
}

/** Non-monetary, authenticated Supreme channel flags may operate on the exact
 * live project's default database. This does not release money routes. */
export function productionChannelControlAllowed(db: any, route: string): boolean {
  const project = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
  return route === '/channel' && project === 'foodhubbie-10' &&
    String(db.ref().toString()).replace(/\/$/, '') === 'https://foodhubbie-10-default-rtdb.firebaseio.com';
}
