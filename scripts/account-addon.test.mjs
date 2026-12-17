import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture, loadBilling } from "./billing-test-helpers.mjs";

const day = 86_400_000;
const enabled = {
  ACCOUNT_ADDONS_ENABLED: "true",
  STRIPE_WEBHOOK_SECRET: "whsec_fake",
  REM_STARTER_CHILD_VIDEO_URL: "https://videos.example.test/child",
  REM_STARTER_PARENT_VIDEO_URL: "https://videos.example.test/parent",
  REM_STARTER_GUIDE_URL: "https://videos.example.test/guide",
};

function iterator(items) {
  return {
    async *[Symbol.asyncIterator]() {
      yield* items;
    },
  };
}

function starterFixture() {
  const db = fixture();
  db.add("course", "starter", {
    course_name: "REM Starter",
    billing_model: "account_one_time",
    price: 1000,
    stripe_price_id: "price_starter",
    stripe_product_id: "prod_starter",
    provisioning_state: "ready",
    status: "active",
  });
  // The payer owns an active annual student.
  Object.assign(db.rows.get("annualstudent"), {
    user_id: "user",
    status: "active",
    expiry_date: Date.now() + 300 * day,
  });
  return db;
}

function fakeStripe() {
  const sessions = new Map();
  const created = [];
  const stripe = {
    prices: {
      retrieve: async (id) => ({
        id,
        active: true,
        recurring: null,
        currency: "jpy",
        unit_amount: 1000,
      }),
    },
    checkout: {
      sessions: {
        create: async (params, options) => {
          created.push({ params, options });
          const session = {
            id: `cs_${sessions.size + 1}`,
            object: "checkout.session",
            mode: "payment",
            status: "open",
            url: `https://checkout.example.test/${sessions.size + 1}`,
            customer: params.customer,
            metadata: params.metadata,
            expires_at: params.expires_at,
            amount_total: null,
            currency: "jpy",
          };
          sessions.set(session.id, session);
          return { ...session };
        },
        retrieve: async (id) => ({ ...sessions.get(id) }),
        list: () => iterator([...sessions.values()]),
        expire: async (id) => {
          Object.assign(sessions.get(id), { status: "expired" });
          return { ...sessions.get(id) };
        },
      },
    },
    webhooks: { constructEventAsync: async (payload) => JSON.parse(payload) },
  };
  return { stripe, sessions, created };
}

function setup({ env = enabled, db = starterFixture(), caller = "user" } = {}) {
  const fake = fakeStripe();
  const runtime = loadBilling({ stripe: fake.stripe, env });
  const store = runtime.load("accountPurchases");
  const checkout = runtime.load("accountCheckout");
  const stripeModule = runtime.load("stripe");
  const ctx = runtime.context(db, caller);
  const webhook = (session, type = "checkout.session.completed") =>
    stripeModule.fulfill.handler(ctx, {
      signature: "sig",
      payload: JSON.stringify({
        id: "evt_" + session.id,
        type,
        data: { object: { id: session.id } },
      }),
    });
  const pay = (id = "cs_1", overrides = {}) => {
    Object.assign(fake.sessions.get(id), {
      status: "complete",
      payment_status: "paid",
      amount_total: 1000,
      payment_intent: "pi_" + id,
      ...overrides,
    });
    return webhook(fake.sessions.get(id));
  };
  return { db, runtime, ctx, store, checkout, webhook, pay, ...fake };
}

const start = (env) =>
  env.checkout.createAccountCheckout.handler(env.ctx, {
    course_id: "starter",
  });

