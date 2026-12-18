import { v } from "convex/values";
import { type Doc, type Id } from "../_generated/dataModel";
import { internalQuery } from "../_generated/server";
import {
  adminQuery,
  authedQuery,
  canAccessUser,
  requireUserAccess,
} from "../lib/auth";

function displayStatus(order: Doc<"full_order">) {
  if (order.status === "refunded") return order.status;
  if (order.refund_status === "pending") return "refund_pending";
  if (order.refund_status === "failed") return "refund_failed";
  if (order.refund_status === "canceled") return "refund_canceled";
  if (order.refunded_amount) return "partially_refunded";
  return order.status;
}

function publicOrder(order: Doc<"full_order"> | null) {
  if (!order) return null;
  const result = { ...order };
  delete result.refunded_by;
  delete result.refund_lock;
  delete result.refund_reason;
  delete result.refund_revision;
  return result;
}

/** One-time account add-on lines; empty for student orders. */
function accountItems(order: Doc<"full_order">) {
  return (order.account_items ?? []).map((item) => ({
    course_id: item.course_id,
    course_name: item.course_name,
    amount: item.amount,
  }));
}

export const getAllOrders = adminQuery({
  args: {},
  handler: async (ctx) => {
    const orders = await ctx.db.query("full_order").collect();
    const scopedOrders = await Promise.all(
      orders.map(async (order) => ({
        order,
        owner: await ctx.db.get(order.user_id),
      })),
    );
    return scopedOrders
      .filter(({ owner }) => owner && canAccessUser(ctx.user, owner))
      .map(({ order }) => order);
  },
});
/*

/**
 * Get all orders with user and student order data
 * @param args - The arguments for the query
 * @returns array of orders with user id and email, and array of student order data
 */
export const getOrdersWithUserAndStudentData = adminQuery({
  args: {
    status: v.optional(
      v.union(
        v.literal("created"),
        v.literal("pending"),
        v.literal("fulfilled"),
        v.literal("refunded"),
        v.literal("canceled"),
      ),
    ),
    order_type: v.optional(
      v.union(
        v.literal("new"),
        v.literal("renewal"),
        v.literal("reactivation"),
      ),
    ),
    student_id: v.optional(v.id("student")),
    user_id: v.optional(v.id("userTable")),
    promotion_id: v.optional(v.id("promotion_code")),
    stripe_order_id: v.optional(v.string()),
    updated_date: v.optional(v.number()),
    created_date: v.optional(v.number()),
    total_amount: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    //1. Get all full_orders
    const orders = args.status
      ? await ctx.db
          .query("full_order")
          .withIndex("by_status", (q) => q.eq("status", args.status))
          .collect()
      : await ctx.db.query("full_order").collect();

    //2. For each order, get user data and student order data
    const result = await Promise.all(
      orders.map(async (order) => {
        // Get user data
        const user = await ctx.db.get(order.user_id);
        if (!user) {
          return null;
        }
        if (!canAccessUser(ctx.user, user)) return null;

        // Get student orders for this order
        const studentOrders = await ctx.db
          .query("student_order")
          .withIndex("by_order_id", (q) => q.eq("order_id", order._id))
          .collect();

        // Get student data for each student order
        const studentOrdersWithData = await Promise.all(
          studentOrders.map(async (student_order) => {
            const student = await ctx.db.get(student_order.student_id);
            if (!student) {
              return null;
            }

            return {
              id: student_order._id,
              amount: student_order.amount,
              order_id: student_order.order_id,
              order_type: student_order.order_type,
              billing_model: student_order.billing_model ?? "annual_purchase",
              subscription_id: student_order.subscription_id,
              period_start: student_order.period_start,
              period_end: student_order.period_end,
              course_name: student_order.course_name,
              username: student.username,
              expiry_date: student_order.period_end ?? student.expiry_date,
              status: student.status,
            };
          }),
        );

        // Filter out null values
        const validStudentOrders = studentOrdersWithData.filter(
          (so) => so !== null,
        ) as {
          id: Id<"student_order">;
          amount: number;
          order_id: Id<"full_order">;
          order_type: "new" | "renewal" | "reactivation";
          billing_model: "annual_purchase" | "monthly_subscription";
          subscription_id: Id<"subscription"> | undefined;
          period_start: number | undefined;
          period_end: number | undefined;
          course_name: string | undefined;
          username: string;
          expiry_date: number | undefined;
          status: "active" | "inactive" | "removed";
        }[];

        return {
          user_id: user._id,
          email: user.email,
          first_name: user.first_name,
          last_name: user.last_name,
          amount: order.total_amount,
          order_id: order._id,
          created_date: order._creationTime,
          status: order.status,
          display_status: displayStatus(order),
          order_number: order.order_number,
          subscription_id: order.subscription_id,
          stripe_invoice_id: order.stripe_invoice_id,
          currency: order.currency,
          period_start: order.period_start,
          period_end: order.period_end,
          student_orders: validStudentOrders,
          account_items: accountItems(order),
        };
      }),
    );

    // Filter out null values (orders without users)
    return result.filter((order) => order !== null);
  },
});

