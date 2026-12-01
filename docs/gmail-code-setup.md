# Direct codes from the owner's Gmail

Status: prepared behind configuration; SMTP delivery has not been tested or enabled.
The live email-link bridge remains in use until the credential is configured and
the tested commit is deployed. No mailbox, domain, DNS or paid mail plan is required.

## Owner configuration

Google account: justina.pranckeviciene@gmail.com. Google requires 2-Step Verification
for application passwords. Create a dedicated application password named TARO at
https://myaccount.google.com/apppasswords . Do not use the normal account password.

In the existing TARO Vercel project's environment variables:

- `TAROT_EMAIL_MODE=gmail` (plain, Preview and Production)
- `GMAIL_SMTP_USER=justina.pranckeviciene@gmail.com` (plain, Preview and Production)
- `GMAIL_SMTP_APP_PASSWORD` (Sensitive, Preview and Production): owner enters the
  dedicated Google application password directly in Vercel, never in chat or git.

Do not copy, print, screenshot or log the credential. Account/credential creation
and the final secret entry require the owner. Never accept a normal Gmail password.

After entry, build a preview and run a real owner-requested code delivery test
through that preview. The owner enters the code in the requesting TARO window.
Only then merge/promote. Do not claim mocked SMTP tests verify Google delivery.

## Behavior

With all three settings present, the backend sends the eight-digit code directly
through smtp.gmail.com:465 using TLS, in plain text and HTML. Each request has a
unique subject and a new message ID; no References or In-Reply-To header is used.
No link must be clicked. Normal Gmail threading should not group unique subjects,
but no app can guarantee every receiving client's presentation.

Codes require the initiating window's encrypted cookie, expire in ten minutes,
lock after five wrong guesses and are claimed once with Blob CAS. SMTP failure
invalidates the pending code. Verified ownership creates an opaque, encrypted,
30-day session backed by a revocable private server record. Logout revokes it.
Provider and Gmail verification use the same canonical-email HMAC account key,
so historical free allowances and paid orders keep their existing ownership.

The Gmail account's sending limits apply across normal mail and TARO. Google's
personal-account help warns about more than 500 messages per day and possible
1–24 hour sending suspensions; this is not unlimited transactional mail. A Google
account password change revokes application passwords and requires reconfiguration.

## Validation

119 automated tests and typecheck pass; the Vercel build passes. SMTP acceptance,
rejection and cleanup are mocked, with no network mail sent. Tests cover code
ownership, attempts, expiry, replay, quota continuity, logout revocation, unique
subjects and text/HTML code visibility. Real SMTP delivery awaits the credential.
