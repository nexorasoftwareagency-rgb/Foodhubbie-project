import { createBillingPolicy } from './quote';

/**
 * The activation record and acceptedAt must come from server-owned records.
 * An order's createdAt and source fields are not inputs to this boundary.
 */
export type BillingEnrollment = Readonly<{
  policyVersion: string;
  effectiveAt: number;
  posEnabledAt?: number;
}>;

export type EnrollmentSelection =
  | Readonly<{ kind: 'legacy' }>
  | Readonly<{ kind: 'invalid' }>
  | Readonly<{
    kind: 'new_rates';
    policy: ReturnType<typeof createBillingPolicy>;
    posEnabledAt?: number;
  }>;

function validTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value)
    && value > 0 && value < Date.UTC(10000, 0, 1) - 19800000;
}

export function selectBillingEnrollment(
  enrollment: BillingEnrollment | null,
  acceptedAt: unknown,
): EnrollmentSelection {
  if (enrollment === null) return { kind: 'legacy' };
  if (!validTimestamp(acceptedAt) || !validTimestamp(enrollment.effectiveAt)
    || typeof enrollment.policyVersion !== 'string'
    || !/^[A-Za-z0-9_-]{1,128}$/.test(enrollment.policyVersion)
    || (enrollment.posEnabledAt !== undefined
      && (!validTimestamp(enrollment.posEnabledAt) || enrollment.posEnabledAt < enrollment.effectiveAt))) {
    return { kind: 'invalid' };
  }
  if (acceptedAt < enrollment.effectiveAt) return { kind: 'legacy' };
  return {
    kind: 'new_rates',
    policy: createBillingPolicy(enrollment.policyVersion, enrollment.effectiveAt),
    posEnabledAt: enrollment.posEnabledAt,
  };
}
