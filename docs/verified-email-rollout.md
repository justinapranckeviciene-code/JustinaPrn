# Verified email allowance rollout

Status: original email sign-in was confirmed by the owner. Instagram code completion is added so the initiating in-app window receives the session. The new flow uses the existing email link; the code appears on the verified landing page, not inside the email.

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
Encrypted HttpOnly cookies persist and refresh the provider session. PKCE verifiers
are encrypted in one-use server flows. Each email link can open in another browser.
After issuer verification, that browser displays an eight-digit one-time code.
The user copies it back into the original TARO window (including Instagram).

The original window has an independent encrypted initiator cookie. Both that
cookie and the displayed code are required to complete sign-in. Merely verifying
the email never releases a session to a polling initiator. Codes expire after
10 minutes, lock after five wrong guesses, and are claimed atomically once. The
session is issued only in the window that submits the code. Stored temporary
tokens are encrypted and cleared after the claim. Legacy anonymous usage is
carried to the verified account without a reset.

The code page has a nonce-protected copy button. Neither the API nor logs expose
the code to the initiating window; there is no automatic login polling. The UI
states clearly that the code appears after clicking the email link. Old staged
confirmation forms remain compatible for unexpired pre-rollout links.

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

109 automated tests cover quota races, day/network/browser changes, shared-IP
accounts, migration, issuer verification, encrypted cookies, refresh, PKCE email
binding, cross-browser callbacks, initiator binding, code expiry/guess caps/replay, confirmation CSRF and replay, HTTP anonymous rejection, foreign-order denial and legacy paid access,
plus the existing payment replay and AI-budget tests. Typecheck and Vercel build
pass. No paid AI test requests or live payments were made.

Native form confirmation uses Referrer-Policy: same-origin. no-referrer forces Origin: null on native POST navigation and must not be used on this HTML form. The strict Origin and CSRF checks remain enabled. A preview-only form-origin fixture exercises this browser behavior without auth, email or AI calls.

## Synthetic browser testing

`TAROT_QA_AUTH_MOCK=true` is set temporarily for the isolated Instagram-fix preview build, together
with `TAROT_QA=true` and a separate `TAROT_QA_NAMESPACE`, then disabled for future builds. Production unconditionally
ignores the auth mock flag. The synthetic issuer accepts only qa@taro.invalid;
its fixed demo code is 12345678, and it never sends email or calls the real issuer.
`/api/tarot/qa/login` starts that fixture and `/api/tarot/qa/email` displays the
simulated email. Both routes return 404 in production. Preview AI is already
mocked and real payments are suppressed. These fixtures verify browser UI and
cookies; they are not evidence of real email delivery or Instagram storage policy.

Instagram may discard in-app storage between visits. Reauthentication can still
be required then, but the verified-email lifetime allowance does not reset.
