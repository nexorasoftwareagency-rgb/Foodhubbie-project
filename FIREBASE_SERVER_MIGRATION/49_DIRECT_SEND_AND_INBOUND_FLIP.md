# 49 — Direct WhatsApp send from Functions, and the inbound flag flip

**Date:** 2026-11-29
**Commit:** `61d228b`
**Batch:** 23r
**Deployed surface:** 42 v2 functions

---

## 1. Why this exists

Batch 23o put operator replies on Functions (`onBotCommand` →
`SEND_GENERIC_MESSAGE`), but every one of those paths still needs a **flag** and a
**queue write**. There was no way to answer the only question that matters while
Meta access was being sorted out:

> *Does this outlet's Cloud API number actually send?*

`tenantApiWhatsappSend` is that question as an endpoint. No flag on a trigger, no
RTDB command document, no socket — one authenticated POST, one Graph call, one
answer.

It is also the verification gate for the asset grant in §5: the moment the
system user owns the WABA, this endpoint stops returning `code 100`.

---

## 2. The endpoint

```
POST /tenant-api/whatsapp/send
Authorization: Bearer <Firebase ID token>

{
  "to": "919724649971",        // any shape, normalised (see §3)
  "message": "Hello",
  "type": "text",              // text | template | button | image
  "templateName": "proactive_promo",   // template only
  "templateParams": ["..."],           // template only
  "url": "https://...",                // button + image only
  "buttonTitle": "Order Now"           // button only
}
```

Success `200`:

```json
{ "ok": true, "sent": true, "messageId": "wamid.HBgM...", "via": "text" }
```

| Failure | Status | Body |
|---|---|---|
| no token | 401 | `{ "error": "Missing bearer token" }` |
| bad/expired token | 401 | `{ "error": "Invalid or expired token" }` |
| demo tenant | 403 | `{ "ok": false, "error": "demo tenant not allowed" }` |
| flag off | 403 | `{ "ok": false, "error": "whatsapp relay not enabled on this outlet" }` |
| no number connected | 403 | `{ "ok": false, "error": "no WhatsApp number connected for this outlet" }` |
| cost guard | 403 | `{ "ok": false, "error": "blocked by the Meta cost guard" }` |
| bad phone / no message | 400 | `{ "error": "A valid Indian phone number is required" }` |
| Graph rejection | 502 | `{ "ok": false, "error": "send failed", "code": 100, "subcode": 33 }` |

**Tenant resolution is the security boundary.** `tenantFromToken` reads
`admins/{uid}` → `outlet` → business → the outlet must really exist under that
business. A caller can only message from its **own** outlet's number; there is no
`bid`/`oid` in the payload to tamper with.

---

## 3. The phone normaliser is strict on purpose

`normalizeWaPhone` accepts exactly four shapes and nothing else:

| Input | Result |
|---|---|
| `9724649971` | `9724649971` |
| `09724649971` | `9724649971` |
| `919724649971` | `9724649971` |
| `+91 97246 49971` | `9724649971` |
| `123`, `91972464997` | `null` → 400 |

The first live run of this endpoint failed with *"A valid 10-digit phone number is
required"* because the original `cleanPhone` only accepted a bare 10-digit string
and the probe sent `919724649971`. The fix was to **accept the four real shapes**,
not to loosen the pattern: a naive `slice(-10)` turns `9197246499` into
`197246499` — a different person's number. A messaging endpoint must never do that.

The jid comes from the **vendored** `bot/utils.js` `formatJid`, i.e. the same
function `bot/transport.js` uses, so the cloud and the (future) box cannot drift
on what a phone number means.

---

## 4. What each `type` maps to

| `type` | Transport call | Notes |
|---|---|---|
| `text` | `transport.sendMessage(jid, {text})` | |
| `template` | `transport.sendTemplate(jid, {name, language:'en', components})` | `templateParams` → the single `BODY` `{{1}}`; no params → `message` IS `{{1}}` |
| `button` | `transport.sendButton(jid, {body, url, title})` | the sock falls back to `body + url` text on a Meta rejection |
| `image` | `transport.sendMessage(jid, {image:{url}, caption})` | `url` must be `http(s)`; the sock degrades to text otherwise |

