import { redirect } from "next/navigation";
import Dashboard from "@/components/Dashboard";
import { getSession } from "@/lib/session";

export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ demo?: string }> }) {
  const { demo } = await searchParams;
  if (demo) return <Dashboard mode="demo" userId="DEMO01" userName="Demo Trader" />;

  const session = await getSession();
  if (!session) redirect("/");
  return <Dashboard mode="live" userId={session.userId} userName={session.userName} />;
}