export const getOrderById = authedQuery({
  args: { id: v.id("full_order") },
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.id);
    if (order) {
      const owner = await ctx.db.get(order.user_id);
      if (owner) requireUserAccess(ctx.user, owner);
    }
    return publicOrder(order);
  },
});

/**
 * Get order by ID with student order data including expiry dates
 * @param id - The order ID
 * @returns order with student order data including expiry dates and prices
 */
export const getOrderByIdWithStudentData = authedQuery({
  args: { id: v.id("full_order") },
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.id);
    if (!order) {
      return null;
    }
    const owner = await ctx.db.get(order.user_id);
    if (!owner) return null;
    requireUserAccess(ctx.user, owner);

    // Get student orders for this order
    const studentOrders = await ctx.db
      .query("student_order")
      .withIndex("by_order_id", (q) => q.eq("order_id", order._id))
      .collect();

    // Get student data for each student order
    const studentOrdersWithData = await Promise.all(
      studentOrders.map(async (student_order) => {
        const student = await ctx.db.get(student_order.student_id);
        if (!student) {
          return null;
        }

        return {
          id: student_order._id,
          amount: student_order.amount,
          order_id: student_order.order_id,
          order_type: student_order.order_type,
          billing_model: student_order.billing_model ?? "annual_purchase",
          subscription_id: student_order.subscription_id,
          period_start: student_order.period_start,
          period_end: student_order.period_end,
          course_name: student_order.course_name,
          username: student.username,
          expiry_date: student_order.period_end ?? student.expiry_date,
          activation_id: student_order.activation_id,
        };
      }),
    );

    // Filter out null values
    const validStudentOrders = studentOrdersWithData.filter(
      (so) => so !== null,
    ) as {
      id: Id<"student_order">;
      amount: number;
      order_id: Id<"full_order">;
      order_type: "new" | "renewal" | "reactivation";
      billing_model: "annual_purchase" | "monthly_subscription";
      subscription_id: Id<"subscription"> | undefined;
      period_start: number | undefined;
      period_end: number | undefined;
      course_name: string | undefined;
      username: string;
      expiry_date: number | undefined;
      activation_id: Id<"activation_code"> | undefined;
    }[];

    return {
      order_id: order._id,
      total_amount: order.total_amount,
      order_number: order.order_number,
      subscription_id: order.subscription_id,
      stripe_invoice_id: order.stripe_invoice_id,
      currency: order.currency,
      period_start: order.period_start,
      period_end: order.period_end,
      created_date: order._creationTime,
      status: order.status,
      user_id: order.user_id,
      student_orders: validStudentOrders,
      account_items: accountItems(order),
    };
  },
});

/**
 * Get order by ID with user and student data (for admin view)
 */
export const getOrderByIdWithUserAndStudentData = adminQuery({
  args: { id: v.id("full_order") },
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.id);
    if (!order) return null;

    const user = await ctx.db.get(order.user_id);
    if (!user) return null;
    requireUserAccess(ctx.user, user);

    const studentOrders = await ctx.db
      .query("student_order")
      .withIndex("by_order_id", (q) => q.eq("order_id", order._id))
      .collect();

    const studentOrdersWithData = await Promise.all(
      studentOrders.map(async (so) => {
        const student = await ctx.db.get(so.student_id);
        if (!student) return null;
        return {
          id: so._id,
          amount: so.amount,
          order_id: so.order_id,
          order_type: so.order_type,
          billing_model: so.billing_model ?? "annual_purchase",
          subscription_id: so.subscription_id,
          period_start: so.period_start,
          period_end: so.period_end,
          course_name: so.course_name,
          username: student.username,
          expiry_date: so.period_end ?? student.expiry_date,
          status: student.status,
          activation_id: so.activation_id,
        };
      }),
    );

    const validStudentOrders = studentOrdersWithData.filter(Boolean) as {
      id: Id<"student_order">;
      amount: number;
      order_id: Id<"full_order">;
      order_type: "new" | "renewal" | "reactivation";
      billing_model: "annual_purchase" | "monthly_subscription";
      subscription_id: Id<"subscription"> | undefined;
      period_start: number | undefined;
      period_end: number | undefined;
      course_name: string | undefined;
      username: string;
      expiry_date: number | undefined;
      status: "active" | "inactive" | "removed";
      activation_id: Id<"activation_code"> | undefined;
    }[];

    return {
      order_id: order._id,
      order_number: order.order_number,
      subscription_id: order.subscription_id,
      stripe_invoice_id: order.stripe_invoice_id,
      currency: order.currency,
      period_start: order.period_start,
      period_end: order.period_end,
      created_date: order._creationTime,
      status: order.status,
      display_status: displayStatus(order),
      can_refund:
        (ctx.user.role === "admin" || ctx.user.role === "god") &&
        order.status === "fulfilled" &&
        order.total_amount > 0 &&
        order.refund_status !== "pending" &&
        Boolean(
          order.stripe_order_id ||
            order.stripe_invoice_id ||
            order.stripe_payment_intent_id,
        ),
      refunded_amount: order.refunded_amount,
      refund_reason: order.refund_reason,
      refund_source: order.refund_source,
      refunded_at: order.refunded_at,
      stripe_refund_id: order.stripe_refund_id,
      total_amount: order.total_amount,
      user_id: user._id,
      email: user.email,
      first_name: user.first_name,
      last_name: user.last_name,
      student_orders: validStudentOrders,
      account_items: accountItems(order),
    };
  },
});

