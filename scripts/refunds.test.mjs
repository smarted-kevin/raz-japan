import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture, loadBilling } from "./billing-test-helpers.mjs";

function setup(fields = { stripe_order_id: "cs_test" }) {
  const db = fixture();
  db.add("full_order", "order", {
    user_id: "user",
    total_amount: 1200,
    status: "fulfilled",
    ...fields,
  });
  const order = () => db.rows.get("order");
  const refunds = [],
    calls = [];
  const intent = {
    id: "pi_test",
    customer: "cus_test",
    status: "succeeded",
    currency: "jpy",
    amount_received: 1200,
    metadata: {},
  };
  const stripe = {
    paymentIntents: { retrieve: async () => intent },
    invoicePayments: {
      list: async () => ({
        data: [{ invoice: "in_test", payment: { payment_intent: intent.id } }],
      }),
    },
    checkout: {
      sessions: {
        retrieve: async () => ({ payment_intent: intent.id }),
        list: async () => ({
          data: fields.stripe_order_id ? [{ id: "cs_test" }] : [],
        }),
      },
    },
    refunds: {
      list: () => refunds.slice(),
      create: async (params, opts) => {
        calls.push({ params, opts });
        const refund = {
          ...params,
          id: "re_admin",
          created: 100,
          status: "succeeded",
        };
        refunds.unshift(refund);
        return refund;
      },
    },
    webhooks: {
      constructEventAsync: async (payload, signature) => {
        if (signature !== "valid") throw Error("signature");
        return {
          type: payload,
          data: { object: { payment_intent: intent.id } },
        };
      },
    },
  };
  const { load, context } = loadBilling({
    stripe,
    env: { STRIPE_WEBHOOK_SECRET: "test" },
  });
  const issue = (role = "admin", expected_amount = 1200) =>
    load("refunds").issue.handler(context(db, role), {
      id: "order",
      expected_amount,
      reason: "requested_by_customer",
    });
  const webhook = (payload = "refund.created", signature = "valid") =>
    load("stripe").fulfill.handler(context(db), { payload, signature });
  const sync = (apply = false) =>
    load("refunds").reconcile.handler(context(db), { apply });
  return {
    db,
    order,
    issue,
    webhook,
    sync,
    intent,
    refunds,
    calls,
    load,
    context,
  };
}

test("Only global admins can refund, and concurrent submissions cannot pay twice", async () => {
  const { issue, order, calls } = setup();
  for (const role of ["orgadmin", "user"])
    await assert.rejects(issue(role), /Global admin/);
  const results = await Promise.allSettled([issue(), issue()]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].opts.idempotencyKey);
  assert.equal(calls[0].params.amount, 1200);
  assert.equal(order().status, "refunded");
  assert.equal(order().refunded_by, "admin");
  assert.equal(order().total_amount, 1200);
  await assert.rejects(issue());
});

test("Only a god can refund a god-owned order", async () => {
  const { db, issue, order, calls } = setup();
  db.rows.get("user").role = "god";
  await assert.rejects(issue("admin"), /User access denied/);
  assert.equal(calls.length, 0);
  assert.equal(order().refund_lock, undefined);
  await issue("god");
  assert.equal(order().status, "refunded");
});

test("The reservation rechecks owner access after Stripe inspection", async () => {
  const { db, load, context, order } = setup();
  const ctx = context(db, "admin");
  const store = load("refundStore");
  await store.details.handler(ctx, { id: "order", for_issue: true });
  db.rows.get("user").role = "god";
  await assert.rejects(
    store.reserve.handler(ctx, { id: "order", revision: 0, amount: 1200 }),
    /User access denied/,
  );
  assert.equal(order().refund_lock, undefined);
});

test("A failed partial refund cannot increase the amount already confirmed", async () => {
  const { refunds, webhook, issue, calls, order } = setup();
  refunds.push({
    id: "re_partial",
    amount: 800,
    status: "succeeded",
    created: 10,
  });
  await webhook();
  const confirmed = order().total_amount - order().refunded_amount;
  assert.equal(confirmed, 400);
  refunds[0].status = "failed";
  await webhook("refund.failed");
  await assert.rejects(issue("admin", confirmed), /Refresh the order/);
  assert.equal(calls.length, 0);
  await issue("admin", 1200);
  assert.equal(calls[0].params.amount, 1200);
});

