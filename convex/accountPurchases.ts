import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import {
  adminMutation,
  adminQuery,
  authedQuery,
  getAuthenticatedUser,
  requireUserAccess,
} from "./lib/auth";
import {
  accountEntitlement,
  hasActiveAnnualStudent,
  isAccountProduct,
  validatePrice,
} from "./lib/billing";
import { generateOrderNumber } from "./mutations/full_order";
import {
  clearPaymentAttribution,
  paymentAnalyticsContext,
  savePaymentAttribution,
  schedulePaymentConfirmed,
} from "./lib/paymentAnalytics";

/** Reservation lifetime before a Stripe session exists. */
const RESERVATION_MS = 2 * 60 * 60 * 1000;

export function accountAddonsEnabled() {
  return process.env.ACCOUNT_ADDONS_ENABLED === "true";
}

function purchasable(course: Doc<"course"> | null): course is Doc<"course"> {
  return (
    !!course &&
    isAccountProduct(course) &&
    course.status === "active" &&
    course.provisioning_state === "ready" &&
    !!course.stripe_price_id
  );
}

async function userPurchases(
  ctx: Pick<QueryCtx, "db">,
  userId: Id<"userTable">,
  courseId: Id<"course">,
) {
  return ctx.db
    .query("account_purchase")
    .withIndex("by_user_course", (q) =>
      q.eq("user_id", userId).eq("course_id", courseId),
    )
    .collect();
}

const pending = (p: Doc<"account_purchase">) =>
  p.status === "reserved" || p.status === "open";

async function activeAccountProduct(ctx: Pick<QueryCtx, "db">) {
  return (await ctx.db.query("course").collect()).find(
    (c) => isAccountProduct(c) && c.status === "active",
  );
}

/**
 * Validates eligibility and reserves one purchase plus its order. Reuses a
 * pending purchase so repeated clicks never create a second payment.
 */
export const reserve = internalMutation({
  args: {
    course_id: v.id("course"),
    stripe_price_id: v.string(),
    amount: v.number(),
    analytics: v.optional(paymentAnalyticsContext),
  },
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    if (!accountAddonsEnabled())
      throw new Error("Account add-on purchases are disabled");
    const course = await ctx.db.get(args.course_id);
    if (
      !purchasable(course) ||
      course.stripe_price_id !== args.stripe_price_id ||
      course.price !== args.amount
    )
      throw new Error("Account add-on unavailable");
    validatePrice(args.amount);
    if (user.status === "inactive") throw new Error("Account is inactive");
    if (!(await hasActiveAnnualStudent(ctx, user._id)))
      throw new Error("An active annual Raz-Japan enrollment is required");
    const purchases = await userPurchases(ctx, user._id, course._id);
    if (purchases.some((p) => p.status === "paid"))
      throw new Error("Already purchased");
    const now = Date.now();
    const existing = purchases.find(pending);
    if (existing) {
      await savePaymentAttribution(ctx, existing.order_id, args.analytics);
      return existing;
    }
    const orderNumber = await generateOrderNumber(ctx);
    const orderId = await ctx.db.insert("full_order", {
      user_id: user._id,
      total_amount: args.amount,
      currency: "jpy",
      status: "created",
      order_kind: "account",
      updated_date: now,
      order_number: orderNumber,
    });
    const id = await ctx.db.insert("account_purchase", {
      user_id: user._id,
      course_id: course._id,
      course_name: course.course_name,
      stripe_price_id: args.stripe_price_id,
      amount: args.amount,
      order_id: orderId,
      status: "reserved",
      created_at: now,
      expires_at: now + RESERVATION_MS,
    });
    await ctx.db.patch(orderId, {
      account_items: [
        {
          account_purchase_id: id,
          course_id: course._id,
          course_name: course.course_name,
          stripe_price_id: args.stripe_price_id,
          amount: args.amount,
        },
      ],
    });
    await savePaymentAttribution(ctx, orderId, args.analytics);
    return (await ctx.db.get(id))!;
  },
});

export const get = internalQuery({
  args: { id: v.id("account_purchase") },
  handler: async (ctx, args) => {
    const purchase = await ctx.db.get(args.id);
    if (!purchase) return null;
    const order = await ctx.db.get(purchase.order_id);
    return { ...purchase, order_number: order?.order_number };
  },
});

export const saveSession = internalMutation({
  args: {
    id: v.id("account_purchase"),
    session_id: v.string(),
    expires_at: v.number(),
  },
  handler: async (ctx, args) => {
    const purchase = await ctx.db.get(args.id);
    if (!purchase) throw new Error("Purchase missing");
    if (
      purchase.stripe_session_id &&
      purchase.stripe_session_id !== args.session_id
    )
      throw new Error("Purchase session mismatch");
    if (!pending(purchase)) return;
    await ctx.db.patch(purchase._id, {
      stripe_session_id: args.session_id,
      status: "open",
      expires_at: args.expires_at,
    });
    await ctx.db.patch(purchase.order_id, {
      stripe_order_id: args.session_id,
      status: "pending",
      updated_date: Date.now(),
    });
  },
});

