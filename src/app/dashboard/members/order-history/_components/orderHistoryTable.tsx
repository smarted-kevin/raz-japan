"use client";
import {
  PaymentPeriod,
  InvoiceReference,
  type PaymentSnapshot,
} from "~/components/billing/paymentPeriod";

import { useTranslations } from "next-intl";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { dateDisplayFormat, formatYen, capitalize } from "~/lib/formatters";
import type { Id } from "@/convex/_generated/dataModel";
import Link from "next/link";
import {
  AccountItemList,
  type AccountItem,
} from "~/components/billing/accountItems";

type StudentOrderData = PaymentSnapshot & {
  id: Id<"student_order">;
  amount: number;
  order_id: Id<"full_order">;
  order_type: "new" | "renewal" | "reactivation";
  username: string;
  activation_id: Id<"activation_code"> | undefined;
};

type OrderData = {
  order_id: Id<"full_order">;
  total_amount: number;
  stripe_invoice_id?: string;
  order_number: string | undefined;
  created_date: number;
  status: "created" | "pending" | "fulfilled" | "refunded" | "canceled" | undefined;
  student_orders: StudentOrderData[];
  account_items?: AccountItem[];
};

export function OrderHistoryTable({ orders }: { orders: OrderData[] }) {
  const t = useTranslations("dashboard.members");

  if (orders.length === 0) {
    return (
      <div className="text-muted-foreground py-8 text-center">
        {t("no_orders_found")}
      </div>
    );
  }

  return (
    <Table>
      <TableHeader className="bg-primary-foreground">
        <TableRow>
          <TableHead>{t("date")}</TableHead>
          <TableHead>{t("order_number")}</TableHead>
          <TableHead>{t("total_amount")}</TableHead>
          <TableHead>{t("students")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {[...orders]
          .sort((a, b) => b.created_date - a.created_date)
          .map((order) => (
            <TableRow key={order.order_id}>
              <TableCell className="font-medium">
                {dateDisplayFormat(order.created_date)}
              </TableCell>
              <TableCell>
                <Link
                  href={`/dashboard/members/order-history/${order.order_id}`}
                  className="text-primary font-medium hover:underline"
                >
                  {order.order_number ?? "N/A"}
                </Link>
              </TableCell>
              <TableCell>
                {order.student_orders.some((so) => so.activation_id)
                  ? formatYen(0)
                  : formatYen(order.total_amount)}
                <InvoiceReference invoiceId={order.stripe_invoice_id} />
              </TableCell>
              <TableCell>
                <div className="flex flex-col gap-1">
                  <AccountItemList items={order.account_items} />
                  {order.student_orders.map((student_order) => (
                    <div
                      key={student_order.id}
                      className="flex items-center gap-2 text-sm"
                    >
                      <span className="font-medium">
                        {student_order.username}
                      </span>
                      <span className="bg-muted rounded-full px-2 py-0.5 text-xs">
                        {student_order.billing_model ===
                        "monthly_subscription" ? (
                          <PaymentPeriod payment={student_order} />
                        ) : (
                          capitalize(student_order.order_type)
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              </TableCell>
            </TableRow>
          ))}
      </TableBody>
    </Table>
  );
}