test("checkout uses server-side price, one quantity, and account metadata", async () => {
  const env = setup();
  const result = await start(env);
  assert.equal(result.url, "https://checkout.example.test/1");
  assert.equal(env.created.length, 1);
  const { params, options } = env.created[0];
  assert.equal(
    JSON.stringify(params.line_items),
    JSON.stringify([{ price: "price_starter", quantity: 1 }]),
  );
  assert.equal(params.mode, "payment");
  assert.equal(params.customer, "cus_test");
  assert.equal(params.metadata.account_purchase_id, result.purchase_id);
  assert.equal(
    options.idempotencyKey,
    "account-checkout:" + result.purchase_id,
  );
  const [purchase] = env.db.table("account_purchase");
  assert.equal(purchase.user_id, "user");
  assert.equal(purchase.status, "open");
  assert.equal(purchase.amount, 1000);
  const order = await env.db.get(purchase.order_id);
  assert.equal(order.order_kind, "account");
  assert.equal(order.status, "pending");
  assert.equal(order.account_items[0].course_name, "REM Starter");
  assert.equal(env.db.table("student_order").length, 0);

  // A repeated click resumes the same session instead of charging twice.
  const again = await start(env);
  assert.equal(again.url, result.url);
  assert.equal(env.created.length, 1);
  assert.equal(env.db.table("account_purchase").length, 1);
});

test("checkout requires the feature flag, an active account and an active annual student", async () => {
  await assert.rejects(
    start(setup({ env: { ...enabled, ACCOUNT_ADDONS_ENABLED: "false" } })),
    /disabled/,
  );

  const noStudent = starterFixture();
  noStudent.rows.get("annualstudent").expiry_date = Date.now() - day;
  await assert.rejects(start(setup({ db: noStudent })), /annual/);

  const removed = starterFixture();
  removed.rows.get("annualstudent").status = "removed";
  await assert.rejects(start(setup({ db: removed })), /annual/);

  const inactive = starterFixture();
  inactive.rows.get("user").status = "inactive";
  await assert.rejects(start(setup({ db: inactive })), /inactive/);
});

test("checkout rejects non-account products and Stripe price mismatches", async () => {
  const env = setup();
  await assert.rejects(
    env.checkout.createAccountCheckout.handler(env.ctx, {
      course_id: "monthly",
    }),
    /unavailable/,
  );
  env.stripe.prices.retrieve = async (id) => ({
    id,
    active: true,
    recurring: null,
    currency: "jpy",
    unit_amount: 1,
  });
  await assert.rejects(start(env), /mismatch/);
  assert.equal(env.db.table("account_purchase").length, 0);
});

test("verified payment grants the account entitlement exactly once", async () => {
  const env = setup();
  const { purchase_id } = await start(env);
  assert.equal((await env.pay()).success, true);
  assert.equal((await env.pay()).success, true);
  const purchase = await env.db.get(purchase_id);
  assert.equal(purchase.status, "paid");
  assert.equal(purchase.stripe_payment_intent_id, "pi_cs_1");
  const order = await env.db.get(purchase.order_id);
  assert.equal(order.status, "fulfilled");
  assert.equal(order.stripe_order_id, "cs_1");
  assert.equal(env.db.table("account_purchase").length, 1);

  const state = await env.store.memberAccountAddon.handler(env.ctx, {});
  assert.equal(state.state, "purchased");
  await assert.rejects(start(env), /Already purchased/);
});

test("payments with the wrong amount, currency or customer are rejected", async () => {
  for (const overrides of [
    { amount_total: 999 },
    { currency: "usd" },
    { customer: "cus_other" },
  ]) {
    const env = setup();
    const { purchase_id } = await start(env);
    const result = await env.pay("cs_1", overrides);
    assert.equal(result.success, false);
    assert.equal((await env.db.get(purchase_id)).status, "open");
  }
});

test("expired checkout releases the reservation and a new checkout can start", async () => {
  const env = setup();
  const { purchase_id } = await start(env);
  env.sessions.get("cs_1").status = "expired";
  const expired = await env.webhook(
    env.sessions.get("cs_1"),
    "checkout.session.expired",
  );
  assert.equal(expired.success, true);
  const purchase = await env.db.get(purchase_id);
  assert.equal(purchase.status, "expired");
  assert.equal((await env.db.get(purchase.order_id)).status, "canceled");
  const next = await start(env);
  assert.notEqual(next.purchase_id, purchase_id);
});

