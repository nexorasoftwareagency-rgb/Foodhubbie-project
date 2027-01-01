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

/** Live payment/usage is a separately authorized, deliberately narrow release.
 * A production database flag alone cannot enable this mode. Do not remove the
 * runtime release binding while reconciling previously created live orders. */
export const PRODUCTION_PLAN_PROJECT = 'foodhubbie-10';
export const PRODUCTION_PLAN_DATABASE = 'https://foodhubbie-10-default-rtdb.firebaseio.com';
export const PRODUCTION_PLAN_ORIGIN = 'https://app.foodhubbie.in';
export function productionDatabaseTarget(env: NodeJS.ProcessEnv = process.env): string | null {
  const project = env.GCLOUD_PROJECT || env.GOOGLE_CLOUD_PROJECT;
  if (project !== PRODUCTION_PLAN_PROJECT ||
      [env.GCLOUD_PROJECT, env.GOOGLE_CLOUD_PROJECT].some(p => p && p !== project) ||
      env.CASHFREE_MODE !== 'production' || env.PLAN_BILLING_PRODUCTION_RELEASE !== 'operator-pilot-v1' ||
      env.PLAN_BILLING_PRODUCTION_DATABASE_URL !== PRODUCTION_PLAN_DATABASE ||
      env.PLAN_BILLING_PRODUCTION_RETURN_ORIGIN !== PRODUCTION_PLAN_ORIGIN ||
      env.PLAN_BILLING_SANDBOX_PROJECT || env.PLAN_BILLING_SANDBOX_DATABASE_URL ||
      env.PLAN_BILLING_SANDBOX_RETURN_ORIGIN) return null;
  const bound = env.FIREBASE_DATABASE_URL;
  return bound === PRODUCTION_PLAN_DATABASE || bound === PRODUCTION_PLAN_DATABASE + '/' ? PRODUCTION_PLAN_DATABASE : null;
}
export function productionPlanDatabase(db: any, env: NodeJS.ProcessEnv = process.env): boolean {
  return productionDatabaseTarget(env) === PRODUCTION_PLAN_DATABASE &&
    String(db.ref().toString()).replace(/\/$/, '') === PRODUCTION_PLAN_DATABASE;
}
const validProductionId = (s: unknown) => typeof s === 'string' &&
  /^(?!__proto__$|constructor$|prototype$|foodhubbie-demo$)[A-Za-z0-9_-]{1,128}$/.test(s);
/** Checkout pause and usage readiness are separate. Never turn off usage
 * merely to pause new subscriptions: accepted orders must still settle. */
export async function productionUsageAllowed(db: any, bid: string, oid: string, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  if (!validProductionId(bid) || !validProductionId(oid) || !productionPlanDatabase(db, env)) return false;
  const [enabled, enrolled] = await Promise.all([
    db.ref('config/planBilling/productionUsageEnabled').get(),
    db.ref(`config/planBilling/productionEnrolled/${bid}/${oid}`).get()
  ]);
  return enabled.val() === true && enrolled.val() === true;
}
export async function productionCheckoutAllowed(db: any, bid: string, oid: string, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  return await productionUsageAllowed(db, bid, oid, env) &&
    (await db.ref('config/planBilling/productionCheckoutEnabled').get()).val() === true;
}
export async function planUsageAllowed(db: any, bid: string, oid: string): Promise<boolean> {
  return await planUsagePilotEnabled(db) || await productionUsageAllowed(db, bid, oid);
}
