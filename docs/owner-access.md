# Verified owner access

`TAROT_OWNER_EMAIL` is a server-only configured verified email, canonicalized using
the existing account rules. Anonymous requests, typed addresses, forged cookies,
and client owner flags cannot select this role. The production configured account
is separate from the synthetic preview account.

Owner readings receive an explicit server-persisted `ownerAccess` entitlement.
They do not require Stripe payment or consume/reset the three historical free
questions. An existing unpaid saved order is promoted only for that same verified
account; foreign/legacy-browser/paid orders are not promoted. Fulfillment still
caches one result per order, and all AI generation keeps the existing guarded
wallet, usage accounting and monthly budget. Only the commerce network request
ceiling is skipped for the verified owner.

The UI displays “Savininkės prieiga · be apmokėjimo” and the normal interpretation
button. Public users retain three free readings and EUR4.99 per extra question.
Changing/removing the configured email requires a new deployment for future owner
grants; already fulfilled results remain available to their owning account.

Validation: 126 tests, typecheck/build; tests cover verified identity vs client
claims, ordinary account quotas, preserved owner quota history, more than 20
owner orders, cached fulfillment, and saved unpaid order recovery. Preview uses
only a synthetic issuer/reading and never sends real emails, AI calls or payments.
