# PLAN — WhatsApp Self-Connect (tenant-owned Cloud API)

**Status:** APPROVED 2026-12-06. Owner decisions D1 and D2 revise the proposal: **Foodhubbie pays
Meta through an Indian BSP (a "middleman" that fronts Meta's bill), funded by UPI / NEFT against an
INR + GST invoice** (the restaurant never enters a payment method), and **Embedded Signup v5 with
coexistence ON ships now** (the WhatsApp Business App keeps working on the linked number). P0 is in
build; no tenant-visible change has shipped.
**D1 route revised 2026-12-17:** the earlier *Solution Partner shared credit line* is **dead** — that
line is settled by a business Visa/Mastercard and Foodhubbie has no card and cannot get one. See
§2.1b for the BSP route that replaces it.
**Scope:** the restaurant owner connects their *own* WhatsApp Business number to Foodhubbie from
their own Admin dashboard, using Meta-hosted authentication. Foodhubbie never asks for, sees or
stores a WhatsApp password, a WhatsApp OTP, or a Facebook password.
**Supersedes in part:** `docs/PLAN-PER-TENANT-WABA.md` (token node location, ES flow, worker
injection — see §12) **and the v4/no-coexistence decision recorded in the first draft of this plan**
(§2.2, §11).
**Current WABA (platform test, read live 2026-12-06):** `2633598573747371`, phone
`1478242048708878` = **+1 555-176-2249**, `whatsapp.tokenOwner` absent (platform-owned).
Do not hard-code these ids anywhere; always read `outlets/{oid}/whatsapp`.
**Decisions in force:** D1 platform pays (**BSP middleman, no card** — §2.1b) · D2 v5 + coexistence now ·
D3 owner/admin mutate, manager/cashier read-only · D4 auto-install the standard template catalog
(checked by default) · D5 pilot chosen after P3.

---

## 0. One-paragraph summary

Today the only way a restaurant gets an official WhatsApp number is for Foodhubbie staff to do it
in Supreme Admin. The owner opens the **WhatsApp tab**, presses **Connect with Facebook**, and
completes Meta's own Embedded Signup v5 popup: they sign in to *their* Facebook account, pick or
create their Meta business and WhatsApp account, choose their number, and pass Meta's verification
**inside Meta's window**. With coexistence on (v5 default) the number stays on the WhatsApp Business
App too — staff keep replying from their phones, message history syncs, and the Cloud API sends in
parallel. We never see any of those secrets. Meta returns a one-time code plus the messaging-account
ids, the phone-number id and `is_on_biz_app`; our Function exchanges the code for a **business token
scoped to that restaurant only**, stores it in a root `waAuth/{bid}/{oid}` node that no client can
read, subscribes the app to that account with that token, maps the number onto our **BSP partner
account** so the BSP fronts Meta's bill for us (D1 — §2.1b), and installs the standard message
templates. A number that came from
the Business App is **not** registered with a Cloud API PIN (Meta's coexistence contract says skip
it); a number that did not is registered with a 6-digit PIN the owner chooses in our UI (never
stored). The owner then sees a live status card: number, quality rating, messaging limit, webhook
health, coexistence state, template status, and a **Reconnect** action if Meta ever revokes access.
Sends and inbound messages use the tenant token automatically, with the platform token kept only as
a fallback for the existing test number. When a staff member answers a customer in the Business App,
the webhook echo reaches the Admin Chat thread and **pauses the bot in that chat for 30 minutes** so
the customer never receives two different answers.

---

## 1. Why this plan exists — the current gap, with evidence

The self-service idea is not a UI-only change. Five separate things are missing, and one is a
security hole.

| # | Gap | Evidence |
|---|-----|----------|
| G1 | **The tenant token is thrown away.** After ES, the server exchanges the code, reads the number, and never stores `access_token`. Every later send uses `WA_PERMANENT_TOKEN`, which has no access to a tenant-owned WABA. | `FIREBASE_SERVER_MIGRATION/functions/src/api/tenantWhatsapp.ts` `handleExchange` — `const { access_token: userToken, expires_at } = …` then only `waLinkSuccess(...)`; no `waAuth` write anywhere in the repo. |
| G2 | **Post-signup Tech Provider steps are not done.** `POST /{WABA}/subscribed_apps` is called with the **platform** token (and its failure is swallowed as a warning); `POST /{phone}/register` is never called from the ES path, so the number is not usable on the Cloud API. | `waLinkSuccess` lines 96-101 (`waGraph.subscribeApps(wabaId)`), no `registerNumber` call in `handleExchange`. |
| G3 | **Only Supreme can link.** The exchange route is `requireSuperRole(await supremeFromToken(req))` and takes `bid`/`oid` from the request body. A tenant admin cannot call it, and if we naively opened it, a tenant could pass another tenant's ids. | `handleExchange` first line; `tenantWhatsapp.ts:316-380`. |
| G4 | **The ES capture is decoded wrong.** The listener checks `data.wa_embedded_signup` and a top-level `status`. Meta v4/v5 send `{ type:'WA_EMBEDDED_SIGNUP', event:'FINISH'|'CANCEL'|'ERROR', data:{ waba_id, phone_number_id, … } }`, possibly as a JSON **string**, before or after the `FB.login` callback. So `wabaId`/`phoneNumberId` are usually `null`, and the route 400s. | `SupremeAdmin/js/features/whatsapp-linking.js:38-60`; `handleExchange` requires both ids (400 otherwise). |
| G5 | **The token cannot live under `businesses`.** `businesses/$businessId/.read` grants every admin of that business (cashier included). A deeper `.read: isSuper || isSupreme` on `waAuth` **cannot deny a parent grant** — RTDB rules are OR'd. | `database.rules.json:86-90`; the old plan's `waAuth` location is therefore unsafe. |
| G6 | **The tenant UI still teaches Baileys.** `_showOnboarding()` renders a QR-scan-this-phone wall; `_checkBotStatus()` treats `whatsapp.status === 'active'` as connected but has no link/repair flow. | `Admin/js/features/chat.js:759-866`. |
| G7 | **Admin's CSP blocks Meta's SDK.** `script-src` has no `connect.facebook.net`; `connect-src`/`frame-src` have no `facebook.com`. Supreme works only because its CSP already lists them. | `firebase.json` admin block (5 CSP rules) vs supreme block (2 rules). |

**The architectural consequence:** without G1+G2 fixed, a successful Embedded Signup produces a
beautiful "Connected" screen and a bot that still cannot send a single message on that number.
Those two are the core of this plan; the UI is the visible third.

---

## 2. What the industry does (research, not opinion)

### 2.1 Meta's official onboarding contract

For an app that onboards **other businesses'** numbers, Meta requires, in this order:

1. **Embedded Signup** — the customer logs into Facebook inside Meta's popup, selects/creates their
   business portfolio and WhatsApp account, adds a phone number (or chooses their existing Business
   App number — §2.2), and passes Meta's own SMS/voice verification. The popup returns an
   authorization **code** plus the messaging-account ids and the `phone_number_id`.
2. **Exchange the code** server-side (`GET /oauth/access_token`) → a **business integration system
   user access token** scoped to that customer's assets. This is the token that must be used for
   every subsequent call about that account. It is long-lived; the response may not include
   `expires_at` at all.
3. **Subscribe the app to the account** with *that* token: `POST /{account}/subscribed_apps`.
   Without it, no inbound webhook for that account.
4. **Register the number** with *that* token: `POST /{phone-number-id}/register`
   `{ messaging_product:'whatsapp', pin:'<6 digits>' }`. **Coexistence is the exception: Meta's v5
   contract says skip `/register` for a number that came from the WhatsApp Business App.** A number
   that is not on the Business App still needs it.
5. **Attach a funding source.** Under D1 this is **not a Meta call we make on the tenant's account**:
   the number is mapped onto our **BSP partner account**, and the BSP fronts Meta's bill and invoices
   *us* in INR against a UPI / NEFT transfer (§2.1b). The restaurant never enters a card.

### 2.1b Who pays Meta — the BSP middleman route (D1, revised 2026-12-17)

**What changed (owner decision, 2026-12-17).** The *Solution Partner shared credit line* is **dead as
our funding route**, and it is dead for a reason no amount of Meta-side progress can fix:
**Foodhubbie has no corporate credit card and cannot obtain one.** A Solution Partner credit line is
settled by a business Visa/Mastercard on the portfolio, and Meta's prepaid-billing rules explicitly
exclude UPI for credit-line-billed accounts — so the one payment method we could have used in India
is structurally unavailable on that route, and the other one we do not have. `GET
/{1544720177433286}/extendedcredits` returning `{"data": []}` is therefore no longer "the gate we are
waiting on"; it is the shape of a route we are not taking.

**The replacement: buy Cloud API capacity from an Indian BSP, and re-sell it.** The BSP is the
middleman:

```
Restaurant's own number + their own Meta business portfolio
        │  (coexistence: the WhatsApp Business App keeps working)
        ▼
Foodhubbie's dashboard ──(ONE partner account, no per-restaurant BSP logins)──▶ BSP
        │                                                                     │ prepaid, partner-funded
        │                                                                     ▼ Cloud API (same shape, same webhooks)
        └── restaurant pays Foodhubbie (percentage plan) ──▶ Foodhubbie pays the BSP by UPI / NEFT / INR+GST invoice
```

Nothing about the **number** changes: it stays the restaurant's own number, in the restaurant's own
Meta business, with the restaurant's own display name (the display name belongs to the phone number /
WAAC, not to the payer). The WhatsApp Business App stays active. The restaurant never sees a Meta
invoice and never enters a payment method. What changes is only **who fronts Meta's money**: the
BSP, on terms we can actually pay.

