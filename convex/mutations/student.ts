import { internalMutation } from "../_generated/server";
import { v } from "convex/values";
import { generateOrderNumber } from "./full_order";
import {
  adminMutation,
  authedMutation,
  requireOrganizationAccess,
} from "../lib/auth";
import { internal } from "../_generated/api";
import { isAnnual, requireAnnualStudent, requireNoAddon } from "../lib/billing";
import {
  countsTowardLimit,
  requireClassroomPlaces,
  requirePlaceForChange,
} from "../lib/classroomCapacity";

export const createStudent = adminMutation({
  args: {
    username: v.string(),
    password: v.string(),
    course_id: v.id("course"),
    classroom_id: v.id("classroom"),
    status: v.union(
      v.literal("active"),
      v.literal("inactive"),
      v.literal("removed"),
    ),
  },
  handler: async (ctx, args) => {
    const classroom = await ctx.db.get(args.classroom_id);
    if (!classroom) return "Classroom not found.";
    if (classroom.course_id !== args.course_id) {
      return "Course does not match classroom.";
    }
    requireOrganizationAccess(ctx.user, classroom.organization_id);
    const course = await ctx.db.get(classroom.course_id);
    if (!course || !isAnnual(course))
      throw new Error("Add-ons use existing annual accounts");
    if (countsTowardLimit(args))
      await requireClassroomPlaces(ctx, args.classroom_id);
    const student = await ctx.db.insert("student", {
      ...args,
      user_id: undefined,
      cart_id: undefined,
      created_on: Date.now(),
      updated_on: Date.now(),
    });
    return student;
  },
});

export const createStudents = adminMutation({
  args: {
    students: v.array(
      v.object({
        username: v.string(),
        password: v.string(),
        course_id: v.optional(v.id("course")),
        classroom_id: v.optional(v.id("classroom")),
        status: v.union(
          v.literal("active"),
          v.literal("inactive"),
          v.literal("removed"),
        ),
      }),
    ),
  },
  handler: async (ctx, args) => {
    for (const student of args.students) {
      if (!student.classroom_id) continue;

      const classroom = await ctx.db.get(student.classroom_id);
      if (!classroom) throw new Error("Classroom not found.");
      const course = await ctx.db.get(classroom.course_id);
      if (!course || !isAnnual(course))
        throw new Error("Add-ons use existing annual accounts");
      if (!student.course_id || classroom.course_id !== student.course_id) {
        throw new Error("Course does not match classroom.");
      }
    }

    const classroomIds = Array.from(
      new Set(
        args.students.flatMap((student) =>
          student.classroom_id ? [student.classroom_id] : [],
        ),
      ),
    );
    for (const classroomId of classroomIds) {
      const classroom = await ctx.db.get(classroomId);
      if (!classroom) throw new Error("Classroom not found");
      requireOrganizationAccess(ctx.user, classroom.organization_id);
      const added = args.students.filter(
        (student) =>
          student.classroom_id === classroomId && countsTowardLimit(student),
      ).length;
      if (added) await requireClassroomPlaces(ctx, classroomId, added);
    }
    const createdStudents = await Promise.all(
      args.students.map((student) =>
        ctx.db.insert("student", {
          ...student,
          created_on: Date.now(),
          updated_on: Date.now(),
          user_id: undefined,
          cart_id: undefined,
        }),
      ),
    );
    return createdStudents;
  },
});

