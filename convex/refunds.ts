"use node";
import { v } from "convex/values";
import type Stripe from "stripe";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalAction, type ActionCtx } from "./_generated/server";
import { stripeClient } from "./lib/stripeBilling";

function objectId(value: string | { id?: string } | null | undefined) {
  return typeof value === "string" ? value : value?.id;
}

async function paymentFor(stripe: Stripe, o: Doc<"full_order">) {
  if (o.stripe_payment_intent_id) return o.stripe_payment_intent_id;
  if (o.stripe_order_id) {
    const session = await stripe.checkout.sessions.retrieve(o.stripe_order_id);
    return objectId(session.payment_intent);
  }
  if (o.stripe_invoice_id) {
    const payments = await stripe.invoicePayments.list({
      invoice: o.stripe_invoice_id,
      status: "paid",
      limit: 2,
    });
    if (payments.data.length !== 1)
      throw new Error("Invoice requires manual review");
    return objectId(payments.data[0]?.payment.payment_intent);
  }
}

async function inspect(
  ctx: ActionCtx,
  stripe: Stripe,
  id: Id<"full_order">,
  options: { expectedPayment?: string; forIssue?: boolean } = {},
) {
  const { order, customer } = await ctx.runQuery(internal.refundStore.details, {
    id,
    for_issue: options.forIssue,
  });
  const payment = await paymentFor(stripe, order);
  if (
    !payment ||
    (options.expectedPayment && options.expectedPayment !== payment)
  )
    throw new Error("Payment not linked");
  const intent = await stripe.paymentIntents.retrieve(payment);
  if (
    intent.status !== "succeeded" ||
    objectId(intent.customer) !== customer ||
    intent.currency !== "jpy" ||
    intent.amount_received !== order.total_amount
  )
    throw new Error("Order payment mismatch");
  const refunds: Stripe.Refund[] = [];
  for await (const refund of stripe.refunds.list({
    payment_intent: payment,
    limit: 100,
  }))
    refunds.push(refund);
  return { order, payment, refunds };
}

function refundStatus(
  refund?: Stripe.Refund,
): Doc<"full_order">["refund_status"] {
  if (!refund) return undefined;
  switch (refund.status) {
    case "succeeded":
    case "failed":
    case "canceled":
      return refund.status;
    default:
      return "pending";
  }
}

function summary({
  order,
  payment,
  refunds,
}: Awaited<ReturnType<typeof inspect>>) {
  const successful = refunds.filter((r) => r.status === "succeeded");
  const amount = successful.reduce((sum, r) => sum + r.amount, 0);
  const latest =
    refunds.find((r) => refundStatus(r) === "pending") ?? refunds[0];
  return {
    id: order._id,
    revision: order.refund_revision ?? 0,
    payment,
    amount,
    refund: latest?.id,
    status: refundStatus(latest),
    date: successful[0] ? successful[0].created * 1000 : undefined,
    reason: latest?.reason ?? undefined,
    actor:
      latest?.metadata?.raz_order === order._id
        ? latest.metadata.raz_admin
        : undefined,
  };
}

