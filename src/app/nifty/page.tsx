import type { Metadata } from "next";
import Dashboard from "@/components/Dashboard";
import { getSession } from "@/lib/session";

export const metadata: Metadata = {
  title: "Nifty 50 analysis — moves and channels | TradeLens",
  description: "How much Nifty moves (standard deviation) and price channels with CE / PE calls for Nifty and its stocks.",
};

/** Nifty analysis inside the same app shell as every other screen; works with or without a Zerodha login. */
export default async function NiftyPage() {
  const session = await getSession().catch(() => null);
  return session ? (
    <Dashboard mode="live" userId={session.userId} userName={session.userName} initialTab="nifty" />
  ) : (
    <Dashboard mode="guest" initialTab="nifty" />
  );
}