export const editStudent = adminMutation({
  args: {
    student_id: v.id("student"),
    username: v.optional(v.string()),
    password: v.optional(v.string()),
    classroom_id: v.optional(v.id("classroom")),
    status: v.optional(
      v.union(v.literal("active"), v.literal("inactive"), v.literal("removed")),
    ),
    expiry_date: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const student = await ctx.db.get(args.student_id);

    if (!student) return "Student not found.";
    const classroomId = args.classroom_id ?? student.classroom_id;
    if (!classroomId) return "Student has no classroom.";
    const classroom = await ctx.db.get(classroomId);
    if (!classroom) return "Classroom not found.";
    requireOrganizationAccess(ctx.user, classroom.organization_id);
    const currentCourse = student.classroom_id
      ? await ctx.db.get(student.classroom_id)
      : null;
    const billingCourse = currentCourse
      ? await ctx.db.get(currentCourse.course_id)
      : null;
    const destinationCourse = await ctx.db.get(classroom.course_id);
    if (
      billingCourse &&
      destinationCourse &&
      isAnnual(billingCourse) !== isAnnual(destinationCourse) &&
      (student.user_id ||
        student.annual_order_id ||
        student.checkout_attempt_id)
    )
      throw new Error(
        "Enrolled or reserved students cannot switch billing models",
      );
    if (
      billingCourse &&
      !isAnnual(billingCourse) &&
      (args.expiry_date !== undefined ||
        args.status === "active" ||
        args.classroom_id !== undefined)
    )
      throw new Error(
        "Monthly access and course assignment are managed by billing",
      );

    if (
      (args.status && args.status !== "active") ||
      (args.classroom_id && args.classroom_id !== student.classroom_id)
    )
      await requireNoAddon(ctx, student._id);
    await requirePlaceForChange(ctx, student, {
      status: args.status,
      classroom_id: args.classroom_id,
    });
    const updated_student = await ctx.db.patch(args.student_id, {
      username: args.username ?? student.username,
      password: args.password ?? student.password,
      classroom_id: args.classroom_id ?? student.classroom_id,
      status: args.status ?? student.status,
      expiry_date: args.expiry_date ?? student.expiry_date,
    });

    await ctx.scheduler.runAfter(0, internal.subscriptions.syncStudent, {
      student_id: args.student_id,
    });
    return updated_student;
  },
});

export const activateStudent = internalMutation({
  args: {
    student_id: v.id("student"),
    user_id: v.id("userTable"),
  },
  handler: async (ctx, args) => {
    const student = await ctx.db.get(args.student_id);
    if (!student) {
      return "Student not found";
    }
    await requireAnnualStudent(ctx, student);
    if (
      student.checkout_attempt_id ||
      student.annual_order_id ||
      (student.user_id && student.user_id !== args.user_id)
    )
      throw new Error("Student is reserved or owned");
    //check if student is already active
    if (student.status === "active") {
      return "Student is already active";
    }

    //Get user Id from user email
    const user = await ctx.db.get(args.user_id);

    if (!user) return "User not found.";
    await requirePlaceForChange(ctx, student, { status: "active" });

    const start_date = new Date();

    await ctx.db.patch(args.student_id, {
      status: "active",
      expiry_date: new Date(
        start_date.setFullYear(start_date.getFullYear() + 1),
      ).getTime(),
      user_id: user._id,
    });

    await ctx.scheduler.runAfter(0, internal.subscriptions.syncStudent, {
      student_id: args.student_id,
    });
    const return_student = await ctx.db.get(args.student_id);

    return {
      student_id: return_student?._id,
      username: return_student?.username,
      password: return_student?.password,
      expiry_date: return_student?.expiry_date,
    };
  },
});

export const reactivateStudent = internalMutation({
  args: { student_id: v.id("student") },
  handler: async (ctx, args) => {
    const student = await ctx.db.get(args.student_id);
    if (!student) return "Student not found.";

    await requireAnnualStudent(ctx, student);
    await requirePlaceForChange(ctx, student, { status: "active" });

    const start_date = new Date();

    await ctx.db.patch(args.student_id, {
      status: "active",
      expiry_date: new Date(
        start_date.setFullYear(start_date.getFullYear() + 1),
      ).getTime(),
      updated_on: Date.now(),
    });
    await ctx.scheduler.runAfter(0, internal.subscriptions.syncStudent, {
      student_id: args.student_id,
    });
    const return_student = await ctx.db.get(args.student_id);

    return {
      student_id: return_student?._id,
      username: return_student?.username,
      password: return_student?.password,
      expiry_date: return_student?.expiry_date,
    };
  },
});

export const renewStudent = internalMutation({
  args: { student_id: v.id("student") },
  handler: async (ctx, args) => {
    const student = await ctx.db.get(args.student_id);
    if (!student || typeof student.expiry_date != "number")
      return "Something went wrong.";

    await requireAnnualStudent(ctx, student);

    const start_date = new Date(Math.max(student.expiry_date, Date.now()));

    await ctx.db.patch(args.student_id, {
      expiry_date: new Date(
        start_date.setFullYear(start_date.getFullYear() + 1),
      ).getTime(),
      updated_on: Date.now(),
    });
    await ctx.scheduler.runAfter(0, internal.subscriptions.syncStudent, {
      student_id: args.student_id,
    });
    const return_student = await ctx.db.get(args.student_id);

    return {
      student_id: return_student?._id,
      username: return_student?.username,
      password: return_student?.password,
      expiry_date: return_student?.expiry_date,
    };
  },
});