// Always reconcile against Stripe's current state, including on event replay.
export async function handleRefund(
  ctx: ActionCtx,
  stripe: Stripe,
  payment: string,
) {
  let id = await ctx.runQuery(internal.refundStore.lookup, { payment });
  if (!id) {
    const sessions = await stripe.checkout.sessions.list({
      payment_intent: payment,
      limit: 2,
    });
    if (sessions.data.length > 1) throw new Error("Ambiguous checkout");
    const session = sessions.data[0]?.id;
    if (session)
      id = await ctx.runQuery(internal.refundStore.lookup, {
        payment,
        session,
      });
    if (!id) {
      const invoices = await stripe.invoicePayments.list({
        payment: { type: "payment_intent", payment_intent: payment },
        status: "paid",
        limit: 2,
      });
      if (invoices.data.length > 1) throw new Error("Ambiguous invoice");
      const invoice = objectId(invoices.data[0]?.invoice);
      if (invoice) {
        id = await ctx.runQuery(internal.refundStore.lookup, {
          payment,
          invoice,
        });
        if (!id) throw new Error("Invoice order not yet available");
      }
    }
    if (
      !id &&
      (session ||
        (await stripe.paymentIntents.retrieve(payment)).metadata.order_id)
    )
      throw new Error("Order not yet available");
  }
  // Refunds of duplicate, revoked or canceled payments are acknowledged so
  // Stripe does not retry an event that can never be applied to an order.
  if (id && (await ctx.runQuery(internal.refundStore.unfulfillable, { id })))
    return;
  if (id) {
    const state = await inspect(ctx, stripe, id, { expectedPayment: payment });
    if (!state.refunds.length) throw new Error("Refund not yet visible");
    await ctx.runMutation(internal.refundStore.save, summary(state));
  }
}

export const issue = action({
  args: {
    id: v.id("full_order"),
    expected_amount: v.number(),
    reason: v.union(v.literal("requested_by_customer"), v.literal("duplicate")),
  },
  handler: async (ctx, { id, reason, expected_amount }): Promise<void> => {
    const user = await ctx.runQuery(internal.billingStore.payer, {});
    if (user.role !== "admin" && user.role !== "god")
      throw new Error("Global admin required");
    const stripe = stripeClient();
    const state = await inspect(ctx, stripe, id, { forIssue: true });
    const current = summary(state);
    const { order, payment, refunds } = state;
    if (order.status !== "fulfilled") throw new Error("Ineligible order");
    if (
      current.status === "pending" ||
      current.amount !== (order.refunded_amount ?? 0) ||
      current.amount >= order.total_amount
    ) {
      await ctx.runMutation(internal.refundStore.save, current);
      throw new Error("Refresh the order before refunding");
    }
    // The dialog amount is a precondition. Only the verified balance goes to Stripe.
    const amount = order.total_amount - current.amount;
    if (
      !Number.isSafeInteger(amount) ||
      amount <= 0 ||
      expected_amount !== amount
    )
      throw new Error("Refresh the order before refunding");
    const lock = await ctx.runMutation(internal.refundStore.reserve, {
      id,
      amount,
      revision: current.revision,
    });
    try {
      const refund = await stripe.refunds.create(
        {
          payment_intent: payment,
          amount,
          reason,
          metadata: { raz_order: id, raz_admin: user._id },
        },
        {
          idempotencyKey:
            "order-refund:" + id + ":" + (refunds[0]?.id ?? "first"),
        },
      );
      refunds.unshift(refund);
      try {
        await ctx.runMutation(internal.refundStore.save, {
          ...summary(state),
          revision: current.revision + 1,
        });
      } catch (error) {
        // A webhook may already have stored this refund during the Stripe call.
        const saved = await ctx.runQuery(internal.refundStore.details, { id });
        if (saved.order.stripe_refund_id !== refund.id) throw error;
      }
    } finally {
      await ctx.runMutation(internal.refundStore.release, { id, lock });
    }
  },
});

type Report = {
  cursor: string | null;
  results: { id: Id<"full_order">; refunded?: number; review?: boolean }[];
};
export const reconcile = internalAction({
  args: { cursor: v.optional(v.string()), apply: v.optional(v.boolean()) },
  handler: async (ctx, args): Promise<Report> => {
    const batch = await ctx.runQuery(internal.refundStore.page, {
      cursor: args.cursor ?? null,
    });
    const results: Report["results"] = [];
    const stripe = stripeClient();
    for (const id of batch.page) {
      try {
        const data = summary(await inspect(ctx, stripe, id));
        if (args.apply) await ctx.runMutation(internal.refundStore.save, data);
        results.push({ id, refunded: data.amount });
      } catch {
        results.push({ id, review: true });
      }
    }
    return { cursor: batch.isDone ? null : batch.continueCursor, results };
  },
});
