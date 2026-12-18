# WhatsApp Tech Provider + App Review — submission package

> **Rewritten 2026-12-17 against Meta's live App Review requirements** (researched, not
> assumed). Companion docs: `docs/PLAN-WHATSAPP-SELF-CONNECT.md` (the onboarding plan),
> `docs/PLAN-PER-TENANT-WABA.md` (older plan, corrected at the top) and
> **`docs/PLAN-BSP-FUNDING.md`** (the single home for every funding-partner question —
> the BSP does **not** replace App Review).
>
> **This document is the owner's action list.** Everything that needs a mouse in the
> Meta App Dashboard is written as a numbered step with the exact URL.

---

## 0. Verdict — GO, in this order

Two **independent** gates. Do not merge them into one timeline.

| Gate | What it unblocks | Who acts | Blocking real customers? |
|---|---|---|---|
| **App Review** — Advanced Access for `whatsapp_business_messaging` + `whatsapp_business_management` | sending/receiving on a WABA owned by someone other than Foodhubbie; Embedded Signup for real tenants; coexistence | **owner** (dashboard form + 2 videos) | **YES — this is the gate** |
| **BSP partner** | the "Foodhubbie pays Meta" promise | owner: send the 10-question enquiry, pilot Wap2b with 1–2 restaurants for 30 days | No — the App Review gate comes first; until a partner is signed and funded, the tenant copy must not promise who pays |

**Recommendation: submit App Review now.** It is self-serve, free, and it is the only
thing standing between the demo and a paying restaurant. Run the BSP track in parallel —
it is a commercial conversation, not a Meta application, and its lead time is the
vendor's.

**Tech Provider is not an application.** Since Meta retired Access Verification
(2026-10-09), Tech Provider is a **classification you take** — by upgrading the app or by
requesting the advanced WhatsApp permissions. App Review is the real gate.

### The gate order Meta expects

```
1. Business Verification              → done (foodhubbie-10 / business 1544720177433286)
2. Tech Provider onboarding page       → accept the Tech Provider ToS  ← BEFORE any client onboards
3. Advanced Access (both permissions)  → App Review: 2 videos + 2 written descriptions
4. Flip the app to Live                → only after approval
5. Onboard clients                     → Embedded Signup v5 + coexistence
```

> **Never onboard a restaurant before step 2.** Coexistence requires the app to already be
> a Tech Provider, and a client onboarded outside that posture can be offboarded.

---

## 1. What is already satisfied (verified live, read-only)

Re-run the checker at any time — it is read-only and creates nothing:

```bash
node tools/check-app-review-gates.cjs          # human table
node tools/check-app-review-gates.cjs --json   # machine output
```

| Requirement | Evidence |
|---|---|
| Business verification | `GET /1544720177433286` → `verification_status: "verified"` |
| **Coexistence webhook** | `GET /{app}/subscriptions` (app token) → **active**, fields `messages`, `message_template_status_update`, **`smb_message_echoes`** — the coexistence-mandatory echo field IS subscribed |
| App administrators | `GET /{app}/roles` → 3 administrators |
| WABA approved for the platform test number | `GET /2633598573747371` → `account_review_status: "APPROVED"`, `ownership_type: "SELF"` |
| Phone verified / connected / healthy | `GET /1478242048708878` → `CLOUD_API`, `status: "CONNECTED"`, `quality_rating: "GREEN"`, `messaging_limit_tier: "TIER_250"`, `account_mode: "LIVE"` |
| Durable system-user token | `/me` → `122119834761428892` ("Conversions API System User"); `GET /{WABA}` → 200 and `GET /{phone}` → 200 — **the object probe is the grant test**; `debug_token`'s empty scope list is *not* a grant indicator |
| Message templates | **20 APPROVED** on `2633598573747371` (the 19-template catalog + `hello_world`); 0 pending, 0 rejected |
| WABA subscribed to the app | `GET /{WABA}/subscribed_apps` → ok |
| App record | app `1894358871543574` name "Foodhubbie", link `https://foodhubbie.in/`, privacy policy `https://foodhubbie.in/privacy`, **icon present**; the name contains no restricted word (Facebook / FB / WhatsApp / Instagram) |
| Reviewer-facing product surface | `https://app.foodhubbie.in/demo` — a **writable sandbox**, auto-signed-in, 0 console errors, no credentials needed |
| Per-restaurant public pages | `https://foodhubbie.in/roshani-pizza` (+ `/apex-anjani`) — real 200 pages with the menu, the phone number and the address; usable as the restaurant's WhatsApp Business "Website" field and as KYC corroboration |
| Cloud Functions implementation | 31 v2 functions; `config/whatsappRelay` + `config/webhookInbox` enabled; a real Meta-originated inbound message already flowed end-to-end |

