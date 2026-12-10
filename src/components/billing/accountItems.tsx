"use client";
import { useTranslations } from "next-intl";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { formatYen } from "~/lib/formatters";

/** One-time account add-on line (e.g. REM Starter); not tied to a student. */
export type AccountItem = { course_name: string; amount: number };

/** Compact list for order summary tables. */
export function AccountItemList({ items }: { items?: AccountItem[] }) {
  const t = useTranslations("billing");
  if (!items?.length) return null;
  return (
    <>
      {items.map((item, index) => (
        <div key={index} className="flex items-center gap-2 text-sm">
          <span className="font-medium">{item.course_name}</span>
          <span className="bg-muted rounded-full px-2 py-0.5 text-xs">
            {t("account_one_time_payment")}
          </span>
        </div>
      ))}
    </>
  );
}

/** Receipt table for orders that contain account add-ons. */
export function AccountItemsTable({ items }: { items?: AccountItem[] }) {
  const t = useTranslations("billing");
  if (!items?.length) return null;
  return (
    <div className="overflow-hidden rounded-lg border print:rounded print:border">
      <Table>
        <TableHeader className="bg-primary-foreground print:bg-gray-100">
          <TableRow className="print:border-b">
            <TableHead className="print:font-bold print:text-black">
              {t("course_name")}
            </TableHead>
            <TableHead className="print:font-bold print:text-black">
              {t("product_type")}
            </TableHead>
            <TableHead className="text-right print:font-bold print:text-black">
              {t("price_jpy")}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((item, index) => (
            <TableRow key={index} className="print:border-b">
              <TableCell className="font-medium print:text-black">
                {item.course_name}
              </TableCell>
              <TableCell className="print:text-black">
                {t("account_one_time_payment")}
              </TableCell>
              <TableCell className="text-right print:text-black">
                {formatYen(item.amount)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
