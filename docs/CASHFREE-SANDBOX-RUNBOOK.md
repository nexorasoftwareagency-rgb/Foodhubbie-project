# Cashfree sandbox — FoodHubbie merchant billing

Scope: restaurants pay FoodHubbie for its own SaaS subscription and prepaid usage. No diner-to-restaurant funds, Easy Split, settlement routing or collection on behalf of restaurants.

## Pricing contract (INR)

| Purchase | First payment | Later payment |
| --- | ---: | ---: |
| Starter, POS | ₹300 | ₹300/month |
| Growth, QR and Customer App | ₹1,300 from trial (₹300 subscription + ₹1,000 usage advance) | ₹300/month, unused usage credit retained; ₹1,000 separate top-up |
| WhatsApp ordering, optional | ₹1,500 independent advance | ₹1,500 top-ups, separate wallet |

A current paid Starter can upgrade to Growth with ₹1,000 advance; no duplicate monthly charge. Growth usage 1%; WhatsApp 2.5%. Verified Starter/Growth activation ends the trial; standalone WhatsApp funding does not. Five-day trial expiration blocks QR and Customer App for unconverted trial outlets but not POS, existing records or finishing existing orders. WhatsApp requires separate paid activation and pauses when depleted.

## Release boundary

Production checkout is hard-disabled in code and not part of the compatible trial Functions release. Do not set production flags or copy production database, user accounts, credentials, Cashfree live keys or payment data into the pilot.

Before any remote test:
1. Obtain owner approval for a separate Firebase project and any Cloud billing costs. Use a new project ID, isolated RTDB/Auth and private synthetic fixtures only. Never use `foodhubbie-10`.
2. Obtain **Cashfree sandbox** client ID and secret from the merchant dashboard, using a private terminal or Secret Manager (never a chat, GitHub issue, source code or logs). Set secret versions only in the approved test project. Use Firebase CLI's interactive `functions:secrets:set CASHFREE_CLIENT_ID --project SANDBOX_PROJECT_ID`, likewise `CASHFREE_CLIENT_SECRET` and `FIREBASE_DATABASE_URL`. The last value must point to the isolated RTDB.
3. Set `GCLOUD_PROJECT` (automatically by runtime), `PLAN_BILLING_SANDBOX_PROJECT` (same exact project ID), `PLAN_BILLING_SANDBOX_DATABASE_URL` (exact test database URL), `PLAN_BILLING_SANDBOX_RETURN_ORIGIN` (exact default HTTPS Hosting origin) and `CASHFREE_MODE=sandbox`. Both Cloud project environment variables, if present, must agree.
4. Prepare a **separate, sandbox-only** Functions bundle using the staging command below. It exports only the checkout endpoint, uses deny-all client database rules, and removes the legacy production Secret Manager fallback. The endpoint itself requires a matching explicit bound database URL before initializing Firebase Admin. Do not deploy the full production export set or production Hosting config into a new project. Review IAM, RTDB rules, auth tenancy, Hosting CSP, checkout SDK, endpoint URL and the return URL before enabling. Register the exact sandbox origin with Cashfree if required.
5. Create a unique synthetic tenant/owner account, enable `planAccess.ledgerEnabled` and version 2 only on that tenant, then enable `config/planBilling/usagePilotEnabled` and `config/planBilling/checkoutEnabled` in the isolated DB. No real customers or actual money.
6. Run the test matrix below and record sanitized provider IDs, status and before/after balances. Turn checkout off after tests. Confirm that an already paid order can still reconcile after the switch is off.

## Prepare deployment (no cloud calls)

After the project owner creates the sandbox and confirms its exact RTDB URL, from the repository root:

```sh
npm run build --prefix FIREBASE_SERVER_MIGRATION/functions
node tools/prepare-cashfree-sandbox.cjs foodhubbie-payment-sandbox https://foodhubbie-payment-sandbox-default-rtdb.firebaseio.com
```

If the actual default database uses a regional domain, substitute its exact Firebase URL. The script prints a fresh temporary staging directory; inspect its `sandbox-manifest.json`, `firebase.json` and `functions/.env.<project>`. No secrets or live data are copied, no default project is switched, no remote services are created, and no deployment is triggered. The staged bundle has one export, a separate codebase, and deny-all client rules. It is not the full restaurant Admin UI. The checkout endpoint is limited to two instances and zero minimum instances; this reduces potential costs but is not a hard spend cap.

### Owner-assisted first project creation

The owner can create the separate Google Cloud project with:

```sh
gcloud projects create foodhubbie-payment-sandbox --name="FoodHubbie Payment Sandbox"
gcloud projects describe foodhubbie-payment-sandbox --format="value(projectId,lifecycleState)"
```

This does not create a Realtime Database, enable Blaze or link a payment method. Add Firebase to this exact project, create only a locked default RTDB, enable email/password Auth for synthetic fixtures, and confirm the project's billing account/budget before Functions deployment. Never link services to the production project. Do not paste Cashfree sandbox keys into chat or a repository.

## Verification matrix

- Starter ₹300, Growth ₹1,300, paid Starter upgrade ₹1,000, Growth renewal ₹300, Growth top-up ₹1,000, optional WhatsApp ₹1,500. Confirm wallet independence and existing unused credit.
- Successful captured payment: provider order and one successful captured payment agree on currency, exact paise and order ID; durable receipt and credits applied atomically.
- Failed, dropped, pending, expired and mismatched payment: no activation. Retry and concurrent callbacks: no duplicate purchase. Uncertain paid order: reconciliation warning, no new payment.
- Forged/tampered webhook and cross-tenant access: rejected. Provider success event is only a trigger for independent provider verification; never trust browser redirect or webhook amount alone.
- Merchant sandbox payment with real provider test cards/UPI as supported by the sandbox; URL return, login, SDK/CSP, webhook delivery, manual confirm and RTDB rules.
- Five-day expiry/early subscription activation, WhatsApp wallet exhausted/recharged, dashboard notices and Supreme controls; verify against isolated fixtures.
- Billing payment refunds/disputes: **not automated by this patch**. A signed refund event does not activate a purchase. Establish refund policy and audited reconciliation before live release; usage-order refunds are a different ledger.

## Local regression

From repository root:

```sh
npm run build --prefix FIREBASE_SERVER_MIGRATION/functions
node --test tests/cashfree-checkout.check.cjs tests/plan-usage-phase2.check.cjs
node tests/plan-access.check.mjs
```

These are synthetic regression tests, not actual Cashfree sandbox transactions. Production rollout requires separate approval after the isolated service, real provider contract, webhook, RTDB transaction/rules, UI and reconciliation tests pass.