---

## 2. What is still missing — dashboard only, and now shorter than it was

The checker's live result: **21 pass · 2 fail · 10 dashboard-only**. The two FAILs are
**not** missing pages — the pages exist and answer 200. Graph confirms the **app
record's own fields are still unset**, so the owner has to paste them.

| # | Item | Value to enter / do | Where | State |
|---|---|---|---|---|
| 1 | **Terms of Service URL** | `https://foodhubbie.in/terms` — the page is **live** (200, 12,938 B) but the **app record's `terms_of_service_url` field is UNSET** | App Dashboard → Settings → Basic | **FAIL — paste it** |
| 2 | **App Category** | `Business` — the app record's `category` field is **UNSET** | App Dashboard → Settings → Basic | **FAIL — set it** |
| 3 | **User Data Deletion URL** | `https://foodhubbie.in/data-deletion` — the page is **live** (200, 13,191 B); the field itself is dashboard-only | App Dashboard → Settings → Basic | paste it |
| 4 | **App icon** | upload `website/assets/foodhubbie-app-icon-1024.png` (1024×1024, 17 KB, brand mark) | App Dashboard → Settings → Basic | `icon_url` already present on the record — confirm it is this file |
| 5 | **Contact Email** | a **monitored** mailbox — `nileshshah84870@gmail.com` (reviewers may use it) | App Dashboard → Settings → Basic | dashboard-only |
| 6 | **App Domains** | `foodhubbie.in`, `app.foodhubbie.in`, `menu.foodhubbie.in`, `foodhubbie-admins.web.app`, `foodhubbie-supremeadmin.web.app` | App Dashboard → Settings → Basic | dashboard-only |
| 7 | **Privacy Policy URL** | `https://foodhubbie.in/privacy` — **already set on the record and live** | App Dashboard → Settings → Basic | PASS |
| 8 | **App Description** | 2–3 lines (recommended, not a go-live gate) — the field is currently **unset** | App Dashboard → Settings → Basic | recommended |
| 9 | **App Purpose** | **`Clients`** — this is what makes the app a Tech Provider (Meta's next screen words the same choice **"Independent Tech Provider"**; do NOT pick the "my own business" option) | App Dashboard → Use cases → Customize → WhatsApp → Tech Provider onboarding | dashboard-only |
| 10 | **Tech Provider ToS** | accept it **before any client onboards** | App Dashboard → WhatsApp → Tech Provider | dashboard-only |
| 11 | **Embedded Signup config** | confirm `1089451087291012` is the **v5 / coexistence** configuration — use **"Check a launch config"** in the Embedded Signup Builder to see what version our `extras` really resolve to | App Dashboard → Use cases → Customize → WhatsApp → **Embedded Signup Builder** | dashboard-only |
| 12 | **App mode** | stays **Development** until the review is approved; flip to **Live** after | App Dashboard → App Settings | dashboard-only |
| 13 | **≥1 successful API call per requested permission in the last 30 days** | the request button stays **greyed out** until the app has logged a successful call for that permission (our own app or Graph API Explorer). Our bot has been sending on the platform token since 2026-11-30, and templates were created/read on the same token on 2026-12-03/07 — both inside the window. **Re-verify before submitting**; if stale, make one call per permission through Graph API Explorer with the app's access token | App Dashboard → App Review → Permissions and Features | dashboard-only |

> **Finish every row above BEFORE submitting.** Changing an app setting after a
> submission can force Meta to re-review, and a request made with a half-finished app
> record is how submissions bounce.

> **What Graph CANNOT show you** (hence "dashboard-only"): App Purpose, Contact
> Email, App Domains, the Tech Provider ToS state, the Embedded Signup config
> version, the app's Development/Live mode, the Advanced Access state, and the
> 30-day API-call history. `GET /{app}/permissions` answers **200 with an empty
> list** — the WhatsApp permissions live under the WhatsApp product in the
> dashboard, not on that edge. The checker's `app permissions listed` row therefore
> stays MANUAL, never green.

---

## 3. Written description — `whatsapp_business_messaging` (paste verbatim)

> Foodhubbie is restaurant management software used by independent restaurants and cafes
> in India. A restaurant connects **its own** WhatsApp Business Account to its Foodhubbie
> outlet through Meta Embedded Signup, and then uses WhatsApp as its ordering and
> order-status channel.
>
> **Sending:** when a customer orders through the restaurant's QR menu, customer app or
> WhatsApp, Foodhubbie sends the restaurant's transactional messages from the
> restaurant's own phone number — order received, order confirmed, out for delivery,
> delivered, bill request. Promotional messages are sent only to customers who
> explicitly opted in, and stop immediately on `STOP`.
>
> **Receiving:** customers message the restaurant's WhatsApp number ("Hello", "Order",
> "Menu") and those messages arrive in the Foodhubbie Chat tab, where restaurant staff
> read them and reply. Replies are written by the restaurant, not generated by
> Foodhubbie.
>
> **Why Advanced Access:** Foodhubbie is the data processor; the restaurant is the
> controller and owns the WABA, the number and the customer relationship. Standard
> Access only permits WABAs where our own team holds a role, but every customer of ours
> is a separate business with its own WABA, so Advanced Access is required to send and
> receive on their behalf after they authorise our app.
>
> No customer phone number is used for anything other than the restaurant's own order
> flow. We never message a person who has not contacted the restaurant or placed an
> order with it.

