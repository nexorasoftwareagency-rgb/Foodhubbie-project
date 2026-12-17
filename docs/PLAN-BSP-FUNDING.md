# PLAN — BSP funding (who pays Meta, and on what terms)

> **This is the single authoritative home for every BSP / funding-partner decision.**
> Vendor filter, shortlist, the 10 written questions, cost model, liability, the
> credential fork and the pilot plan live **here**. Other documents state the
> consequence for their own subject and link back here; they do not restate the
> detail.
>
> - Route decision owner: **owner**, 2026-12-17.
> - Status: **no vendor signed, no vendor answer in writing, no pilot live.**
> - Supersedes the BSP content that used to live in
>   `docs/PLAN-WHATSAPP-SELF-CONNECT.md` §2.1b/§2.1b.1 and
>   `docs/BILLING-MODEL.md` §2/§3/§6/§7.

---

## 1. TL;DR — the locked route

**We buy Cloud API capacity from an Indian Business Solution Provider (BSP) as a
partner. The BSP fronts Meta's bill. We pay the BSP by UPI / NEFT / bank
transfer against an INR + GST invoice. The restaurant pays us under the
percentage plan and never enters a payment method.**

```
Restaurant's own number + their own Meta business portfolio
        │  (coexistence: the WhatsApp Business App keeps working)
        ▼
Foodhubbie's dashboard ──(ONE partner account, no per-restaurant BSP logins)──▶ BSP
        │                                                                     │ prepaid, partner-funded
        │                                                                     ▼ Cloud API (same shape, same webhooks)
        └── restaurant pays Foodhubbie (percentage plan) ──▶ Foodhubbie pays the BSP by UPI / NEFT / INR+GST invoice
```

**What does not change:** the number stays the restaurant's own, in the
restaurant's own Meta business, with the restaurant's own display name (the
display name belongs to the phone number / WAAC, not to the payer). The WhatsApp
Business App stays active. The restaurant never sees a Meta invoice.

**What changes:** only **who fronts Meta's money**. Foodhubbie is still the
Bill-To party in the restaurant's eyes.

---

## 2. Why the obvious routes are dead

| Route | Why it fails |
|---|---|
| **Solution Partner + shared credit line** | **Dead (owner, 2026-12-17).** The line is settled by a business Visa/Mastercard and **Foodhubbie has no corporate card and cannot obtain one**. Meta's prepaid-billing rules exclude UPI for credit-line-billed accounts. `GET /{1544720177433286}/extendedcredits` returning `{"data": []}` is therefore **the shape of a route we are not taking** — not a gate we are waiting on. |
| **Meta self-serve Tech Provider** | Not a funding route. It is an **app classification** (you explicitly upgrade the app, or request the advanced WhatsApp permissions). It changes no bill. |
| **Pooling restaurant numbers onto one Foodhubbie WABA** | Fallback only. It breaks the product promise: the WhatsApp profile must say "Roshani Pizza", and the number must stay the restaurant's own. |
| **Restaurant pays Meta directly** | Breaks the promise that a restaurant never enters a payment method. |
| **360dialog** | **Disqualified.** Premium is €1,000/month, EUR/USD, 4% card fee. |

---

## 3. The vendor filter — V1…V7 (all seven are mandatory)

| # | Requirement | Why it is non-negotiable |
|---|---|---|
| **V1** | **Accepts UPI / NEFT / bank transfer / INR invoice from day one**, no volume prerequisite | Foodhubbie has no card; a vendor that needs one before the first message is not a vendor, it is a dead end |
| **V2** | **Not card-only** | 360dialog disqualified (see §2) |
| **V3** | **Coexistence** on the restaurant's existing number | the Business App must keep working; otherwise every restaurant has to move its number and staff lose their chats |
| **V4** | **Per-number display name = the restaurant's own name** | the WhatsApp profile must say "Roshani Pizza", not "Foodhubbie" |
| **V5** | **Real Cloud API shape**: `POST /{phone-number-id}/messages`, template API, webhooks including `smb_message_echoes` and `history`, per-tenant webhook routing | anything else is a UI layer we would have to re-implement |
| **V6** | **One dashboard for Foodhubbie**: partner API or white-label; **no per-restaurant BSP logins** | a restaurant that has to create a BSP account is a restaurant that will not onboard |
| **V7** | **Partner-funded metering** (per-tenant usage we can read and cap) | without it we cannot meter or cap the restaurant's Meta spend, so our margin is unknown |

A vendor that fails **V1, V3 or V6 does not fail "later"** — it fails at
onboarding, with a restaurant waiting.

---