export const getOrderByStripeId = authedQuery({
  args: { stripe_id: v.string() },
  handler: async (ctx, args) => {
    const order = await ctx.db
      .query("full_order")
      .withIndex("by_stripe_order_id", (q) =>
        q.eq("stripe_order_id", args.stripe_id),
      )
      .first();
    if (order) {
      const owner = await ctx.db.get(order.user_id);
      if (owner) requireUserAccess(ctx.user, owner);
    }
    return publicOrder(order);
  },
});

/**
 * Get all orders for a specific user with student order data
 * @param user_id - The user ID to get orders for
 * @returns array of orders with student order data
 */
export const getOrdersByUserId = authedQuery({
  args: { user_id: v.id("userTable") },
  handler: async (ctx, args) => {
    const owner = await ctx.db.get(args.user_id);
    if (!owner) return [];
    requireUserAccess(ctx.user, owner);
    // Get all orders for this user
    const orders = await ctx.db
      .query("full_order")
      .withIndex("by_user_id", (q) => q.eq("user_id", args.user_id))
      .collect();

    // For each order, get student order data
    const result = await Promise.all(
      orders.map(async (order) => {
        // Get student orders for this order
        const studentOrders = await ctx.db
          .query("student_order")
          .withIndex("by_order_id", (q) => q.eq("order_id", order._id))
          .collect();

        // Get student data for each student order
        const studentOrdersWithData = await Promise.all(
          studentOrders.map(async (student_order) => {
            const student = await ctx.db.get(student_order.student_id);
            if (!student) {
              return null;
            }

            return {
              id: student_order._id,
              amount: student_order.amount,
              order_id: student_order.order_id,
              order_type: student_order.order_type,
              billing_model: student_order.billing_model ?? "annual_purchase",
              subscription_id: student_order.subscription_id,
              period_start: student_order.period_start,
              period_end: student_order.period_end,
              course_name: student_order.course_name,
              username: student.username,
              activation_id: student_order.activation_id,
            };
          }),
        );

        // Filter out null values
        const validStudentOrders = studentOrdersWithData.filter(
          (so) => so !== null,
        ) as {
          id: Id<"student_order">;
          amount: number;
          order_id: Id<"full_order">;
          order_type: "new" | "renewal" | "reactivation";
          billing_model: "annual_purchase" | "monthly_subscription";
          subscription_id: Id<"subscription"> | undefined;
          period_start: number | undefined;
          period_end: number | undefined;
          course_name: string | undefined;
          username: string;
          activation_id: Id<"activation_code"> | undefined;
        }[];

        return {
          order_id: order._id,
          total_amount: order.total_amount,
          order_number: order.order_number,
          subscription_id: order.subscription_id,
          stripe_invoice_id: order.stripe_invoice_id,
          currency: order.currency,
          period_start: order.period_start,
          period_end: order.period_end,
          created_date: order._creationTime,
          status: order.status,
          display_status: displayStatus(order),
          student_orders: validStudentOrders,
          account_items: accountItems(order),
        };
      }),
    );

    // Sort by created_date descending (most recent first)
    return result.sort((a, b) => b.created_date - a.created_date);
  },
});

export const getOrderByIdInternal = internalQuery({
  args: { id: v.id("full_order") },
  handler: async (ctx, args) => ctx.db.get(args.id),
});

export const getStripeMetadataInternal = internalQuery({
  args: { id: v.id("full_order") },
  handler: async (ctx, { id }) => {
    const order = await ctx.db.get(id);
    if (!order?.order_number) throw new Error("Order number missing");
    const payer = await ctx.db.get(order.user_id);
    if (!payer?.stripe_id) throw new Error("Stripe customer missing");
    const items = await ctx.db
      .query("student_order")
      .withIndex("by_order_id", (q) => q.eq("order_id", id))
      .collect();
    const usernames = await Promise.all(
      items.map(async (item) => {
        const student = await ctx.db.get(item.student_id);
        if (!student) throw new Error("Order student missing");
        return student.username;
      }),
    );
    return { order, customer_id: payer.stripe_id, usernames };
  },
});