async function cancelOrder(
  ctx: MutationCtx,
  purchase: Doc<"account_purchase">,
) {
  const order = await ctx.db.get(purchase.order_id);
  if (order && order.status !== "fulfilled" && order.status !== "refunded")
    await ctx.db.patch(order._id, {
      status: "canceled",
      updated_date: Date.now(),
    });
  await clearPaymentAttribution(ctx, purchase.order_id);
}

/** Releases an unpaid reservation whose Stripe session expired or never existed. */
export const expire = internalMutation({
  args: { id: v.id("account_purchase"), session_id: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const purchase = await ctx.db.get(args.id);
    if (!purchase || !pending(purchase)) return;
    if (
      args.session_id &&
      purchase.stripe_session_id &&
      purchase.stripe_session_id !== args.session_id
    )
      throw new Error("Purchase session mismatch");
    await cancelOrder(ctx, purchase);
    await ctx.db.patch(purchase._id, { status: "expired", error: undefined });
  },
});

/** Grants the entitlement from a verified, paid Stripe Checkout session. */
export const fulfill = internalMutation({
  args: {
    id: v.id("account_purchase"),
    session_id: v.string(),
    customer_id: v.string(),
    amount: v.number(),
    currency: v.string(),
    payment_intent_id: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<Id<"full_order"> | null> => {
    const purchase = await ctx.db.get(args.id);
    if (!purchase) throw new Error("Purchase missing");
    if (
      purchase.stripe_session_id &&
      purchase.stripe_session_id !== args.session_id
    )
      throw new Error("Purchase session mismatch");
    const user = await ctx.db.get(purchase.user_id);
    if (
      !user ||
      user.stripe_id !== args.customer_id ||
      purchase.amount !== args.amount ||
      args.currency !== "jpy"
    )
      throw new Error("Account add-on payment mismatch");
    if (purchase.status === "paid") return null;
    const now = Date.now();
    if (purchase.status === "revoked") {
      await ctx.db.patch(purchase._id, {
        error: "Payment received for a revoked purchase; review refund",
      });
      return null;
    }
    const others = await userPurchases(
      ctx,
      purchase.user_id,
      purchase.course_id,
    );
    if (others.some((p) => p._id !== purchase._id && p.status === "paid")) {
      // Never grant twice; an administrator must refund the duplicate payment.
      await ctx.db.patch(purchase._id, {
        status: "expired",
        stripe_session_id: args.session_id,
        stripe_payment_intent_id: args.payment_intent_id,
        error: "Duplicate payment for an owned add-on; review refund",
      });
      return null;
    }
    await ctx.db.patch(purchase._id, {
      status: "paid",
      paid_at: now,
      stripe_session_id: args.session_id,
      stripe_payment_intent_id: args.payment_intent_id,
      error: undefined,
    });
    await ctx.db.patch(purchase.order_id, {
      status: "fulfilled",
      stripe_payment_intent_id: args.payment_intent_id,
      stripe_order_id: args.session_id,
      updated_date: now,
    });
    const order = (await ctx.db.get(purchase.order_id))!;
    await schedulePaymentConfirmed(
      ctx,
      order._id,
      order._id,
      "account",
      purchase.amount,
      now,
    );
    await ctx.scheduler.runAfter(0, internal.email.sendOrderNotificationEmail, {
      order_id: order._id,
    });
    if (order.order_number)
      await ctx.scheduler.runAfter(
        0,
        internal.email.sendPaymentConfirmationEmail,
        {
          userId: order.user_id,
          orderNumber: order.order_number,
          totalAmount: order.total_amount,
        },
      );
    return order._id;
  },
});

export const recordError = internalMutation({
  args: { id: v.id("account_purchase"), error: v.string() },
  handler: async (ctx, args) => {
    const purchase = await ctx.db.get(args.id);
    if (purchase) await ctx.db.patch(purchase._id, { error: args.error });
  },
});

/** Pending reservations past their deadline, for hourly reconciliation. */
export const due = internalQuery({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    return [
      ...(await ctx.db
        .query("account_purchase")
        .withIndex("by_status_expiry", (q) =>
          q.eq("status", "reserved").lte("expires_at", now),
        )
        .take(50)),
      ...(await ctx.db
        .query("account_purchase")
        .withIndex("by_status_expiry", (q) =>
          q.eq("status", "open").lte("expires_at", now),
        )
        .take(50)),
    ];
  },
});

export const revoke = adminMutation({
  args: { id: v.id("account_purchase"), reason: v.string() },
  handler: async (ctx, args) => {
    if (ctx.user.role !== "admin" && ctx.user.role !== "god")
      throw new Error("Global admin access required");
    const reason = args.reason.trim();
    if (!reason || reason.length > 500) throw new Error("Reason required");
    const purchase = await ctx.db.get(args.id);
    if (!purchase || purchase.status !== "paid")
      throw new Error("Only paid purchases can be revoked");
    const owner = await ctx.db.get(purchase.user_id);
    if (!owner) throw new Error("Purchase owner missing");
    requireUserAccess(ctx.user, owner);
    await ctx.db.patch(purchase._id, {
      status: "revoked",
      revoked_at: Date.now(),
      revoked_by: ctx.user._id,
      revoke_reason: reason,
    });
  },
});

