import Link from "next/link";
import { getTranslations } from "next-intl/server";
import {
  ArrowLeft,
  UserPlus,
  User,
  Mail,
  Globe,
  KeyRound,
  LogIn,
  ChevronRight,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { PublicNavBar } from "~/components/ui/nav/publicNavBar";
import { publicSiteContainerClassName } from "~/lib/public-layout";
import { cn } from "~/lib/utils";
import { Button } from "~/components/ui/button";
import { Card, CardContent } from "~/components/ui/card";
import { isMemberSignupEnabled } from "~/lib/member-signup";

type Step = {
  icon: LucideIcon;
  title: string;
  content: ReactNode;
};

export const metadata = {
  title: "Getting Started | Raz-Plus Japan",
  description:
    "Learn how to create an account, add students, and start reading with Raz-Plus Japan",
};

export default async function GettingStartedPage() {
  const t = await getTranslations("GettingStarted");
  const memberSignupEnabled = isMemberSignupEnabled();

  const purchasingSteps: Step[] = [
    {
      icon: UserPlus,
      title: t(
        memberSignupEnabled ? "step_1_title" : "sign_up_closed_step_title",
      ),
      content: (
        <Link
          href="/sign-up"
          className="inline-flex items-center gap-2 font-semibold text-[#c83192] transition-colors hover:text-[#a92379]"
        >
          {t(memberSignupEnabled ? "step_1_link" : "sign_up_closed_step_link")}
          <ChevronRight className="h-4 w-4" />
        </Link>
      ),
    },
    {
      icon: User,
      title: t("step_2_title"),
      content: t("step_2_content"),
    },
    {
      icon: Mail,
      title: t("step_3_title"),
      content: t("step_3_content"),
    },
  ];

  const studentAccessSteps: Step[] = [
    {
      icon: Globe,
      title: t("student_step_1_title"),
      content: (
        <span>
          {t("student_step_1_prefix")}{" "}
          <a
            href="https://kidsa-z.com"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 font-semibold text-[#c83192] transition-colors hover:text-[#a92379]"
          >
            kidsa-z.com
            <span className="text-xs">↗</span>
          </a>{" "}
          {t("student_step_1_suffix")}
        </span>
      ),
    },
    {
      icon: KeyRound,
      title: t("student_step_2_title"),
      content: t("student_step_2_content"),
    },
    {
      icon: LogIn,
      title: t("student_step_3_title"),
      content: t("student_step_3_content"),
    },
  ];

  const sections = [
    {
      id: "purchasing",
      heading: t("purchasing_heading"),
      steps: purchasingSteps,
    },
    {
      id: "student-access",
      heading: t("student_access_heading"),
      steps: studentAccessSteps,
    },
  ];

  return (
    <main className="raz-brand min-h-screen overflow-x-hidden bg-white">
      <PublicNavBar branded />

      {/* Hero Section */}
      <section className="relative overflow-hidden bg-gradient-to-br from-[#c83192] via-[#a92379] to-[#651348]">
        <div
          className="absolute inset-0 opacity-10"
          style={{
            backgroundImage: `url("data:image/svg+xml,%3Csvg width='60' height='60' viewBox='0 0 60 60' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' fill-rule='evenodd'%3E%3Cg fill='%23ffffff' fill-opacity='0.4'%3E%3Cpath d='M36 34v-4h-2v4h-4v2h4v4h2v-4h4v-2h-4zm0-30V0h-2v4h-4v2h4v4h2V6h4V4h-4zM6 34v-4H4v4H0v2h4v4h2v-4h4v-2H6zM6 4V0H4v4H0v2h4v4h2V6h4V4H6z'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E")`,
          }}
        />
        <div
          className={cn(
            publicSiteContainerClassName,
            "relative z-10 py-12 md:py-16",
          )}
        >
          <Link
            href="/"
            className="mb-8 inline-flex items-center gap-2 text-[#fde8f5] transition-colors hover:text-white"
          >
            <ArrowLeft className="h-4 w-4" />
            {t("back_to_home")}
          </Link>
          <div className="mx-auto max-w-2xl">
            <h1 className="text-3xl font-bold tracking-tight text-white md:text-4xl lg:text-5xl">
              {t("header")}
            </h1>
            <p className="mt-4 text-lg text-[#fde8f5]">{t("subtitle")}</p>
          </div>
        </div>
        <div className="absolute right-0 -bottom-1 left-0">
          <svg
            viewBox="0 0 1440 120"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            className="block w-full"
            preserveAspectRatio="none"
          >
            <path
              d="M0 120L60 105C120 90 240 60 360 45C480 30 600 30 720 37.5C840 45 960 60 1080 67.5C1200 75 1320 75 1380 75L1440 75V120H1380C1320 120 1200 120 1080 120C960 120 840 120 720 120C600 120 480 120 360 120C240 120 120 120 60 120H0Z"
              fill="white"
            />
          </svg>
        </div>
      </section>

      {/* Steps */}
      <section className="bg-gradient-to-b from-[#fff8fc] to-white py-16 md:py-24">
        <div className={publicSiteContainerClassName}>
          <div className="mx-auto max-w-2xl space-y-14">
            {sections.map((section) => (
              <section
                key={section.id}
                aria-labelledby={`${section.id}-heading`}
              >
                <h2
                  id={`${section.id}-heading`}
                  className="mb-6 text-2xl font-bold tracking-tight text-[#8f1f69] md:text-3xl"
                >
                  {section.heading}
                </h2>
                <ol className="space-y-6">
                  {section.steps.map((step, index) => {
                    const Icon = step.icon;
                    return (
                      <li key={index}>
                        <Card className="overflow-hidden border-2 border-[#f4d5e8] bg-white shadow-sm transition-all duration-300 hover:border-[#edacd5] hover:shadow-lg">
                          <CardContent className="p-6 md:p-7">
                            <div className="flex items-start gap-4">
                              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-amber-500 to-orange-500 shadow-md">
                                <Icon className="h-6 w-6 text-white" />
                              </div>
                              <div className="min-w-0 flex-1">
                                <div className="mb-2 flex flex-wrap items-center gap-2">
                                  <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-800">
                                    {t("step_label", { number: index + 1 })}
                                  </span>
                                </div>
                                <h3 className="mb-3 text-lg font-bold text-gray-900 md:text-xl">
                                  {step.title}
                                </h3>
                                <div className="leading-relaxed text-gray-600 [&>a]:inline-flex">
                                  {step.content}
                                </div>
                              </div>
                            </div>
                          </CardContent>
                        </Card>
                      </li>
                    );
                  })}
                </ol>
              </section>
            ))}
          </div>
        </div>
      </section>

      {/* CTA Section */}
      <section className="bg-white py-16 md:py-20">
        <div className={publicSiteContainerClassName}>
          <div className="mx-auto max-w-2xl rounded-3xl bg-gradient-to-r from-[#c83192] to-[#8f1f69] p-8 text-center shadow-xl shadow-[#c83192]/20 md:p-12">
            <h2 className="mb-4 text-2xl font-bold text-white md:text-3xl">
              {t(
                memberSignupEnabled ? "cta_title" : "sign_up_closed_cta_title",
              )}
            </h2>
            <p className="mb-8 text-[#f9d8ec]">
              {t(
                memberSignupEnabled
                  ? "cta_subtitle"
                  : "sign_up_closed_cta_subtitle",
              )}
            </p>
            <Button
              asChild
              size="lg"
              variant="ghost"
              className="bg-white font-semibold text-[#8f1f69] shadow-lg shadow-[#651348]/25 transition-all hover:bg-[#fbe8f4] hover:text-[#651348]"
            >
              <Link href="/sign-up" className="inline-flex items-center gap-2">
                {t(
                  memberSignupEnabled
                    ? "cta_button"
                    : "sign_up_closed_cta_button",
                )}
                <ChevronRight className="h-5 w-5" />
              </Link>
            </Button>
          </div>
        </div>
      </section>
    </main>
  );
}
