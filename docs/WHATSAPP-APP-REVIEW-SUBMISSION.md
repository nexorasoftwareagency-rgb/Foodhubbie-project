# WhatsApp Tech Provider + App Review — submission package

> Prepared 2026-12-07. This is the gate between the platform test WABA and real restaurant customers.
> Companion docs: `docs/PLAN-WHATSAPP-SELF-CONNECT.md` (authoritative product plan, D1/D2 decisions)
> and `docs/PLAN-PER-TENANT-WABA.md` (older plan, corrected at the top).

---

## 0. Verdict: GO on App Review, NO-GO on the D1 billing promise until a BSP partner is signed

Two **independent** gates are in play. Do not merge them in one timeline.

| Gate | What it unblocks | Who can start it | Blocking real customers? |
|---|---|---|---|
| **App Review** — Advanced Access to `whatsapp_business_messaging` + `whatsapp_business_management` | sending/receiving on a WABA owned by someone other than Foodhubbie; Embedded Signup for real tenants; coexistence | us (owner submits the dashboard form + 2 videos) | **YES — this is the gate** |
| **BSP partner** | the "Foodhubbie pays Meta" promise (D1) — an Indian BSP fronts Meta's bill and invoices us in INR + GST, paid by UPI / NEFT | us: send the 10-question enquiry, pilot Wap2b with 1–2 restaurants for 30 days | No — the App Review gate comes first; until a partner is signed and funded, the tenant copy must not promise who pays |

**Recommendation:** submit App Review **now** (free, self-serve, typically 1–3 business days, and it is the only
thing standing between the demo and a paying restaurant). Run the **BSP** track **in parallel** — it is a
commercial conversation, not a Meta application, and its lead time is the vendor's. Until a partner is
signed and funded, do **not** tell a restaurant "we pay your Meta bill" — see §7 for the honest
interim options.

> **Funding route revised 2026-12-17 (owner).** The *Solution Partner shared credit line* is **dead**:
> it is settled by a business Visa/Mastercard and **Foodhubbie has no card and cannot get one**, while
> UPI is structurally excluded from credit-line-billed accounts. The route is now an **Indian BSP**
> (Wap2b first, Gupshup as the scale fallback). Detail: `docs/PLAN-WHATSAPP-SELF-CONNECT.md` §2.1b and
> `docs/BILLING-MODEL.md` §2. The App Review track is unaffected — it is about Meta's authorisation, not
> about who pays.

Tech Provider itself is not an application to be approved: it is a self-serve posture — an app with Advanced
Access to the WhatsApp permissions, a verified business, and acceptance of the Tech Provider terms. That is why
App Review is the real gate.

---

## 1. Already satisfied (verified live, read-only, 2026-12-07)