/** Marks a reviewed issue (e.g. a refunded duplicate payment) as resolved. */
export const clearError = adminMutation({
  args: { id: v.id("account_purchase") },
  handler: async (ctx, args) => {
    if (ctx.user.role !== "admin" && ctx.user.role !== "god")
      throw new Error("Global admin access required");
    const purchase = await ctx.db.get(args.id);
    if (!purchase) throw new Error("Purchase missing");
    if (purchase.status === "reserved" || purchase.status === "open")
      throw new Error("Pending checkouts resolve through reconciliation");
    await ctx.db.patch(purchase._id, { error: undefined });
  },
});

type MemberState =
  | "disabled"
  | "unavailable"
  | "purchased"
  | "bundled"
  | "pending"
  | "annual_required"
  | "inactive"
  | "purchasable";

/** The member's REM Starter state; never exposes other members' data. */
export const memberAccountAddon = authedQuery({
  args: {},
  handler: async (ctx) => {
    const course = await activeAccountProduct(ctx);
    const owned = (
      await ctx.db
        .query("account_purchase")
        .withIndex("by_user", (q) => q.eq("user_id", ctx.user._id))
        .collect()
    ).filter((p) => p.status === "paid");
    // Former products keep working for members who already paid for them.
    const ownedCourseId = owned[0]?.course_id;
    const entitlementCourseId = ownedCourseId ?? course?._id;
    const entitlement = entitlementCourseId
      ? await accountEntitlement(ctx, ctx.user, entitlementCourseId)
      : null;
    const purchases = course
      ? await userPurchases(ctx, ctx.user._id, course._id)
      : [];
    const state: MemberState = entitlement
      ? entitlement
      : ctx.user.status === "inactive"
        ? "inactive"
        : !accountAddonsEnabled()
          ? "disabled"
          : !purchasable(course ?? null)
            ? "unavailable"
            : purchases.some(pending)
              ? "pending"
              : !(await hasActiveAnnualStudent(ctx, ctx.user._id))
                ? "annual_required"
                : "purchasable";
    return {
      state,
      course: course
        ? {
            _id: course._id,
            course_name: course.course_name,
            price: course.price,
          }
        : null,
      pending: purchases.find(pending)?._id,
    };
  },
});

/** Content links are server-held and only returned to entitled members. */
export const memberAccountAddonContent = authedQuery({
  args: {},
  handler: async (ctx) => {
    const courseIds = new Set<Id<"course">>();
    const course = await activeAccountProduct(ctx);
    if (course) courseIds.add(course._id);
    for (const p of await ctx.db
      .query("account_purchase")
      .withIndex("by_user", (q) => q.eq("user_id", ctx.user._id))
      .collect())
      if (p.status === "paid") courseIds.add(p.course_id);
    let entitled = false;
    for (const id of courseIds)
      if (await accountEntitlement(ctx, ctx.user, id)) entitled = true;
    if (!entitled) return null;
    const url = (name: string) => {
      const value = process.env[name]?.trim();
      return value && /^https:\/\//.test(value) ? value : undefined;
    };
    return {
      child_video_url: url("REM_STARTER_CHILD_VIDEO_URL"),
      parent_video_url: url("REM_STARTER_PARENT_VIDEO_URL"),
      guide_url: url("REM_STARTER_GUIDE_URL"),
    };
  },
});

/** Owner-only status for the post-checkout page; redirects never grant access. */
export const purchaseStatus = authedQuery({
  args: { id: v.id("account_purchase") },
  handler: async (ctx, args) => {
    const purchase = await ctx.db.get(args.id);
    if (!purchase || purchase.user_id !== ctx.user._id) return null;
    return { status: purchase.status, course_name: purchase.course_name };
  },
});

export const userAccountPurchases = adminQuery({
  args: { user_id: v.id("userTable") },
  handler: async (ctx, args) => {
    const owner = await ctx.db.get(args.user_id);
    if (!owner) return [];
    requireUserAccess(ctx.user, owner);
    const rows = await ctx.db
      .query("account_purchase")
      .withIndex("by_user", (q) => q.eq("user_id", args.user_id))
      .collect();
    return Promise.all(
      rows
        .filter((row) => row.status !== "expired" || row.error)
        .sort((a, b) => b.created_at - a.created_at)
        .map(async (row) => ({
          _id: row._id,
          course_name: row.course_name,
          amount: row.amount,
          status: row.status,
          paid_at: row.paid_at,
          revoked_at: row.revoked_at,
          revoke_reason: row.revoke_reason,
          error: row.error,
          order_id: row.order_id,
          order_number: (await ctx.db.get(row.order_id))?.order_number,
        })),
    );
  },
});
