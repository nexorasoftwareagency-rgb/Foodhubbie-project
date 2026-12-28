# Self-serve Starter and Growth

## What restaurants get

| Product area | Starter | Growth |
| --- | --- | --- |
| Counter POS, table QR, kitchen display, menu, tables and core reporting | Included | Included |
| Public Restaurant Website, including menu, shareable link and theme settings | Growth only | Included |
| Customer App, rider dispatch, live tracking and rider analytics | Growth only | Included |
| Loyalty and WhatsApp | Growth only | Loyalty included. Official WhatsApp is optional. |

Enterprise stays on the assisted multi-outlet path. Existing outlets need an explicit migration and retain their current pricing until the owner accepts a new version. The India rates described on Pricing are separate from feature access. Meta charges are shown separately where applicable.

## Signup and activation

1. An owner picks Starter or Growth from Pricing, enters outlet and login details, and accepts the policies. Growth can request Meta WhatsApp at signup or connect it later. Starter does not request WhatsApp provisioning.
2. Create the setup workspace automatically using authenticated ownership of the login. Use one claim per signup UID and request, retry partial provisioning, and expose the resulting status only to that UID. Keep the existing watcher available to recover requests if the immediate provisioning path fails. Route Enterprise, duplicates and requests over the abuse limit through the assisted queue.
3. Let the owner start with their menu and settings immediately. Show email verification, wallet funding and the confirmed rates as separate items. Use the current activation terms, including the wallet minimum when online orders apply. A wallet balance alone does not prove settlement or acceptance.
4. Activate production order entry when the server has verified the owner email, the applicable payment or wallet settlement, the accepted rate version and the outlet's starting configuration. Record an effective time and the plan from the verified activation. Dates, balance, and plan activation are set by server code. Make repeated events safe and show the owner any condition they can complete themselves.
5. An existing Starter owner should be able to review the Growth changes, accept the terms and upgrade the same outlet. Keep its ID, menu and history. A staff member with permission to view a Growth tab can see the comparison. An authenticated owner must initiate the upgrade for that outlet.

## Admin preview and server enforcement

The preview reads `walletBilling/{bid}/{oid}/planAccess`, where ordinary outlet clients cannot write. The draft supports `{version: 1, plan: 'starter'}` and `{version: 1, plan: 'growth'}`. Existing outlets have no managed record. The Admin preview preserves role-based navigation, offers a comparison from Growth-only sidebar tabs and Settings → Website, and gives an assisted upgrade link for review. The public `outletSite` renderer honors an explicit managed record before reading the menu or Store fields.

Keep production enrollment off until all enforcement below is verified. The business-level Realtime Database write grant affects existing flows across the subtree. Validate each protected operation where it runs. Use a protected server endpoint or enforceable RTDB validation for direct writes, and test role, outlet and plan together. `businesses/{bid}/plan` is display data. Plan and financial enrollment remain separate records.

| Surface | Required before managed signups go live |
| --- | --- |
| Restaurant Website | Owner publish and unpublish with a unique slug, scoped to the owner’s active Growth outlet. Verify public route, settings link, colors and compact menu. |
| Customer App and delivery | Gate direct order and token creation, Admin writes and app listing. Keep QR table ordering available to Starter. |
| Riders | Gate new dispatch and provisioning. Preserve completion of work already assigned. |
| Loyalty and WhatsApp | Gate new effects at the workers or API. Verify WhatsApp onboarding, scheduled campaigns, app deployment and consent controls on a test outlet. |
| Activation and billing | Pilot both plans, retries and failed conditions. Confirm idempotent wallet capture, exact rates and the existing invoices before enrolling any live outlet. |

## Release order

1. Release the public comparison and signup improvements. Run the mocked signup flow in CI and check each plan link on a phone.
2. Restore the `outletSite` release. Give the GitHub deployment identity Service Account User on the specific runtime account, then rerun the `Release outletSite` workflow on `main`. Check the current Roshani Pizza mobile route and a published Growth fixture.
3. Use one dedicated test outlet for each plan. No-charge billing pilot means the proposed entries are calculated and compared separately, with zero wallet debits and zero customer payment or invoices. Compare settled POS, QR, Customer App and WhatsApp cases, including discounts, delivery and GST exclusions, refunds, repeated events and the IST period boundary. Record differences and keep rollout paused for any unexplained line item.
4. Release protected access and onboarding together, then enroll an opted-in outlet with its confirmed rate version and effective time. Confirm first settlement, wallet movements, Admin access and customer flows. Keep pilot enrollment reversible independently of existing tenants.

## Firebase cost tracking

On 28 December 2026 the billing export dataset was reachable but had no cost table and was unattached. In Google Cloud Billing, enable Standard usage cost export into `foodhubbie-10.billing_export_us`. After it starts populating, run `node tools/check-billing-export.cjs` for the last 30 complete days of project usage in IST, with gross cost, credits and net by day and by service/SKU. It uses the owner's local Firebase login and limits the bytes billed per query. Keep the report on the operator side. Cloud export can lag, and the report excludes invoice taxes, adjustments and rounding.

Use a project-scoped monthly budget with actual alerts at 50%, 80% and 100%, plus a 100% forecast alert if available. Set the amount from the actual baseline and a margin the owner approves. Review Realtime Database downloads, Hosting transfer, Cloud Functions/Cloud Run, Storage and Logging separately. Track test-outlet usage and order volume for unit economics. Shared infrastructure cost cannot be assigned precisely to an outlet without usage attribution.
