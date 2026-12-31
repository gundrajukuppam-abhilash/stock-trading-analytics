import Dashboard, { type DashboardTab } from "@/components/Dashboard";
import { getSession } from "@/lib/session";

const TABS: DashboardTab[] = ["home", "nifty", "signals", "algo", "analysis", "account", "trades"];

/** One app for everyone: guests get the free screens, a Zerodha login unlocks the rest. Opens on Home. */
export default async function Home({ searchParams }: { searchParams: Promise<{ error?: string; view?: string }> }) {
  const { error, view } = await searchParams;
  const session = await getSession().catch(() => null);
  const initialTab = TABS.find((t) => t === view) ?? "home";
  return session ? (
    <Dashboard mode="live" userId={session.userId} userName={session.userName} initialTab={initialTab} error={error} />
  ) : (
    <Dashboard mode="guest" initialTab={initialTab} error={error} />
  );
}
