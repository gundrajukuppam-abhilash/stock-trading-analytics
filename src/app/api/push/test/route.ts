import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { pushReady, readState } from "@/lib/push-store";
import { pushTo } from "@/lib/push-send";

// Sends a test notification to this phone, so you can check alerts arrive with the app closed.
export async function POST(req: Request) {
  if (!pushReady()) return NextResponse.json({ error: "Phone alerts aren't set up on the server yet." }, { status: 503 });
  if (!(await getSession())) return NextResponse.json({ error: "Log in with Zerodha first." }, { status: 401 });
  const body = await req.json().catch(() => null);
  const sub = (await readState()).subs.find((s) => s.endpoint === body?.endpoint);
  if (!sub) return NextResponse.json({ error: "This phone isn't signed up." }, { status: 404 });
  await pushTo(sub, { title: "Test alert", body: "Phone alerts are on. Calls will show here.", tag: "test" });
  return NextResponse.json({ ok: true });
}
