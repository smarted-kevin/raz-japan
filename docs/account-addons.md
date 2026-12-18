# Account add-ons (REM Starter)

REM Starter is a one-time purchase owned by the **member account**, not by a
student. It never renews, does not use a student's monthly add-on slot, and is
unaffected by student removal, reassignment, or annual expiry.

## Rules

- Billing model `account_one_time`. Only one account add-on can be active at a
  time, because member content is keyed to REM Starter. Account add-ons have no
  parent course and can't be used for classrooms, activation codes, or as
  annual parents.
- To buy, the member account must be active and own at least one student with
  `status: "active"` and a future `expiry_date` on an annual course.
- Each account can buy it once. Repeated clicks resume the same pending
  checkout. A second paid session for an add-on the account already owns is
  never granted. The duplicate marker survives clearing the review alert and
  revoking the original purchase, so replayed events cannot restore access.
- Access lasts for life while the account is active. Setting a user to
  `inactive` suspends access, and an administrator revocation (for example after
  a manual Stripe refund) removes it.
- Monthly products can bundle the add-on with `includes_course_id`. This is set
  on the Courses admin page under "Includes account add-on". Members with live
  paid access to a bundling subscription see the Starter content while
  subscribed, even when standalone Starter sales have stopped.

## Data

- `account_purchase`: the source of truth for the entitlement. Its statuses are
  `reserved` → `open` → `paid`, plus `expired` and `revoked`. Rows keep
  snapshots of the name, Stripe price, and amount, along with an audit trail of
  who revoked access, when, and why.
- `full_order`: `order_kind: "account"` and `account_items`. These orders have
  no `student_order` rows. Order history, receipts, admin orders, and the
  payment confirmation email display the account items.
- `course.includes_course_id`: optional bundle link on monthly products.

All schema changes are additive and optional. No backfill is required.

## Payment flow

1. `accountCheckout.createAccountCheckout({ course_id })` reads the price from
   the course and Stripe (an active, non-recurring JPY price matching
   `course.price`), reserves the purchase and order, then creates a Checkout
   session with `mode: "payment"`, quantity 1, `account_purchase_id` metadata,
   and idempotency key `account-checkout:<id>`.
2. The `/stripe/webhook` route sends sessions with `account_purchase_id` to
   `applyAccountSession` before the annual handling. The fulfilment step checks
   the session, customer, amount, and currency. It is idempotent and schedules
   the confirmation email, the order notification, and the `payment_confirmed`
   analytics event (`checkout_type: "account"`).
3. `accountCheckout.reconcile` runs hourly. It recovers missed payments, closes
   stale sessions, and releases abandoned reservations. Unresolved rows appear
   in the admin "Needs attention" panel and on the member's admin page.

The browser redirect to `/dashboard/members/rem-starter?purchase=<id>` never
grants access. The page waits until the verified webhook has been processed.

## Deployment

Production deployment, Stripe configuration, and data changes require explicit
authorization.

1. Deploy the Convex schema and functions with `ACCOUNT_ADDONS_ENABLED` unset or
   `false`. Then deploy the Next.js app.
2. Set these on the Convex deployment (not in `.env.local` or `src/env.js`):
   - `ACCOUNT_ADDONS_ENABLED=true` once accepted
   - `REM_STARTER_CHILD_VIDEO_URL`, `REM_STARTER_PARENT_VIDEO_URL`,
     `REM_STARTER_GUIDE_URL` (HTTPS only; returned only to entitled members)
   No new Stripe webhook events are needed (`checkout.session.completed` and
   `checkout.session.expired` are already enabled).
3. Replace the existing monthly REM Starter product, which has no purchases:
   rename it (course names are unique), stop its sales, then create
   "REM Starter" as **Account add-on · One-time payment** on the Courses page.
   This provisions a one-time JPY Stripe price. Billing models are never
   converted in place.
4. On REM Standard and REM Plus, set "Includes account add-on" to REM Starter.
5. Sandbox acceptance should cover: purchase as an eligible member,
   ineligible-member messaging, cancel and resume, expiry after 60 minutes,
   duplicate and reordered webhooks, receipt and email, revoke, bundled access,
   and English and Japanese at mobile and desktop widths.

## Regression checks

```powershell
node --test scripts/account-addon.test.mjs scripts/payment-confirmation-email.test.mjs scripts/subscription-billing.test.mjs
pnpm check
pnpm test
pnpm build
```