**The vendor filter — this is what disqualified the obvious names.** A BSP qualifies only if **all**
of these are true:

| # | Requirement | Why it is non-negotiable |
|---|---|---|
| V1 | **Accepts UPI / NEFT / bank transfer / INR invoice from day one**, no volume prerequisite | Foodhubbie has no card; a vendor that needs one before the first message is not a vendor, it is a dead end |
| V2 | **Not card-only** | 360dialog: Premium is €1,000/month, EUR/USD, 4% card fee — **disqualified** |
| V3 | **Coexistence** on the restaurant's existing number | the Business App must keep working; otherwise every restaurant has to move its number and staff lose their chats |
| V4 | **Per-number display name = the restaurant's own name** | the WhatsApp profile must say "Roshani Pizza", not "Foodhubbie" |
| V5 | **Real Cloud API shape**: `POST /{phone-number-id}/messages`, template API, webhooks including `smb_message_echoes`, per-tenant webhook routing | anything else is a UI layer we would have to re-implement |
| V6 | **One dashboard for Foodhubbie**: partner API or white-label; **no per-restaurant BSP logins** | a restaurant that has to create a BSP account is a restaurant that will not onboard |
| V7 | **Partner-funded metering** (per-tenant usage we can read and cap) | without it we cannot meter or cap the restaurant's Meta spend, so our margin is unknown |

**The shortlist (ranked).**

| # | Vendor | Why it is on the list | What is still unproven |
|---|---|---|---|
| 1 | **Wap2b** (white-label / Partner API over Smartping AI) | partner-funded prepaid, coexistence, no card, INR + GST invoicing | written confirmation of commercial terms, an `smb_message_echoes` sample, per-tenant webhook routing, offboarding terms |
| 2 | **Gupshup** | scale fallback; the API shape is well known | the partner wallet is USD via Stripe/Ebanx (card) — an INR/NEFT bypass is **unproven** |
| 3 | **Interakt** | supports coexistence-style onboarding | whether "Platform Billing APIs" actually covers Meta usage; NEFT from day one |
| 4 | **Infobip** | enterprise-grade, INR contracts | SMB pricing and a workable no-volume entry |
| 5 | **AiSensy** | the most familiar UX; cheap | marketing-first BSP — the raw Cloud API surface and coexistence need checking |

**Recommendation (owner-visible, not yet actioned).** Pilot **Wap2b** with 1–2 restaurants for 30
days; keep **Gupshup** as the scale fallback. **Build nothing until Wap2b answers in writing** — the
10 questions in §2.1b.1 are the go/no-go, because a BSP that fails V1, V3 or V6 does not fail
"later", it fails at onboarding, with a restaurant waiting.

**Cost shape (estimate, not a quote).** At BSP rates for ~500 orders/month per active restaurant the
WhatsApp cost is budgeted at around **₹1,337/month** per restaurant — the figure from the 2026-12-12
vendor comparison, which includes the BSP's own margin and the GST on its service (that is why it
sits above Meta's list price). Against the percentage plan a ₹2L GMV restaurant contributes ₹6,000 at
3%, so the gross margin is near **78%** before support and the app's own infra. For reference, Meta's
own list price for that order volume is roughly **₹290/month** of utility templates (`~₹0.575/order`,
`docs/BILLING-MODEL.md` §4) plus whatever marketing the restaurant runs — so **the BSP premium is the
number to negotiate**. This is an estimate, not an invoice; the pilot exists to replace it with a real
number.

**What this changes in the plan (and what does not).**

*Unchanged — the whole onboarding architecture survives:* per-tenant token resolution
(`waAuth/{bid}/{oid}`), Embedded Signup v5 with coexistence, the echo→pause takeover, the template
catalog install, the status card, the role gate. A BSP speaks the **same Cloud API**, so every
Graph-shaped call in this plan is still a BSP-shaped call.

*Changed:*

1. **Step 5 of §2.1 (attach a funding source) is no longer a Meta call we make.** We do not attach a
   credit line to the tenant's WABA at all; the BSP's funding sits under **our** partner account. The
   `billing_failed` state, the credit-line attach/verify sequence, and `extendedcredits` as a
   go/no-go probe **all leave the plan**. V4b becomes "the BSP account is funded and this tenant is
   mapped to it".
2. **The credential model becomes a BSP question, not a Meta one.** If the BSP fronts the messages
   through its own WABA, our per-tenant `waAuth` token is replaced by one partner credential plus a
   tenant routing key; if the BSP proxies our Cloud API calls (the Wap2b white-label shape), `waAuth`
   stays exactly as it is. **This is question Q6 in §2.1b.1 and it decides how much of P0/P1 is still
   valid.**
3. **P−1 changes from "apply to Meta" to "sign a BSP"**, and the lead time is the BSP's, not Meta's
   Business Partner programme's.
4. **The liability model changes shape but not size.** We are still the Bill-To party in the
   restaurant's eyes, but our exposure is now a **prepaid BSP balance** we top up, not an aggregated
   Meta invoice on a credit line. That is materially safer: the blast radius of one runaway campaign
   is capped by the prepaid balance, and a top-up is a UPI transfer, not a card payment.
5. **The restaurant's website now exists, so it can be part of the onboarding file.**
   `https://foodhubbie.in/{outlet}` serves a real page per outlet — name, address, phone, hours, menu,
   WhatsApp + app CTAs (live for Roshani Pizza and Apex-Anjani; `docs/PLAN-RESTAURANT-SITE-PAGES.md`).
   It is corroborating evidence, not a legal document; **Q10 asks the BSP whether it accepts a
   Foodhubbie-hosted page as the restaurant's website** or wants a domain the restaurant controls.

#### 2.1b.1 The 10 questions Wap2b (and Gupshup) must answer in writing before we build

1. Can we pay by **UPI / NEFT / bank transfer** against an INR invoice with GST, from the first month,
   with no minimum volume or minimum commitment?
2. Is there a **minimum monthly commitment**, and what happens if we fall below it?
3. Do you invoice **GST** (under which SAC), and can you issue a GST invoice to a business with no card
   on file?
4. **Coexistence:** can a restaurant keep its existing number **and** its WhatsApp Business App while
   messaging runs through your partner account? What is the supported onboarding path?
5. **Display name:** does the restaurant's own display name show on the WhatsApp profile, or does the
   number have to display your brand?
6. **Credentials:** do we send with **our own per-tenant token** (our Embedded Signup + per-tenant
   `waAuth`), or do you proxy our Cloud API calls with one partner credential? What exactly does the
   webhook deliver?
7. **Webhooks:** do you forward the Meta webhook payload unchanged, including `smb_message_echoes`
   (the Business App reply echo) and `history`? Can you route per tenant to a per-tenant URL?
8. **Templates:** do you expose the **full template API** (create / list / status, and
   `message_template_status_update`), or only an approval dashboard?
9. **Metering:** can we read **per-tenant, per-message usage and spend** from an API (and per-tenant
   limits), so we can meter the restaurant and cap it?
10. **Contract:** who is the party to the Meta account, what are the notice/offboarding terms, and what
    happens to our numbers and chat history if we leave or you terminate? And for the **restaurant's
    KYC with you** (your onboarding file and, if asked, Meta-side review): is a **Foodhubbie-hosted
    page** such as `https://foodhubbie.in/roshani-pizza` acceptable as the restaurant's website, or do
    you require a domain the restaurant controls?

**The honest position today.** No BSP is signed, no vendor answer is in writing, and the pilot tenant
has not been chosen (D5). So the "Foodhubbie pays Meta" promise is **still not deliverable** — it has
simply moved from an external Meta gate we could not fund to an external BSP gate we can. Everything
in this plan therefore ships **behind the flag**, and the tenant copy makes no promise about who pays
until a pilot is live and an invoice has been paid.

### 2.1c The name the customer sees — one number, one name

