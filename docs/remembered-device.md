# Remembered verified device

After a verified sign-in (or the next validated request from an already signed-in
browser), the server remembers that device for up to 30 days. Closing/reopening
the page keeps the existing session. Explicit logout clears the active session
but retains remembered-device access; the signed-out screen offers one-click
"TĘSTI KAIP…" without another email code. It does not silently undo an explicit
logout on a background access request.

The profile and return screen both offer "Pamiršti paskyrą šiame įrenginyje".
That action clears browser credentials and revokes the private device record,
including replay of an old cookie. Shared-device users can remove remembered
access through this action.

Recognition requires a random 256-bit HttpOnly, Secure, SameSite=Lax device
cookie. An email string, the public visitor token, or another browser cannot
select an account. Provider credentials are encrypted in a private Blob record;
its path is HMAC-derived from the device secret. Every resume validates the live
issuer user, refreshes provider credentials if needed, and checks the account
still matches. CAS locks serialize resumes. Expired/revoked devices fail closed.

Free allowances remain under the same canonical verified-email account key.
Logout, resume, forgetting, and a fresh email verification never erase quotas.
Instagram/browser storage deletion can require another email verification; this
feature does not make cookies portable between browsers or devices.

Validation: 117 automated tests plus typecheck/build. Coverage includes repeated
logout/resume after all three free questions, paid fourth orders, guessing and
foreign cookies, issuer revocation/mismatch, expiry, refresh, parallel resumes,
forgetting and replay. Preview tests use a synthetic issuer with no real email,
AI or payments. Gmail SMTP delivery remains separate in draft PR #5 and requires
the owner credential; merge current main into that draft without rewriting its
history and integrate remembered access for its local sessions before activation.
