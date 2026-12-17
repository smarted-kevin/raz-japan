# Order refunds

Global admins and god users can refund the remaining paid amount on an order in the admin dashboard. Orders older than seven days show a warning. A refund leaves access, account purchases, subscription renewals and student records unchanged. Handle any cancellation or revocation separately.

## Rollout

1. Deploy Convex with the new optional order fields and payment index. No new environment variables are required.
2. Keep the existing signed Stripe endpoint at `/stripe/webhook` and enable `refund.created`, `refund.updated`, `refund.failed` and `charge.refunded` alongside existing events. Check both test and live endpoint configurations.
3. Deploy the web app. In Stripe test mode, pay for an order and refund it from the admin detail page. Verify the Stripe amount, one refund, the Refunded filter and the original order total.
4. On a separate test order, issue a partial Stripe Dashboard refund. Verify the partial status and the remaining amount in the confirmation dialog. Refund the rest and replay the earlier webhook. Confirm that the order stays refunded and access is unchanged. Repeat for a renewal invoice.

The server verifies the JPY payment, original amount and Stripe customer. It counts successful refunds only. Pending refunds block new requests. Payments without a unique supported payment link require manual review. Stripe in the refund details means the refund has no application admin attribution.

## Historical reconciliation

Run the internal Convex action against the intended deployment. It inspects up to 20 fulfilled orders per page, skips non-Stripe orders and never creates a Stripe refund.

```sh
pnpm exec convex run refunds:reconcile '{}'
pnpm exec convex run refunds:reconcile '{"cursor":"NEXT_CURSOR"}'
```

Pass the returned cursor until it is null. Review the order IDs and amounts. Investigate entries with `review: true` in Stripe before applying. Check customer ownership, payment amount, multiple invoice payments and transient API errors.

With approval, start again at the first page with `{"apply":true}` and include `"apply":true` with every subsequent cursor from that run. This saves payment links and current refund details for verified orders. Review entries are skipped. Use the production deployment flag only with explicit production approval.
