import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

export const MAX_CLASSROOM_STUDENTS = 36;
export const CLASSROOM_FULL = "CLASSROOM_FULL";

/** Active and inactive students count toward the limit; removed students do not. */
export function countsTowardLimit(student: Pick<Doc<"student">, "status">) {
  return student.status !== "removed";
}

/**
 * A removed student with an open annual checkout also holds a place, so a
 * member can never pay for a reactivation that no longer fits.
 */
export function holdsPlace(
  student: Pick<Doc<"student">, "status" | "annual_order_id">,
) {
  return countsTowardLimit(student) || !!student.annual_order_id;
}

export async function requireClassroomPlaces(
  ctx: Pick<QueryCtx, "db">,
  classroomId: Id<"classroom">,
  count = 1,
) {
  const students = await ctx.db
    .query("student")
    .withIndex("by_classroom_id", (q) => q.eq("classroom_id", classroomId))
    .collect();
  if (students.filter(holdsPlace).length + count > MAX_CLASSROOM_STUDENTS)
    throw new ConvexError({ code: CLASSROOM_FULL });
}

/** Check a status or classroom change; students already holding a place pass. */
export async function requirePlaceForChange(
  ctx: Pick<QueryCtx, "db">,
  student: Doc<"student">,
  change: Partial<Pick<Doc<"student">, "status" | "classroom_id">>,
) {
  const next = {
    status: change.status ?? student.status,
    classroom_id: change.classroom_id ?? student.classroom_id,
    annual_order_id: student.annual_order_id,
  };
  if (!next.classroom_id || !holdsPlace(next)) return;
  if (holdsPlace(student) && next.classroom_id === student.classroom_id) return;
  await requireClassroomPlaces(ctx, next.classroom_id);
}
