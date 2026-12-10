import { getMemberSession } from "~/lib/member-session";
import { RemStarterPanel } from "./_components/remStarterPanel";

export default async function RemStarterPage() {
  await getMemberSession();
  return <RemStarterPanel />;
}