| Requirement | Evidence |
|---|---|
| Business verification (app's owning business) | `GET /1544720177433286` → `verification_status: "verified"` |
| WABA approved for the platform test number | `GET /2633598573747371` → `account_review_status: "APPROVED"`, `ownership_type: "SELF"` |
| Phone number verified / connected / quality | `GET /1478242048708878` → `CLOUD_API`, `code_verification_status: "VERIFIED"`, `status: "CONNECTED"`, `quality_rating: "GREEN"`, `messaging_limit_tier: "TIER_250"`, `account_mode: "LIVE"` |
| Durable system-user token | `/me` → `122104851129433261` (`foodhubbiebot`, `SYSTEM_USER`); scopes include both WhatsApp permissions + `business_management`; `GET /{WABA}` and `GET /{phone}` both **200** (the only real grant test — `granular_scopes` is not) |
| Message templates | 19/19 **APPROVED** on `2633598573747371` (`tools/wa-template-review.mjs --record`); 0 pending, 0 rejected |
| Privacy policy URL (already registered on the app) | `https://foodhubbie.in/privacy` — has a **WhatsApp messages** section, names Meta as a processor, gives a deletion request path |
| Webhook / inbound / outbound / campaigns / template provisioning on Cloud Functions | 31 v2 functions; `config/whatsappRelay` + `config/webhookInbox` enabled; inbound proven end-to-end with a real Meta-originated message |
| Per-tenant token layer | `waAuth/{bid}/{oid}` read by `tenantCredentials()` with platform fallback (`b4f4481`) |
| Reviewer-facing product surface | public `/demo` (`https://app.foodhubbie.in/demo`) boots with no credentials |

## 2. Not satisfied, and not code — dashboard only

1. App **icon** (1024×1024) — generated, ready: `%TEMP%/opencode/foodhubbie-app-icon-1024.png` (brand mark, 17 KB).
2. App **category** — set `Business`.
3. **Terms of service URL** — optional on the app record; set it if a page exists (we have none dedicated;
   `https://foodhubbie.in/billing-policy` is acceptable as the commercial terms reference).
4. **Embedded Signup config** `1089451087291012` — confirm it exists in App Dashboard → WhatsApp → Embedded
   Signup and is the **v5 / coexistence** configuration. The repo ships `ES_VERSION='v5'`; if the dashboard
   config is still a v4 config the popup returns `is_on_biz_app` fields nobody handles.
5. **Tech Provider terms** — accept in App Dashboard → WhatsApp → Tech Provider.
6. App mode → **Live** (after approval).
7. **BSP** partner agreement (separate track, separate timeline — see §7/§8).

---

## 3. Paste-ready written use case — `whatsapp_business_messaging`

> Foodhubbie is restaurant management software used by independent restaurants and cafes in India.
> A restaurant connects **its own** WhatsApp Business Account to its Foodhubbie outlet through Meta Embedded
> Signup, and then uses WhatsApp as its ordering and order-status channel.
>
> **Sending:** when a customer orders through the restaurant's QR menu, customer app or WhatsApp, Foodhubbie
> sends the restaurant's transactional messages from the restaurant's own phone number — order received, order
> confirmed, out for delivery, delivered, bill request. Promotional messages are sent only to customers who
> explicitly opted in, and stop immediately on `STOP`.
>
> **Receiving:** customers message the restaurant's WhatsApp number ("Hello", "Order", "Menu") and those
> messages arrive in the Foodhubbie Chat tab, where restaurant staff read them and reply. Replies are written
> by the restaurant, not generated by Foodhubbie.
>
> **Why Advanced Access:** Foodhubbie is the data processor; the restaurant is the controller and owns the
> WABA, the number and the customer relationship. Standard Access only permits WABAs where our own team holds
> a role, but every customer of ours is a separate business with its own WABA, so Advanced Access is required
> to send and receive on their behalf after they authorise our app.
>
> No customer phone number is used for anything other than the restaurant's own order flow. We never message
> a person who has not contacted the restaurant or placed an order with it.

## 4. Paste-ready written use case — `whatsapp_business_management`

> Foodhubbie manages the WhatsApp assets of each restaurant that connects its own WABA, from the platform's
> admin console.
>
> For a connected restaurant we (a) list the message templates on that restaurant's WABA with their Meta
> review status, (b) submit new templates — order confirmations, delivery updates, and marketing offers in
> English and Hinglish — with category, language, body variables and sample values, (c) read the phone number's
> display name, quality rating and messaging limit tier, and (d) read and update the business profile.
>
> Every one of these calls targets the **restaurant's** WABA, not Foodhubbie's. The restaurant grants access
> by completing Embedded Signup on its own Meta business; Foodhubbie never creates a WABA, never adds or
> migrates a phone number, and never takes ownership of the number. A restaurant can revoke access at any time
> from its own Business Settings.
>
> **Why Advanced Access:** template listing/creation and business-profile management on a customer-owned WABA
> are exactly the operations Standard Access does not cover for businesses outside our own portfolio.

**Reviewer test instructions (paste into the "test instructions" field):**

> The product is a multi-tenant restaurant dashboard. You can open the public sandbox without credentials at
> https://app.foodhubbie.in/demo — it signs in automatically and every tab is live (Dashboard, Orders,
> Kitchen, Chat, WhatsApp, Promotions, Customers).
>
> The screencasts were recorded on the real tenant `roshani-pizza` / outlet `pizza`, which is connected to our
> test WhatsApp number +1 555-176-2249 on WABA 2633598573747371. WhatsApp linking itself requires a Meta login,
> so it is demonstrated in the video rather than in the sandbox. The sandbox tenant deliberately has no
> WhatsApp number.

---

## 5. Screencast A — messaging (2–3 min, one continuous recording)

Record 1440×900, browser window with the URL bar visible the whole time; phone screen-recorded in a second
window (or use WhatsApp Web for the customer side — either is accepted). No narration needed, but keep each
step on screen for ~3 s.