## 4. The shortlist (ranked)

| # | Vendor | Why it is on the list | What is still unproven |
|---|---|---|---|
| 1 | **Wap2b** (white-label / Partner API over Smartping AI) | partner-funded prepaid, coexistence, no card, INR + GST invoicing | written confirmation of commercial terms, an `smb_message_echoes` sample, per-tenant webhook routing, offboarding terms |
| 2 | **Gupshup** | scale fallback; the API shape is well known | the partner wallet is USD via Stripe/Ebanx (card) — an INR/NEFT bypass is **unproven** |
| 3 | **Interakt** | supports coexistence-style onboarding | whether "Platform Billing APIs" actually covers Meta usage; NEFT from day one |
| 4 | **Infobip** | enterprise-grade, INR contracts | SMB pricing and a workable no-volume entry |
| 5 | **AiSensy** | the most familiar UX; cheap | marketing-first BSP — the raw Cloud API surface and coexistence need checking |

**Recommendation (owner-visible, not yet actioned):** pilot **Wap2b** with 1–2
restaurants for 30 days; keep **Gupshup** as the scale fallback. **Build no
BSP-specific code until the vendor answers §5 in writing** — the answers decide
the credential model (Q6), and a vendor that fails the payment, coexistence or
one-dashboard requirement fails at onboarding.

---

## 5. The 10 questions the vendor must answer **in writing**

These are the go/no-go. Ask Wap2b and Gupshup; keep the answers in this file.

1. **Payment.** Can we pay by **UPI / NEFT / bank transfer** against an INR
   invoice with GST, from the first month, with no minimum volume or minimum
   commitment?
2. **Commitment.** Is there a **minimum monthly commitment**, and what happens
   if we fall below it?
3. **Tax.** Do you invoice **GST** (under which SAC), and can you issue a GST
   invoice to a business with no card on file?
4. **Coexistence.** Can a restaurant keep its existing number **and** its
   WhatsApp Business App while messaging runs through your partner account?
   What is the supported onboarding path?
5. **Display name.** Does the restaurant's own display name show on the
   WhatsApp profile, or does the number have to display your brand?
6. **Credentials (the fork).** Do we send with **our own per-tenant token**
   (our Embedded Signup + per-tenant `waAuth`), or do you proxy our Cloud API
   calls with one partner credential? What exactly does the webhook deliver?
7. **Webhooks.** Do you forward the Meta webhook payload unchanged, including
   `smb_message_echoes` (the Business App reply echo) and `history`? Can you
   route per tenant to a per-tenant URL?
8. **Templates.** Do you expose the **full template API** (create / list /
   status, and `message_template_status_update`), or only an approval dashboard?
9. **Metering.** Can we read **per-tenant, per-message usage and spend** from an
   API (and set per-tenant limits), so we can meter the restaurant and cap it?
10. **Contract + KYC.** Who is the party to the Meta account, what are the
    notice/offboarding terms, and what happens to our numbers and chat history
    if we leave or you terminate? And for the **restaurant's KYC with you** (your
    onboarding file and, if asked, Meta-side review): is a **Foodhubbie-hosted
    page** such as `https://foodhubbie.in/roshani-pizza` acceptable as the
    restaurant's website, or do you require a domain the restaurant controls?

### 5.1 Paste-ready enquiry