A WhatsApp display name belongs to the **phone number** (its WhatsApp profile/business presence),
not to the Messaging account, the payer, or the partner. A new Cloud API number gets its name from
the owner in Meta's own Embedded Signup dialog; a coexistence number keeps the WhatsApp Business App
profile it already has. Meta reviews the name, and the approved name is what customers see on that
number's profile and, once the thread exists, at the top of the chat. The
`phone_number_name_update` webhook reports `APPROVED` / `DEFERRED` / `PENDING` / `REJECTED`. A pending
name does not block registration or sending outright, but the number's health reports `LIMITED` and
its messaging limit will not increase until the name is approved; after an approval on an
already-registered number Meta requires a re-register within 14 days for the new name to apply.

Consequences for this design:

- **Per-restaurant numbers give per-restaurant names by construction.** Two restaurants cannot share
  a number, so they cannot share a name. That is the decisive reason the per-tenant shape is the
  target and pooling is only a fallback: under a pooled Foodhubbie WABA every number would still
  carry its own profile name, but onboarding could not guarantee which number a restaurant gets or
  that its requested name is available.
- **The payer does not change the name.** Under D1 Foodhubbie is the Bill-To party in the restaurant's
  eyes (the funding now sits under **our BSP partner account**, §2.1b), while the Messaging account
  stays in the client's portfolio (coexistence) and the name stays on the client's number.
  "Foodhubbie pays Meta" and "the restaurant's name" are independent.
- **Coexistence keeps the existing Business App profile.** Meta's coexistence contract leaves the
  Business App business profile unchanged (and does not allow editing it from the Cloud API side), so
  a number already on the Business App keeps the name its customers already know.
- **What we surface, never invent:** the display name comes from Meta's dialog, the review status
  goes on the status card, and a pending/rejected name is shown honestly. We never set or guess it.

This also retires the name-mismatch worry recorded against the old pooled WABA: the customer sees a
single trusted contact whose name follows that number, regardless of how many partners can message
through it.

### 2.2 Embedded Signup v5 and coexistence — D2

| | v4 | v5 (live 2026-10-20; **we ship this**) |
|---|---|---|
| Launch | config selects v4 | `extras: { version: 'v5' }` |
| `sessionInfoVersion` | Ignored (always 3) | Ignored (always 5) |
| Business App onboarding | Opt in with `featureType` | **On by default**; opt out via `features:[{name:'whatsapp_business_app_onboarding',enabled:false}]` |
| Session info | `waba_id`, `phone_number_id` | adds `messaging_account_ids`, `primary_waac_ids`, `is_on_biz_app`, `business_id` |
| Finish event | `FINISH` | `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING` when `is_on_biz_app:true`; `FINISH` when false |

Both versions post the same envelope to `window`:

```js
{ type: 'WA_EMBEDDED_SIGNUP',
  event: 'FINISH' | 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING' | 'CANCEL' | 'ERROR',
  data: { messaging_account_ids: ['…'], waba_id: '…', phone_number_id: '…', is_on_biz_app: true, … } }
```

Notes that the client must honour:

