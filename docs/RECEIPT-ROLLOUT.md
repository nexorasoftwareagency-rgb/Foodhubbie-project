# Receipt rollout

Release 1 · Admin thermal receipts

- Implemented — payment state, positive outstanding balance only for payment QR, test output without live QR, full IDs, recorded split and loyalty, partial and terminal display, payment review on mismatches.
- Implemented — Admin fulfilment changes preserve payment state. Record payment requires explicit confirmation. Verify rider and backend paths independently before claiming channel parity.
- Implemented — Table preview uses the current review discount and reward. Payments can open a bill from the original order and session. This reconstructs stored data and does not create a separate immutable invoice archive.
- Implemented — Twelve samples, isolated per-print settings, responsive preview, QR loading checks. Verify 58 mm and 80 mm paper, long orders and PDF output separately.

Release 2 · Collection safeguards

- Rider payment sheet checks the remaining amount after loyalty in paise and holds inconsistent records. Previously paid orders preserve the recorded method. Confirmed new collections save payment state and time along with delivery.
- Admin holds legacy rider collection flags with inconsistent payment status for review. The last settled table gets a receipt shortcut, and a failure after a successful write warns against collecting again.
- Pending field verification — authenticated rider handover, offline recovery, simultaneous collection attempts and paper output. The rider recheck reads before writing and cannot lock other devices.

Next releases in order

1. Settlement history and reconciliation. Add stable receipt IDs, immutable outlet and tax snapshots, payment methods, collector and print audit. Verify reopened, missing and legacy sessions, concurrent operators and settlement retries. Never duplicate a charge after a failed print.
2. Collection workflow. Cash received and change, explicit verified versus manually recorded UPI, partial settlement ledger, post-payment actions and delivery/rider reconciliation.
3. Refund and void records. Preserve original settlement and append linked adjustments with role checks, approval, reason and history. Reconcile loyalty reversals.
4. Match guest app, WhatsApp, thermal, PDF and GST register totals. Check rounding, split groups and inclusive/exclusive settings. Review applicable invoicing requirements before sign-off.
5. Hardware and device review. Confirm physical paper width, QR scanning, page cuts, printer failure and recovery on desktop and mobile.
