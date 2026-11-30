# TARO pay per question

Scope: JustinaPrn / mom-justina-taro only. No Soliaris or year-code site changes.

Implemented:
- Three lifetime server-enforced free entitlements per signed HttpOnly cookie, signed browser-storage recovery identifier and hashed IP. Resetting a cookie on the same network, or switching network with the same cookie, does not reset the allowance. Concurrent requests use private Blob compare-and-swap writes.
- A new browser AND a new network cannot be reliably identified as the same person without verified account authentication. Shared networks may share the three free questions. This is a deliberate current limitation, not an identity guarantee.
- Each immutable question/cards order is cookie-bound. Payment Link client_reference_id is an opaque server-derived 256-bit order id; no question text is transmitted in Stripe URLs.
- Stripe signed webhook is the only payment authorization path. Require the exact TARO Payment Link, payment mode, paid status, EUR 499 cents total, and matching live/test mode. Soliaris/year payments ignored.
- Global per-session payment lock plus per-order CAS execution gate prevents payment replay and concurrent duplicate fulfillment. Cache the final reading in private Blob so reloading does not call AI again.
- Both checkout.session.completed and checkout.session.async_payment_succeeded supported. Unpaid events never fulfill. Failed generation preserves paid entitlement, with up to three explicit attempts. A crashed worker can resume after the 240-second lock outlives the 180-second function duration; retries are capped and a successfully stored reading never regenerates.
- Existing direct interpretation server function is closed so callers cannot bypass commerce.
- Production and preview commerce records, cookies and webhook secrets are isolated. Preview namespaces are isolated by a QA run UUID and require TAROT_QA=true; uses a visibly marked mock interpretation and does not expose a live checkout link.
- Existing 35 EUR budget, historical spending and unknown request holds remain intact. New completions record actual token counts and use the existing conservative FX/tax ceiling with the standard $10 input / $50 output rates. These EUR figures remain estimates, not Stripe revenue or exact OpenAI invoices. Incomplete/failed response events with usage are now also settled.

Required before production promotion:
1. Stripe write permissions for the SOLIARIS IR METAI account.
2. The TARO price currently uses exclusive tax: replace just the TARO link's line item with a 499-cent inclusive price so total remains 4.99 EUR. Preserve its current managed-payments and tax setup. Do not edit the other links.
3. Create a signed webhook at https://mom-justina-taro.vercel.app/api/tarot/webhook and place its secret in production TAROT_STRIPE_WEBHOOK_SECRET. Set a separate production TAROT_IDENTITY_SECRET.
4. Redirect only the TARO Payment Link after_completion to https://mom-justina-taro.vercel.app/?payment=return. The cookie and locally saved order, not the return query string, determine access.
5. Pass preview HTTP, signature, quota, replay, restore and browser QA before production promotion. Never run paid live AI canaries for this change.

Tests: core.test.ts covers parallel limits, cookie/network reset, immutable inputs, pending/wrong/foreign payments, asynchronous success, replay, signature tampering/expiry, cached result and failed-AI entitlement retention.