## 4. Written description — `whatsapp_business_management` (paste verbatim)

> Foodhubbie manages the WhatsApp assets of each restaurant that connects its own WABA,
> from the platform's admin console.
>
> For a connected restaurant we (a) list the message templates on that restaurant's WABA
> with their Meta review status, (b) submit new templates — order confirmations,
> delivery updates, and marketing offers in English and Hinglish — with category,
> language, body variables and sample values, (c) read the phone number's display name,
> quality rating and messaging limit tier, and (d) read and update the business profile.
>
> Every one of these calls targets the **restaurant's** WABA, not Foodhubbie's. The
> restaurant grants access by completing Embedded Signup on its own Meta business;
> Foodhubbie never creates a WABA, never adds or migrates a phone number, and never
> takes ownership of the number. A restaurant can revoke access at any time from its own
> Business Settings.
>
> **Why Advanced Access:** template listing/creation and business-profile management on a
> customer-owned WABA are exactly the operations Standard Access does not cover for
> businesses outside our own portfolio.

> **Note on the wording (checked 2026-12-17):** Meta's live form asks for
> *"a video of your app, or WhatsApp Manager, being used to **create a message
> template**"*. The older phrasing ("Embedded Signup on your website") is **not** in the
> current form and was not in the September-2025 capture either. The video below
> therefore leads with the **Embedded Signup opener** (it is the surface that produces
> the permission) and puts **template creation** in the core payload, with Meta's own
> WhatsApp Manager as the closing proof frame.

---

## 5. Recording rules Meta applies (both videos)

| Rule | What to do |
|---|---|
| **One recording per permission** | two separate videos — they are attached to two separate requests. Do not submit one video for both. |
| **Resolution** | **1080p or higher** (1920×1080). Record on a monitor **no wider than 1440 CSS px** so the text is legible when the reviewer scrubs. |
| **Audio** | **none.** "Our reviewers will not listen to it." A silent recording with on-screen captions/tooltips is the accepted format. |
| **Captions** | put a short text label on screen for each step (screen titles, not a narration track). |
| **Language** | the UI must be in **English** — every Foodhubbie surface already is. |
| **Screenshots** | **rejected.** A static image is not a video; the reviewer must see the flow happen. |
| **URL bar visible** | keep the browser chrome in frame so the reviewer sees the real domain. |
| **Real product** | the live dashboard on the real domain. A mock, a Postman-only screen or a screenshot sheet is rejected. |
| **One tenant** | do not show two different tenants in one video. |
| **Reviewer access** | give the reviewer a **URL that works without your personal credentials** — never your Meta login, never a password to your own account. |