test("Signed events use current Stripe state and a god can refund only the remainder", async () => {
  const { webhook, order, refunds, issue, calls } = setup({
    stripe_invoice_id: "in_test",
  });
  const refund = { status: "pending", id: "re_ext", amount: 400, created: 10 };
  refunds.push(refund);
  assert.equal((await webhook("refund.created", "invalid")).success, false);
  assert.equal(order().refund_status, undefined);
  assert.ok((await webhook()).success);
  assert.equal(order().refund_status, "pending");
  await assert.rejects(issue());
  refund.status = "failed";
  assert.ok((await webhook("refund.failed")).success);
  assert.equal(order().refund_status, "failed");
  refund.status = "canceled";
  await webhook("refund.updated");
  assert.equal(order().refund_status, "canceled");
  refunds.unshift({ ...refund, id: "re_partial", status: "succeeded" });
  await webhook("charge.refunded");
  assert.equal(order().status, "fulfilled");
  assert.equal(order().refunded_amount, 400);
  await assert.rejects(issue("god", 1200), /Refresh the order/);
  assert.equal(calls.length, 0);
  await issue("god", 800);
  assert.equal(calls[0].params.amount, 800);
  await webhook("refund.failed");
  assert.equal(order().status, "refunded");
  assert.equal(order().refunded_amount, 1200);
});

test("Dashboard refunds sync legacy Checkout and linked payments without changing access", async () => {
  for (const fields of [
    { stripe_order_id: "cs_test" },
    { stripe_payment_intent_id: "pi_test" },
    { order_kind: "account", stripe_order_id: "cs_test" },
  ]) {
    const { refunds, webhook, order, db, load, context } = setup(fields);
    refunds.push({
      id: "re_ext",
      status: "succeeded",
      amount: 1200,
      created: 10,
    });
    for (const type of ["refund.created", "refund.updated", "charge.refunded"])
      assert.ok((await webhook(type)).success);
    assert.equal(order().status, "refunded");
    assert.equal(order().refund_source, "stripe");
    assert.equal(order().stripe_payment_intent_id, "pi_test");
    await load("annualBilling").expireOrder.handler(context(db), {
      order_id: "order",
      session_id: "cs_test",
    });
    assert.equal(order().status, "refunded");
  }
});

test("Reconciliation defaults to dry run and mismatched payments require review", async () => {
  const { sync, order, refunds, intent, issue, calls } = setup();
  refunds.push({
    id: "re_ext",
    status: "succeeded",
    amount: 1200,
    created: 10,
  });
  assert.equal((await sync()).results[0].refunded, 1200);
  assert.equal(order().status, "fulfilled");
  intent.customer = "cus_other";
  assert.equal((await sync(true)).results[0].review, true);
  await assert.rejects(issue());
  intent.customer = "cus_test";
  await sync(true);
  assert.equal(order().status, "refunded");
  assert.equal(calls.length, 0);
});
test("Activation, canceled and unpaid orders cannot initiate a refund", async () => {
  for (const fields of [{}, { status: "pending" }, { status: "canceled" }]) {
    const { issue, calls } = setup(fields);
    await assert.rejects(issue());
    assert.equal(calls.length, 0);
  }
});

test("Refunds of duplicate, revoked or canceled payments are acknowledged without retries", async () => {
  const account = (purchase) => ({
    status: "pending",
    order_kind: "account",
    stripe_order_id: "cs_test",
    account_items: [
      {
        account_purchase_id: "purchase",
        course_id: "course",
        course_name: "Add-on",
        stripe_price_id: "price_test",
        amount: 1200,
      },
    ],
    purchase,
  });
  for (const fields of [
    account({ status: "expired", duplicate_payment: true }),
    account({ status: "expired", stripe_payment_intent_id: "pi_test" }),
    account({ status: "revoked" }),
    { status: "canceled", stripe_order_id: "cs_test" },
  ]) {
    const { purchase, ...orderFields } = fields;
    const { db, webhook, order, refunds } = setup(orderFields);
    if (purchase)
      db.add("account_purchase", "purchase", {
        user_id: "user",
        order_id: "order",
        stripe_session_id: "cs_test",
        amount: 1200,
        ...purchase,
      });
    const before = structuredClone(order());
    refunds.push({
      id: "re_dup",
      status: "succeeded",
      amount: 1200,
      created: 10,
    });
    for (const type of ["refund.created", "refund.updated", "charge.refunded"])
      assert.ok((await webhook(type)).success);
    assert.deepEqual(order(), before);
  }
  // An order still awaiting its delayed fulfillment event keeps retrying.
  const { db, webhook, order, refunds } = setup(account({ status: "open" }));
  db.add("account_purchase", "purchase", {
    user_id: "user",
    order_id: "order",
    stripe_session_id: "cs_test",
    amount: 1200,
    status: "open",
  });
  refunds.push({
    id: "re_early",
    status: "succeeded",
    amount: 1200,
    created: 10,
  });
  assert.equal((await webhook("refund.created")).success, false);
  assert.equal(order().refund_status, undefined);
});
