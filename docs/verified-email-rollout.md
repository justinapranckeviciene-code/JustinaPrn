# Verified email allowance rollout

Status: cross-browser email-link correction deployed. Real delivery was observed by the owner; the corrected complete user round-trip still requires owner verification.

The current Vercel site remains the frontend and Blob remains the commerce and AI
budget store. The existing TARO Lovable project supplies only managed email auth.
No Stripe payment, AI prompt/model, historical wallet, domain or other site changes.

## Required provider setting

In the existing TARO Lovable project, More → Users → Auth settings → Advanced:

- Site URL: `https://mom-justina-taro.vercel.app`
- Allowed redirect: `https://mom-justina-taro.vercel.app/**`
- For a preview email test also add that exact preview origin with `/**`.

Email is enabled, auto-confirm is off. Default generic emails use magic links.
Do not enable auto-confirm: that would defeat verified account quotas.

## Vercel environment

- `TAROT_ACCOUNT_AUTH=true` activates the new HTTP boundary and email UI.
- `TAROT_AUTH_URL`: managed backend public URL from the existing TARO project.
- `TAROT_AUTH_PUBLIC_KEY`: public publishable key, not a service-role key.
- Keep `TAROT_IDENTITY_SECRET`, Stripe hook and Blob credentials unchanged.
- Preview must keep `TAROT_QA=true`; it never calls OpenAI or offers real payments.

Enable on preview first. Test delivery and cross-browser PKCE callback with the
owner. Then activate in production and deploy the reviewed commit. Never claim
mail delivery tested based on a mocked provider. Authentication rate/delivery
limits are controlled by the managed provider and still need live confirmation.

## Behavior

Every new order requires an issuer-validated, confirmed, nonanonymous email.
Encrypted HttpOnly cookies persist and refresh the provider session. PKCE verifiers are encrypted in one-use server flows. Each email link can open
in a different browser; callback verifies the requested email and stages the
session without signing in. The recipient explicitly confirms their full email
with a same-origin, CSRF-protected form before session activation. Flow and
confirmation claims use CAS to prevent concurrent reuse. Old anonymous usage
is carried from the initiating browser even if the callback opens elsewhere. Missing/forged/revoked sessions fail closed.

Lifetime quota is keyed by HMAC of canonical verified email, independent of
visitor cookie, IP, day and provider account UUID. Gmail dots, +tags and
googlemail aliases map to the same quota. Other email providers retain exact
addresses. A person controlling multiple independent inboxes can still create
multiple accounts; this is a per-verified-address limit, not proof of one person.

Existing visitor usage is carried forward without resetting the account. IP is
used only for rate limiting when account auth is enabled. Existing saved browser
orders, paid entitlements and cached answers remain accessible to that browser.
There is no way to retroactively link a lost anonymous visitor identity to an
email with certainty.

## Validation

101 automated tests cover quota races, day/network/browser changes, shared-IP
accounts, migration, issuer verification, encrypted cookies, refresh, PKCE email
binding, cross-browser callbacks, confirmation CSRF and replay, HTTP anonymous rejection, foreign-order denial and legacy paid access,
plus the existing payment replay and AI-budget tests. Typecheck and Vercel build
pass. No paid AI test requests or live payments were made.

Native form confirmation uses Referrer-Policy: same-origin. no-referrer forces Origin: null on native POST navigation and must not be used on this HTML form. The strict Origin and CSRF checks remain enabled. A preview-only form-origin fixture exercises this browser behavior without auth, email or AI calls.