---

## 6. Screencast A — `whatsapp_business_messaging`

**Meta's requirement, in one line:** the video must show the app **sending** a message
**and the WhatsApp client receiving and displaying it.** Both halves, or it is rejected.

Record 1920×1080, silent, with on-screen step captions. Target 2–3 minutes.

| # | Do | Why the reviewer needs it |
|---|---|---|
| 1 | Open `https://app.foodhubbie.in/` and sign in as the pizza outlet — show the URL bar | proves a real, logged-in product behind a real domain |
| 2 | Open **Chat**; show the thread list with real conversations | inbound messages already received on the WABA |
| 3 | Open one thread, show the customer's own words ("Hello", "Order"), type a reply, send | outbound from the product |
| 4 | **Cut to the WhatsApp client** (phone screen recording or WhatsApp Web): the reply is visible, received and displayed | **the decisive half — the message really left Meta** |
| 5 | From the WhatsApp client, send "Order" → back to the dashboard: the new message appears live | proves the inbound webhook path |
| 6 | Place an order from the customer app / QR menu as a customer on the number's allowlist | the real use case: ordering |
| 7 | Cut to the WhatsApp client: the **order-confirmation template** arrives | a template message, not just free text |
| 8 | (Optional, 10 s) Promotions → send to the opted-in number; show the `Reply STOP to unsubscribe` footer | demonstrates opt-out compliance |
| 9 | End with the URL bar and the WhatsApp tab in one frame | ties the domain to the permission |

**Do not**: show a mock UI, show only Graph API Explorer, or show two tenants.

## 7. Screencast B — `whatsapp_business_management`

**Meta's requirement, in one line:** show the app (or WhatsApp Manager) being used to
**create a message template** on the business's WABA.

Record 1920×1080, silent, with on-screen step captions. Target 2 minutes.

| # | Do | Why |
|---|---|---|
| 1 | `https://foodhubbie-supremeadmin.web.app/` → Restaurants → **Roshani Pizza** → profile → **WhatsApp** tab. (`supreme.foodhubbie.in` has **no DNS** — use the `.web.app` host; it is the same deployment.) | the admin surface, on the real domain |
| 2 | Show the linked number `+1 555-176-2249`, the WABA id `2633598573747371`, the quality/tier cards | the number and WABA are real |
| 3 | **Short opener (≤20 s):** in the **Official WhatsApp number** card, show the button **“Relink with Meta (Embedded Signup)”** next to the linked number. Click it — a confirm appears, then Meta's own onboarding popup opens. **Cancel the popup** (that is the safe end of it) | the permission is used to onboard a restaurant's own assets, and the button is where that flow starts |
| 4 | Scroll the template panel: the installed templates and their statuses | listing on a customer-owned WABA |
| 5 | **Create a template through the app:** click **Create a template** under the template list, then fill **Name / Category / Language / Body** and one **example text** box per `{{n}}` variable, and press **Create template**. The button shows *"Creating…"* while Meta validates it, then a toast confirms *"created — pending Meta review"* | **the core payload — the API write really lands** |
| 6 | Show the result: the template appears in the list with its new status (PENDING is fine) | proof the write landed |
| 7 | **Closing proof frame:** open WhatsApp Manager → **Message templates** (`https://business.facebook.com/wa/manage/home/?waba_id=2633598573747371`), select WABA `2633598573747371`, show the same template in **Meta's own UI** | Meta itself proves the object exists on that WABA |
| 8 | (Optional) the number's settings in WhatsApp Manager: quality rating / messaging tier | management read |