> Subject: Cloud API partner onboarding — UPI/NEFT, coexistence and per-tenant metering
>
> Hello,
>
> We are Foodhubbie (https://foodhubbie.in), an India-first restaurant SaaS. We
> onboard restaurants onto the WhatsApp Cloud API and want to buy Cloud API
> capacity from you as a **partner** — one account for us, with each
> restaurant's own number, display name and WhatsApp Business App preserved.
>
> Before we proceed, please confirm in writing:
>
> 1. Can we pay by UPI / NEFT / bank transfer against an INR invoice with GST,
>    from the first month, with no minimum volume or commitment?
> 2. Is there a minimum monthly commitment, and what happens below it?
> 3. Which SAC does the GST invoice use, and can you invoice a business with
>    no card on file?
> 4. Can a restaurant keep its existing number **and** its WhatsApp Business App
>    (coexistence) while messaging runs through our partner account? What is the
>    supported onboarding path?
> 5. Does the restaurant's own display name show on the WhatsApp profile?
> 6. Do we send with our own per-tenant token, or do you proxy our Cloud API
>    calls with one partner credential? What exactly does the webhook deliver?
> 7. Do you forward the Meta webhook payload unchanged, including
>    `smb_message_echoes` and `history`, and can you route per tenant to a
>    per-tenant URL?
> 8. Do you expose the full template API (create / list / status, and
>    `message_template_status_update`)?
> 9. Can we read per-tenant, per-message usage and spend from an API, and set
>    per-tenant limits?
> 10. Who is the party to the Meta account, what are the notice/offboarding
>     terms, and what happens to our numbers and chat history if we leave or you
>     terminate? And is a Foodhubbie-hosted page such as
>     https://foodhubbie.in/roshani-pizza acceptable as the restaurant's website
>     for your KYC file, or do you require a domain the restaurant controls?
>
> We would start with a 30-day pilot on one or two restaurants and would need
> your rate card, a sample GST invoice and your partner API/white-label
> documentation.
>
> Thanks,
> [owner name / role]
> Foodhubbie — https://foodhubbie.in

---

## 6. Contract shape we need

| Term | What we require | Why |
|---|---|---|
| Payment | UPI / NEFT / bank transfer, INR invoice with GST, **no card**, no minimum volume | Foodhubbie has no card and cannot get one |
| Tenancy | The restaurant's **existing number** on **coexistence** | staff keep the Business App and their chats |
| Identity | The **restaurant's own display name** on the number | the WhatsApp profile must say "Roshani Pizza" |
| API | Cloud API shape: `POST /{phone-number-id}/messages`, template API, webhooks incl. `smb_message_echoes` and `history`, per-tenant webhook routing | anything else is a UI layer we would have to re-implement |
| Operations | **One** dashboard / partner API for Foodhubbie; **no per-restaurant BSP logins** | a restaurant that has to create a BSP account is a restaurant that will not onboard |
| Metering | Per-tenant usage + spend we can read, and per-tenant limits we can set | this turns the per-tenant cap from an estimate into a control |

---

## 7. Cost model (estimate, not a quote)

| Line | Figure | Source |
|---|---|---|
| BSP cost, ~500 orders/month, one active restaurant | **~₹1,337 / month** | 2026-12-12 vendor comparison; includes the BSP's own margin and the GST on its service |
| Meta's own list price for that order volume | ~**₹290 / month** of utility templates (`~₹0.575/order`) + any marketing | `docs/BILLING-MODEL.md` §4 |
| A ₹2L-GMV restaurant's contribution at 3% | **₹6,000 / month** | percentage plan (`shared/cost-math.js`) |
| Gross margin before support + app infra | **~78%** | derived |

**The BSP premium is the number to negotiate.** The pilot exists to replace the
estimate with a real invoice.

> Note the asymmetry that makes this safe: our **revenue** from a restaurant is a
> percentage of order value, while our **cost** to them is a per-message rate.
> A restaurant with a high average ticket is profitable at a low message count;
> a restaurant with many small orders is not. The pilot must measure this, not
> assume it.

---

## 8. Liability and the controls we owe

Under this route we are still the **Bill-To party in the restaurant's eyes**,
and the money is still ours before the restaurant pays us:

- Every marketing blast a restaurant sends is billed to **our** BSP account.
- A compromised or careless tenant can run our bill up until the prepaid
  balance is gone.
- When the balance runs out, the tenants on that partner account fail with
  `131042` (payment issue) — **one bad tenant can take down every restaurant**.

**Better than the credit-line model we abandoned:** the exposure is a
**prepaid balance**, so it cannot silently grow — it is spent down, and the
ceiling is known. We top it up by UPI transfer. What is unchanged: a shared
balance still has no per-tenant ceiling on its own.

**Non-negotiable controls:**

1. **Per-tenant spend cap** enforced in code before every send (daily +
   monthly), not just at Meta.
2. **Alerting** at 50% / 80% / 100% of each tenant's cap, to the owner.
3. **Promotions stay opt-in per tenant** and are the first thing throttled.
4. **Prepaid-balance monitor** — alert the owner when the partner balance is
   above 70% used, and **top up before it runs dry** (a top-up is a UPI
   transfer, so it must be scheduled, not reactive).
5. **Vendor metering (V7)** is what makes the per-tenant cap real: the BSP's
   per-tenant usage report is the reconciliation source, not our own estimate.

**Known gap (deliberately deferred):** `walletBilling` tracks the **platform
fee** today, not Meta spend, and `functions/src/scheduled/metaCostPublisher.ts`
still invents a `START_PAISE = 100000` allowance. The real per-tenant Meta meter
cannot be designed until a vendor's metering API shape is known (Q9) — so the
cap stays a client-side estimate in the meantime.

---

## 9. The credential fork (Q6) — what it decides for our code

| If the BSP… | Then… | Effect on the codebase |
|---|---|---|
| **proxies our Cloud API calls** with one partner credential (the Wap2b white-label shape) | our per-tenant `waAuth` token stays exactly as it is | `waAuth/{bid}/{oid}` + `tenantCredentials()` + the token precedence in `shared/whatsapp/factory.ts` are all still correct. **No change.** |
| **fronts the messages through its own WABA** | our per-tenant token is replaced by one partner credential + a tenant routing key | the credential resolution, the per-call Graph bearer, the webhook routing and the audit trail all move to the partner shape |

Either way the **onboarding architecture survives** — a BSP speaks the same
Cloud API, so every Graph-shaped call stays Graph-shaped. What moves is the
credential source and the routing key.

---

## 10. Pilot plan (recommended, not yet actioned)

| Step | Detail |
|---|---|
| Vendor | **Wap2b** first, **Gupshup** in parallel as the scale fallback |
| Ask | the §5 enquiry (paste-ready copy in §5.1) |
| Gate | **all 10 answers in writing**, and V1–V7 all satisfied |
| Tenants | **1–2 restaurants** (the D5 pilot tenant is still unchosen) |
| Duration | **30 days** |
| What we measure | actual invoice vs the ~₹1,337 estimate; messages per order; the premium over Meta's list price; per-tenant metering latency; the onboarding time per restaurant; any `131042` or `3441047` failures |
| Exit criteria | the invoice is reproducible, the per-tenant meter matches the vendor's report within tolerance, and no restaurant needs a per-restaurant BSP login |
| Build rule | **no BSP-specific code until the gate passes** |

---

## 11. What the BSP does **not** replace

- **Business verification** — done (`verification_status: verified` on
  `1544720177433286`).
- **App Review / Advanced Access** for `whatsapp_business_messaging` and
  `whatsapp_business_management` — still ours, still required, and a BSP does
  not grant authorisation to message accounts Foodhubbie does not own. See
  `docs/WHATSAPP-APP-REVIEW-SUBMISSION.md`.
- **Tech Provider classification** — an app-level step, unchanged.
- **The tenant-facing onboarding UX** — ours, and it ships behind the flag
  until a pilot is live and an invoice has been paid.

---

## 12. Open items / owner actions

| # | Action | Owner | Status |
|---|---|---|---|
| 1 | Send the §5 enquiry to **Wap2b** and **Gupshup** | owner | not sent — needs an email channel |
| 2 | Pick the **D5 pilot restaurant** (1–2) | owner | open |
| 3 | Obtain the vendor **rate card + a sample GST invoice** | owner | blocked on #1 |
| 4 | Agree the **per-tenant cost pass-through** (our percentage plan already covers ~₹1,337/month — `docs/BILLING-MODEL.md` §4) | owner + finance | open |
| 5 | Design the **per-tenant Meta meter + hard cap** once Q9 is answered | engineering | deferred by design |
| 6 | Replace `metaCostPublisher`'s invented `START_PAISE` with a real allocation | engineering | open, blocked on #1 |

---

## 13. Where this decision shows up elsewhere

| Document | What it says now |
|---|---|
| `docs/PLAN-WHATSAPP-SELF-CONNECT.md` §2.1b | one-paragraph route decision + **pointer here** (the vendor filter, shortlist, questions and cost model now live only in this file) |
| `docs/BILLING-MODEL.md` §2, §3, §6, §7 | the revenue-side consequence and the monthly ops checklist + **pointers here** for the vendor/contract/cost detail |
| `docs/PLAN-PER-TENANT-WABA.md` | who-pays row → **pointer here** |
| `docs/WHATSAPP-APP-REVIEW-SUBMISSION.md` | the App Review package (the BSP does not replace App Review) → **pointer here** for the funding half |
| `docs/METHOD-WHATSAPP-SELF-SERVICE-AND-ORDER-COST.md` | the self-serve method + **pointer here** |
| `docs/PLAN-RESTAURANT-SITE-PAGES.md` | the per-restaurant pages that Q10 offers as KYC evidence |
| `AGENTS.md` → Key Decisions | the locked route in one line + **pointer here** |

---

## 14. Change log

| Date | Change |
|---|---|
| 2026-12-17 | Route revised to the BSP middleman (owner). Solution Partner credit line declared dead (no card). Vendor filter V1–V7, shortlist, 10 questions and pilot plan recorded. |
| 2026-12-17 | **This file created** — all BSP content consolidated here from `PLAN-WHATSAPP-SELF-CONNECT.md` §2.1b/§2.1b.1 and `BILLING-MODEL.md` §2/§3/§6/§7. |