export const setStudentStatus = adminMutation({
  args: {
    student_id: v.id("student"),
    status: v.union(
      v.literal("active"),
      v.literal("inactive"),
      v.literal("removed"),
    ),
  },
  handler: async (ctx, args) => {
    const student = await ctx.db.get(args.student_id);
    if (!student) {
      return "Student not found";
    }
    if (!student.classroom_id) return "Student has no classroom";
    const classroom = await ctx.db.get(student.classroom_id);
    if (!classroom) return "Classroom not found";
    requireOrganizationAccess(ctx.user, classroom.organization_id);
    const course = await ctx.db.get(classroom.course_id);
    if (course && !isAnnual(course) && args.status === "active")
      throw new Error("Monthly access is managed by billing");
    if (args.status !== "active") await requireNoAddon(ctx, student._id);
    await requirePlaceForChange(ctx, student, { status: args.status });
    await ctx.db.patch(args.student_id, {
      status: args.status,
      updated_on: Date.now(),
    });

    return await ctx.db.get(args.student_id);
  },
});

export const activateStudentByActivationCode = authedMutation({
  args: {
    activation_code: v.string(),
    user_id: v.id("userTable"),
  },
  handler: async (ctx, args) => {
    if (args.user_id !== ctx.user._id) {
      return { success: false, error: "User access denied" };
    }
    // Find activation code
    const activationCode = await ctx.db
      .query("activation_code")
      .withIndex("by_activation_code", (q) =>
        q.eq("activation_code", args.activation_code),
      )
      .first();

    if (!activationCode) {
      return { success: false, error: "Activation code not found" };
    }

    // Check if activation code is already activated
    if (activationCode.activated_date) {
      return { success: false, error: "Activation code has already been used" };
    }

    // Check if activation code is removed
    if (activationCode.removed_date) {
      return { success: false, error: "Activation code has been removed" };
    }

    // Get course from activation code
    const course = await ctx.db.get(activationCode.course);
    if (!course) {
      return { success: false, error: "Course not found" };
    }
    if (!isAnnual(course))
      return {
        success: false,
        error: "Monthly courses cannot use activation codes",
      };

    // Classroom ownership is authoritative for allocating student inventory.
    // Convex mutations are transactional, so selecting the student and marking
    // both it and the activation code as used happen atomically.
    const students = await ctx.db
      .query("student")
      .withIndex("by_status", (q) => q.eq("status", "inactive"))
      .collect();

    let availableStudent;
    for (const student of students) {
      if (
        student.user_id ||
        student.checkout_attempt_id ||
        student.annual_order_id
      )
        continue;
      if (!student.classroom_id) continue;

      const classroom = await ctx.db.get(student.classroom_id);
      if (
        classroom?.organization_id === activationCode.organization_id &&
        classroom.course_id === activationCode.course
      ) {
        availableStudent = student;
        break;
      }
    }

    if (!availableStudent) {
      return {
        success: false,
        error: "No available student found for this course",
      };
    }

    // Verify user exists
    const user = await ctx.db.get(args.user_id);
    if (!user) {
      return { success: false, error: "User not found" };
    }

    // Activate the student
    const start_date = new Date();
    await ctx.db.patch(availableStudent._id, {
      status: "active",
      expiry_date: new Date(
        start_date.setFullYear(start_date.getFullYear() + 1),
      ).getTime(),
      user_id: user._id,
      updated_on: Date.now(),
    });

    // Create full_order
    const orderNumber = await generateOrderNumber(ctx);
    const fullOrderId = await ctx.db.insert("full_order", {
      user_id: user._id,
      total_amount: course.price,
      updated_date: Date.now(),
      stripe_order_id: undefined,
      status: "fulfilled",
      order_number: orderNumber,
      promotion_id: undefined,
    });

    // Create student_order with activation_id
    await ctx.db.insert("student_order", {
      activation_id: activationCode._id,
      amount: course.price,
      order_id: fullOrderId,
      order_type: "new",
      student_id: availableStudent._id,
      created_date: Date.now(),
      updated_on: Date.now(),
    });

    // Update activation code with activated_date and order_id
    await ctx.db.patch(activationCode._id, {
      activated_date: Date.now(),
      order_id: fullOrderId,
    });

    // Get the updated student
    const updatedStudent = await ctx.db.get(availableStudent._id);

    return {
      success: true,
      student: {
        student_id: updatedStudent?._id,
        username: updatedStudent?.username,
        password: updatedStudent?.password,
        expiry_date: updatedStudent?.expiry_date,
      },
    };
  },
});