**Step 3 is optional.** Meta's live wording for this permission is *“being used to
**create a message template**”* — the create is what is being reviewed, so steps
4–7 are the required payload and step 3 only shows **where** the onboarding
starts. If you would rather not film a Meta login screen, show the button and
say what it opens; the recording is still complete without it. If you do film
it, **cancel the popup** — cancelling writes nothing, while completing it
would replace the linked number for that outlet.

**Do not** re-run a create with an existing name: a duplicate name is treated as
success by the app ("already exists on this WABA"), but it does not show a fresh
template appearing, so it reads as a no-op on camera. Use a **fresh name** every time —
`foodhubbie_review_<yyyymmdd>` is a good shape (lowercase letters, digits and
underscores only). The **Install** button on a library entry is the older one-click
path and only works for a template that is not installed yet; all 19 catalog templates
are already approved on this WABA, so **Create a template** is the reliable route.

**A create can take a while** — the Cloud Function scales from zero and Meta validates
the template synchronously. That is why the button shows *"Creating…"* and is disabled
while the request runs. Let it finish; do not click twice.

**Accepted alternative (weaker):** Meta also accepts a Graph API Explorer / cURL
recording per permission if it shows the complete flow. Use it only if the UI recording
fails — product UI footage is the version reviewers approve fastest.

---

## 8. Reviewer instructions (paste into the "test instructions" field)

> The product is a multi-tenant restaurant dashboard. You can open the public sandbox
> **without any credentials** at https://app.foodhubbie.in/demo — it signs in
> automatically and every tab is live (Dashboard, Orders, Kitchen, Chat, WhatsApp,
> Promotions, Customers).
>
> The screencasts were recorded on the real tenant **Roshani Pizza** (outlet id
> `pizza`), connected to our test WhatsApp number **+1 555-176-2249** on WABA
> **2633598573747371**. WhatsApp linking itself requires a Meta login, so it is shown
> in the video rather than in the sandbox. The sandbox tenant deliberately has **no**
> WhatsApp number, so nothing you do there can send a message to a real person.
>
> The public business page we serve for that restaurant is
> https://foodhubbie.in/roshani-pizza — it is the same tenant data rendered for
> customers.

---

## 9. Owner click list (in this order) — detailed, with links

### 9.0 Which console is which (the #1 place people get stuck)

| Console | Link | What lives there |
|---|---|---|
| **App dashboard** | https://developers.facebook.com/apps/ → open **Foodhubbie** | app settings, use cases, App Review, permissions, Embedded Signup Builder |
| **Business portfolio** | https://business.facebook.com/settings/ | business verification (Security Center), WhatsApp accounts, system users |
| **WhatsApp Manager** | https://business.facebook.com/wa/manage/home/?waba_id=2633598573747371 | the customer-facing view of the WABA — message templates, number settings |
| **Graph API Explorer** | https://developers.facebook.com/tools/explorer/ | making the one API call per permission that un-greys the request button |

Our app id is **1894358871543574**. Our business portfolio id is **1544720177433286**
("Foodhubbie", already **verified**). Our WABA is **2633598573747371**.

**Two link rules that save time:**

1. **Never deep-link *inside* a use case.** Meta bounces any
   `…/use_cases/customize/…` address back to the default use case and the WhatsApp
   panel never appears. Every step below that lives under a use case must be reached by
   clicking the pencil → **Customize** button on the *Connect with customers through
   WhatsApp* row, then using that panel's own left-hand menu.
2. **If a deep link bounces, use the menu path.** Meta moves dashboard structure
   regularly. The click path is always correct; the URL is a shortcut.

---

### 9.1 Settings → Basic — the two hard FAILs

**Direct link:** https://developers.facebook.com/apps/1894358871543574/settings/basic/
**Menu path:** App dashboard → **App settings** → **Basic**

The checker reads the live app record and names exactly two unset fields:
`terms_of_service_url` and `category`. Both are on this one page.