| # | Do | Why the reviewer needs it |
|---|---|---|
| 1 | `https://app.foodhubbie.in/` → sign in as the pizza outlet (Supreme/tenant admin) | proves a real, logged-in product behind a real domain |
| 2 | Open **Chat**; show the thread list with several real conversations | inbound messages already received on the WABA |
| 3 | Open one thread, show the customer's own words ("Hello", "Order"), then type a reply and send | **inbound + outbound** in one screen |
| 4 | Cut to the phone: the reply arrives in the WhatsApp client from +1 555-176-2249 | proves the message really left Meta, not a mock |
| 5 | From the phone, send "Order" → back to Chat: the new message appears live | proves the webhook path |
| 6 | Place an order from the QR menu (or the customer app) as a customer on the allowlist | the real use case: ordering |
| 7 | Cut to the phone: the order-confirmation template arrives | a **template** message (not just free text) |
| 8 | (Optional, 10 s) Promotions → send to the opted-in number; show the `Reply STOP to unsubscribe` footer | demonstrates opt-out compliance |
| 9 | End with the URL bar and the WhatsApp tab visible together | ties the domain to the permission |

Do **not**: show a mock UI, a Postman-only screen, or two different tenants in one video.

## 6. Screencast B — management (2 min, one continuous recording)

| # | Do | Why |
|---|---|---|
| 1 | `https://foodhubbie-supremeadmin.web.app/` → Restaurants → `Roshani Pizza` → profile → **WhatsApp** tab (`supreme.foodhubbie.in` has no DNS — use the `.web.app` host, it is the same deployment) | the admin surface |
| 2 | Show the linked number `+1 555-176-2249`, WABA id `2633598573747371`, quality/tier cards | number + WABA are real |
| 3 | Scroll the template panel: 19 templates, statuses visible | listing on a customer-owned WABA |
| 4 | Click **Install** on one library template (use a throwaway, e.g. `promo_hinglish_offer`) → confirm | create via our UI |
| 5 | Show the result: the template appears / is listed as installed or PENDING | the API write really landed |
| 6 | Switch tab to WhatsApp Manager → **Message templates** (`https://business.facebook.com/wa/manage/home/?waba_id=2633598573747371`), select WABA `2633598573747371` → show the same template in Meta's own UI | **the decisive frame**: Meta itself proves the object exists on that WABA |
| 7 | (Optional) open the number's settings in WhatsApp Manager to show quality/tier | management read |

If you must re-run a create, use a fresh name each time (`..._review_<yyyymmdd>`); a duplicate name returns
`100/2388023` and looks like a failure on camera. All 19 templates are already approved, so prefer the
`Install` on an existing library entry that is not yet installed, or create and then leave it PENDING.

**Accepted alternative (weaker):** Meta also accepts a Graph API Explorer / cURL recording for each permission
if it shows the complete flow. Only fall back to it if the UI recording fails — product UI footage is the
version reviewers approve fastest.

---

## 7. Billing (D1) — what "Foodhubbie pays" actually requires, and the interim

- **The route is an Indian BSP (a "middleman"), not Meta's credit line.** We buy Cloud API capacity from
  a BSP as a partner; the BSP fronts Meta's bill and invoices **us** in INR + GST, paid by **UPI / NEFT /
  bank transfer**. The restaurant never enters a payment method and never sees a Meta invoice; the number,
  the display name and the WhatsApp Business App all stay the restaurant's own.
- **Why not Meta's Solution Partner credit line** (it was the plan until 2026-12-17): that line is
  settled by a **business Visa/Mastercard**, and **Foodhubbie has no card and cannot get one**; UPI is
  explicitly *not available* for accounts billed through a Solution Partner's line of credit. Live probe
  2026-12-08: `GET /{1544720177433286}/extendedcredits` returns `data: []` — but that is the shape of a
  route we are not taking, not a gate we are waiting on.
- **Vendor shortlist (ranked):** **Wap2b** (white-label / Partner API over Smartping AI — prepaid,
  partner-funded, coexistence, no card, INR + GST) → **Gupshup** (scale fallback; partner wallet is USD
  via Stripe/Ebanx, so an INR/NEFT bypass is unproven) → **Interakt** → **Infobip** → **AiSensy**.
  **360dialog is disqualified** (€1,000/month Premium, EUR/USD, 4% card fee).
- **The 10 written questions are the go/no-go** — UPI/NEFT + INR+GST from day one, coexistence, the
  restaurant's own display name, full Cloud API + `smb_message_echoes`, one dashboard for us (no
  per-restaurant BSP logins), and partner-funded per-tenant metering. Full list:
  `docs/PLAN-WHATSAPP-SELF-CONNECT.md` §2.1b.1.
