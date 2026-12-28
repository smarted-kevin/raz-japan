import assert from "node:assert/strict";
import { test } from "node:test";
import { ConvexError } from "convex/values";
import { fixture, loadBilling } from "./billing-test-helpers.mjs";

const full = (error) => error.data?.code === "CLASSROOM_FULL";

/** `annualroom` already holds one inactive student, `annualstudent`. */
function setup({ seated, removed = 0 }) {
  const db = fixture();
  for (let i = 1; i < seated; i++)
    db.add("student", `seated${i}`, {
      classroom_id: "annualroom",
      status: i % 2 ? "active" : "inactive",
      username: `seated${i}`,
    });
  for (let i = 1; i <= removed; i++)
    db.add("student", `removed${i}`, {
      classroom_id: "annualroom",
      status: "removed",
      username: `removed${i}`,
      user_id: "user",
    });
  const runtime = loadBilling({
    mocks: {
      "convex/values": {
        v: new Proxy({}, { get: () => () => ({}) }),
        ConvexError,
      },
    },
  });
  const students = runtime.load("mutations/student");
  const annual = runtime.load("annualBilling");
  const admin = runtime.context(db, "admin");
  const run = (name, args) =>
    db.transaction(() => students[name].handler(admin, args));
  return {
    db,
    run,
    add: (count, status = "inactive") =>
      run("createStudents", {
        students: Array.from({ length: count }, (_, i) => ({
          username: `new${i}`,
          password: "test",
          course_id: "annual",
          classroom_id: "annualroom",
          status,
        })),
      }),
    checkout: (ids) => {
      db.add("cart", "cart", {
        user_id: "user",
        new_students: 0,
        renewal_students: ids,
      });
      return db.transaction(() =>
        annual.prepareCheckout.handler(runtime.context(db), {
          cart_id: "cart",
          new_price_id: "price_year",
          prices: [{ price_id: "price_year", amount: 4500 }],
        }),
      );
    },
    fulfill: (order) =>
      db.transaction(() =>
        annual.fulfillOrder.handler(runtime.context(db), {
          session_id: "cs_test",
          order_id: order._id,
          customer_id: "cus_test",
          amount: order.total_amount,
        }),
      ),
    expire: (order) =>
      db.transaction(() =>
        annual.expireOrder.handler(runtime.context(db), {
          order_id: order._id,
          session_id: "cs_test",
        }),
      ),
  };
}

test("removed students do not use up classroom places", async () => {
  const f = setup({ seated: 34, removed: 10 });
  await assert.rejects(f.add(3), full);
  assert.equal((await f.add(2)).length, 2);
  await assert.rejects(f.add(1), full);
  assert.equal((await f.add(1, "removed")).length, 1);
});

test("single student creation enforces the limit", async () => {
  const args = {
    username: "new",
    password: "test",
    course_id: "annual",
    classroom_id: "annualroom",
    status: "inactive",
  };
  await assert.rejects(setup({ seated: 36 }).run("createStudent", args), full);
  assert.ok(await setup({ seated: 35 }).run("createStudent", args));
});

for (const [name, args] of [
  ["setStudentStatus", { status: "active" }],
  ["setStudentStatus", { status: "inactive" }],
  ["editStudent", { status: "active" }],
  ["editStudent", { status: "inactive" }],
  ["reactivateStudent", {}],
  ["activateStudent", { user_id: "user" }],
]) {
  test(`${name} ${args.status ?? ""} re-adds a removed student only when a place is open`, async () => {
    const change = { student_id: "removed1", ...args };
    const blocked = setup({ seated: 36, removed: 1 });
    await assert.rejects(blocked.run(name, change), full);
    assert.equal((await blocked.db.get("removed1")).status, "removed");

    const open = setup({ seated: 35, removed: 1 });
    await open.run(name, change);
    assert.equal(
      (await open.db.get("removed1")).status,
      args.status ?? "active",
    );
  });
}

test("students already in a full classroom can still be changed", async () => {
  const f = setup({ seated: 36, removed: 1 });
  await f.run("setStudentStatus", { student_id: "seated2", status: "active" });
  await f.run("editStudent", { student_id: "seated1", username: "renamed" });
  await f.run("editStudent", { student_id: "removed1", username: "renamed" });
  await f.run("setStudentStatus", { student_id: "seated1", status: "removed" });
  await f.run("setStudentStatus", { student_id: "removed1", status: "active" });
  assert.equal((await f.db.get("removed1")).status, "active");
});

test("students cannot be moved into a full classroom", async () => {
  const f = setup({ seated: 36 });
  f.db.add("classroom", "otherroom", {
    course_id: "annual",
    organization_id: "org",
    status: "active",
  });
  f.db.add("student", "mover", {
    classroom_id: "otherroom",
    status: "inactive",
    username: "mover",
  });
  const move = { student_id: "mover", classroom_id: "annualroom" };
  await assert.rejects(f.run("editStudent", move), full);
  await f.run("setStudentStatus", { student_id: "seated1", status: "removed" });
  await f.run("editStudent", move);
  assert.equal((await f.db.get("mover")).classroom_id, "annualroom");
});

test("reactivation checkout is refused before payment when places run out", async () => {
  const f = setup({ seated: 35, removed: 2 });
  await assert.rejects(f.checkout(["removed1", "removed2"]), full);
  assert.equal(f.db.table("full_order").length, 0);
  assert.equal((await f.db.get("removed1")).annual_order_id, undefined);
});

test("an open reactivation checkout holds its place until paid or expired", async () => {
  const paid = setup({ seated: 35, removed: 1 });
  const order = await paid.checkout(["removed1"]);
  await assert.rejects(paid.add(1), full);
  await paid.fulfill(order);
  assert.equal((await paid.db.get("removed1")).status, "active");
  await assert.rejects(paid.add(1), full);

  const expired = setup({ seated: 35, removed: 1 });
  await expired.expire(await expired.checkout(["removed1"]));
  assert.equal((await expired.add(1)).length, 1);
});

test("renewing an active student works in a full classroom", async () => {
  const f = setup({ seated: 36 });
  await f.db.patch("seated1", { user_id: "user" });
  assert.ok(await f.checkout(["seated1"]));
});
