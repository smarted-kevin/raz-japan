import { AdminSubscriptionsPanel } from "~/components/billing/adminSubscriptionsPanel";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { countsTowardLimit } from "@/convex/lib/classroomCapacity";
import { fetchQuery } from "convex/nextjs";
import { getTranslations } from "next-intl/server";
import type { ClassroomStudentData } from "../../_actions/schemas";
import ClassroomStudentTable from "./_components/classroomStudentTable";
import StudentCounts from "./_components/studentCounts";
import AddStudentsButton from "./_components/addStudentsButton";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { Button } from "~/components/ui/button";
import { getToken } from "~/lib/auth-server";
import { redirect } from "next/navigation";

export default async function ClassroomPage(props: {
  params: Promise<{ id: Id<"classroom"> }>;
}) {
  const token = await getToken();
  if (!token) redirect("/sign-in");
  const params = await props.params;
  const [classroom, students] = await Promise.all([
    fetchQuery(
      api.queries.classroom.getClassroomById,
      { id: params.id },
      { token },
    ),
    fetchQuery(
      api.queries.student.getStudentsByClassroomId,
      {
        classroom_id: params.id,
      },
      { token },
    ),
  ]);

  const studentsData = students as ClassroomStudentData[];
  const t = await getTranslations("dashboard.admin.classrooms");

  return (
    <>
      <main className="flex min-h-screen flex-col gap-y-8 p-24">
        <div className="flex items-center gap-x-2">
          <Link
            href={`/dashboard/admin/classrooms`}
            className="flex items-center gap-x-2"
          >
            <Button variant="outline">
              <ArrowLeft className="size-4" />
              <span>{t("back_to_classrooms")}</span>
            </Button>
          </Link>
        </div>
        <h1 className="text-2xl font-bold">
          {t("classroom_prefix", { name: classroom?.classroom_name ?? "" })}
        </h1>
        <div className="flex items-center justify-between">
          <StudentCounts students={studentsData} />
          {classroom && (
            <AddStudentsButton
              classroomId={params.id}
              courseId={classroom.course_id}
              currentStudentCount={studentsData.filter(countsTowardLimit).length}
            />
          )}
        </div>
        {students.length > 0 && (
          <ClassroomStudentTable students={studentsData} />
        )}
        <AdminSubscriptionsPanel classroomId={params.id} />
        {students.length < 1 && <p>{t("no_students_in_classroom")}</p>}
      </main>
    </>
  );
}
