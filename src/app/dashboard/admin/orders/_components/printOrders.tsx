"use client";

import { useState } from "react";
import { useConvex } from "convex/react";
import { useTranslations } from "next-intl";
import { FileDown } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { downloadCSV } from "~/lib/csvExport";
import { orderStatuses } from "./orderTable";
import {
  japanTime,
  orderCsv,
  orderRange,
  type ExportRow,
  type ExportPage,
} from "./orderExport";

export default function PrintOrders() {
  const convex = useConvex();
  const t = useTranslations("dashboard.admin.orders.export");
  const billing = useTranslations("billing");
  const [period, setPeriod] = useState("this");
  const [status, setStatus] = useState("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function download() {
    const range = orderRange(period, from, to);
    if (!range) return setMessage(t("invalid"));
    setBusy(true);
    setMessage("");
    try {
      const rows: ExportRow[] = [];
      let cursor: string | null = null;
      while (true) {
        const page: ExportPage = await convex.query(
          api.queries.full_order.exportOrders,
          {
            ...range,
            status,
            cursor,
          },
        );
        rows.push(...page.rows);
        if (page.isDone) break;
        cursor = page.continueCursor;
      }
      if (!rows.length) return setMessage(t("empty"));
      const csv = orderCsv(rows, (key) => t(`headers.${key}`));
      const date = japanTime(range.start).slice(0, 10);
      downloadCSV(csv, `orders-${date}-${status}.csv`);
      setMessage(t("success", { count: rows.length }));
    } catch {
      setMessage(t("error"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog onOpenChange={() => setMessage("")}>
      <DialogTrigger asChild>
        <Button>
          <FileDown />
          {t("title")}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onChange={() => setMessage("")}
          onSubmit={(event) => {
            event.preventDefault();
            void download();
          }}
        >
          <fieldset disabled={busy} className="grid gap-4 text-sm">
            <label className="grid gap-2">
              {t("period")}
              <select
                className="bg-background h-9 rounded-md border px-2"
                value={period}
                onChange={(e) => setPeriod(e.target.value)}
              >
                {(["this", "last", "custom"] as const).map((key) => (
                  <option key={key} value={key}>
                    {t(key)}
                  </option>
                ))}
              </select>
            </label>
            {period === "custom" && (
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="grid gap-2">
                  {t("from")}
                  <Input
                    type="date"
                    required
                    value={from}
                    onChange={(e) => setFrom(e.target.value)}
                  />
                </label>
                <label className="grid gap-2">
                  {t("to")}
                  <Input
                    type="date"
                    required
                    min={from}
                    value={to}
                    onChange={(e) => setTo(e.target.value)}
                  />
                </label>
              </div>
            )}
            <label className="grid gap-2">
              {t("status")}
              <select
                className="bg-background h-9 rounded-md border px-2"
                value={status}
                onChange={(e) => setStatus(e.target.value)}
              >
                {orderStatuses.map((key) => (
                  <option key={key} value={key}>
                    {billing(key)}
                  </option>
                ))}
              </select>
            </label>
          </fieldset>
          <p role="status" className="text-sm">
            {message}
          </p>
          <DialogFooter>
            <Button type="submit" disabled={busy}>
              {busy ? t("busy") : t("download")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
