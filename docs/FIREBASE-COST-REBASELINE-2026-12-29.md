# Firebase cost rebaseline, 29 December 2026

## A working budget per restaurant

At 25 orders a day for 30 days, the model gives about **₹70 per month for Starter** and **₹142 per month for Growth** with one active rider and 1,000 restaurant website visits. These are direct usage estimates at list rates with the shared allowances already used and the order path behaving normally. They cover Firebase and Cloud Run usage for the modeled workflow. They exclude shared background jobs, retries above the modeled event counts, taxes, Meta messages, payment gateways and other business overhead. The rate conversion is a planning assumption of ₹90 per USD.

| Monthly component per restaurant | Starter | Growth, one rider |
| --- | ---: | ---: |
| Realtime Database downloads | ₹52.59 | ₹108.84 |
| Hosting transfer | ₹6.12 | ₹6.59 |
| Storage image transfer | ₹7.98 | ₹15.08 |
| New order and session records at month-end, one copy | ₹0.50 | ₹0.50 |
| Order-related Cloud Run compute and requests | ₹3.15 | ₹10.30 |
| Public Restaurant Website compute and requests | — | ₹1.17 |
| **Modeled direct usage** | **₹70.35** | **₹142.48** |
| **Direct usage per order at 750 orders** | **₹0.09** | **₹0.19** |

- The historical post-image-migration model provides 75 KB of RTDB menu data per visit, 700 B per order record, 526 B per table session, and a conservative 0.5 GB of monthly Admin downloads. It modeled 1.5 visits per order. At that ratio, 1,125 visits cost ₹7.59 in RTDB download at $1/GB, and the new order and session records occupy about 1.12 MB that month. The old 730 KB raw menu benchmark predates the image changes. Confirm the catalog payload and Admin bytes with a live controlled outlet trace before budgeting a large customer cohort.
- The rider estimate uses 20 MB/day per active rider from the earlier model. One rider adds 0.6 GB or ₹54/month in RTDB transfers at the gross rate. A restaurant with three such riders adds another ₹108 over the one-rider Growth scenario.
- Hosting uses the earlier 0.388 MB cold menu shell and 0.55 MB cold Admin profile measurements, with 30 cold Admin profiles a month. For Growth, the website budget assumes 35 KB of HTML and 25 KB of backend database reads per visit. The estimated image transfer allows up to 657 KB per uncached client visit from the earlier benchmark. Live image sizes and cache behavior can lower it.
- The Starter compute scenario budgets six function calls at 0.30 billable seconds per order. Growth uses twelve calls at 0.50 seconds. Both use 1 vCPU and 256 MiB at the US Central request-based list rates. These are explicit planning inputs for a normal order, not measurements of the fan-out by outlet. The slower service telemetry below is why those assumptions need a production trace.
- The public website recorded 44 requests and 22.51 instance-seconds in the sampled week. At those timings and 256 MiB, compute and request fees work out to about ₹1.17 per 1,000 views before allowances. Image, database and Hosting traffic are accounted for above. Direct signup reuses the existing onboarding Function service and scheduler. One request taking one to three billable seconds would cost about ₹0.003–₹0.007 before free usage. It adds no scheduled job.
- The allowances and Cloud Run free tier are shared. Apply them once to total project usage. Storage for existing catalog, history and other retained data is a separate balance. A 50/50 mix of 100 outlets at these assumptions models about **₹10,641/month before shared allowances and shared infrastructure**.

## What production Monitoring showed

Read-only Cloud Functions and Monitoring APIs, 22 December 00:00 through 29 December 00:00 UTC. There were 32 deployed second-generation functions in us-central1, each configured with 1 vCPU and zero minimum instances. `tenantMedia` and `promotionSweep` have 512 MiB and the rest use 256 MiB. The query returned service rows for 24 functions. The output had **93,959 requests** and **55,87,087 reported billable-instance seconds** across those rows. Realtime Database sent **65.90 MB** and Cloud Storage sent **19.81 MB** in that window. The Hosting metric was unavailable in that read, so the current Hosting total remains unverified.

