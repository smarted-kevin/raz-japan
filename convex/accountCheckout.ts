"use node";

import type Stripe from "stripe";
import { v } from "convex/values";
import { action, internalAction } from "./_generated/server";
import type { ActionCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { api, internal } from "./_generated/api";
import { isAccountProduct, validatePrice } from "./lib/billing";
import { ensureCustomer, stripeClient } from "./lib/stripeBilling";
import { paymentAnalyticsContext } from "./lib/paymentAnalytics";

/** Stripe requires Checkout sessions to stay open for at least 30 minutes. */
const SESSION_SECONDS = 60 * 60;

type Purchase = Doc<"account_purchase"> & { order_number?: string };

function objectId(value: string | { id: string } | null | undefined) {
  return typeof value === "string" ? value : value?.id;
}

async function findSession(
  ctx: ActionCtx,
  stripe: Stripe,
  purchase: Purchase,
  customer: string,
) {
  if (purchase.stripe_session_id)
    return stripe.checkout.sessions.retrieve(purchase.stripe_session_id);
  // Recover a session created before a timeout prevented saving its ID.
  for await (const candidate of stripe.checkout.sessions.list({
    customer,
    limit: 100,
  }))
    if (candidate.metadata?.account_purchase_id === purchase._id) {
      await ctx.runMutation(internal.accountPurchases.saveSession, {
        id: purchase._id,
        session_id: candidate.id,
        expires_at: candidate.expires_at * 1000,
      });
      return candidate;
    }
  return undefined;
}

/**
 * Applies a verified Checkout session for an account add-on. Called from the
 * Stripe webhook and from reconciliation; idempotent for repeated events.
 */
export async function applyAccountSession(
  ctx: ActionCtx,
  session: Stripe.Checkout.Session,
) {
  const id = session.metadata?.account_purchase_id as
    | Id<"account_purchase">
    | undefined;
  if (!id) throw new Error("Account purchase metadata missing");
  if (session.status === "expired") {
    await ctx.runMutation(internal.accountPurchases.expire, {
      id,
      session_id: session.id,
    });
    return null;
  }
  if (session.status !== "complete" || session.payment_status !== "paid")
    return null;
  const customer = objectId(session.customer);
  if (!customer || session.amount_total === null || session.mode !== "payment")
    throw new Error("Invalid account add-on payment");
  return ctx.runMutation(internal.accountPurchases.fulfill, {
    id,
    session_id: session.id,
    customer_id: customer,
    amount: session.amount_total,
    currency: session.currency ?? "",
    payment_intent_id: objectId(session.payment_intent),
  });
}

export const createAccountCheckout = action({
  args: {
    course_id: v.id("course"),
    analytics: v.optional(paymentAnalyticsContext),
  },
  handler: async (
    ctx,
    args,
  ): Promise<{ url: string; purchase_id: Id<"account_purchase"> }> => {
    const payer = await ctx.runQuery(internal.billingStore.payer, {});
    const course = await ctx.runQuery(api.queries.course.getCourseById, {
      id: args.course_id,
    });
    if (!course || !isAccountProduct(course) || !course.stripe_price_id)
      throw new Error("Account add-on unavailable");
    const stripe = stripeClient();
    // Price comes from Stripe and the course record, never from the browser.
    const price = await stripe.prices.retrieve(course.stripe_price_id);
    if (
      !price.active ||
      price.recurring ||
      price.currency !== "jpy" ||
      price.unit_amount === null ||
      price.unit_amount !== course.price
    )
      throw new Error("Account add-on price mismatch");
    validatePrice(price.unit_amount);
    const site = process.env.SITE_URL;
    if (!site) throw new Error("SITE_URL is required");
    const customer = await ensureCustomer(ctx, stripe, payer);

    for (let attempt = 0; attempt < 2; attempt++) {
      const reserved = await ctx.runMutation(
        internal.accountPurchases.reserve,
        {
          course_id: course._id,
          stripe_price_id: price.id,
          amount: price.unit_amount,
          analytics: args.analytics,
        },
      );
      const purchase = (await ctx.runQuery(internal.accountPurchases.get, {
        id: reserved._id,
      }))!;
      let session = await findSession(ctx, stripe, purchase, customer);
      if (!session) {
        const metadata = {
          account_purchase_id: purchase._id,
          order_id: purchase.order_id,
          order_number: purchase.order_number ?? "",
        };
        session = await stripe.checkout.sessions.create(
          {
            customer,
            mode: "payment",
            currency: "jpy",
            payment_method_types: ["card"],
            line_items: [{ price: purchase.stripe_price_id, quantity: 1 }],
            metadata,
            payment_intent_data: { metadata },
            expires_at: Math.floor(Date.now() / 1000) + SESSION_SECONDS,
            success_url:
              site +
              "/dashboard/members/rem-starter?purchase=" +
              encodeURIComponent(purchase._id),
            cancel_url: site + "/dashboard/members/rem-starter",
          },
          { idempotencyKey: "account-checkout:" + purchase._id },
        );
        await ctx.runMutation(internal.accountPurchases.saveSession, {
          id: purchase._id,
          session_id: session.id,
          expires_at: session.expires_at * 1000,
        });
      }
      if (session.status === "open" && session.url)
        return { url: session.url, purchase_id: purchase._id };
      // A finished session must be applied, never replaced by a second charge.
      if (session.status === "complete") {
        await applyAccountSession(ctx, session);
        throw new Error("Checkout already completed");
      }
      await applyAccountSession(ctx, session);
    }
    throw new Error("Checkout is no longer open");
  },
});

/** Hourly recovery for reservations whose webhook was missed or never sent. */
export const reconcile = internalAction({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.runQuery(internal.accountPurchases.due, {});
    if (!rows.length) return;
    const stripe = stripeClient();
    for (const row of rows) {
      try {
        const payer = await ctx.runQuery(
          internal.queries.users.getUserByIdInternal,
          { id: row.user_id },
        );
        const session = payer?.stripe_id
          ? await findSession(ctx, stripe, row, payer.stripe_id)
          : undefined;
        if (!session)
          await ctx.runMutation(internal.accountPurchases.expire, {
            id: row._id,
          });
        else if (session.status === "open") {
          // Past its recorded deadline: close it so it can no longer be paid.
          await stripe.checkout.sessions.expire(session.id);
          await applyAccountSession(
            ctx,
            await stripe.checkout.sessions.retrieve(session.id),
          );
        } else await applyAccountSession(ctx, session);
      } catch {
        await ctx.runMutation(internal.accountPurchases.recordError, {
          id: row._id,
          error: "Account add-on checkout requires administrative review",
        });
      }
    }
  },
});
