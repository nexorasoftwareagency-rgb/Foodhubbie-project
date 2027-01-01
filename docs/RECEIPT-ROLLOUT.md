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

Verification · 31 December 2026

- Both production workflows succeeded. [Admin receipts](https://github.com/nexorasoftwareagency-rgb/Foodhubbie-project/actions/runs/52968547991) and [rider collection](https://github.com/nexorasoftwareagency-rgb/Foodhubbie-project/actions/runs/52969103511).
- Live Settings → Receipt & Dev — all twelve samples rendered. ₹627 split into ₹200 cash and ₹427 UPI showed zero due. ₹100 loyalty plus ₹527 UPI showed zero due. A ₹200 part payment left ₹427. Cancellation and refund samples suppressed requests for payment.
- Simulated — closed table recovered ₹90 from ₹80 + ₹20 less ₹10. Rider collection showed ₹132.90 on ₹332.90 less ₹200 in rewards. Automated tests checked QR visibility with a configured sample QR. Live sample documents intentionally omit payment QR images.
- Still open — production payment and refund lifecycle, authenticated rider handover, concurrent devices, PDF visual verification, physical printer and QR scanning. No real money or order changes during these tests.

Release 3 · Admin receipt history

- New Admin POS sales, table and group settlements, Record payment and paid handover writes include a receipt in the same database update. Each outlet has a separate, create-only archive. This records operator submissions, not independent provider confirmation.
- Payments → Receipt history opens 25 records at a time. Search by exact receipt ID across the archive or filter loaded pages by order ID, table, payment method or amount. Copies represent the original payment. Later adjustments remain separate. Customer phone numbers, addresses, notes and payment QR images are excluded.
- Existing settlements and rider-only payments still use order reconstruction. Current receipt templates render the saved facts. No backfill or independent GST numbering. Request logging is best effort and cannot confirm physical printing.
- Local emulator tests cover creation, duplicate refusal, outlet boundaries and edit/delete denial. Verify end-to-end handover, archived PDF layout and real printing separately.

Release 4 — Cashier checkout

- Counter and table checkout confirm cash in paise, calculate change on the cash portion only and require explicit manual UPI acknowledgement. Archive and thermal copies carry the breakdown. Full settlement only.
- Retain POS automatic print and offer reprint, preview and next sale. Tables offer direct print, preview and dismissal. Failed table assignment after a successful sale continues to cart reset.
- Test mobile split checkout, cancellation, zero balance and archived amounts. Physical printing and real merchant credit checks require field testing.

Release 5 — Payment corrections

- Payments shows received and due amounts on existing partial records. Conflicting entries need review. Recording instalments is pending.
- Receipt history → Adjustments opens the linked correction or lets an outlet admin or manager record a completed external cash or UPI refund. Full refunds only for one paid delivered order with no rider, table or reward. No funds move. The approving operator and reason are recorded once per archived receipt.
- Tables can void a single archived payment or paid group. A reason is required. Reopening and the adjustment use a single update. Mixed and legacy receipts are held for review. Reprints preserve the original. Subsequent payment gets a fresh ID.
- Existing loyalty worker handles Refunded and dine-in Unpaid transitions when enabled. Verify live point recovery, discount counters, reporting and external reconciliation separately. The adjustment rules protect the ledger. Existing broader outlet write grants still apply to orders.

Release 6A — Daily closing and payment reports

- Payments → Daily closing shows receipts by issued time, unarchived rider and standalone payments by paid time and refunds or voids by correction time. IST midnight boundaries are independent of the Orders filter. Exclude undated orders, and hold ambiguous older table records for review.
- Compare counter cash, rider handovers and net UPI with actual amounts. Counts are temporary. Export entry detail as CSV. Payment Methods in Analytics uses the same breakdown and export pipeline. Other sales reports retain the order date basis.
- Compare stored tax lines to stored tax, flag mismatches and keep rewards separate. The daily check does not issue credit notes or change GST registers. No independent bank settlement verification.
Release 6B — Closing history, deposits and partial refunds

- Payments → Daily closing. Check the recorded amounts and enter counter cash, net UPI and each rider cash handover. Save a dated, operator-stamped snapshot. Corrections append a numbered version and require a note. The original remains readable. Concurrent saves of the same version are refused. Recheck payments before saving. This records manager counts and does not change rider earnings or transfer funds.
- Payment Tracking → Record deposit, then Settle balance. Available to managers and admins for delivered standalone unpaid orders without a rider, table, prior tender or reward. One deposit and one final balance. The final receipt includes both payments. Closing books them separately on their actual dates.
- Receipt history → Adjustments. Record a cash or UPI amount already returned. One partial return can be followed by a refund of the remaining balance. The first click after a partial opens the correction. Review balance opens the remaining amount. The original receipt stays unchanged.
- Reconciliation checks only. Partial returns are flagged for manual tax and loyalty review. Tax appears at settlement and reverses on full refund. No item-level GST allocation, statutory credit notes, automatic partial loyalty reversal, bank confirmation or payout. Check revised counts against any transactions arriving after a save.

Release 7 — Thermal layout and PDF

- Choose 58 or 80 mm in Receipt & Dev or a receipt preview. Width is local to this browser and defaults to 80 mm. Match the printer driver to the roll and use actual size.
- PDF uses a styled receipt in a separate frame, rendered as images. Browser tests cover long orders, QR states, page sizing and pagination with a simulated canvas and PDF writer plus Chromium print output.
- Still to verify on hardware — QR readability, paper cuts, offline recovery and printer margins. Check downloaded PDFs on a phone and desktop.

Release 8 — Daily closing and settlement recovery

- Repaired the daily loader for deposits, partial refunds, receipts, paid orders and adjustments. Reopen previous closing dates in Payments. Compare each version against the refreshed counts and save a revised closing with a note if necessary. No automatic changes to historical counts.
- An order linked across midnight is counted on the archive issue date. Missing or mismatched receipt links require review. Partial refunds no longer reverse a full loyalty amount in the report.
- Overlapping writes on one dashboard are blocked. Identical groups use the same anchor for the existing database check. Table checkout rechecks session membership and payment state. Print errors offer the saved copy without recording payment again.
- Test separate tills with different overlapping order sets, interrupted connections and physical printer failures before hardware sign-off.

Release 9 — Delivery collections and rider cash

- Payments groups the loaded order window into outstanding delivered balances, rider cash and exceptions. Use Daily closing by payment date for reconciliation. Tracking uses the order date in IST with the existing 500-order limit.
- Eligible admin and manager accounts can record full Cash or UPI collection for an unassigned, delivered order or record a deposit and settle the remainder. Confirmation is manual. This does not initiate a payment or independently verify a bank credit.
- Daily closing lists the individual cash orders for each rider. Missing collector details or conflicting payment methods require review. Prepaid and digital payments do not increase cash to hand in.
- Verify simultaneous rider and counter changes across devices and merchant confirmation separately.

Release 10 — Closed table refund records

- In Payments → Receipt history → Adjustments, an outlet manager or admin can record a completed full Cash or UPI return for a closed session with one served, paid order and a matching archived bill. The original receipt and closed session stay intact. This action records an external return and does not transfer money.
- Recheck the receipt, session, order, discount and payment entries before confirming. Split groups, multiple orders, rider assignments, redeemed rewards, partial table returns and missing links need separate review.
- Refund copies include cumulative returned and remaining refundable amounts. Daily closing posts the reversal on its recorded date. Check the customer's points history separately. Automatic clawback depends on the loyalty worker and outlet configuration. No changes to historical counts or software fee settlements.

Release 11 - Full returns by archived table receipt

- Select Payments → Receipt history → Adjustments after returning Cash or UPI externally. Check the group and order count before confirming. Only that receipt changes. The original settlement and closed table stay intact.
- Up to 12 orders per receipt. The database checks each position against the archive and the paid group or closed session. All order changes and the adjustment must be submitted together. Use manual review for larger bills, cancellations, mismatched totals, rewards or partial returns.
- Reconcile the original tax on the refund copy with daily closing for the return date. Review GST documents separately. No automatic GST credit note is issued.

Release 12 - Compare original settlements

- Receipt history separates the original amount received via payment methods from loyalty and the full document total. Expand Bill breakdown to check charges, tax and order references. Later refunds are separate adjustments.
- Compare payment entries plus loyalty to the original total in paise. The GST register shows the difference for the selected period. No tax documents or payments are created by this display. Check unmatched rewards manually.
- WhatsApp summary formatting requires a separate server deployment. Test missing line totals, service charge, paid orders, rewards and mismatched balances before sending.

Next releases in order

1. Settlement history and reconciliation. Verify reopened, missing and legacy sessions, concurrent operators and settlement retries. Never duplicate a charge after a failed print.
2. Collection workflow. Provider verification, partial settlement ledger, post-payment actions and delivery/rider reconciliation.
3. Verify loyalty reversals and add partial refunds, closed-table and rider reconciliation.
4. Match guest app, WhatsApp, thermal, PDF and GST register totals. Check rounding, split groups and inclusive/exclusive settings. Review applicable invoicing requirements before sign-off.
5. Hardware and device review. Confirm physical paper width, QR scanning, page cuts, printer failure and recovery on desktop and mobile.