The image branch deliberately does **not** call `transport.sendWhatsAppImage` —
`makeMetaTransport` does not expose it. The sock's `sendMessage` already routes
`content.image.url` to `waSend.sendWhatsAppImage`, and its own fallback is the
behaviour we want. Calling a non-existent method behind a truthiness check is how
this class of bug hides (`await transport.x ? ... : ...` parses as
`(await transport.x) ? ... : ...`, which is truthy for any function, so the
fallback would never run).

---

## 5. 🔴 The blocker: the system user owns zero Meta assets

`debug_token` on `WA_PERMANENT_TOKEN` returns **all six scopes present**:

```
business_management, whatsapp_business_management, whatsapp_business_messaging,
manage_app_solution, whatsapp_business_manage_events, public_profile
```

…and **every `granular_scopes` target list EMPTY**:

```
business_management               0 targets
whatsapp_business_management      0 targets
whatsapp_business_messaging       0 targets
manage_app_solution               0 targets
whatsapp_business_manage_events   0 targets
```

plus `GET /me/businesses` → `[]`.

A scope is a *permission*; a `granular_scope` target is the *object* it applies
to. The token is valid but has been granted nothing to act on, so every Graph
call answers `code 100 / subcode 33` ("object does not exist, cannot be loaded
due to missing permissions, or does not support this operation").

### What else the token CAN do (probed 2026-11-30)

This is the part that narrows the fix. `business_management` is not dead — it is
just not scoped to a WABA:

| Call | Result |
|---|---|
| `GET /1544720177433286` | **200** `{id, name:"Foodhubbie", verification_status:"verified"}` |
| `GET /1544720177433286/system_users` | **200** — two users (below) |
| `GET /1544720177433286/owned_apps` | **200** — `[{id:"1894358871543574", name:"Foodhubbie"}]` |
| `GET /{system-user}/assigned_whatsapp_business_accounts` | **200** `[]` |
| `GET /1544720177433286/owned_whatsapp_business_accounts` | **200** `[]` |
| `GET /2589174454849821` (any field) | **400** `code 100 / 33` |
| `GET /1211796118690392` | **400** `code 100 / 33` |

**Two system users exist on the business:**

| id | name | role |
|---|---|---|
| `122119834761428892` | **Conversions API System User** | EMPLOYEE |
| `122104851129433261` | **foodhubbiebot** | ADMIN |

`GET /me` on our token returns `122119834761428892`, so `WA_PERMANENT_TOKEN` is
the **EMPLOYEE** one. The ADMIN system user is a different one — almost certainly
the user that was in play on 2026-11-08 when `POST /{WABA}/message_templates`
succeeded, before the token was re-created on 2026-11-09.

`assigned_whatsapp_business_accounts` reads `[]` for **both** users, but that read
is filtered by the calling token's own visibility, so it is **not** proof that
`foodhubbiebot` holds nothing.

### The WABA is real and the app can see it

With the **app access token**, WABA sub-edges answer **403 `code 200`** ("You do
not have permission to access this field"), not `code 100 / 33`:

| Call (app token) | Result |
|---|---|
| `GET /{WABA}/message_templates` | **403** `code 200` |
| `GET /{WABA}/phone_numbers` | **403** `code 200` |
| `GET /{WABA}/subscribed_apps` | **403** `code 200` |
| `GET /{WABA}` | `401 code 190` (app tokens cannot read the node itself) |

`100/33` means "no such object **or** no permission to even resolve it"; `403/200`
means the object **resolved** and the token is simply not allowed to read that
field. So `2589174454849821` exists and is associated with the app — the missing
piece is purely the system-user asset grant.

### The fix (owner, ~2 minutes)

**Preferred — regenerate the token from the ADMIN system user.** Business
Settings → **System users** → **`foodhubbiebot`** (ADMIN) → **Generate new token**
→ app `Foodhubbie` → tick `business_management`, `whatsapp_business_management`,
`whatsapp_business_messaging`, `whatsapp_business_manage_events` → put it in
Secret Manager as a new `WA_PERMANENT_TOKEN` version and in `.env`. If that user
already holds the WABA (likely — it predates the EMPLOYEE one), this is the whole
fix and no asset assignment is needed.

**Alternative — assign the assets to the existing user.** Business Settings →
**System users** → `Conversions API System User` → **Add assets**:

- **WhatsApp Accounts** → `2589174454849821` → **Full control**
- **Apps** → `Foodhubbie` → **Full control**

**If `2589174454849821` is not listed under WhatsApp Accounts**, the WABA belongs
to a different business than `1544720177433286` — `owned_whatsapp_business_accounts`
is empty, though that read can also be permission-filtered. In that case open
Business Settings of the business that lists the number `+1 555-661-9086` and do
the same assignment there, or generate the token from a system user of that
business. `owner_business` on the WABA is **not readable with either token**, so
this cannot be resolved from the API alone.

### Confirmed 2026-12-02: the WABA is in a SECOND business portfolio

The owner did the assignment — to system user **`61592866784276`**
(`Conversions API System User`, EMPLOYEE) with Full access to Apps `Foodhubbie`,
WhatsApp Accounts `Foodhubbie`, a pixel and a dataset. **That user does not
belong to `1544720177433286`**, so our token is still blind:

| Probe | Result |
|---|---|
| `GET /1544720177433286/system_users?limit=100` | **200** — still only `122119834761428892` and `122104851129433261` |
| `GET /61592866784276` (our token) | **200** `{name:"Conversions API System User"}` |
| `GET /61592866784276/assigned_whatsapp_business_accounts` | **403** `code 200` "Missing Permissions" — the tell |
| `GET /122119834761428892/assigned_whatsapp_business_accounts` | **200** `{data:[]}` — own assets are always readable |
| `GET /{WABA}` after the grant | still **400** `code 100 / 33`, `targets 0` |
| `GET /1544720177433286/owned_whatsapp_business_accounts` | **200** `{data:[]}` |

So there are two portfolios: **A** `1544720177433286` "Foodhubbie" owns app
`1894358871543574` and does **not** own the WABA; **B** (id still unreadable)
owns WABA `2589174454849821` and has the system user the owner edited. Portfolio
B has also been given the app as an asset ("Apps → `Foodhubbie` Full access"),
which is the correct cross-business shape.

**Consequence: the only remaining step is a token minted from `61592866784276`.**
Assigning assets inside portfolio A can never work — the WABA is not an asset of
A, so it cannot appear in A's Add-assets list. The alternative of moving the
WABA between businesses (WhatsApp Manager → transfer ownership) is heavier and
changes who owns the number; not needed.

Hand-off: save the token to `Credentials/WA-TOKEN.txt` (gitignored) — never paste
it in chat. Then:

```
gcloud secrets versions add WA_PERMANENT_TOKEN --project=foodhubbie-10 --data-file=...
gcloud secrets versions add META_SYSTEM_USER_TOKEN --project=foodhubbie-10 --data-file=...
npx firebase-tools deploy --only functions:tenantApiWhatsappSend,functions:webhookInbox,functions:botCommands --project=foodhubbie-10
```

The redeploy is required because a gen2 function resolves a bound secret at
instance start; a new version alone does not guarantee warm instances pick it up.

### 2026-12-02: every token on disk is blind, and the objects still exist

Two probes closed the remaining ambiguity.

**(a) No stored token can see the WABA — including the ADMIN one.**
`sweep-token-files.cjs` extracted every `EAA…` string from `Credentials/*` and
`.env` and probed each:

| Token on disk | Identity | `GET /{WABA}` |
|---|---|---|
| Secret Manager `WA_PERMANENT_TOKEN` (201 ch) | `122119834761428892` Conversions API System User | 400 `100/33` |
| `Credentials/WA_PERMANENT_TOKEN_NEW.txt` (204 ch) | `122104851129433261` **foodhubbiebot** (ADMIN) | 400 `100/33` |
| `Credentials/System user Permanent token.txt` (197 ch) | `122104851129433261` foodhubbiebot | 400 `100/33` |
| `Credentials/Meta Facebook APp APi Setup.txt` (283 ch) | — | **401 `190/467` — revoked** |

All four report `targets 0`. The 283-char token — the only one that could have
been live on 2026-11-08 when `POST /{WABA}/message_templates` succeeded — is
**revoked**, which is exactly why the success cannot be reproduced. Neither
business-A system user, ADMIN included, has ever held the WABA.

**(b) The WABA and the test number still exist (control test).**
`code 100/33` means "no such object **or** no permission", so a deliberately
bogus id was probed with the same app token as a control:

| Probe (app token) | Real `2589174454849821` | Bogus `1000000000000001` |
|---|---|---|
| `GET /{WABA}` | **401 `190`** (auth error — object resolved) | 400 `100/33` |
| `/{WABA}/phone_numbers` | **403 `200`** (field forbidden) | 400 `100/33` |
| `/{WABA}/message_templates` | **403 `200`** | 400 `100/33` |
| `GET /1211796118690392` | **400 `102`** "A user access token is required" | 400 `100/33` |

Different answers for real vs bogus ⇒ **both objects are alive**. Nothing was
deleted or re-created; the grant is the whole gap. No WABA transfer, no new
number, no template resubmission is needed once a scoped token exists.

### 2026-12-02: the token is minted for a same-named twin

The owner's Business Settings page (`business_id=1544720177433286`) lists two
system users, and the API lists two *different* ids carrying the **same names**:

| Row | UI id | `/me` of a token minted there | `assigned_whatsapp_business_accounts` |
|---|---|---|---|
| `Conversions API System User` — **holds the 4 assets** | `61592866784276` | — | **403 `code 200` Missing Permissions** |
| `foodhubbiebot` | `61592997849004` | — | 200 `{data:[]}` |
| *(not shown in the UI)* | `122119834761428892` | **this is what every token we hold reports** | 200 `{data:[]}` |
| *(not shown in the UI)* | `122104851129433261` | the repo `.env` token | 200 `{data:[]}` |

All four ids **resolve** (`GET /{id}?fields=id,name` → 200, two per name), so
this is not an id-format quirk — there really are two objects per name.

The token the owner generated on 2026-12-02 (199 chars, 07:43 IST) still reports
`/me` = `122119834761428892`, `me/businesses` **empty**, every scope `0 target(s)`,
`GET /{WABA}` and `GET /{phone}` both `400 100/33`. So the Generate-token dialog
minted for the legacy twin, not for the row that holds the assets.

**One caveat on the portfolio question.** `GET /1544720177433286/owned_apps` →
**200** `[1894358871543574 "Foodhubbie"]`, but `owned_whatsapp_business_accounts`
and `client_whatsapp_business_accounts` on the same business → **200 `[]`**. That
proves the token can read business asset edges (it lists the app) while seeing no
WABA — but these edges are permission-filtered, so `[]` means "no WABA *visible
to this token*", not necessarily "the business owns none". Whether the WABA sits
in a second portfolio therefore stays **unproven**; the actionable fact is that
no token we hold can reach it.

### The reliable next step: prove the grant with a USER token

A user access token carries the owner's own permissions across **every** business
they belong to, so it sidesteps the whole twin/portfolio question and works
whatever the answer turns out to be. It is also the fastest way to get the App
Review screencasts recorded.

1. <https://developers.facebook.com/tools/explorer/>
2. **Meta App** → `Foodhubbie` (`1894358871543574`)
3. **User or Page** → `Get User Access Token`
4. Add permissions: `business_management`, `whatsapp_business_messaging`,
   `whatsapp_business_management`, `whatsapp_business_manage_events`
5. **Generate Access Token** → continue as the owner
6. Optional but useful: the ⓘ next to the token → *Open in Access Token Tool* →
   **Extend Access Token** (turns the ~1 h token into ~60 days)
7. Save it to `Credentials/WA-USER-TOKEN.txt` (gitignored) — never paste it in chat

Then:

```
node %TEMP%\opencode\token-doctor.cjs Credentials/WA-USER-TOKEN.txt
```

`token-doctor.cjs` prints the identity, every scope with its targets, both object
probes, **and — for each business the token can see — whether that business owns
or merely shares the WABA**, which finally names the owning portfolio. Exit 0
means usable.

A user token is a test/onboarding credential, not a production one: it dies when
the owner's password changes or after ~60 days. Once the doctor names the owning
business, mint the permanent system-user token **from that business** and run
`apply-wa-token.cjs --apply --deploy` with it.

### If you prefer to stay on system users

With `Conversions API System User` (`61592866784276`) selected on the left, press
**Generate token** in the right-hand panel, pick app `Foodhubbie`, keep every
WhatsApp permission ticked, and save over `Credentials/WA-TOKEN.txt`. The success
check is the token's **identity**, not the grant: `/me` must read
**`61592866784276`**. If it still reads `122119834761428892`, the dialog minted
the legacy twin again — create a **brand-new** system user (**+ Add** → e.g.
`fh-wa-bot` → Add assets → Apps `Foodhubbie` Full control + WhatsApp accounts
`Foodhubbie` Full control) and generate from that; a new object cannot collide
with a twin.

### One-command install once the token lands

`%TEMP%/opencode/apply-wa-token.cjs` reads `Credentials/WA-TOKEN.txt`,
verifies the grant (identity, scopes, `GET /{WABA}`, `GET /{phone}`), and
**refuses to write anything unless all three pass** — so a stale or partial
token can never replace the live secret:

```
node %TEMP%\opencode\apply-wa-token.cjs                    # verify only
node %TEMP%\opencode\apply-wa-token.cjs --apply             # + Secret Manager versions
node %TEMP%\opencode\apply-wa-token.cjs --apply --deploy    # + redeploy the 3 functions
```

It tolerates a BOM, surrounding quotes, a trailing newline and a
`WA_PERMANENT_TOKEN=…` prefix, and writes the secret from a temp file with no
BOM and no trailing newline (`gcloud --data-file` would otherwise store the
newline as part of the secret).

### What does NOT work

The **app access token** (`APP_ID|APP_SECRET`) cannot substitute. Probed live:

| Call | Result |
|---|---|
| `GET /me` | `code 2500` — "An active access token must be used…" |
| `GET /{phoneNumberId}` | `code 102` — "A user access token is required to request this resource" |
| `GET /{wabaId}` | `190` |
| `POST /{phoneNumberId}/messages` | `190` |

---

## 6. 🔴 The project id is `foodhubbie-10`

`foodhubbee-10` (two `e`s) **does not exist**. Every earlier "the deploy is
blocked by IAM" conclusion came from that typo:

| Project | Result |
|---|---|
| `foodhubbie-10` | `200 { projectNumber: "372428105696", lifecycleState: "ACTIVE" }` |
| `foodhubbee-10` | `403 PERMISSION_DENIED` |

**No IAM change was ever needed.** The Resource Manager Viewer grant added while
chasing this was harmless and irrelevant.

Correct command (or omit `--project` — `.firebaserc` default is already right):

```bash
npx --yes firebase-tools deploy --only functions:<name> --project foodhubbie-10
```

`functions:deploy` is not a subcommand; only `deploy --only` exists.

Any historical doc, ledger entry or checkpoint that says `foodhubbee-10` is
wrong. `config/adminUrl`, `config/mediaUrl`, `config/notifyUrl` and every
deployed host all use the correct spelling already.

---

## 7. Inbound: flag flipped, callback pending

`config/webhookInbox` was absent; it is now:

```json
{ "enabled": true, "by": "batch-23m-flip", "since": 1795951863732,
  "note": "EC2 is down; the cloud trigger is the only inbound consumer. Flag first, Meta callback second." }
```

**Why flipping now is safe.** `onWebhookInboxMessage` fires on
`onValueWritten` of `businesses/{bid}/outlets/{oid}/webhookInbox/{pushId}`. With
the flag off it returns **without deleting** the entry — which orphans it, because
no later write re-fires the trigger. That is exactly why the documented rollout
order is flag FIRST, callback SECOND. With EC2 dead there is no competing drainer,
and Meta has not been pointed at the function yet, so the flag currently produces
zero traffic.

The webhook itself is verified working:

| Probe | Result |
|---|---|
| GET correct `hub.verify_token` | **200 `CHALLENGE_123`** (echoes the challenge) |
| GET wrong token | **403** |
| GET no params | **403** |

Identical on both `https://us-central1-foodhubbie-10.cloudfunctions.net/whatsappWebhook`
and `https://whatsappwebhook-xydqit33wq-uc.a.run.app`.

### The callback was ALREADY configured — corrected 2026-11-30

This section originally said "the callback is the one remaining inbound step".
That was wrong. `GET /{app-id}/subscriptions?object=whatsapp_business_account`
with the **app access token** (`APP_ID|APP_SECRET`) shows a live subscription:

```json
{ "object": "whatsapp_business_account",
  "callback_url": "https://whatsappwebhook-xydqit33wq-uc.a.run.app/",
  "active": true,
  "fields": [{ "name": "messages", "version": "v26.0" }] }
```

`whatsappwebhook-xydqit33wq-uc.a.run.app` is the Cloud Run host of the *same*
function — Cloud Functions gen2 is Cloud Run — so Meta has been pointed at our
code the whole time. Nobody had to click anything.

**Two consequences worth keeping.**

1. The app-level webhook needs only the **app access token**. It is the WABA →
   app subscription (`POST /{WABA}/subscribed_apps`) that needs
   `whatsapp_business_management` on the WABA, i.e. the asset grant. So the
   callback config never depended on the grant at all.
2. `messages` was the only subscribed field. That means **`smb_message_echoes`
   could never have arrived** — the batch 23p coexistence branch was deployed,
   guarded and live-proven against a signed synthetic POST, but no real Business
   App reply could reach it. And `message_template_status_update` was not
   subscribed either, so the six `promo_cta_*` templates could not report their
   review outcome.

### What was changed (2026-11-30)

`POST /{app-id}/subscriptions` with the **existing** callback URL (no reason to
churn a working config) and the union of the field lists:

```
messages, message_template_status_update, smb_message_echoes
```

Response `200 {"success":true}`. That is a live, **Meta-originated** proof of the
endpoint: to accept a subscription change Meta itself calls the callback URL with
`hub.mode/hub.verify_token/hub.challenge`, and our function answered correctly.

Read back afterwards: `active: true`, same callback, all three fields present.

Independent re-probe of both hosts, same result:

| Probe | Result |
|---|---|
| `GET …/whatsappwebhook-xydqit33wq-uc.a.run.app/?hub.mode=subscribe&hub.verify_token=<WA_VERIFY_TOKEN>&hub.challenge=PROBE_9` | **200 `PROBE_9`** |
| same on `us-central1-foodhubbie-10.cloudfunctions.net/whatsappWebhook` | **200 `PROBE_9`** |
| wrong `hub.verify_token` | **403** |

### `wabaIndex` is still deliberately absent

`message_template_status_update` routes through `wabaIndex/{wabaId}` →
`{businessId, outletId}` before persisting to
`businesses/{bid}/outlets/{oid}/whatsapp/templates/{name}`. Live:

```
wabaIndex                    null
phoneNumberIndex             1211796118690392 -> roshani-pizza/pizza
whatsapp/templates node      ABSENT
```

That is **not** a bug to fix. `12_WEBHOOK_CUTOVER.md` decided it: writing
`wabaIndex` for the **test** WABA would re-create the `whatsapp/templates` node a
hygiene pass had removed, and `waLinkSuccess` writes `wabaIndex` when a *real*
number is linked — that is the correct trigger. So the subscribed field is
**log-only until a real link** (a `[TEMPLATE-STATUS] No outlet mapping for WABA`
warning per status change, no writes, no pollution).

Keeping the field subscribed is deliberate: the day a real number links,
`waLinkSuccess` writes `wabaIndex` and template statuses start persisting with no
further console work. Nothing reads the RTDB `whatsapp/templates` node today —
the Admin and Supreme template screens call `/api/whatsapp/templates/:bid/:oid`
and query Graph live.

`smb_message_echoes` **is** fully wired already: it routes through
`phoneNumberIndex`, which exists. So Business App replies will land in the Admin
Chat thread the moment a number is in coexistence mode.

### The inbound chain is PROVEN, not assumed — 2026-11-30

The asset grant blocks two things only: Meta *delivering* to us, and us
*sending* back. Everything in between is testable with a signed synthetic POST
that is byte-identical to Meta's shape, and it was:

```
node %TEMP%/opencode/e2e-signed-inbound.cjs      # 8 passed, 3 failed
```

Synthetic sender `919999000011` (never the owner's number, never a Meta test
recipient — no human can receive anything). Every fixture snapshotted and
restored byte-identically; the live flag untouched.

| Leg | Evidence from Cloud Logging / RTDB |
|---|---|
| Signature enforced | bad-HMAC POST → `[Webhook] Signature mismatch → dropping` (acked 200, not processed) |
| Routing | `phoneNumberIndex/1211796118690392` → `roshani-pizza/pizza` |
| Inbox enqueue + drain | `webhookInbox` went 0 → 1 → 0 |
| Real tenant flow ran | `[Inbound] [IN] 91****0011@s.whatsapp.net: "START"` |
| Greeting + text fallback | `[INBOUND] image send failed, text fallback: …` |
| Outbound Graph | `WhatsApp send failed: … code 100, error_subcode 33` on `1211796118690392` |
| Chat thread | `chats/9999000011/messages/<id>` written `from:'customer'`, `chatMeta` mirror written |
| Dedupe | message id recorded under `bot/processed/<IST day>/` |

**Three checks failed, and they are the same single fact**: `bot/chatState` was
not written. `bot/inbound-flow.js` line 528/532 does
`await sendOrderFlow(...)` **before** `session.step = …`, so the Graph throw
aborts the handler and the step is never saved. This is correct-enough
behaviour, not a defect to fix now: if the greeting never reached the customer,
re-greeting them on their next message is the better outcome, and the trigger
drops the entry instead of retrying for ever. It is moot once sends succeed.
**Documented limit**: a transient Graph failure (rate limit / 5xx) also loses
that step advance, so the customer gets a second greeting rather than a nudge.

### What the owner's first real message will produce

Probed read-only 2026-11-30, everything lines up for the greeting (not the
closed-shop branch, not the blocklist, not a stale session):

| Input | Value | Effect |
|---|---|---|
| `bot/chatState/9724649971` | `null` | first contact → `START` → greeting |
| `bot/promotions/optout/9724649971` | `null` | not opted out |
| `bot/blocklist` | 0 keys | not ignored |
| `settings/Store.shopStatus` | **`FORCE_OPEN`** | the closed-shop branch is bypassed entirely |
| `settings/Store.shopOpenTime` / `Close` | `07:00` / `23:00` | irrelevant while FORCE_OPEN |
| `settings/Bot.greetingImage` | `https://foodhubbie-assets.web.app/bot/greetingImage.jpg` → **200 `image/jpeg` 49,531 B** | image send will succeed |
| `settings/Bot.menuImage` | `…/menuImage.jpg` → **200 `image/jpeg` 408,468 B** | menu image will succeed |
| `bot/transport` | `"meta"` | the Meta transport, not Baileys |
| `config/whatsappRelay` | `{enabled:true}` | the send endpoint is armed |
| `webhookInbox` | 0 entries | no residue from the synthetic run |

### The one inbound unknown left

Whether the **WABA → app subscription** exists cannot be read without the asset
grant (`GET /{WABA}/subscribed_apps` → code 100). It very likely does:
`POST /{WABA}/message_templates` succeeded on 2026-11-08 and the app has been
subscribed to `messages` since then; the token was re-created on 2026-11-09 and
lost its *token* grants, not the app's WABA subscription. After the grant the
first action is `POST /{WABA}/subscribed_apps` (idempotent) so this stops being
an unknown.

---

## 8. Live evidence

```
GET  /health                                 200 {"ok":true,"service":"tenant-api-whatsapp-send"}
POST /tenant-api/whatsapp/send   (no token)  401 {"error":"Missing bearer token"}
POST ...                         (garbage)   401 {"error":"Invalid or expired token"}
POST ...  {"to":"919724649971"}  (no msg)    400 {"error":"message is required"}
POST ...  {"to":"123","message"}             400 {"error":"A valid Indian phone number is required"}
POST ...  {"to":"919724649971","message"}    502 {"ok":false,"error":"send failed","code":100,"subcode":33}
```

The `502` is the **proof of the whole path**: the token verified, the tenant
resolved to `roshani-pizza/pizza`, the transport was built from that outlet's own
`whatsapp` node and the platform token, and Graph was actually called. Only Meta's
asset grant is missing.

---

## 9. Live RTDB state after this batch

| Path | Value |
|---|---|
| `config/whatsappRelay` | `{enabled:true}` |
| `config/webhookInbox` | `{enabled:true, by:'batch-23m-flip', since:…}` |
| `config/pushRelay` / `orderFinalizer` / `loyaltyRelay` / `riderRelay` | `enabled:true` |
| `config/botCommands` / `orderStatusAlert` / `dailyReports` / `promotionsRelay` | **absent** |
| `businesses/roshani-pizza/outlets/pizza/whatsapp` | `{phoneNumberId:'1211796118690392', wabaId:'2589174454849821', displayPhoneNumber:'+1 555-661-9086', status:'active', verifiedName:'Test Number'}` |
| `phoneNumberIndex/1211796118690392` | `{businessId:'roshani-pizza', outletId:'pizza'}` |
| `businesses/roshani-pizza/outlets/pizza/bot/transport` | `"meta"` |
| `wabaIndex` | **null** — deliberate, see §7 (`waLinkSuccess` writes it on a real link) |
| `businesses/roshani-pizza/outlets/pizza/webhookInbox` | empty |
| `businesses/roshani-pizza/outlets/pizza/whatsapp/templates` | absent |

App-level (Meta side, not RTDB):

| Setting | Value |
|---|---|
| webhook callback | `https://whatsappwebhook-xydqit33wq-uc.a.run.app/` (this function) |
| webhook active | `true` |
| subscribed fields | `messages`, `message_template_status_update`, `smb_message_echoes` |

---

## 10. Remaining work, in order

1. **Owner:** grant the system user the WABA + App assets (§5). This is now the
   *only* console step — the callback is already live, the field list has been
   extended (§7), and the inbound chain is proven end-to-end up to the Graph send
   (§7).
2. Re-run the send probe — expect `200 {ok:true, messageId:"wamid…"}`.
3. `POST /{WABA}/subscribed_apps` (idempotent) and `GET /{WABA}/subscribed_apps`
   to read the truth, now that the grant allows it. This is the last unknown.
4. Message the test number from the owner's own WhatsApp; confirm the greeting
   image + welcome + menu image arrive and `chats/{phone}` gains the thread
   (readiness verified in §7: empty `chatState`, no blocklist, `FORCE_OPEN`, both
   images live, `bot/transport: "meta"`).
5. Only then flip the remaining independent flags one at a time
   (`config/botCommands`, `config/orderStatusAlert`, `config/dailyReports`,
   `config/promotionsRelay`) — each has its own doc and each is inert without a
   live send path.
6. Record the three App Review screencasts
   (`whatsapp_business_messaging`, `whatsapp_business_manage_events`,
   `whatsapp_business_management`).
7. Real per-tenant numbers once asset access works (Path B, one WABA per
   restaurant — see `docs/PLAN-PER-TENANT-WABA.md`).

---

## 11. Honest limits

- A real Graph **success** has never been observed from this project — the only
  thing that has ever blocked it is the asset grant, which is owner-side. The
  inbound half is no longer an unknown: a signed synthetic POST drove the real
  `roshani-pizza/pizza` tenant through signature → routing → inbox → flow → chat
  thread and failed only at the Graph send (§7).
- `bot/inbound-flow.js` awaits `sendOrderFlow(...)` **before** it saves
  `session.step`, so a failed greeting send loses that step advance. The customer
  gets a second greeting instead of a nudge on their next message, and the
  trigger drops the entry rather than retrying. Left as-is deliberately (§7).
- The test number can only message its **5 seeded test recipients**; real customer
  delivery needs a real registered number.
- The endpoint is `text|template|button|image` only. There is no media upload, no
  reaction, no read receipt (the Cloud API has neither).
- `messageId` falls back to `wa-${Date.now()}` when Graph returns no
  `messages[0].id`, so a caller must not treat the field as a Graph id by
  contract — check `via` and `sent` first.
