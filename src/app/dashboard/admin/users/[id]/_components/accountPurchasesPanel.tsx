"use client";
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import { Input } from "~/components/ui/input";
import { dateDisplayFormat, formatYen } from "~/lib/formatters";

/** Admin view of one member's account add-on purchases (e.g. REM Starter). */
export function AccountPurchasesPanel({
  userId,
  canManage,
}: {
  userId: Id<"userTable">;
  canManage: boolean;
}) {
  const t = useTranslations("account_addon");
  const rows = useQuery(api.accountPurchases.userAccountPurchases, {
    user_id: userId,
  });
  const revoke = useMutation(api.accountPurchases.revoke);
  const clearError = useMutation(api.accountPurchases.clearError);
  const [revoking, setRevoking] = useState<Id<"account_purchase">>();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function run(task: () => Promise<unknown>) {
    setBusy(true);
    setError(false);
    try {
      await task();
      setRevoking(undefined);
      setReason("");
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  if (rows === undefined) return <p role="status">{t("loading")}</p>;
  if (rows.length === 0) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("admin_title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && (
          <p role="alert" className="text-destructive text-sm">
            {t("admin_error")}
          </p>
        )}
        <ul className="divide-y">
          {rows.map((row) => (
            <li key={row._id} className="space-y-2 py-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{row.course_name}</span>
                <span className="bg-muted rounded-full px-2 py-0.5 text-xs">
                  {t(`status_${row.status}`)}
                </span>
                <span>{formatYen(row.amount)}</span>
                {row.paid_at && <span>{dateDisplayFormat(row.paid_at)}</span>}
                <Link
                  className="text-primary underline"
                  href={"/dashboard/admin/orders/" + row.order_id}
                >
                  {row.order_number ?? t("order")}
                </Link>
              </div>
              {row.revoke_reason && (
                <p className="text-muted-foreground">
                  {t("revoked_reason", { reason: row.revoke_reason })}
                </p>
              )}
              {row.error && (
                <p className="text-destructive">{t("needs_review")}</p>
              )}
              {canManage && (
                <div className="flex flex-wrap items-end gap-2">
                  {row.status === "paid" && revoking !== row._id && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setRevoking(row._id)}
                    >
                      {t("revoke")}
                    </Button>
                  )}
                  {revoking === row._id && (
                    <form
                      className="flex flex-wrap items-end gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void run(() => revoke({ id: row._id, reason }));
                      }}
                    >
                      <label className="space-y-1">
                        <span className="block">{t("revoke_reason")}</span>
                        <Input
                          value={reason}
                          required
                          maxLength={500}
                          onChange={(e) => setReason(e.target.value)}
                        />
                      </label>
                      <Button type="submit" size="sm" disabled={busy}>
                        {t("confirm_revoke")}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setRevoking(undefined)}
                      >
                        {t("cancel")}
                      </Button>
                    </form>
                  )}
                  {row.error &&
                    row.status !== "reserved" &&
                    row.status !== "open" && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          void run(() => clearError({ id: row._id }))
                        }
                      >
                        {t("mark_resolved")}
                      </Button>
                    )}
                </div>
              )}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