- It may arrive **as a JSON string**, and **before or after** the `FB.login` callback.
- v5 keeps `waba_id` as a legacy alias in practice, but the contract names `messaging_account_ids`.
  Read `messaging_account_ids[0] || waba_id` and store it as the existing `whatsapp.wabaId`
  (Meta's docs: "Existing WABA IDs are Messaging account IDs").
- `is_on_biz_app:true` is the coexistence signal. **Skip `/register`** on that path.

**Decision recorded: v5 with coexistence ON now.** This supersedes the first draft's "v4 now,
coexistence later". The consequences the product and the UI must own:

| Area | With coexistence on |
|---|---|
| The restaurant's phone | The WhatsApp Business App keeps working on the same number. Staff reply from the phone as they always did. |
| History | WhatsApp syncs recent history between the two apps; Meta's docs give a **24-hour deadline** for the initial history sync after onboarding. |
| Our bot vs staff | Every Business App reply arrives as `smb_message_echoes`, **not** as a customer message. It must reach the Admin Chat thread and must **never** enter the bot's inbox. Policy: an echo pauses the bot in that chat for **30 minutes** (human takeover). |
| Webhook fields | In addition to `messages`, the app must be subscribed to `message_echoes`, `account_update`, `history`, `smb_app_state_sync`. `message_echoes` is already live (batch 23p); the other three are a deploy prerequisite of this plan. |
| Throughput | Fixed **20 messages per second** on the Cloud API side. |
| Not available on the Cloud API side | Groups, disappearing messages, view once, live location, calls, broadcast lists, catalog/orders/status, marketing/greeting/away/quick replies/labels, business profile editing, channels. **Edit and revoke of a sent message are supported.** |
| Companion devices | Unlinked at onboarding (Windows/WearOS unsupported). |
| Offboarding | **Cannot deregister via API.** The customer disconnects in the Business App: Settings → Account → Business Platform → Disconnect. Webhook `account_update` carries `PARTNER_REMOVED` / `ACCOUNT_OFFBOARDED`; a later opt-in reconnects automatically (`ACCOUNT_RECONNECTED`, minutes) but **history is not re-synced**. |

**Consequence that must be in the UI copy:** with coexistence, the owner's day-to-day WhatsApp does
not change. The warning is about **duplicate replies**, not about losing the app: if a staff member
answers in the Business App, the bot steps back for 30 minutes in that chat. §4.3 states this
plainly.

### 2.3 What good BSP onboarding looks like (WATI and peers)

The pattern every mature BSP converges on:

1. **Pre-connect checklist** before any OAuth: number ready, Facebook account is an admin of the
   business, business portfolio exists, display name decided.
2. **Meta-hosted login + OTP** — the vendor never collects the phone code.
3. **Business/WABA selection** inside Meta's dialog (not ours).
4. **Permission review** — "Foodhubbie will be able to manage your WhatsApp Business account".
5. **Post-connect provisioning checklist** — subscribed, registered, BSP mapping done, templates
   installed, test message — shown with live ticks, not a one-shot "Done".
6. **A persistent connection card** with number, quality, limit, and a reconnect path.
7. **Coexistence explained plainly** — what keeps working on the phone, and what the bot does when
   staff reply from it.

We copy 1–7. Coexistence is on by default in v5, so 7 is a copy obligation rather than a choice.

### 2.4 Why we must not "just ask for the phone number and send an OTP ourselves"

- **It does not work.** Possessing a phone number is not the same as owning a WABA. Meta will only
  register a number that its own verification flow proved the customer controls. Any DIY OTP proves
  nothing to Meta.
- **It is the phishing pattern.** "Send us your WhatsApp code" is exactly what account-takeover
  scams ask for. An owner who is asked for a code by their SaaS vendor should refuse.
- **It is a liability.** A collected OTP/password is a secret we would have to protect forever, for
  no functional gain.

The only thing we ask the owner to type is a **new 6-digit Cloud API PIN** they invent — and only
when their number is **not** already on the WhatsApp Business App (coexistence needs no PIN at all).
It is a Cloud API registration PIN, not their WhatsApp password, not a code sent to their phone. The
copy says so explicitly.

---

## 3. Target architecture

### 3.1 Identity and ownership

```
Restaurant owner (Admin dashboard, signed in with their Foodhubbie account)
        │  presses Connect with Facebook
        ▼
Meta Embedded Signup popup  ──►  owner's Facebook login, business, WABA, phone, OTP
        │  postMessage: { waba_id, phone_number_id }   +   authResponse.code
        ▼
POST /api/whatsapp/tenant/exchange      (tenant token; bid/oid from the token, never the body)
        │  1. GET /oauth/access_token  → business token
        │  2. GET /{waba} + GET /{waba}/phone_numbers   (prove the ids belong to this token)
        │  3. POST /{waba}/subscribed_apps             (tenant token)
        │  4. map the number onto our BSP partner account  (D1 — §2.1b)
        │  5. write waAuth / whatsapp / indexes / bot.transport
        ▼
POST /api/whatsapp/tenant/register  { pin }            (tenant token)   ← skipped when is_on_biz_app
        │  POST /{phone}/register  (133005 "already registered" = success)
        ▼
GET  /api/whatsapp/tenant/status                       (health card + coexistence state)
```

Two invariants:

- **The tenant is derived from the verified ID token**, using the existing `tenantFromToken()`.
  Tenant routes ignore any `bid`/`oid` in the body.
- **The tenant token never leaves the server.** No endpoint returns it; no client reads `waAuth`.

### 3.2 Data model

**`waAuth/{bid}/{oid}` — root node, no rules block, therefore deny-all to every client.**
Admin SDK only. Shape:

```js
{
  accessToken: 'EAAG…',          // SECRET — never logged, never returned, never in a bundle
  tokenType: 'business',
  appId: '1894358871543574',
  wabaId: '…',                   // = messaging_account_ids[0] when v5 sends both
  phoneNumberId: '…',
  isOnBizApp: true,              // v5 coexistence signal; false for a pure Cloud API number
  source: 'embedded_signup',
  obtainedAt: 1796…,
  obtainedBy: '<uid>',
  updatedAt: 1796…
}
```

**`businesses/{bid}/outlets/{oid}/whatsapp` — public read, server write (unchanged rule).**
Additive fields only:

```js
{
  phoneNumberId, wabaId, displayPhoneNumber, verifiedName,
  status: 'active',                 // existing; see the state list below
  tokenOwner: 'tenant' | 'platform',// NEW — drives UI + error handling
  coexistence: {                    // NEW — v5 / D2
    enabled: true,                  // is_on_biz_app from the popup
    lastEchoAt,                     // last smb_message_echoes seen (human takeover proof)
    state: 'connected' | 'offboarded', // account_update PARTNER_REMOVED keeps history
  },
  webhookSubscribed: true,          // NEW
  registration: { status: 'registered' | 'not_required', at },  // NEW
  lastHealth: { at, ok, qualityRating, tier, codeVerificationStatus, status }, // NEW
  tokenInvalidAt, tokenError,       // NEW — set on Graph 190/463/467
  connectedAt, updatedAt
}
```

**Indexes (unchanged shapes, new lifecycle rules):**

- `phoneNumberIndex/{phoneNumberId} = { businessId, outletId }` — webhook routing. Must be unique.
- `wabaIndex/{wabaId} = { businessId, outletId }` — template-status routing
  (`whatsappWebhook.ts:200`) and future Meta-cost attribution.
- `bot/transport = 'meta'` on link; deleted on disconnect.

**`config/whatsappConnect`** — the rollout gate (Admin-SDK-writable, read by the Function only;
the client never reads `config`):

```js
{ enabled: false, note: 'flip after App Review + a signed BSP partner account with a funded balance' }
```

### 3.3 Token resolution (one function, three callers)

`FIREBASE_SERVER_MIGRATION/functions/src/shared/whatsapp/factory.ts` `tenantCredentials(bid, oid)`
currently reads only `process.env.WA_PERMANENT_TOKEN` (lines 201-218). New precedence:

```ts
const wauth = (await db.ref(`waAuth/${bid}/${oid}`).get()).val();
const tenantToken = String(wauth?.accessToken || '').trim();
const accessToken = tenantToken || String(process.env.WA_PERMANENT_TOKEN || '').trim();
const tokenOwner  = tenantToken ? 'tenant' : 'platform';
```

- **Cache** the result for 5 minutes per `bid/oid` in the Function instance (one small read per
  send is cheap, but the cache keeps the hot path free). A rotated token is picked up within 5 min;
  a revocation surfaces as a Graph 190 and flips the dashboard card immediately.
- **Callers already thread a token per call**: `bot/whatsapp-send.js` senders take `accessToken`;
  `makeTenantTransport` passes it; `tenantApiWhatsappSend` and `botCommands` go through the factory.
  No bot change is needed for sends.
- **Platform fallback keeps pizza working**: its `whatsapp` node has no `waAuth`, so the test WABA
  keeps sending exactly as today. `tokenOwner: 'platform'` is written by Supreme links so the UI can
  say "test number, not your restaurant number".

### 3.4 `whatsapp-graph.js` — per-call token

The wrapper's `gql` (line 33) hard-wires `token()` (line 13). Add an optional parameter, defaulting
to the platform token so every existing caller is unchanged:

```js
async function gql(path, { method = 'GET', body, token: explicit } = {}) {
  const bearer = explicit || token();
  if (!bearer) throw new Error('No Meta access token available');
  …
}
async function subscribeApps(wabaId, opts = {})   { return gql(`${wabaId}/subscribed_apps`, { method:'POST', token: opts.token }); }
async function registerNumber(pnid, pin, opts = {}) { … token: opts.token }
async function deregisterNumber(pnid, opts = {})   { … token: opts.token }
async function listNumbers(wabaId, opts = {})      { … token: opts.token }
async function listTemplates(wabaId, opts = {})    { … token: opts.token }
```

`listWabas()` stays platform-only (it enumerates our own portfolio); tenant routes never call it.

### 3.5 Post-signup provisioning (the part that was missing)

`waLinkSuccess` becomes an explicit, ordered routine. Failure semantics are chosen so a partial
link is **repairable**, never silently "active":

| Step | Call | Token | On failure |
|---|---|---|---|
| 1 | store `waAuth` | — | abort (500); nothing else written |
| 2 | `GET /{waba}` + `GET /{waba}/phone_numbers` | tenant | abort 400 "That number is not on the selected WhatsApp account" |
| 3 | `POST /{waba}/subscribed_apps` | **tenant** | keep the link, `webhookSubscribed:false`, surface a Retry button |
| 4 | map the number onto our BSP partner account + verify the partner account is funded (§2.1b) | **platform** | keep the link, `bsp.ok:false`, retry — **an unmapped account cannot send** |
| 5 | write `whatsapp` + indexes + `bot/transport` | — | abort |
| 6 | `POST /{phone}/register` — **skipped when `is_on_biz_app:true`** | **tenant** | keep the link, `status:'needs_registration'`, show the PIN card |
| 7 | template install (Phase 2, D4) | tenant | non-fatal; card shows "0 templates installed" |

Retry is idempotent: re-running step 3 is a no-op when already subscribed; step 4 is a no-op when
the BSP mapping already exists; step 6 treats Meta subcode **133005**
("already registered") as success, which is what a re-link must do.

**Coexistence branch — the one place the order changes.** When the popup reports
`is_on_biz_app:true`, Meta has already completed Business App onboarding and the number is live on
both surfaces. There is no PIN, so `registration.status` is written as `'not_required'` and the UI
never shows the PIN card. A `/register` call on this path is not merely unnecessary — it is the
documented way to break a coexistence link, so the branch is guarded by an explicit `if` and a
regression test, never by "the client didn't send a PIN".

### 3.6 Webhook and inbound

Routing is already correct: `phoneNumberIndex/{phone_number_id}` resolves the tenant. Two new
obligations come from coexistence.

**3.6a App-level webhook fields (a deploy prerequisite, not tenant code).** The app's subscription
today carries `messages`, `message_template_status_update` and `smb_message_echoes`. Coexistence adds
three fields at the **app** level: `account_update`, `history` and `smb_app_state_sync`. Subscribe
them once with a `POST /{app-id}/subscriptions` using the app access token (the same call batch 23r
used — Meta re-runs the verify handshake, which is itself proof the endpoint answers). Then:

| Field | What we do with it |
|---|---|
| `history` | **Drop after counting.** Meta delivers a burst of the customer's recent history; none of it is a live message. It must never reach `webhookInbox`, never reach the bot and never consume a send. One log line per batch (`{messages:N}`) is enough. |
| `smb_app_state_sync` | Contact/state sync from the Business App. Ignore; log-once. |
| `account_update` | Map to `whatsapp.coexistence.state` and the card: `ACCOUNT_OFFBOARDED` / `PARTNER_REMOVED` → `'offboarded'` + `status:'token_invalid'`; `ACCOUNT_RECONNECTED` → `'connected'`. |

**3.6b Echoes pause the bot (human takeover — required from day one, not phase 2).** The existing
`smb_message_echoes` branch (batch 23p) writes the owner's reply into the Admin Chat thread as
`from:'app'` and never into the inbox. D2 adds one more effect: it stamps
`bot/chatState/{last10}/humanTakeoverUntil = now + 30 min`. Every bot send path for that chat checks
it first — the inbound flow (`bot/inbound-flow.js`), the promotions engine and
`tenantApiWhatsappSend`'s automated callers. A staff reply therefore wins the conversation for 30
minutes instead of racing the bot; the Admin Chat thread shows a "staff answering — bot paused"
line from the same timestamp. A customer message during the pause is still logged and still visible
to staff; it just does not get an automated answer.

**3.6c Index lifecycle.**

- **On link:** write `phoneNumberIndex/{pnid}` and `wabaIndex/{wabaId}` (already done) **after**
  the ownership check. If either index points at a *different live outlet*, return `409` instead of
  overwriting (see §6.3).
- **On re-link:** if the outlet's old `wabaId` differs, delete the old `wabaIndex` entry **only if
  it still points at this outlet**. Same for the old `phoneNumberIndex`.
- **On disconnect:** for a **registered** (non-coexistence) number, `deregisterNumber` with the
  tenant token is best effort. For a **coexistence** number there is no API deregister at all — the
  owner disconnects it in the Business App (`Settings → Account → Business Platform → Disconnect`),
  which is also what sends `PARTNER_REMOVED`. Either way we then delete `phoneNumberIndex`,
  `wabaIndex`, `waAuth`, `whatsapp`, `bot/transport`. Today's deregister path
  (`tenantWhatsapp.ts:296-302`) removes only two of those — fix it for both Path B and tenant.

After the index write, inbound works with no further step: `whatsappWebhook` → `webhookInbox` →
`onWebhookInboxMessage` → `makeInboundFlow` → transport (now the tenant token).

---

## 4. The tenant-facing experience (Admin → WhatsApp tab)

### 4.1 Placement

- The existing Chat tab (`#tab-chat`) stays exactly as it is for conversations.
- The connect panel is the **onboarding overlay inside `#chatApp`** (`#wa-onboarding`) — same
  spatial slot as today's QR wall, so nothing moves on mobile and the chat list stays visible
  behind it.
- A persistent **connection chip** is added to the chat list header: a green/amber/red dot plus the
  number (or "Not connected"). Tapping it opens the same panel in `force` mode even when connected.
  This is how an owner reconnects a month later without waiting for a failure.
- When `config/whatsappConnect.enabled !== true`, the chip and panel are absent and today's
  Baileys wall remains. **The rollout is invisible until we flip the switch.**

### 4.2 State machine (every state, every card)

`mountWhatsAppConnect()` is a small state machine. The source of truth is
`GET /tenant/status` (plus live RTDB `bot/pair` for legacy outlets).

| State | Trigger | Card content | Primary action |
|---|---|---|---|
| `disabled` | flag off / API unreachable | nothing new; legacy wall | — |
| `disconnected` | no `whatsapp` node | Hero "Connect your WhatsApp number"; 3 trust bullets (Meta-hosted login, we never see your password or code, official Cloud API); **Before you start** checklist (Facebook admin, Meta business portfolio, number, display name); coexistence promise: *your WhatsApp Business App keeps working* | **Connect with Facebook** |
| `connecting` | after the popup opens | Spinner "Waiting for Meta…"; "Finish in the Meta window. This page will update by itself." | Cancel |
| `cancelled` | `event:'CANCEL'` | toast only, back to `disconnected` | — |
| `needs_pin` | linked **and not on the Business App**, `register` required | "Choose a 6-digit PIN" + two inputs; explanation: *this is a new Cloud API PIN, not your WhatsApp password; we never store it*; link "Why does Meta ask for this?" | **Finish setup** |
| `provisioning` | after exchange | 5-row checklist with live ticks: Access granted · Webhooks subscribed · Billing mapped · Number active · Templates | (auto) |
| `connected` | `status:'active'` + health ok | Number, verified name, **quality rating**, **messaging limit (tier)**, webhook ✓, template counts, last checked; **"Business App: connected — your staff can keep replying from the phone"** + last echo time; "Send test message" (to the owner's own number); "Open WhatsApp Manager"; "Refresh" | **Send test message** |
| `connected_platform` | `tokenOwner:'platform'` | Amber: "This outlet is using Foodhubbie's test number (+1 555-176-2249). Connect your own number to message your customers." | **Connect my number** |
| `billing_failed` | BSP mapping/funding check failed | Red: "We could not map this number to Foodhubbie's messaging account, so messages cannot be sent yet." + Retry (an unmapped account is blocked by design) | **Retry** |
| `token_invalid` | Graph 190/463/467 recorded, or `account_update` offboarded | Red: "We lost access to your WhatsApp. Order messages will stop until you reconnect." + Meta's reason verbatim | **Reconnect** |
| `needs_registration` | link saved but `/register` failed | Amber: "Your number is linked but not active on the Cloud API." + PIN card | **Finish setup** |
| `error` | exchange/validation failure | Meta's message verbatim in a readable block + "Try again" + support link | Retry |
| `legacy_baileys` | `bot/transport:'baileys'` or `bot/pair.status:'connected'` | "Connected via WhatsApp linked device (legacy). Official API migration is done by Foodhubbie support." + number if known; **no QR** | Contact support |

The panel never claims success before the number is active. A link with
`status:'needs_registration'` renders the amber card, not the green one, and a coexistence link says
"history is still syncing" (Meta allows up to 24 h) instead of showing an empty chat list as a bug.

### 4.3 Copy deck (the exact strings that carry the trust message)

- Hero subtitle: *"You'll sign in to Facebook inside Meta's own window and verify your number with a
  code Meta sends to your phone. Foodhubbie never sees your Facebook password, your WhatsApp
  password, or that code."*
- Pre-connect promise (v5 coexistence): *"Your WhatsApp Business App keeps working on this number.
  Foodhubbie answers new customers; when your staff reply from the phone, the assistant steps back
  for 30 minutes in that chat so a customer never gets two different answers."*
- History note: *"WhatsApp will sync your recent chats into the dashboard. Meta allows up to 24 hours
  for the first sync, so an empty chat list right after connecting is normal."*
- PIN card (only when the number is **not** on the Business App): *"Choose a 6-digit PIN for the
  WhatsApp Cloud API. This is not your WhatsApp password and it is never shown to us again. Keep it
  somewhere safe — you'll need it if this number is ever re-registered."*
- Billing line (D1): *"Meta's WhatsApp message fees are covered by Foodhubbie. There is no card to add
  and no separate Meta bill for you."*
- Human takeover line on the connected card: *"A staff reply from the Business App pauses the
  assistant in that chat for 30 minutes."*
- Offboarding: *"To stop sharing this number, open the WhatsApp Business App → Settings → Account →
  Business Platform → Disconnect. Our access ends; your WhatsApp keeps working as before."*
- Token invalid: *"Meta revoked Foodhubbie's access to your WhatsApp account (usually because the
  app was removed in Meta Business Settings, or the password changed). Reconnect to keep order
  messages working."*

### 4.4 Mobile and accessibility

The Admin is phone-polished; this panel follows the same floor: 44×44 tap targets, ≥12px text,
the PIN inputs are `inputmode="numeric" autocomplete="one-time-code"` with a visible focus ring,
the state changes are announced via `role="status" aria-live="polite"`, and the panel scrolls
inside itself with `overscroll-behavior: contain`. The "view chat history" escape hatch stays in
every state.

---

## 5. API changes

All of these live in the existing `tenantWhatsapp` Function (no new deploy target) and share
`readJsonBody`, `HttpError`, `routeOf`, `tenantFromToken`.

### 5.1 Routes

| Method | Route | Auth | Purpose |
|---|---|---|---|
| POST | `/api/whatsapp/tenant/exchange` | tenant manager | body `{ code, wabaId, phoneNumberId }`; exchange, validate, store, subscribe |
| POST | `/api/whatsapp/tenant/register` | tenant manager | body `{ pin }`; **403 when the number is on the Business App** (coexistence needs no PIN) |
| GET | `/api/whatsapp/tenant/status` | tenant admin (read) | `{ enabled, connected, phoneNumberId, displayPhoneNumber, verifiedName, tokenOwner, status, webhookSubscribed, registration, coexistence, billing, health, templates }` |
| POST | `/api/whatsapp/tenant/disconnect` | tenant manager | body `{ confirm:true }`; deregister + clean up |
| POST | `/api/whatsapp/tenant/templates/install` | tenant manager | Phase 2; install the standard catalog |
| POST | `/api/whatsapp/tenant/test-send` | tenant manager | Phase 2; send a text to the owner's own number |

Supreme keeps its existing `/api/whatsapp/exchange` (super-only, body ids) and the Path B number
routes unchanged. The tenant routes are additive.

### 5.2 Auth and role gate

`tenantFromToken()` gains additive return fields (`role`, `isSuper`, `isSupreme`, `isDemo`), read
from the same `admins/{uid}` row. A new helper:

```ts
export function requireTenantManager(who): void {
  if (who.isSuper || who.isSupreme) return;
  const role = String(who.role || '').toLowerCase();
  if (role !== 'owner' && role !== 'admin' && role !== 'super admin') {
    throw new HttpError(403, 'Only the owner or an admin can connect WhatsApp');
  }
}
```

Reads (`status`) allow any tenant admin; mutations require owner/admin. The demo tenant
(`foodhubbie-demo`) is hard-skipped in every tenant route.

### 5.3 Exchange: never trust the client ids

The popup's `waba_id`/`phone_number_id` are user-controlled POST fields. The route must prove them
against the freshly exchanged token before writing anything:

```ts
const token = await exchangeCode(code);                    // may omit expires_at
if (expires_at != null && String(expires_at) !== '0') {
  throw new HttpError(400, 'Meta returned a short-lived token — this app is not configured as a Tech Provider / BSP partner');
}
await graphGet(`/${wabaId}`, token);                       // 200 or 403
const nums = await graphGet(`/${wabaId}/phone_numbers?fields=id`, token);
if (!nums.data?.some(n => String(n.id) === String(phoneNumberId))) {
  throw new HttpError(400, 'That number is not on the selected WhatsApp account');
}
```

Also:

- **Index conflict:** if `phoneNumberIndex/{pnid}` (or `wabaIndex/{wabaId}`) points at a *different*
  outlet whose `whatsapp` still holds that id, return `409` with a human message. A stale index
  (the other outlet no longer holds it) is overwritten and logged.
- **Rate limit:** 5 exchanges per uid per hour, 10 registers per outlet per hour, counters at
  `meta/whatsappConnectRate/**` (Admin SDK only). `429` with a retry-after message.
- **Code replay:** Meta codes are single-use; a replay fails at the exchange and returns 400 with
  Meta's message.
- **Logging:** `{ bid, oid, wabaId, phoneNumberId, hasToken:true, tokenLength }` only — never the
  token, never the code.

### 5.4 Register (PIN)

- **Reject first:** if `waAuth/{bid}/{oid}.isOnBizApp === true` or
  `whatsapp.registration.status === 'not_required'` → `409` "This number is connected through your
  WhatsApp Business App and does not need a PIN." (A `/register` here is what breaks coexistence.)
- Validate `^\d{6}$` client and server side.
- Call `registerNumber(pnid, pin, { token })`.
- Subcode `133005` / message contains "already registered" → treat as success (re-link).
- On success: `whatsapp.status='active'`, `registration:{status:'registered',at}`,
  `webhookSubscribed` unchanged.
- The PIN is **not persisted anywhere** — not in RTDB, not in logs.

### 5.5 Status payload

Return only display data. Explicitly forbidden keys: `accessToken`, `token`, `appSecret`,
`clientSecret`, `pin`. A guard test scans every tenant route's response construction for those
strings.

`status` also returns `enabled` (from `config/whatsappConnect.enabled === true`) so the client never
needs to read `config` — **no new rules block is required**.

Health is cached 60 s per outlet (same pattern as the existing quota cache) and composed of:

- `GET /{phone}?fields=display_phone_number,verified_name,quality_rating,messaging_limit_tier,status,code_verification_status` (tenant token)
- `GET /{waba}/subscribed_apps` (tenant token)
- `GET /{waba}/message_templates?fields=name,status,language,category&limit=100` (tenant token)

### 5.6 Disconnect

Order matters:

1. Refuse if `tokenOwner !== 'tenant'` → 403 "This number is managed by Foodhubbie support."
2. **Only for a registered number** (`registration.status === 'registered'`):
   `deregisterNumber(pnid, { token })` — best effort; "not registered" is success. A coexistence
   number is **never** deregistered through the API; the owner does it in the Business App, and we
   just stop using our nodes.
3. Delete `phoneNumberIndex/{pnid}` **only if it points here**.
4. Delete `wabaIndex/{wabaId}` **only if it points here**.
5. Delete `waAuth/{bid}/{oid}`.
6. Delete `whatsapp` and `bot/transport`.
7. Audit row (below).

The owner is told that, for a coexistence number, the disconnect happens in the WhatsApp Business
App (`Settings → Account → Business Platform → Disconnect`); for a registered number they may also
remove the Foodhubbie app in Meta Business Settings.

### 5.7 Audit

`businesses/{bid}/outlets/{oid}/logs/whatsappConnect/{pushId}`:
`{ action:'linked'|'registered'|'disconnected'|'token_invalid'|'templates_installed', by, byName,
at, wabaId, phoneNumberId, detail? }`. Admin SDK write; the existing `logs` read grant already lets
admins read it. No rules change.

---

## 6. Code changes, file by file

| File | Change | Risk |
|---|---|---|
| `database.rules.json` | **No change for `waAuth`** (absence = deny-all). Add a guard test asserting it stays absent. No other rule change. | none |
| `bot-control-api/whatsapp-graph.js` | `gql(..., { token })`; token param on `subscribeApps`/`registerNumber`/`deregisterNumber`/`listNumbers`/`listTemplates`; default = platform token. | low |
| `FIREBASE_SERVER_MIGRATION/functions/src/shared/http/tenant.ts` | `tenantFromToken` returns `role`/`isSuper`/`isSupreme`/`isDemo`; add `requireTenantManager`. | low (additive) |
| `…/functions/src/shared/whatsapp/factory.ts` | `tenantCredentials` resolves `waAuth` first, platform fallback, 5-min cache, returns `tokenOwner`. | **medium** (all sends) |
| `…/functions/src/api/tenantWhatsapp.ts` | split `waLinkSuccess` into ordered steps with a token param; new tenant routes; fix deregister cleanup; token-invalid stamping; `tokenOwner` writes; rate limit; audit. | **high** (the core) |
| `…/functions/src/api/whatsappWebhook.ts` | `history` + `smb_app_state_sync` counted-and-dropped (never enqueue); `account_update` → `coexistence.state`; `smb_message_echoes` also stamps the 30-min takeover pause. | medium (new fields) |
| `…/functions/src/shared/whatsapp/billing.ts` (new) | **BSP partner-account check** (the account is funded and this tenant is mapped to it) — the Meta credit-line attach/verify sequence is **gone** with the credit-line route (§2.1b). | medium |
| `…/functions/src/shared/whatsapp/takeover.ts` (new) | `humanTakeoverUntil(phone)` read + `pauseForStaff(phone)` write; one place, used by the inbound flow, the promotions engine and the direct-send route. | low |
| `bot-inbound` call sites (`functions/src/shared/whatsapp/factory.ts`, `functions/src/triggers/botCommands` promotions branch) | check `humanTakeoverUntil` before an automated reply. | low |
| `bot/whatsapp-send.js` | no signature change; on Graph 190/463/467 and `tokenOwner==='tenant'`, stamp `whatsapp.tokenInvalidAt/tokenError` (guarded write). | low |
| `shared/whatsapp-config.js` (new) | `META_APP_ID`, `META_CONFIG_ID`, `GRAPH_VERSION`, `ES_VERSION` — one source for both dashboards. | none |
| `shared/facebook-sdk.js` (new) | `loadFacebookSdk()` extracted from Supreme; Admin + Supreme both import it. | low |
| `SupremeAdmin/js/features/whatsapp-linking.js` | fix the capture envelope (type/event/data, string or object, buffer until FINISH); wait up to 8 s for the ids; use the shared config/SDK. | medium |
| `Admin/js/features/whatsapp-connect-view.js` (new) | pure state→markup/copy/CSS; zero Firebase imports (node-testable). | low |
| `Admin/js/features/whatsapp-connect.js` (new) | controller: status fetch, FB SDK, exchange/register calls, state machine, chip. | medium |
| `Admin/js/features/chat.js` | replace `_showOnboarding`/`_renderQR` with `mountWhatsAppConnect()`; read the full `whatsapp` node (not just status); add the chip; keep the history escape hatch. | medium |
| `Admin/js/firebase.js` | export `apiBase`/`apiAuthToken` (or add `whatsappBase()` mirroring `mediaBase()`). | low |
| `firebase.json` (admin) | add `connect.facebook.net` to `script-src`; `graph.facebook.com`, `www.facebook.com`, `connect.facebook.net` to `connect-src`; `facebook.com` to `frame-src` — **all 5 admin CSP blocks**. | low |
| `Admin/sw.js` | shell bump; precache the two new modules. | required |
| `Admin/index.html` | chat header chip; nothing else (the panel is injected). | low |
| `tools/gen-wa-templates.cjs` + `shared/wa-template-catalog.json` | Phase 2: emit the catalog as JSON so the Function and the CLI share one source; guard regenerates and diffs. | low |

**No bot/EC2 change** for the core. No new Function. No rules deploy. Admin hosting + one Functions
deploy.

---

## 7. Security and privacy

### 7.1 Why `waAuth` is at the root

`businesses/$businessId/.read` grants every admin with that `businessId` — including a cashier — so
a `waAuth` node inside `businesses` would be readable by staff no matter what the deeper rule says.
RTDB rules are OR'd; **a deeper deny is not a boundary.** A root node with **no rules entry** is
denied to every client by default and readable only by the Admin SDK. This mirrors `onboardingSecrets`
and `walletBilling` (server-only roots), and it is why the old plan's location is superseded.

Guard: `tests/whatsapp-self-connect.check.cjs` asserts `rules.waAuth === undefined` **and** that
`businesses/*/outlets/*/whatsapp/.write` still names only isSuper/isSupreme.

### 7.2 Never return the token

- `status` returns display fields only; a source guard forbids `accessToken`/`token`/`pin` in its
  response object.
- The Admin bundle never imports `waAuth`; no client path reads it (rules deny it anyway).
- Logs record `hasToken:true` + `tokenLength`, never the value.

### 7.3 The popup is Meta's

`FB.login` opens Meta's own window. The owner's Facebook password, the business selection, the WABA
selection and the phone OTP are all entered there. Our page receives only the postMessage ids and the
OAuth code. The UI says this in plain language.

### 7.4 A revoked token must not fail silently

Today a revoked token means every send throws and the owner learns nothing. New behaviour: the send
wrapper recognizes permanent auth failures (`190`, subcodes `463` expired / `467` revoked), stamps
`whatsapp.status='token_invalid'` + `tokenError` when `tokenOwner==='tenant'`, and the dashboard chip
turns red on its next status poll. Order notifications failing is a revenue event — it must be
visible.

### 7.5 Blast radius of a compromised tenant token

Scoped to that restaurant's WABA by Meta. It cannot read another tenant's WABA, cannot send from the
platform number, and cannot read Foodhubbie's database. Deleting `waAuth` stops our use immediately.

---

## 8. Rollout

1. Ship everything with `config/whatsappConnect.enabled = false`. The Admin tab is byte-identical to
   today for every tenant (the legacy Baileys wall still renders). Supreme is unchanged.
2. Owner tests against a WABA in our own portfolio → this proves the popup, the v5 envelope, exchange,
   subscribe, BSP mapping and template install end to end. **Do not complete ES for the live
   pizza number** — it would repoint `phoneNumberIndex` away from `roshani-pizza/pizza`. Test the two
   shapes separately: a **fresh Cloud API number** (register + PIN) and a **Business App number**
   (coexistence: no register, echo pause, history sync). The BSP leg requires P−1 to be done (no
   vendor is signed yet); the rest of this step does not.
3. After Meta grants **App Review Advanced Access** (Business Verification is already done) **and** the
   BSP pilot is live — a signed vendor, a funded partner account paid by UPI, and one restaurant
   onboarded — flip `enabled: true` for that pilot tenant.
4. Pilot → 5 tenants → all. Each step watches: link success rate, `token_invalid` count, webhook
   `routed` count, echo volume (takeover working), and the first inbound message per tenant.

**The BSP is a hard, external prerequisite for D1.** App Review Advanced Access is what lets the app
message accounts not owned by Foodhubbie; the **BSP partner account** is what makes "Foodhubbie pays
Meta" true, because it is the only payer we can actually settle (UPI / NEFT, INR + GST, no card).
Until both exist, ES only works for WABAs in Foodhubbie's own portfolio and the tenant copy must not
promise who pays. The plan ships the code behind the flag; the flag is the honest gate, not a promise.

---

## 9. Verification gates

Each gate is a runnable check, not a screenshot.

| Gate | What it proves | How |
|---|---|---|
| V1 rules | `waAuth` is unreadable by anon, a tenant admin, and **even a super** through the client; Admin SDK reads it | live REST probes with real ID tokens (super + tenant) → 401; Admin SDK `.get()` → value; `tests/whatsapp-self-connect.check.cjs` asserts no rule exists |
| V2 resolution | sends use `waAuth` when present and fall back to the platform token when absent | seed a fake `waAuth` on the e2e outlet with the platform token, assert `tokenOwner:'tenant'` and a successful Graph send; delete → `tokenOwner:'platform'` |
| V3 exchange security | client ids are never trusted | unit tests on the validator with a mocked Graph: wrong WABA → 403, phone not on WABA → 400, short-lived token → 400, replayed code → 400, 6th attempt → 429 |
| V4 provisioning | subscribe uses the **tenant** token and is idempotent; register is idempotent **and never called for a coexistence number** | fake-Graph harness through the real `waLinkSuccess`; replay → 133005 treated as success; `is_on_biz_app:true` → zero `/register` calls and `registration:'not_required'`; subscribe failure leaves `webhookSubscribed:false` and a Retry path |
| V4b billing | the BSP partner account is funded and this tenant is mapped to it, and a failed mapping is visible | fake-BSP harness: funded account → mapped → `bsp.ok:true`; unmapped/funded-but-not-mapped → `billing_failed`, never `active`; unmap on disconnect |
| V5 inbound | a new tenant routes to the right outlet | synthetic signed Meta POST for the linked `phoneNumberIndex` → `webhookInbox` → `onWebhookInboxMessage` → `chats/{phone}`; fixtures restored |
| V6 UI states | every state renders the right card, no state asks for a password/OTP, PIN copy is explicit | `tests/whatsapp-connect-view.check.mjs` (pure, node) + headless Chromium at 1440/390 with state fixtures |
| V7 CSP | the deployed Admin page can load the Meta SDK | `window.FB` defined on the deployed `/demo`; zero CSP violations in the console |
| V8 secret hygiene | no token in any response, log or bundle | grep the built `Admin/dist` + Function source for `accessToken`/`EAAG`; guard test on the status payload |
| V9 disconnect | all nodes removed (four plus `waAuth`/`bot/transport`), pizza platform link untouched by a tenant disconnect, and a coexistence number is never API-deregistered | live DB fixture test on the e2e outlet; pizza node byte-identical; fake-Graph asserts zero `/deregister` on `isOnBizApp` |
| V10 coexistence echo | a staff reply from the Business App reaches the Chat thread, never the inbox, and pauses the bot | signed synthetic `smb_message_echoes` POST (the live-proven batch-23p harness) → `chats`/`chatMeta` `from:'app'` + `humanTakeoverUntil` set + a customer message inside the window gets no automated reply |
| V11 coexistence history | a history burst is dropped and costs nothing | signed synthetic `history` POST → `webhookInbox` unchanged, no bot state, no send; `account_update PARTNER_REMOVED` → `coexistence.state:'offboarded'` + red card |
| V12 v5 envelope | `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING` + `messaging_account_ids` are understood | domain test over the capture parser: object and JSON-string forms, v4 `waba_id` alias, `is_on_biz_app` both values, event before and after the `FB.login` callback |

**Honest limit:** a real send on a *tenant-owned* WABA cannot be live-fired until a real tenant
exists — there is no second business portfolio in the estate. V2/V4 prove the code path with the
platform token and a fake-Graph harness; the first pilot link is the real-world proof. This is
called out rather than papered over.

---

## 10. Edge cases (the list the UI must survive)

1. Owner cancels the Meta popup → `CANCEL` event, toast, no writes.
2. Popup blocked by the browser → `FB.login` never opens; show "Allow popups for this site".
3. `FINISH` arrives after the code → wait up to 8 s for the ids; if still missing, 400 with "Meta did not return your WhatsApp account details — try again".
4. The owner selects a WABA that is **already linked to another Foodhubbie outlet** → 409 with the outlet name and a "contact support to move it" path.
5. The number is already registered (re-link) → 133005 = success, do not ask for a PIN again.
6. The PIN is wrong → Meta's message verbatim, keep the link, allow retry.
7. The PIN is lost later → only applies to a **non-coexistence** number: the owner re-registers with a new PIN (Meta treats register as set/update); if Meta refuses, WhatsApp Manager reset. We never store it, so we cannot recover it. A coexistence number has no PIN at all.
8. Graph 190 at any point → `token_invalid`, red card, reconnect.
9. Meta says the display name is invalid / pending → surface it; it does not block registration.
10. BSP mapping fails → `billing_failed`, red card, Retry. An unmapped account **cannot send** (the
    partner account is blocked by design), so this is a hard stop, not an advisory.
11. A tenant tries to disconnect the platform test number → 403.
12. A cashier opens the tab → read-only status; Connect/Disconnect hidden (role gate).
13. Demo tenant → routes hard-skip; the panel never appears.
14. Two tabs open → both poll status; the second sees the first's result (no local optimistic state).
15. Rate limit hit → 429 with "Try again in N minutes", not a raw error.
16. App removed in Meta Business Settings → next send 190 → red card.
17. **Coexistence:** the chat list is empty right after connecting → "history is still syncing (up to 24 h)", not an error. A staff reply pauses the bot for 30 min. The owner disconnects in the Business App, and `PARTNER_REMOVED` flips the card; a later opt-in reconnects automatically (`ACCOUNT_RECONNECTED`), but the history is **not** re-synced.
18. A cashier keeps using the Business App on a number the owner linked → this is the designed outcome, not a conflict; the bot yields on every echo.

---

## 11. Decisions (recorded 2026-12-06)

**D1 — Foodhubbie pays Meta.** ✅ Approved. **Route revised 2026-12-17: an Indian BSP
("middleman") fronts Meta's bill; Foodhubbie pays the BSP by UPI / NEFT against an INR + GST
invoice.** The restaurant never enters a card and never sees a Meta invoice; the number stays the
restaurant's own, with the restaurant's own display name, and the WhatsApp Business App keeps working
(coexistence). Consequence we own: an unmapped account cannot send, so the BSP mapping is a
provisioning gate (§2.1b), and our liability is real — the per-tenant spend meter (`bot/meta-cost.js` →
`walletBilling/{bid}/{oid}/metaUsage`) is the control, and `metaCostPublisher`'s invented ₹1,000
allowance becomes an allocation line rather than a fake prepaid balance (P3 item).
**Why the earlier route died:** the *Solution Partner shared credit line* is settled by a business
Visa/Mastercard, and **Foodhubbie has no card and cannot get one**; UPI is structurally excluded from
credit-line-billed accounts. `extendedcredits` is therefore not a gate we are waiting on — it is a
route we are not taking (§2.1b).
**Prerequisite (external):** a **signed BSP partner account** with a funded prepaid balance and a
partner-funded metering API (V1–V7 in §2.1b). Recommendation: pilot **Wap2b** with 1–2 restaurants
for 30 days, keep **Gupshup** as the scale fallback, and **build nothing until the vendor answers the
10 questions in §2.1b.1 in writing**.

**D2 — Embedded Signup v5 with coexistence ON now.** ✅ Approved. This supersedes the first draft's
"v4 now". Consequences the product must own: the Business App keeps the number; history syncs with a
24 h deadline; a staff reply (echo) pauses the bot for 30 min; never call `/register` for a
coexistence number; no API deregister (the owner disconnects in the Business App); 20 messages/sec;
the Cloud API surface excludes groups, calls, status, catalog, labels etc. (§2.2).

**D3 — Role gate.** ✅ Owner + admin mutate; manager/cashier see the status card read-only; the demo
tenant is hard-skipped.

**D4 — Auto-install templates.** ✅ A checked-by-default "Install Foodhubbie's standard templates"
step after the link (19 templates, same catalog as the platform), statuses on the card.

**D5 — Pilot tenant.** Decided after P3. Must be able to dedicate a number (or accept the Business
App coexistence), must never be the demo tenant.

---

## 12. Relationship to prior docs

`docs/PLAN-PER-TENANT-WABA.md` remains the origin of the one-WABA-per-restaurant decision, but this
plan supersedes:

| Old plan | Superseded by |
|---|---|
| `waAuth` under `businesses/{bid}/outlets/{oid}/waAuth`, rule `read: isSuper \|\| isSupreme` | **Root `waAuth/{bid}/{oid}` with no rule** — the parent `businesses` read grant cannot be denied deeper (§7.1) |
| Orchestrator injects `WA_TOKEN_REF` into the pm2 worker | The bot runtime is on Functions; `tenantCredentials` resolves `waAuth` per send (§3.3) |
| `whatsapp-graph.js` `tokenFor(bid,oid)` reading `businesses` | Per-call `{token}` param + factory resolution (§3.4) |
| ES `sessionInfoVersion:'3'` | v5 via `extras:{version:'v5'}`; `sessionInfoVersion` ignored; capture `type/event/data` incl. `messaging_account_ids` and `is_on_biz_app` (§2.2) |
| "Replace META_CONFIG_ID with a Tech Provider config" | Still true if the current config was created as a partner config — verify once in the App Dashboard; it is one constant in `shared/whatsapp-config.js` (§2.1) |
| `WA_TOKEN_REF` / worker restart on token change | Not applicable; 5-min factory cache + 190 detection (§3.3, §7.4) |

Still valid from the old plan: one WABA per restaurant, Tech Provider + App Review, the platform
never adds tenant numbers to its own WABA, and the per-tenant token is never client-readable.

---

## 13. Risks and honest limits

- **The funding partner is external and not yet chosen.** App Review (Tech Provider status) gates
  foreign-business onboarding; a **signed BSP partner account** gates "Foodhubbie pays Meta". The flag
  keeps the promise honest.
- **The first real tenant send cannot be tested before a real tenant exists.** Stub + resolution
  proofs only; the pilot is the proof.
- **Coexistence creates two writers on one number.** A staff reply and the bot can race; the 30-min
  echo pause is the mitigation, and it is a product behaviour the owner must understand, not a bug.
  The copy in §4.3 states it.
- **Coexistence limits the API surface.** No groups, calls, status, catalog or labels on the Cloud
  API side; if a tenant depends on those, the Business App still has them but the bot cannot.
- **History sync is not retried.** A first sync that fails is not re-sent on reconnect; the card says
  so instead of pretending the data will appear later.
- **We are the Bill To Party.** Every tenant send is our money. The per-tenant meter exists, but
  there is no hard cap yet — the `metaCostPublisher` allocation is the P3 control, and until it is
  wired the prepaid BSP balance is the only ceiling.
- **The BSP balance must exist and be funded before P3/P4.** This is the single delivery dependency:
  a depleted prepaid balance stops every client's billable messages, and only we can top it up (by
  UPI / NEFT). It is *better* than the credit line we walked away from — the exposure is a prepaid
  balance we control, not an aggregated invoice on a line one tenant can exhaust — but it is still a
  dependency, and the vendor's metering API (V7) is what turns it from a guess into a cap.
