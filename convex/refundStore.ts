import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import { getAuthenticatedUser, requireUserAccess } from "./lib/auth";

export const lookup = internalQuery({
  args: {
    payment: v.string(),
    session: v.optional(v.string()),
    invoice: v.optional(v.string()),
  },
  handler: async (ctx, { payment, session, invoice }) => {
    const orders = await ctx.db
      .query("full_order")
      .withIndex("by_payment_intent", (q) =>
        q.eq("stripe_payment_intent_id", payment),
      )
      .take(2);
    if (orders.length > 1) throw new Error("Ambiguous payment");
    if (orders[0]) return orders[0]._id;
    if (session)
      return (
        await ctx.db
          .query("full_order")
          .withIndex("by_stripe_order_id", (q) =>
            q.eq("stripe_order_id", session),
          )
          .unique()
      )?._id;
    if (invoice)
      return (
        await ctx.db
          .query("full_order")
          .withIndex("by_stripe_invoice", (q) =>
            q.eq("stripe_invoice_id", invoice),
          )
          .unique()
      )?._id;
    return null;
  },
});

/**
 * True when the order will never be fulfilled, so a refund of its payment is a
 * manual correction (duplicate, revoked or canceled payment) with nothing to sync.
 * Pending orders awaiting a delayed fulfillment event return false and retry.
 */
export const unfulfillable = internalQuery({
  args: { id: v.id("full_order") },
  handler: async (ctx, { id }) => {
    const order = await ctx.db.get(id);
    if (!order) return false;
    if (order.status === "fulfilled" || order.status === "refunded")
      return false;
    if (order.status === "canceled") return true;
    const items = order.account_items ?? [];
    if (!items.length) return false;
    for (const item of items) {
      const purchase = await ctx.db.get(item.account_purchase_id);
      if (
        !purchase ||
        !(
          purchase.duplicate_payment ||
          purchase.status === "expired" ||
          purchase.status === "revoked"
        )
      )
        return false;
    }
    return true;
  },
});

export const page = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { cursor }) => {
    const result = await ctx.db
      .query("full_order")
      .withIndex("by_status", (q) => q.eq("status", "fulfilled"))
      .paginate({ cursor, numItems: 20 });
    return {
      ...result,
      page: result.page
        .filter(
          (o) =>
            o.total_amount > 0 &&
            (o.stripe_order_id ||
              o.stripe_invoice_id ||
              o.stripe_payment_intent_id),
        )
        .map((o) => o._id),
    };
  },
});

export const details = internalQuery({
  args: { id: v.id("full_order"), for_issue: v.optional(v.boolean()) },
  handler: async (ctx, { id, for_issue }) => {
    const order = await ctx.db.get(id);
    if (
      !order ||
      !["fulfilled", "refunded"].includes(order.status ?? "") ||
      order.total_amount <= 0
    )
      throw new Error("Ineligible order");
    const owner = await ctx.db.get(order.user_id);
    if (!owner) throw new Error("Missing order owner");
    // Signed webhook and reconciliation jobs run without a user session.
    if (for_issue) requireUserAccess(await getAuthenticatedUser(ctx), owner);
    const customer = owner.stripe_id;
    if (!customer) throw new Error("Missing customer");
    return { order, customer };
  },
});

export const reserve = internalMutation({
  args: { id: v.id("full_order"), revision: v.number(), amount: v.number() },
  handler: async (ctx, { id, revision, amount }) => {
    const user = await getAuthenticatedUser(ctx);
    if (user.role !== "admin" && user.role !== "god")
      throw new Error("Global admin required");
    const o = await ctx.db.get(id);
    const now = Date.now();
    if (
      !o ||
      o.status !== "fulfilled" ||
      o.total_amount - (o.refunded_amount ?? 0) !== amount ||
      (o.refund_revision ?? 0) !== revision ||
      (o.refund_lock ?? 0) > now - 120000
    )
      throw new Error("Refresh the order");
    const owner = await ctx.db.get(o.user_id);
    if (!owner) throw new Error("Missing order owner");
    requireUserAccess(user, owner);
    await ctx.db.patch(id, { refund_lock: now, refund_revision: revision + 1 });
    return now;
  },
});

export const release = internalMutation({
  args: { id: v.id("full_order"), lock: v.number() },
  handler: async (ctx, { id, lock }) => {
    if ((await ctx.db.get(id))?.refund_lock === lock)
      await ctx.db.patch(id, { refund_lock: undefined });
  },
});

export const save = internalMutation({
  args: {
    id: v.id("full_order"),
    revision: v.number(),
    payment: v.string(),
    amount: v.number(),
    refund: v.optional(v.string()),
    status: v.optional(
      v.union(
        v.literal("pending"),
        v.literal("succeeded"),
        v.literal("failed"),
        v.literal("canceled"),
      ),
    ),
    date: v.optional(v.number()),
    reason: v.optional(v.string()),
    actor: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    const o = await ctx.db.get(a.id);
    if (
      !o ||
      (o.refund_revision ?? 0) !== a.revision ||
      (o.stripe_payment_intent_id &&
        o.stripe_payment_intent_id !== a.payment) ||
      (o.status !== "fulfilled" && o.status !== "refunded") ||
      a.amount < 0 ||
      a.amount > o.total_amount
    )
      throw new Error("Order changed during refund reconciliation");
    const actor = a.actor ? ctx.db.normalizeId("userTable", a.actor) : null;
    await ctx.db.patch(o._id, {
      stripe_payment_intent_id: a.payment,
      stripe_refund_id: a.refund,
      refund_status: a.status,
      refunded_amount: a.amount,
      refunded_at: a.date,
      refunded_by: actor ?? undefined,
      refund_reason: a.reason,
      refund_source: a.refund ? (actor ? "admin" : "stripe") : undefined,
      refund_revision: a.revision + 1,
      status: a.amount === o.total_amount ? "refunded" : "fulfilled",
      updated_date: Date.now(),
    });
  },
});