test("entitlement belongs to the account, not to a student", async () => {
  const env = setup();
  await start(env);
  await env.pay();
  // Student removal and annual expiry do not remove the account purchase.
  Object.assign(env.db.rows.get("annualstudent"), {
    status: "removed",
    expiry_date: Date.now() - day,
  });
  const content = await env.store.memberAccountAddonContent.handler(
    env.ctx,
    {},
  );
  assert.equal(content.child_video_url, enabled.REM_STARTER_CHILD_VIDEO_URL);
  assert.equal(content.guide_url, enabled.REM_STARTER_GUIDE_URL);

  // An inactive account loses access while inactive.
  env.db.rows.get("user").status = "inactive";
  assert.equal(
    await env.store.memberAccountAddonContent.handler(env.ctx, {}),
    null,
  );
});

test("content is never returned to members without an entitlement", async () => {
  const env = setup();
  assert.equal(
    await env.store.memberAccountAddonContent.handler(env.ctx, {}),
    null,
  );
  const state = await env.store.memberAccountAddon.handler(env.ctx, {});
  assert.equal(state.state, "purchasable");
});

test("live bundled monthly subscriptions grant access until paid access ends", async () => {
  const db = starterFixture();
  Object.assign(db.rows.get("monthly"), {
    parent_course_id: "annual",
    includes_course_id: "starter",
  });
  db.add("subscription", "sub", {
    user_id: "user",
    student_id: "annualstudent",
    course_id: "monthly",
    status: "active",
    paid_through: Date.now() + 10 * day,
    payment_failed: false,
    cancel_at_period_end: false,
  });
  const env = setup({ db });
  assert.equal(
    (await env.store.memberAccountAddon.handler(env.ctx, {})).state,
    "bundled",
  );
  assert.ok(await env.store.memberAccountAddonContent.handler(env.ctx, {}));
  // Stopping standalone sales must not change the paid monthly bundle.
  db.rows.get("starter").status = "inactive";
  assert.equal(
    (await env.store.memberAccountAddon.handler(env.ctx, {})).state,
    "bundled",
  );
  assert.ok(await env.store.memberAccountAddonContent.handler(env.ctx, {}));
  db.rows.get("user").status = "inactive";
  assert.equal(
    await env.store.memberAccountAddonContent.handler(env.ctx, {}),
    null,
  );
  db.rows.get("user").status = "active";
  db.rows.get("sub").paid_through = Date.now() - day;
  db.rows.get("sub").status = "canceled";
  assert.equal(
    await env.store.memberAccountAddonContent.handler(env.ctx, {}),
    null,
  );
});

test("a second paid session for an owned add-on is flagged, never granted twice", async () => {
  const env = setup();
  const first = await start(env);
  // Simulate a stale reservation paid after the first purchase completed.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { _id, _creationTime, __table, ...copy } = await env.db.get(
    first.purchase_id,
  );
  const duplicateOrder = await env.db.insert("full_order", {
    user_id: "user",
    total_amount: 1000,
    status: "pending",
    order_kind: "account",
  });
  const stale = await env.db.insert("account_purchase", {
    ...copy,
    order_id: duplicateOrder,
    stripe_session_id: undefined,
    status: "open",
  });
  await env.pay();
  const fulfill = env.runtime.load("accountPurchases").fulfill;
  const deliver = () =>
    env.db.transaction(() =>
      fulfill.handler(env.ctx, {
        id: stale,
        session_id: "cs_duplicate",
        customer_id: "cus_test",
        amount: 1000,
        currency: "jpy",
      }),
    );
  await deliver();
  const row = await env.db.get(stale);
  assert.equal(row.status, "expired");
  assert.match(row.error, /Duplicate/);
  assert.equal(
    env.db.table("account_purchase").filter((p) => p.status === "paid").length,
    1,
  );
  const admin = env.runtime.context(env.db, "admin");
  await env.store.clearError.handler(admin, { id: stale });
  await deliver();
  assert.equal((await env.db.get(stale)).error, undefined);
  await env.store.revoke.handler(admin, {
    id: first.purchase_id,
    reason: "Refunded",
  });
  await deliver();
  assert.equal((await env.db.get(stale)).status, "expired");
  // Previously reviewed duplicates can predate the explicit marker.
  await env.db.patch(stale, {
    duplicate_payment: undefined,
    stripe_payment_intent_id: "pi_duplicate",
  });
  await deliver();
  assert.equal((await env.db.get(stale)).status, "expired");
  assert.notEqual((await env.db.get(duplicateOrder)).status, "fulfilled");
  assert.equal(
    await env.store.memberAccountAddonContent.handler(env.ctx, {}),
    null,
  );
});

