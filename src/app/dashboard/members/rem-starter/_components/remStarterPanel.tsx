"use client";

import { useState } from "react";
import { useAction, useQuery } from "convex/react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { BookOpen, PlayCircle } from "lucide-react";
import {
  captureCheckoutStarted,
  checkoutAnalyticsContext,
} from "~/lib/analytics";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import { formatYen } from "~/lib/formatters";

export function RemStarterPanel() {
  const t = useTranslations("account_addon");
  const locale = useLocale();
  const data = useQuery(api.accountPurchases.memberAccountAddon);
  const content = useQuery(api.accountPurchases.memberAccountAddonContent);
  const returned = useSearchParams().get("purchase");
  // Reactive status: access appears only after the verified Stripe webhook.
  const status = useQuery(
    api.accountPurchases.purchaseStatus,
    returned ? { id: returned as Id<"account_purchase"> } : "skip",
  );
  const checkout = useAction(api.accountCheckout.createAccountCheckout);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function purchase() {
    if (!data?.course) return;
    setBusy(true);
    setError(false);
    try {
      const result = await checkout({
        course_id: data.course._id,
        analytics: checkoutAnalyticsContext(locale),
      });
      await captureCheckoutStarted(result.url, "account", locale);
      window.location.assign(result.url);
    } catch {
      setError(true);
      setBusy(false);
    }
  }

  if (data === undefined)
    return (
      <p role="status" className="mx-auto w-full max-w-4xl">
        {t("loading")}
      </p>
    );

  const entitled = data.state === "purchased" || data.state === "bundled";
  const confirming =
    !!returned && !entitled && status?.status !== "expired" && !error;

  return (
    <main className="mx-auto w-full max-w-4xl space-y-6">
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold">
          {data.course?.course_name ?? t("title")}
        </h1>
        <p className="text-muted-foreground">{t("description")}</p>
        <Link href="/dashboard/members" className="text-primary underline">
          {t("back_members")}
        </Link>
      </div>

      {confirming && (
        <p role="status" aria-live="polite" className="rounded border p-4">
          {t("confirming_payment")}
        </p>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {t("checkout_error")}
        </p>
      )}

      {entitled ? (
        <Card>
          <CardHeader>
            <CardTitle>
              {t(data.state === "bundled" ? "included_title" : "owned_title")}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {content === undefined ? (
              <p role="status">{t("loading")}</p>
            ) : (
              <ul className="space-y-3">
                {(
                  [
                    ["child_video_url", "child_video", PlayCircle],
                    ["parent_video_url", "parent_video", PlayCircle],
                    ["guide_url", "guide", BookOpen],
                  ] as const
                ).map(([key, label, Icon]) => {
                  const href = content?.[key];
                  return (
                    <li key={key} className="flex items-center gap-3">
                      <Icon className="size-5 shrink-0" aria-hidden />
                      {href ? (
                        <a
                          href={href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-primary underline"
                        >
                          {t(label)}
                        </a>
                      ) : (
                        <span>
                          {t(label)} · {t("coming_soon")}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>{t("buy_title")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <ul className="list-disc space-y-1 pl-5">
              <li>{t("feature_1")}</li>
              <li>{t("feature_2")}</li>
              <li>{t("feature_3")}</li>
            </ul>
            {data.course && (
              <p className="text-2xl font-bold">
                {formatYen(data.course.price)}{" "}
                <span className="text-muted-foreground text-sm font-normal">
                  {t("one_time")}
                </span>
              </p>
            )}
            {data.state === "purchasable" ? (
              <>
                <p className="text-muted-foreground text-sm">{t("terms")}</p>
                <Button
                  type="button"
                  disabled={busy}
                  onClick={() => void purchase()}
                >
                  {busy ? t("redirecting") : t("buy")}
                </Button>
              </>
            ) : data.state === "pending" ? (
              <>
                <p>{t("state_pending")}</p>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void purchase()}
                >
                  {t("resume_checkout")}
                </Button>
              </>
            ) : (
              <p role="status">{t(`state_${data.state}`)}</p>
            )}
          </CardContent>
        </Card>
      )}
    </main>
  );
}
