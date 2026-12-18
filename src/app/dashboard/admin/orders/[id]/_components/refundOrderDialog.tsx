"use client";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { useAction } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
} from "~/components/ui/dialog";
import { dateDisplayFormat, formatYen } from "~/lib/formatters";

export type AdminOrderData = NonNullable<
  FunctionReturnType<
    typeof api.queries.full_order.getOrderByIdWithUserAndStudentData
  >
>;
const reasons = ["requested_by_customer", "duplicate"] as const;

export function RefundOrderDialog({ order }: { order: AdminOrderData }) {
  const t = useTranslations("refund");
  const issue = useAction(api.refunds.issue);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [late, setLate] = useState(false);
  const [reason, setReason] = useState<(typeof reasons)[number]>(reasons[0]);
  const paid = order.total_amount;
  const refunded = order.refunded_amount ?? 0;
  const [confirmedAmount, setConfirmedAmount] = useState(0);
  const changed =
    open && !busy && (!order.can_refund || confirmedAmount !== paid - refunded);

  async function confirm() {
    if (changed || busy) return;
    setBusy(true);
    setError(false);
    try {
      await issue({
        id: order.order_id,
        reason,
        expected_amount: confirmedAmount,
      });
      setOpen(false);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  if (!order.can_refund && !order.stripe_refund_id && !busy && !error)
    return null;
  const failed = (
    <p className="text-destructive text-sm" role="alert">
      {t("error")}
    </p>
  );
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      {order.stripe_refund_id && (
        <section
          aria-live="polite"
          className="bg-muted flex-1 space-y-1 rounded-lg p-4 text-sm"
        >
          <h2 className="font-semibold">{t("details")}</h2>
          <p>
            {t("totals", {
              original: formatYen(paid),
              refunded: formatYen(refunded),
              net: formatYen(paid - refunded),
            })}
          </p>
          {order.refunded_at && (
            <p>{t("date", { date: dateDisplayFormat(order.refunded_at) })}</p>
          )}
          <p className="break-all">
            {order.refund_source === "admin" ? t("admin") : t("stripe")} ·{" "}
            {order.stripe_refund_id}
          </p>
          {order.refund_reason && (
            <p>
              {t("reason")} ·{" "}
              {[
                "requested_by_customer",
                "duplicate",
                "fraudulent",
                "expired_uncaptured_charge",
              ].includes(order.refund_reason)
                ? t(order.refund_reason)
                : t("other")}
            </p>
          )}
        </section>
      )}
      {error && !open && failed}
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (busy) return;
          if (value) {
            setConfirmedAmount(paid - refunded);
            setLate(Date.now() - order.created_date > 7 * 86400000);
            setError(false);
          }
          setOpen(value);
        }}
      >
        {order.can_refund && (
          <DialogTrigger asChild>
            <Button
              variant="destructive"
              className="ml-auto print:hidden"
              disabled={busy}
            >
              {t("title")}
            </Button>
          </DialogTrigger>
        )}
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("title")}</DialogTitle>
            <DialogDescription>{t("warning")}</DialogDescription>
          </DialogHeader>
          <p>
            {t("order", {
              number: order.order_number ?? order.order_id,
              amount: formatYen(paid),
            })}
          </p>
          {late && (
            <p className="text-sm font-medium text-amber-800 dark:text-amber-300">
              {t("late")}
            </p>
          )}
          <label className="grid gap-2 text-sm">
            {t("reason")}
            <select
              disabled={busy}
              value={reason}
              onChange={(e) =>
                setReason(
                  reasons.find((r) => r === e.target.value) ?? reasons[0],
                )
              }
              className="bg-background rounded-md border p-2"
            >
              {reasons.map((r) => (
                <option value={r} key={r}>
                  {t(r)}
                </option>
              ))}
            </select>
          </label>
          {changed ? (
            <p className="text-destructive text-sm" role="alert">
              {t("changed")}
            </p>
          ) : (
            error && failed
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              {t("cancel")}
            </Button>
            {order.can_refund && (
              <Button
                variant="destructive"
                disabled={busy || changed}
                onClick={confirm}
              >
                {busy
                  ? t("busy")
                  : t("confirm", { amount: formatYen(confirmedAmount) })}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