- **Until then, per-tenant WhatsApp charges land on whichever payment method sits on that tenant's
  WABA.** Two interim options, both honest if disclosed:
  1. **Tenant adds its own card** during Embedded Signup (Meta's normal Tech Provider flow). Simplest, zero
     liability, but contradicts the "we pay" pitch → sell it as "Meta billing is yours at cost" for the first
     tenants.
  2. **Foodhubbie's card on the tenant's WABA** (added from WhatsApp Manager). Delivers the promise, but we
     have no card — so this option is **closed**; do not offer it.
- The per-tenant Meta cost meter (₹ ~0.86–1.15 per billable message after 1,000 free/number/month) is **not**
  implemented; `walletBilling` tracks the platform fee, not Meta spend. Do not promise a WhatsApp-inclusive
  price to a real tenant until that meter exists.
- **Budget for the BSP premium:** ~₹1,337/month per active restaurant at ~500 orders/month (the
  2026-12-12 vendor-comparison figure, including the BSP's margin and the GST on its service), against a
  ₹2L GMV restaurant's ₹6,000 monthly contribution at 3%. Meta's own list price for that order volume is
  roughly ₹290/month of utility templates — so **the premium is the number to negotiate**.

---

## 8. Owner click list (in this order)

1. App Dashboard → **Settings → Basic**: upload `foodhubbie-app-icon-1024.png`, category **Business**,
   confirm Privacy Policy URL `https://foodhubbie.in/privacy`; set Terms of Service URL to
   `https://foodhubbie.in/billing-policy`.
   https://developers.facebook.com/apps/1894358871543574/settings/basic/
2. App Dashboard → **WhatsApp → Embedded Signup**: confirm the config is `1089451087291012` and that it is
   the **v5 / coexistence** config. If not, recreate it and update `shared/whatsapp-config.js`.
3. App Dashboard → **WhatsApp → Tech Provider**: accept the terms.
4. App Dashboard → **App Review → Permissions and Features**: request **Advanced Access** for
   `whatsapp_business_messaging`, then `whatsapp_business_management`; paste §3 / §4 verbatim, upload
   Screencast A / B, paste the §4 test instructions, submit.
5. Record the outcome (approved / rejected + reason) in `PROJECT_LEDGER.md` and set
   `docs/wa-template-submission-roshani-pizza.json`'s review block if Meta asks for a re-record.
6. After approval: **App mode → Live**, then re-run one real send to a non-allowlisted number to prove the
   allowlist limit is gone.
7. Separately: **send the 10-question enquiry to Wap2b and Gupshup** (§2.1b.1) and pick the D5 pilot
   restaurant. Do not block tenants on it, and **build no BSP-specific code until a vendor answers in
   writing** — the answer to Q6 (our own per-tenant token vs. their proxy) decides how much of the
   existing per-tenant token work survives unchanged.

---

## 9. Rejection risks, ranked

| Risk | Guard |
|---|---|
| Video shows only a mock or only Graph Explorer | §5/§6 record the real product on the real domain, with the phone visible |
| "Messaging" video never shows an inbound customer message | step 5 — the customer replies from the phone on camera |
| "Management" video never proves the object lives on the **customer's** WABA | step 6 — Meta's own WhatsApp Manager as the proof frame |
| Written use case generic ("we need it for messaging") | §3/§4 name the exact flows, the ownership model and why Standard Access is insufficient |
| Permission requested but not visible in the product | both permissions are exercised by shipped UI (Chat send, template Install) |
| Privacy policy does not describe WhatsApp data | already does (WhatsApp section + deletion path) — do not "improve" it before submission; a changed URL mid-review is worse |
| App in Development mode with no way to inspect | public `/demo` sandbox + §4 test instructions |
| Reviewer logs into `roshani-pizza` and sends something | the number can only reach the allowlist numbers anyway; revoke the session password after approval if one was shared |

---

## 10. After approval — what changes in code (nothing, by design)

Advanced Access is a Meta-side grant on the existing app. No route, rule or flag changes:

- `tenantWhatsapp.ts` already resolves a per-tenant token (`waAuth/{bid}/{oid}`) with platform fallback.
- `tenantApiWhatsappSend` already keys the tenant off the verified ID token.
- `bot/transport.js` already uses the outlet's `whatsapp.phoneNumberId` + resolved token.
- Embedded Signup already sends `ES_VERSION='v5'` and reads `is_on_biz_app`.

The only repo edit that may be needed is `META_CONFIG_ID` if step 2 shows the dashboard config differs.
