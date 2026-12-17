"use node";

import { internalAction } from "./_generated/server";
import { v } from "convex/values";
import { Resend } from "resend";
import { render } from "@react-email/render";
import { PaymentConfirmationEmail } from "../src/components/payment-confirmation-email";
import { RenewalNoticeEmail } from "../src/components/renewal-notice-email";
import { internal } from "./_generated/api";
import { OrderNotificationEmail } from "../src/components/order-notification-email";

const resend = new Resend(process.env.RESEND_API_KEY);

// Scheduled atomically with fulfillment; recipients and order data are server-controlled.
export const sendOrderNotificationEmail = internalAction({
  args: { order_id: v.id("full_order") },
  handler: async (ctx, { order_id }) => {
    const order = await ctx.runQuery(
      internal.queries.full_order.getOrderByIdInternal,
      { id: order_id },
    );
    if (order?.status !== "fulfilled" || !order.order_number)
      throw new Error("Fulfilled order not found");
    const user = await ctx.runQuery(
      internal.queries.users.getUserByIdInternal,
      {
        id: order.user_id,
      },
    );
    if (!user?.email) throw new Error("Order customer email missing");

    const html = await render(
      OrderNotificationEmail({
        orderNumber: order.order_number,
        totalAmount: order.total_amount,
        customerEmail: user.email,
      }),
    );
    const { error } = await resend.emails.send(
      {
        from:
          process.env.RESEND_FROM_EMAIL ??
          "Raz-Plus Japan <onboarding@resend.dev>",
        to: "raz@smarted.jp",
        bcc: "kevin@smarted.jp",
        subject: `Order completed - ${order.order_number}`,
        html,
      },
      { idempotencyKey: `order-notification/${order_id}` },
    );
    if (error) throw new Error("Order notification delivery failed");
  },
});

/**
 * Sends a payment confirmation email to the user
 */
export const sendPaymentConfirmationEmail = internalAction({
  args: {
    userId: v.id("userTable"),
    orderNumber: v.string(),
    totalAmount: v.number(),
  },
  handler: async (ctx, { userId, orderNumber, totalAmount }) => {
    try {
      // Get user information
      const user = await ctx.runQuery(
        internal.queries.users.getUserByIdInternal,
        {
          id: userId,
        },
      );

      if (!user?.email) {
        console.error("User not found or email missing");
        return { success: false, error: "User not found or email missing" };
      }

      // Format order date
      const orderDate = new Date().toLocaleDateString("en-US", {
        year: "numeric",
        month: "long",
        day: "numeric",
      });

      // Render the email template
      const students = await ctx.runQuery(
        internal.queries.full_order.getPaymentEmailStudents,
        { orderNumber, userId },
      );
      const products = await ctx.runQuery(
        internal.queries.full_order.getPaymentEmailProducts,
        { orderNumber, userId },
      );
      const site = process.env.SITE_URL;
      const emailHtml = await render(
        PaymentConfirmationEmail({
          firstName: user.first_name ?? "Valued Customer",
          orderId: orderNumber,
          totalAmount: totalAmount,
          currency: "JPY",
          orderDate: orderDate,
          students,
          products,
          productsUrl:
            products.length && site
              ? site + "/dashboard/members/rem-starter"
              : undefined,
        }),
      );

      // Send email using Resend
      const { data, error } = await resend.emails.send({
        from:
          process.env.RESEND_FROM_EMAIL ??
          "Raz-Plus Japan <onboarding@resend.dev>",
        to: user.email,
        subject: "Payment Confirmed - Raz-Plus Japan",
        html: emailHtml,
      });

      if (error) {
        console.error("Error sending email:", error);
        return {
          success: false,
          error: error.message || "Failed to send email",
        };
      }

      console.log("Payment confirmation email sent successfully:", data);
      return { success: true, data };
    } catch (err) {
      console.error("Exception sending payment confirmation email:", err);
      return {
        success: false,
        error: (err as { message: string }).message || "Unknown error",
      };
    }
  },
});

/**
 * Sends renewal notice emails to users with students expiring in 1 month
 */
export const sendRenewalNoticeEmails = internalAction({
  args: {},
  handler: async (ctx) => {
    try {
      // Get all users with students expiring in 1 month
      const usersWithExpiringStudents = (await ctx.runQuery(
        internal.queries.student.getStudentsExpiringInOneMonth,
      )) as Array<{
        userId: string;
        userEmail: string;
        userFirstName: string;
        userLastName: string;
        expiringStudents: Array<{
          username: string;
          expiryDate: number | undefined;
          courseName?: string;
          coursePrice?: number;
        }>;
      }>;

      if (
        !usersWithExpiringStudents ||
        usersWithExpiringStudents.length === 0
      ) {
        console.log("No students expiring in 1 month");
        return { success: true, emailsSent: 0 };
      }

      let emailsSent = 0;
      const errors: string[] = [];

      // Send email to each user
      for (const userData of usersWithExpiringStudents) {
        try {
          if (!userData.userEmail) {
            console.error(`User ${userData.userId} has no email address`);
            errors.push(`User ${userData.userId}: No email address`);
            continue;
          }

          // Format expiring students data for email, filtering out any without expiry dates
          const expiringStudentsData = userData.expiringStudents
            .filter((student) => student.expiryDate !== undefined)
            .map((student) => ({
              username: student.username,
              expiryDate: student.expiryDate!,
              courseName: student.courseName,
              coursePrice: student.coursePrice,
            }));

          if (expiringStudentsData.length === 0) {
            continue;
          }

          // Render the email template
          const emailHtml = await render(
            RenewalNoticeEmail({
              firstName: userData.userFirstName,
              expiringStudents: expiringStudentsData,
            }),
          );

          // Send email using Resend
          const { error } = await resend.emails.send({
            from:
              process.env.RESEND_FROM_EMAIL ??
              "Raz-Plus Japan <onboarding@resend.dev>",
            to: userData.userEmail,
            subject: `Renewal Notice - ${expiringStudentsData.length} Student${expiringStudentsData.length > 1 ? "s" : ""} Expiring Soon`,
            html: emailHtml,
          });

          if (error) {
            console.error(
              `Error sending renewal email to ${userData.userEmail}:`,
              error,
            );
            errors.push(
              `${userData.userEmail}: ${error.message || "Failed to send email"}`,
            );
            continue;
          }

          console.log(
            `Renewal notice sent to ${userData.userEmail} for ${expiringStudentsData.length} student(s)`,
          );
          emailsSent++;
        } catch (err) {
          const errorMessage =
            (err as { message?: string }).message ?? "Unknown error";
          console.error(
            `Exception sending renewal email to ${userData.userEmail}:`,
            err,
          );
          errors.push(`${userData.userEmail}: ${errorMessage}`);
        }
      }

      return {
        success: errors.length === 0,
        emailsSent,
        errors: errors.length > 0 ? errors : undefined,
      };
    } catch (err) {
      console.error("Exception in sendRenewalNoticeEmails:", err);
      return {
        success: false,
        error: (err as { message?: string }).message ?? "Unknown error",
      };
    }
  },
});