| Field | What to enter | State |
|---|---|---|
| **Terms of Service URL** | `https://foodhubbie.in/terms` | **UNSET — paste this** |
| **User Data Deletion URL** | `https://foodhubbie.in/data-deletion` | paste (the page is live, 200) |
| **Privacy Policy URL** | `https://foodhubbie.in/privacy` | already set and live |
| **Category** | **Business** | **UNSET — set this** |
| **App Domains** | `foodhubbie.in`<br>`app.foodhubbie.in`<br>`menu.foodhubbie.in`<br>`foodhubbie-admins.web.app`<br>`foodhubbie-supremeadmin.web.app` | paste one per line, **no** `https://` and **no** trailing slash |
| **Contact Email** | a **monitored** mailbox — reviewers may use it. `nileshshah84870@gmail.com` | paste |
| **App icon** | upload `website/assets/foodhubbie-app-icon-1024.png` (1024×1024, square, no transparency) | `icon_url` is already on the record — confirm it is this file |
| **App Description** | 2–3 lines, e.g. *"Foodhubbie is restaurant management software for independent restaurants in India: QR ordering, customer app, kitchen display, WhatsApp ordering and a loyalty programme."* | recommended, not a gate |

Press **Save Changes** at the bottom. Then verify from the repo:

```
node tools/check-app-review-gates.cjs
```

Both FAILs must turn PASS (**21 pass · 2 fail · 10 dashboard-only** becomes
**23 pass · 0 fail · 10 dashboard-only**) before you submit. The other 10 rows are
dashboard-only by design — Graph cannot read App Purpose, Contact Email, App Domains,
the ToS state, the ES config version, Development/Live mode, the Advanced Access state
or the 30-day API-call history.

---

### 9.2 Tech Provider onboarding — this is what makes the app a Tech Provider

**Direct link:** https://developers.facebook.com/apps/1894358871543574/use_cases/
(then follow §9.0 rule 1 — do **not** deep-link deeper than this)

**Menu path:** App dashboard → **Use cases** (the pencil icon) → find the row
**Connect with customers through WhatsApp** → press its **Customize** button → in the
panel's **left-hand menu** choose **Tech Provider onboarding**.

> An equivalent route exists: **WhatsApp → Quickstart → "Scale your business" → the
> "Become a Tech Provider" card → Start onboarding**. Both reach the same page.

On that page:

1. **Step 1 — Verify your business.** It should already read **complete**:
   portfolio `1544720177433286` is `verification_status: verified`. If it does not,
   go to https://business.facebook.com/settings/security → **Security Center** →
   **Start verification**.
2. **Step 2 — App Review.** This is where the two videos get submitted (§9.4).
3. **Accept the Tech Provider terms** and choose the purpose that matches our model:
   **serve clients** — Meta words this **"Clients"** on the onboarding page and
   **"Independent Tech Provider"** on the next screen. **Do not pick the
   "my own business" option** — that is the Direct Developer path and it does not let
   us onboard restaurants.
   **Do this BEFORE any client onboards** — Meta's own rule for coexistence.
