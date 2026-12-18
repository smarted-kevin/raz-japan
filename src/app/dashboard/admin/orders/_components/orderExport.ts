import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";

export type ExportPage = FunctionReturnType<
  typeof api.queries.full_order.exportOrders
>;
export type ExportRow = ExportPage["rows"][number];
const day = 86400000;
const jst = 9 * 3600000;

export function japanTime(ms: number) {
  return new Date(ms + jst).toISOString().slice(0, 19).replace("T", " ");
}

export function orderRange(
  period: string,
  from: string,
  to: string,
  now = Date.now(),
) {
  if (period === "custom") {
    const start = Date.parse(from + "T00:00:00+09:00");
    const end = Date.parse(to + "T00:00:00+09:00");
    if (
      !(start <= end) ||
      japanTime(start).slice(0, 10) !== from ||
      japanTime(end).slice(0, 10) !== to
    )
      return null;
    return { start, endExclusive: end + day };
  }
  const today = new Date(now + jst);
  const month = today.getUTCMonth() - (period === "last" ? 1 : 0);
  const first = (m: number) => Date.UTC(today.getUTCFullYear(), m, 1) - jst;
  return { start: first(month), endExclusive: first(month + 1) };
}

export const columns = [
  "number",
  "stripeOrder",
  "email",
  "amount",
  "products",
  "usernames",
  "created",
  "status",
  "currency",
  "id",
  "customer",
  "payment",
  "invoice",
  "subscription",
  "refund",
  "refundStatus",
  "refunded",
] as const satisfies readonly (keyof ExportRow)[];

function cell(value: string | number | undefined) {
  if (typeof value === "number") return String(value);
  const raw = value ?? "";
  // Prevent spreadsheet formulas in customer-controlled text.
  const safe = /^\s*[=+@-]|^[\t\r\n]/.test(raw) ? "'" + raw : raw;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function orderCsv(
  rows: ExportRow[],
  header: (key: (typeof columns)[number]) => string,
) {
  const lines = [columns.map((key) => cell(header(key))).join(",")];
  for (const row of rows) {
    lines.push(
      columns
        .map((key) =>
          cell(key === "created" ? japanTime(row.created) : row[key]),
        )
        .join(","),
    );
  }
  return "\uFEFF" + lines.join("\r\n");
}