test("only global admins can revoke, and revocation removes access", async () => {
  const db = starterFixture();
  const env = setup({ db });
  const { purchase_id } = await start(env);
  await env.pay();
  const store = env.runtime.load("accountPurchases");
  for (const caller of ["user", "orgadmin"]) {
    const ctx = env.runtime.context(db, caller);
    await assert.rejects(
      store.revoke.handler(ctx, { id: purchase_id, reason: "refund" }),
      /Global admin/,
    );
  }
  const admin = env.runtime.context(db, "admin");
  await assert.rejects(
    store.revoke.handler(admin, { id: purchase_id, reason: " " }),
    /Reason/,
  );
  await store.revoke.handler(admin, { id: purchase_id, reason: "Refunded" });
  const row = await db.get(purchase_id);
  assert.equal(row.status, "revoked");
  assert.equal(row.revoked_by, "admin");
  assert.equal(
    await env.store.memberAccountAddonContent.handler(env.ctx, {}),
    null,
  );
});

test("reconciliation expires abandoned reservations and recovers missed payments", async () => {
  const env = setup();
  const paid = await start(env);
  env.db.rows.get(paid.purchase_id).expires_at = Date.now() - 1;
  Object.assign(env.sessions.get("cs_1"), {
    status: "complete",
    payment_status: "paid",
    amount_total: 1000,
  });
  await env.checkout.reconcile.handler(env.ctx, {});
  assert.equal((await env.db.get(paid.purchase_id)).status, "paid");

  const db = starterFixture();
  const other = setup({ db });
  const open = await start(other);
  db.rows.get(open.purchase_id).expires_at = Date.now() - 1;
  await other.checkout.reconcile.handler(other.ctx, {});
  assert.equal((await db.get(open.purchase_id)).status, "expired");
  assert.equal(other.sessions.get("cs_1").status, "expired");
});

test("account products never act as annual parents or monthly add-ons", async () => {
  const db = starterFixture();
  const runtime = loadBilling({ env: enabled });
  const course = runtime.load("mutations/course");
  const ctx = runtime.context(db);
  await assert.rejects(
    db.transaction(() =>
      course.createCourse.handler(ctx, {
        course_name: "Monthly on starter",
        price: 500,
        billing_model: "monthly_subscription",
        parent_course_id: "starter",
      }),
    ),
    /annual parent/,
  );
  await assert.rejects(
    db.transaction(() =>
      course.createCourse.handler(ctx, {
        course_name: "Second starter",
        price: 1000,
        billing_model: "account_one_time",
      }),
    ),
    /Only one active account add-on/,
  );
  const store = runtime.load("billingStore");
  await assert.rejects(
    db.transaction(() =>
      store.reserve.handler(ctx, {
        course_id: "starter",
        student_id: "annualstudent",
      }),
    ),
    /Monthly course unavailable/,
  );
  const admin = runtime.context(db, "admin");
  await assert.rejects(
    course.setIncludedCourse.handler(admin, {
      course_id: "monthly",
      included_course_id: "annual",
    }),
    /account add-on/,
  );
  await course.setIncludedCourse.handler(admin, {
    course_id: "monthly",
    included_course_id: "starter",
  });
  assert.equal(db.rows.get("monthly").includes_course_id, "starter");
});