- **A revoked token stops order messages** until the owner reconnects. The red card + audit + the
  existing `platformHealth` channel must make that loud, not silent.
- **Template approval takes time.** A new tenant may have order replies but no proactive templates
  for a day; the card shows pending counts so it is not a mystery.
- **Supreme Path B stays** as the support tool and keeps using the platform token. Two writers to
  `whatsapp` exist (Supreme link + tenant link), but both go through the same `waLinkSuccess`
  ordering, and the last link wins — documented, and the conflict check prevents cross-tenant
  clobbering.

---

## 14. Effort and phasing

| Phase | Content | Depends on | Estimate |
|---|---|---|---|
| **P−1** | **External / owner, no code:** sign an **Indian BSP** as a partner — pilot **Wap2b** first, **Gupshup** as the scale fallback — after the **10 written answers** in §2.1b.1 (UPI/NEFT + INR+GST invoice from day one, coexistence, the restaurant's own display name, full Cloud API + `smb_message_echoes`, one dashboard for us, partner-funded metering). Then fund the prepaid partner account by UPI and map the pilot number onto it. **Do not build any of this until the vendor answers in writing** — a vendor that fails V1, V3 or V6 fails at onboarding, with a restaurant waiting. | nothing (start now) | the vendor's onboarding (days–weeks) |
| **P0** | token resolution + `waAuth` + per-call Graph token + `tokenOwner` + Admin CSP + shared config/SDK + guard tests. UI hidden. | nothing | 1.5–2 days |
| **P1** | tenant exchange/register/status/disconnect routes + v5 envelope + ownership validation + role gate + audit + **coexistence branch (skip register)** + app-level webhook fields (`history`, `smb_app_state_sync`, `account_update`) + echo→pause takeover. UI behind the flag. | P0 | 3–4 days |
| **P2** | connect panel (all states incl. coexistence copy) + chip + chat.js integration + mobile/a11y. | P1 | 2–3 days |
| **P3** | template catalog install + **BSP mapping/funding check** + status card counts + token-invalid stamping + `metaCostPublisher` allocation + `platformHealth` integration. | P2 | 2–3 days |
| **P4** | pilot with one real tenant; fix what reality finds. | BSP signed + funded + pilot | 1–2 days |

Total core (P0–P3): **~9–12 dev days**, plus verification runs. Coexistence is no longer a separate
phase — it is the default path, so its copy, skip-register branch and takeover policy land with P1/P2.

**Dependency on P−1.** P0–P2 build and ship behind the flag without it. P3's BSP mapping/funding
check cannot be tested against a real partner account, and P4 cannot onboard a pilot, until a vendor
is signed and its prepaid balance is funded. The 10 written answers in §2.1b.1 are the go/no-go check.

---

## 15. Approval checklist

- [x] Architecture: root `waAuth`, tenant routes derive bid/oid from the token, platform fallback.
- [x] D1 — Foodhubbie pays Meta through an **Indian BSP** (middleman), funded by **UPI / NEFT against
  an INR + GST invoice**; no tenant card, no card on our side either. **Route revised 2026-12-17:**
  the Solution Partner credit line is dead (it needs a business Visa/Mastercard, and UPI is excluded
  from credit-line accounts). Vendor shortlist: Wap2b → Gupshup → Interakt → Infobip → AiSensy
  (§2.1b).
- [x] D2 — Embedded Signup v5 with coexistence ON; skip `/register`; echo pauses the bot 30 min.
- [x] D3 — owner/admin mutate; manager/cashier read-only; demo hard-skipped.
- [x] D4 — auto-install the standard template catalog (checked by default).
- [ ] D5 — pilot tenant (after P3).
- [x] Phasing P0 → P4 accepted.

Build starts at P0 (invisible to tenants); each phase lands with its own verification gate before
the next begins. **External gate before P4:** a **signed BSP partner account with a funded prepaid
balance** — paid by UPI / NEFT against an INR + GST invoice, because Foodhubbie has no card and the
credit-line route was abandoned for exactly that reason. Client restaurants never enter a card at
all (§2.1b).