export const renewStudentByActivationCode = authedMutation({
  args: {
    activation_code: v.string(),
    student_id: v.id("student"),
  },
  handler: async (ctx, args) => {
    // Find activation code
    const activationCode = await ctx.db
      .query("activation_code")
      .withIndex("by_activation_code", (q) =>
        q.eq("activation_code", args.activation_code),
      )
      .first();

    if (!activationCode) {
      return { success: false, error: "Activation code not found" };
    }

    // Check if activation code is already activated
    if (activationCode.activated_date) {
      return { success: false, error: "Activation code has already been used" };
    }

    // Check if activation code is removed
    if (activationCode.removed_date) {
      return { success: false, error: "Activation code has been removed" };
    }

    // Get course from activation code
    const course = await ctx.db.get(activationCode.course);
    if (!course) {
      return { success: false, error: "Course not found" };
    }

    // Get existing student
    if (!isAnnual(course))
      return {
        success: false,
        error: "Monthly courses cannot use activation codes",
      };
    const student = await ctx.db.get(args.student_id);
    if (!student) {
      return { success: false, error: "Student not found" };
    }
    await requireAnnualStudent(ctx, student);
    const studentClassroom = student.classroom_id
      ? await ctx.db.get(student.classroom_id)
      : null;
    if (studentClassroom?.course_id !== activationCode.course)
      return {
        success: false,
        error: "Activation course does not match student",
      };

    // Check if student is active
    if (student.status !== "active") {
      return { success: false, error: "Student must be active to renew" };
    }

    // Check if student has a user assigned
    if (!student.user_id) {
      return { success: false, error: "Student must be assigned to a user" };
    }
    if (student.user_id !== ctx.user._id) {
      return { success: false, error: "Student access denied" };
    }

    // Verify user exists
    const user = await ctx.db.get(student.user_id);
    if (!user) {
      return { success: false, error: "User not found" };
    }

    // Extend expiry date by 1 year from current expiry date
    const currentExpiryDate = student.expiry_date ?? Date.now();
    const newExpiryDate = new Date(currentExpiryDate);
    newExpiryDate.setFullYear(newExpiryDate.getFullYear() + 1);

    await ctx.db.patch(student._id, {
      expiry_date: newExpiryDate.getTime(),
      updated_on: Date.now(),
    });

    // Create full_order
    const orderNumber = await generateOrderNumber(ctx);
    const fullOrderId = await ctx.db.insert("full_order", {
      user_id: user._id,
      total_amount: course.price,
      updated_date: Date.now(),
      stripe_order_id: undefined,
      status: "fulfilled",
      order_number: orderNumber,
      promotion_id: undefined,
    });

    // Create student_order with activation_id
    await ctx.db.insert("student_order", {
      activation_id: activationCode._id,
      amount: course.price,
      order_id: fullOrderId,
      order_type: "renewal",
      student_id: student._id,
      created_date: Date.now(),
      updated_on: Date.now(),
    });

    // Update activation code with activated_date and order_id
    await ctx.db.patch(activationCode._id, {
      activated_date: Date.now(),
      order_id: fullOrderId,
    });

    // Get the updated student
    await ctx.scheduler.runAfter(0, internal.subscriptions.syncStudent, {
      student_id: student._id,
    });
    const updatedStudent = await ctx.db.get(student._id);

    return {
      success: true,
      student: {
        student_id: updatedStudent?._id,
        username: updatedStudent?.username,
        password: updatedStudent?.password,
        expiry_date: updatedStudent?.expiry_date,
      },
    };
  },
});
