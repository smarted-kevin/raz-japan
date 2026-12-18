"use client";
import {
  PaymentPeriod,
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
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import { Button } from "~/components/ui/button";
import { dateDisplayFormat, formatYen } from "~/lib/formatters";
import type { Id } from "@/convex/_generated/dataModel";
import Link from "next/link";
import {
  AccountItemList,
  type AccountItem,
} from "~/components/billing/accountItems";
import { ChevronRight } from "lucide-react";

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
  order_number: string | undefined;
  created_date: number;
  display_status?: string;
  status: "created" | "pending" | "fulfilled" | "refunded" | "canceled" | undefined;
  student_orders: StudentOrderData[];
  account_items?: AccountItem[];
};

const ORDERS_LIMIT = 5;

export function UserOrdersSection({
  userId,
  orders,
}: {
  userId: Id<"userTable">;
  orders: OrderData[];
}) {
  const t = useTranslations("dashboard.admin.users");
  const tb = useTranslations("billing");
  const tc = useTranslations("dashboard.admin.common");
  const displayedOrders = [...orders]
    .sort((a, b) => b.created_date - a.created_date)
    .slice(0, ORDERS_LIMIT);
  const hasMore = orders.length > ORDERS_LIMIT;

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-base sm:text-lg">
          {t("order_summary", { count: orders.length })}
        </CardTitle>
        {hasMore && (
          <Button variant="outline" size="sm" asChild>
            <Link href={`/dashboard/admin/users/${userId}/orders`}>
              {tc("see_all")}
              <ChevronRight className="ml-1 h-4 w-4" />
            </Link>
          </Button>
        )}
      </CardHeader>
      <CardContent>
        {orders.length === 0 ? (
          <p className="text-muted-foreground py-4 text-sm">
            {t("no_orders_for_user")}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader className="bg-muted/50">
                <TableRow>
                  <TableHead>{tc("date")}</TableHead>
                  <TableHead>{tc("order_number")}</TableHead>
                  <TableHead>{tc("status")}</TableHead>
                  <TableHead className="text-right">{tc("total")}</TableHead>
                  <TableHead></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {displayedOrders.map((order) => {
                  const displayTotal = order.student_orders.some(
                    (so) => so.activation_id,
                  )
                    ? 0
                    : order.total_amount;
                  return (
                    <TableRow key={order.order_id}>
                      <TableCell className="font-medium">
                        {dateDisplayFormat(order.created_date)}
                      </TableCell>
                      <TableCell>
                        <Link
                          href={`/dashboard/admin/orders/${order.order_id}`}
                          className="text-primary font-medium hover:underline"
                        >
                          {order.order_number ?? tc("na")}
                        </Link>
                        <AccountItemList items={order.account_items} />
                        {order.student_orders
                          .filter(
                            (so) => so.billing_model === "monthly_subscription",
                          )
                          .map((so) => (
                            <PaymentPeriod key={so.id} payment={so} />
                          ))}
                      </TableCell>
                      <TableCell>
                        <span className="bg-muted inline-flex items-center rounded-full px-2 py-0.5 text-xs">
                          {order.display_status ? tb(order.display_status) : tc("na")}
                        </span>
                      </TableCell>
                      <TableCell className="text-right">
                        {formatYen(displayTotal)}
                      </TableCell>
                      <TableCell>
                        <Button variant="ghost" size="sm" asChild>
                          <Link
                            href={`/dashboard/admin/orders/${order.order_id}`}
                            className="text-primary"
                          >
                            {tc("view")}
                          </Link>
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