4. **Access Verification is gone.** Meta retired it for Tech Provider apps on
   **2026-10-09** ("Access Verification will no longer be required in the Tech Provider
   onboarding flow"). If a banner still offers it, ignore it. Business Verification and
   App Review are still required.

---

### 9.3 Embedded Signup — confirm the configuration is v5 / coexistence

**Menu path:** App dashboard → **Use cases** (pencil) → **Connect with customers through
WhatsApp** → **Customize** → left-hand menu → **Embedded Signup Builder**
(the docs call this the *Embedded Signup Integration Helper*).

1. Find the configuration whose id is **`1089451087291012`** (this is the
   `META_CONFIG_ID` the repo ships). Confirm it exists and that it is the
   **v5 / coexistence** configuration. The repo sends `extras: { version: 'v5', setup: {} }`
   (`shared/whatsapp-config.js`), and **v5 turns WhatsApp Business App onboarding
   (coexistence) on by default** — a v4 config would return fields the v5 parser does
   not expect (`messaging_account_ids` instead of `waba_id`, plus `is_on_biz_app`).
2. Use **"Check a launch config"** in that same panel: paste our `extras` and Meta
   tells you which version, products and session-info version the launch really
   resolves to. That is the fastest way to settle this without reading code.
3. Inside the configuration, the selected assets/permissions should be WhatsApp only —
   Cloud API, WhatsApp Business Accounts + WhatsApp phone numbers, a Business
   Integration System User token, and **exactly** the two permissions
   `whatsapp_business_management` + `whatsapp_business_messaging`. Every extra scope
   adds a consent screen and is a rejection risk.

If the dashboard id differs from `1089451087291012`, that is the **only** repo edit
this step can require (`META_CONFIG_ID`).

---

### 9.4 App Review — request Advanced Access

**Direct link:** https://developers.facebook.com/apps/1894358871543574/app-review/
then **Permissions and Features** in the left rail
(the deeper `…/app-review/permissions/` address also works)

**Menu path:** App dashboard → **App Review** → **Permissions and Features**

1. Search for **`whatsapp_business_messaging`** → **Request Advanced Access** →
   **Continue the Request**. Paste the §3 description, upload **Screencast A**, tick the
   allowed-usage agreement → **Save**.
2. Repeat for **`whatsapp_business_management`** → paste the §4 description, upload
   **Screencast B**, tick the agreement → **Save**.
   (`whatsapp_business_messaging` depends on `whatsapp_business_management` — request
   them in one submission, or the messaging one first; either way both must be present.)
3. **If "Request Advanced Access" is greyed out**, Meta has not seen a successful API
   call for that permission in the last 30 days. Make one per permission in
   https://developers.facebook.com/tools/explorer/ (app access token, the app selected at
   the top right) — then wait up to ~2 days for Meta to log it, and retry.
4. Open **App Review → Requests** → each permission's **Edit** → the **Complete App
   Settings** panel (this is where the icon/category/URLs get re-checked) → the
   **How this app uses…** panel (description + screencast) → **Submit for Review** in
   the lower right. **Draft submissions are not reviewed — press Submit.**
5. Paste the §8 reviewer instructions into the app-testing-instructions field. The
   reviewer gets https://app.foodhubbie.in/demo — **a URL that works with no
   credentials** — never a personal Meta login.

### 9.5 After approval

1. Flip **App mode → Live** (top of the app dashboard). Then send one real message to
   a number outside the allowlist to prove the allowlist limit is gone.
2. Record the outcome (approved / rejected + the reason) in `PROJECT_LEDGER.md`.
3. **Then onboard the first restaurant** — Embedded Signup v5 with coexistence, per
   `docs/PLAN-WHATSAPP-SELF-CONNECT.md`.

### 9.6 Separately — do not block the App Review on this

Send the 10-question enquiry to **Wap2b** and **Gupshup**
(`docs/PLAN-BSP-FUNDING.md` §5, paste-ready copy in §5.1) and pick the D5 pilot
restaurant. **Build no BSP-specific code until a vendor answers in writing** — the
answer to Q6 (our own per-tenant token vs their proxy) decides how much of the existing
per-tenant token work survives unchanged.

---

### 9.7 Quick link table

| What | Link |
|---|---|
| App list | https://developers.facebook.com/apps/ |
| **Settings → Basic** (the 2 FAILs) | https://developers.facebook.com/apps/1894358871543574/settings/basic/ |
| Use cases (pencil) | https://developers.facebook.com/apps/1894358871543574/use_cases/ |
| App Review | https://developers.facebook.com/apps/1894358871543574/app-review/ |
| Permissions and Features | https://developers.facebook.com/apps/1894358871543574/app-review/permissions/ |
| Graph API Explorer | https://developers.facebook.com/tools/explorer/ |
| Business verification (Security Center) | https://business.facebook.com/settings/security |
| WhatsApp Manager (our WABA) | https://business.facebook.com/wa/manage/home/?waba_id=2633598573747371 |
| Reviewer sandbox (no login) | https://app.foodhubbie.in/demo |
| Our Terms | https://foodhubbie.in/terms |
| Our Privacy | https://foodhubbie.in/privacy |
| Our Data deletion | https://foodhubbie.in/data-deletion |
| Our contact page | https://foodhubbie.in/contact |
| Restaurant page (KYC evidence) | https://foodhubbie.in/roshani-pizza · https://foodhubbie.in/apex-anjani |