| Cloud Run service | Reported requests | Reported seconds | Gross list-rate equivalent for the week |
| --- | ---: | ---: | ---: |
| `onorderpushadmin` | 8,353 | 13,95,582 | ₹3,093.26 |
| `onweborderplaced` | 8,303 | 13,82,820 | ₹3,064.97 |
| `onloyaltytierup` | 499 | 6,46,064 | ₹1,431.86 |
| `walletgatereconcile` | 168 | 5,14,938 | ₹1,141.24 |
| `onriderassigned` | 4,327 | 3,56,064 | ₹789.28 |
| `onwalletledgerchange` | 77 | 3,20,173 | ₹709.59 |
| `onordercancelledcompensate` | 9,226 | 3,15,987 | ₹700.64 |
| `onorderpushcustomer` | 10,418 | 2,16,327 | ₹479.81 |
| `onorderstatusalert` | 5,716 | 1,47,642 | ₹327.42 |
| `onorderbillingchange` | 8,237 | 1,15,681 | ₹256.67 |
| `onriderstatus` | 7,449 | 66,787 | ₹148.28 |
| `onorderloyaltystatus` | 5,896 | 62,840 | ₹139.48 |
| `onorderloyaltypayment` | 7,323 | 29,412 | ₹65.45 |
| `platformhealth` | 2,016 | 10,304 | ₹22.91 |
| `tenantwhatsapp` | 81 | 4,270 | ₹9.47 |
| `promotionsweep` | 10,078 | 1,028 | ₹2.70 |
| `onboardingwatcher` | 5,037 | 512 | ₹1.32 |
| `metacostpublisher` | 672 | 504 | ₹1.14 |
| `dailyreports` | 14 | 48 | ₹0.11 |
| `demoreseed` | 11 | 46 | ₹0.10 |
| `dailysettlement` | 7 | 26 | ₹0.06 |
| `outletsite` | 44 | 23 | ₹0.05 |
| `whatsappwebhook` | 6 | 7 | ₹0.02 |
| `tenantnotify` | 1 | 3 | ₹0.01 |

The remaining services had no row in this sampled result: `tenantOnboarding`, `tenantMedia`, `onWalletGateTouched`, `onPromotionStatus`, `onWebhookInboxMessage`, `onBotCommand`, `onRedeemRequest`, and `tenantApiWhatsappSend`. Their invoice costs were not established.

The gross rate-card conversion of that aggregate would be **₹12,386 for seven days** if every reported second were unique and billed at the modeled active rates. It is **not a charge or reliable monthly run rate**. Some monitored series, particularly wallet ledger, wallet reconciliation and loyalty tier processing, had more seconds per recorded request than the ordinary handler duration could explain. Reconcile the metric at Cloud Run revision level, confirm request counts and billing mode for the same revisions, and compare with billed SKU records before accepting the conversion. Investigate paid compute for Admin order pushes, web order finalization, loyalty and wallet triggers ahead of the public website. The sampling window can include demo reseeds, tests, retries and maintenance. It cannot be divided by the number of restaurants as a measured tenant charge.

## Check against actual bills and attribute usage

1. Enable Standard usage cost export for `foodhubbie-10.billing_export_us` in the billing account. The last direct check found no export attached and no cost tables. Run `node tools/check-billing-export.cjs` after the export populates. Reconcile project totals from billed Cloud Run compute, RTDB download, Storage, Hosting and Logging SKUs. The per-outlet model and Cloud Monitoring do not replace that comparison.
2. Capture a few representative Starter and Growth outlet traces at normal traffic. Count semantic events by unpaid test outlet and by live outlet, recording only counters, route/channel, approximate payload bytes and duration. Check cold versus returning visits, one normal QR order, cashier payment, rider delivery, refunds, the no-WhatsApp path, optional WhatsApp, and one public website view. Keep raw customer details out of cost telemetry.
3. Use exported amounts to separate variable customer usage from shared schedules, app assets, demo, operations and unsuccessful retries. Use observed variable units by outlet to allocate the relevant portion. Monitor actual project spend as well as cost per completed order.

Earlier inputs: [Per-restaurant Firebase model](../Research/PER-RESTAURANT-COST.md), [Admin reads](../FIREBASE_SERVER_MIGRATION/18_ADMIN_READ_COST_MODEL.md), [Hosting measurements](../FIREBASE_SERVER_MIGRATION/16_HOSTING_EGRESS_ASSET_DIET.md), [session window](../FIREBASE_SERVER_MIGRATION/20_TABLES_SESSION_WINDOW.md), and [cost export](../FIREBASE_SERVER_MIGRATION/21_BILLING_EXPORT.md). Current list rates: [Firebase pricing](https://firebase.google.com/pricing) and [Cloud Run pricing](https://cloud.google.com/run/pricing). The older spreadsheet that applied read and write operation rates to Realtime Database is superseded for cost planning. The older Functions proposal assumed warm instances and projected schedules per outlet. The live functions use one scheduler per scheduled function with no minimum instances.
