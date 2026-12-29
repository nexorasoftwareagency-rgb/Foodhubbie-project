# After onboarding and website activation are confirmed

These two workstreams remain on the roadmap. Start after the dashboard signup, go-live steps, restaurant website and current billing pilot are confirmed. No provider or tax configuration is enabled by this plan.

## 1. Payment records, invoicing and GST

Design two separate ledgers. One tracks each restaurant's sales, customer payments, refunds, credit and debit notes, and applicable GST. The other tracks FoodHubbie's own software charges and invoices issued to restaurants.

Before implementation, confirm the restaurant's GST registration and supply profile with a CA. Map the correct document type to the restaurant's status and transaction. Specify invoice numbering, outlet GSTIN and address, taxable value, applicable tax breakdown, adjustments, audit history and reconciliation exports. Preserve finalized records and link corrections back to the original documents. Review tax invoice and record-keeping requirements for the applicable business under the current rules. [CBIC tax-invoice rules](https://cbic-gst.gov.in/pdf/cgst-rules-18042018.pdf#page=39) · [CBIC accounts and records](https://cbic-gst.gov.in/accnt-record-rules.html)

## 2. Razorpay and Cashfree onboarding

Revisit provider onboarding after FoodHubbie has the business evidence required for its entity and operating model. Compare the providers' then-current requirements for collecting platform fees and for restaurant customer payments, including ownership, settlement destination and required documents. Confirm which provider accepts the available evidence before choosing an integration. Keep documents in approved private channels and keep credentials out of GitHub. Defer live collection until provider approval and settlement testing.