---

## 10. Coexistence rules to respect once the app is a Tech Provider

These are Meta's hard rules for the model we ship (restaurant's own number + Business App
stays on). Breaking one offboards the restaurant.

| Rule | Consequence for us |
|---|---|
| The app must already be a **Solution Partner / Tech Provider** | step 2 above, before onboarding |
| **Skip the phone-number registration step** | `handleExchange` registers only when `is_on_biz_app` is false; a coexistence number is never registered |
| **Fixed 20 messages/second** | our outbound pacing (4–8 s per message) is far below it — do not parallelise a campaign to "go faster" |
| **24 hours to sync contacts + message history**, or the client is offboarded | the coexistence handover must complete within a day of the restaurant's onboarding |
| **Must digest `smb_message_echoes`** | already implemented — a Business App reply is written to the chat thread and the bot pauses that conversation for 30 minutes so the customer is not answered twice |
| **Embedded Signup must use session logging** | `config/webhookInbox` + `config/whatsappRelay` are on and the inbound path is proven live |
| **Cannot deregister via the API** | a number that is on the Business App is never handed back through the API — only released in the restaurant's own Meta business settings |

---

## 11. Rejection risks, ranked

| Risk | Guard |
|---|---|
| The messaging video never shows the message **arriving in the WhatsApp client** | §6 step 4 is mandatory — both halves, or it is rejected |
| The management video never creates a template | §7 steps 5–6 are the core payload; step 7 (WhatsApp Manager) is the proof |
| One video submitted for both permissions | §5 — one recording per permission, each with its own written description |
| Audio, screenshots or a <1080p recording | §5 — silent, 1080p+, captions, real product on the real domain |
| The request button is greyed out | §2 row 12 — one successful API call per permission in the last 30 days |
| App Purpose left at the default, or the Tech Provider ToS unaccepted | §2 rows 8–9, and step 2 before any onboarding |
| Written use case is generic ("we need it for messaging") | §3/§4 name the exact flows, the ownership model and why Standard Access is insufficient |
| The app record is half-finished at submission | §2 — finish every row **before** submitting; a post-submit change can force a re-review |
| The reviewer logs into `roshani-pizza` and sends something | the number can only reach its allowlist; the reviewer gets the **sandbox**, which has no number at all |
| A personal Meta credential is offered to the reviewer | §5 — reviewers get a URL that works without credentials |

---

## 12. After approval — what changes in code (nothing, by design)

Advanced Access is a Meta-side grant on the existing app. No route, rule or flag changes:

- `tenantWhatsapp.ts` resolves a per-tenant token (`waAuth/{bid}/{oid}`) with a platform
  fallback.
- `tenantApiWhatsappSend` keys the tenant off the verified ID token.
- `bot/transport.js` uses the outlet's `whatsapp.phoneNumberId` + the resolved token.
- Embedded Signup already launches **v5** and reads `is_on_biz_app`
  (`shared/embedded-signup.js`).

The only repo edit that may be needed is `META_CONFIG_ID` if step 3 shows the dashboard
config differs from `1089451087291012`.

---

## 13. Funding (D1) — what "Foodhubbie pays" actually requires

**This is a separate track and a separate document.** All of it — the vendor filter, the
ranked shortlist, the 10 written questions, the paste-ready enquiry, the contract shape,
the cost model, the liability controls, the credential fork and the 30-day pilot plan —
lives in **`docs/PLAN-BSP-FUNDING.md`**. Two facts matter here:

- The **Solution Partner shared credit line is dead** as our route: it is settled by a
  business Visa/Mastercard and **Foodhubbie has no card and cannot get one**, while UPI is
  structurally excluded from credit-line accounts.
- Until a BSP is signed **and funded**, per-tenant WhatsApp charges land on whichever
  payment method sits on that tenant's WABA. Do not promise a restaurant "we pay your
  Meta bill" before the pilot invoice is paid.

App Review is about Meta's **authorisation**, not about **who pays** — a signed BSP does
not grant us permission to message accounts Foodhubbie does not own, and App Review does
not solve the funding.
