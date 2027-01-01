# FoodHubbie payment release — production gates

Owner decision, 1 January 2027: FoodHubbie absorbs Cashfree's payment-processing charges. Restaurants pay the advertised plan amount; the authoritative purchase records and their Growth/WhatsApp usage credits reflect the full verified INR gross amount, never the net bank settlement.

## Pricing contract

- Starter (POS): ₹300/month.
- Growth: ₹300/month plus 1% eligible QR and Customer App order usage. Initial purchase ₹1,300 (₹300 subscription and ₹1,000 advance credit); upgrade during active Starter ₹1,000; renewal ₹300 retaining credit; top-up ₹1,000.
- WhatsApp is an independent 2.5% usage add-on, activated/top-up with ₹1,500 advance credit. No WhatsApp access without paid funding, even during trial. No extra gateway fee billed to the restaurant.
- Five-day setup trial ends when either paid base plan activates. After unpaid trial expiry QR and App are blocked with the upgrade notice; POS and historical records stay available. Existing paid expiry/insufficient Growth balance are warning/supreme-control conditions per owner's decisions; exhausted WhatsApp credit directly pauses WhatsApp and generates notices.

Account pricing and gateway fee estimates are not authoritative transaction amounts. Settlement-based finance reports must reconcile verified gross transaction, gateway charge, applicable tax, net settled bank amount, refund/dispute/chargeback and settlement ID from provider reports. Do not infer actual fee from a published rate; classify upfront funding separately from usage revenue and never reduce restaurant balances to match net settlement.

## Current branch and scope

This branch starts at current production main and ports the tested Cashfree receipt engine, checkout API and regression tests. The full Restaurant Admin billing view obtains an authenticated server checkout status (disabled by default), accepts only server-quoted payments from the exact environment, and reconciles a returned order even when new checkout is paused. The separate production bundle can call the live provider. Ordinary builds do not release live checkout. The production bundle excludes WhatsApp purchases and the outbound notification sender. The ordinary production workflow must continue to omit the pilot functions.

## Controlled rollout

The production staging tool prepares three functions without changing Google Cloud. Run it after building Functions with the exact arguments below.

```sh
node tools/prepare-plan-production-pilot.cjs foodhubbie-10 https://foodhubbie-10-default-rtdb.firebaseio.com prepare-disabled-pilot
```

Inspect the generated manifest. The package contains live-mode configuration. It does **not** reset existing flags. Before first deployment confirm both production flags are absent or false. Verify the live merchant credentials and database binding privately. The presence of enabled secret versions only confirms storage. Do not print values or include them in logs.

For the initial pilot, only an explicitly enrolled outlet with a version 2 ledger and integrated ordering clients should be eligible. Check the outlet's public `planBillingPilot` marker, protected ledger, client rules, receipt processing and operator monitoring before opening checkout. Server authorization requires all three paths under `config/planBilling` to be boolean true for new purchases.

- `productionUsageEnabled`
- `productionEnrolled/{bid}/{oid}`
- `productionCheckoutEnabled`

To pause new purchases set only `productionCheckoutEnabled` to false. Keep the deployed functions, credential bindings, enrollment and usage processing in place for accepted orders and outstanding payment reconciliation. Check the Admin payment return and signed webhook again before reopening. Do not remove enrollment with pending evidence. WhatsApp requires a separate release after approved notice delivery has been verified.

## Verification checklist by phase

1. Reconcile the controlled sandbox ₹1,300 payment: one applied receipt, ₹300 subscription, ₹1,000 growth credit, no WhatsApp credit, signed success webhook and no browser confirm request. Existing receipts stay unmodified. Keep new sandbox checkout paused when idle.
2. Test order-provenance tickets and the 1%/2.5% authoritative usage ledger in an isolated full stack, including duplicate order finalization, partial payments/refunds, rounding, overdraft warnings, WhatsApp exhaustion/pause and approved notice delivery. Validate legacy/demo and new-signup migration behavior without broad rewrites. Do not enroll outlets without the deployed evidence routes.
3. Exercise the complete Restaurant Admin checkout flow against sandbox, including auth, provider failure, exact quoted amount, payment return while checkout paused, retry of existing pending purchases, history and cross-tenant denial.
4. Verify Cashfree live merchant underwriting and settlement hold status, actual commercial rates, branded checkout, production domain allowlist, refunds/disputes and the owner-approved live-payment run. Create live secrets directly in Secret Manager, never in Git, chat or client code. The test credentials must not be used for real charges.
5. Review explicit production-mode configuration pinned to project `foodhubbie-10`, its exact database, production API origin and canonical Restaurant Admin return URL; separate production and sandbox receipts and verify captured INR amount. Deploy hardened provider and usage functions only with new checkout disabled, verify health and rollback, then enable a deliberately limited tenant cohort with owner approval. Keep confirmation/webhooks available while new checkout is paused. Do not enable merely by changing RTDB flags.
6. Complete settlement and refund reconciliation and Supreme Admin monitoring (fee/tax/net totals, expiring plans, insufficient funds, notice failures). Confirm actual settlement and verified receipt before wider release. A pause must not erase payment records or silently change entitlements.

No live keys, database flags, real charge, migration, function deployment or hosting release is included in this review branch.