// Credentials are only available internally, for the recipient's fulfilled order.
export const getPaymentEmailStudents = internalQuery({
  args: { orderNumber: v.string(), userId: v.id("userTable") },
  handler: async (ctx, args) => {
    const order = await ctx.db
      .query("full_order")
      .withIndex("by_order_number", (q) =>
        q.eq("order_number", args.orderNumber),
      )
      .first();
    if (
      !order ||
      order.user_id !== args.userId ||
      order.status !== "fulfilled"
    ) {
      throw new Error("Fulfilled order not found for email recipient");
    }
    const items = await ctx.db
      .query("student_order")
      .withIndex("by_order_id", (q) => q.eq("order_id", order._id))
      .collect();
    const students = await Promise.all(
      items.map(async (item) => {
        const student = await ctx.db.get(item.student_id);
        if (!student || student.user_id !== order.user_id) return null;
        const classroom = student.classroom_id
          ? await ctx.db.get(student.classroom_id)
          : null;
        return {
          classroomName: classroom?.classroom_name,
          username: student.username,
          password: student.password,
          expiryDate: item.period_end ?? student.expiry_date,
        };
      }),
    );
    return students.filter((student) => student !== null);
  },
});

// Account add-on lines for the recipient's own fulfilled order.
export const getPaymentEmailProducts = internalQuery({
  args: { orderNumber: v.string(), userId: v.id("userTable") },
  handler: async (ctx, args) => {
    const order = await ctx.db
      .query("full_order")
      .withIndex("by_order_number", (q) =>
        q.eq("order_number", args.orderNumber),
      )
      .first();
    if (!order || order.user_id !== args.userId || order.status !== "fulfilled")
      throw new Error("Fulfilled order not found for email recipient");
    return (order.account_items ?? []).map((item) => item.course_name);
  },
});

/** One row per order, including purchases without a surviving customer record. */
export const exportOrders = adminQuery({
  args: {
    start: v.number(),
    endExclusive: v.number(),
    status: v.string(),
    cursor: v.union(v.null(), v.string()),
  },
  handler: async (ctx, { start, endExclusive, status, cursor }) => {
    if (ctx.user.role !== "god") throw new Error("Order export access denied");
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(endExclusive) ||
      start >= endExclusive
    )
      throw new Error("Invalid order date range");

    const { page, continueCursor, isDone } = await ctx.db
      .query("full_order")
      .withIndex("by_creation_time", (q) =>
        q.gte("_creationTime", start).lt("_creationTime", endExclusive),
      )
      .paginate({ cursor, numItems: 50 });

    const rows = await Promise.all(
      page
        .filter((order) => status === "all" || displayStatus(order) === status)
        .map(async (order) => {
          const customer = await ctx.db.get(order.user_id);
          const subscription = order.subscription_id
            ? await ctx.db.get(order.subscription_id)
            : null;
          // Annual checkouts have a purchase snapshot even before fulfillment.
          const items = order.purchase_snapshot?.length
            ? order.purchase_snapshot
            : await ctx.db
                .query("student_order")
                .withIndex("by_order_id", (q) => q.eq("order_id", order._id))
                .collect();
          const lines = await Promise.all(
            items.map(async (item) => {
              const student = await ctx.db.get(item.student_id);
              let name = item.course_name;
              if (!name) {
                const courseId =
                  item.course_id ??
                  ("activation_id" in item && item.activation_id
                    ? (await ctx.db.get(item.activation_id))?.course
                    : undefined);
                if (courseId) name = (await ctx.db.get(courseId))?.course_name;
              }
              return { name, username: student?.username };
            }),
          );
          return {
            number: order.order_number,
            stripeOrder: order.stripe_order_id,
            email: customer?.email,
            amount: order.total_amount,
            products: [
              ...lines.map((line) => line.name),
              ...accountItems(order).map((item) => item.course_name),
            ].join(" | "),
            usernames: lines.map((line) => line.username).join(" | "),
            created: order._creationTime,
            status: displayStatus(order),
            currency: order.currency?.toUpperCase(),
            id: order._id,
            customer: customer?.stripe_id,
            payment: order.stripe_payment_intent_id,
            invoice: order.stripe_invoice_id,
            subscription: subscription?.stripe_subscription_id,
            refund: order.stripe_refund_id,
            refundStatus: order.refund_status,
            refunded: order.refunded_amount ?? 0,
          };
        }),
    );
    return { rows, continueCursor, isDone };
  },
});
