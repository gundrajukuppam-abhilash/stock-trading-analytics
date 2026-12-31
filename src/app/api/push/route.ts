import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { cleanSettings, MAX_SUBS, pushReady, readState, writeState } from "@/lib/push-store";

// Phone alerts while the app is closed. GET: the public key; POST: sign this phone up (Zerodha login needed); DELETE: stop.
export async function GET() {
  return NextResponse.json({ ready: pushReady(), key: process.env.VAPID_PUBLIC_KEY ?? null });
}

function parseSub(v: unknown) {
  const s = v as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  if (!s || typeof s.endpoint !== "string" || !s.endpoint.startsWith("https://") || s.endpoint.length > 1000) return null;
  if (typeof s.keys?.p256dh !== "string" || typeof s.keys?.auth !== "string") return null;
  return { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } };
}

export async function POST(req: Request) {
  if (!pushReady()) return NextResponse.json({ error: "Phone alerts aren't set up on the server yet." }, { status: 503 });
  if (!(await getSession())) return NextResponse.json({ error: "Log in with Zerodha to turn on phone alerts." }, { status: 401 });
  const body = await req.json().catch(() => null);
  const sub = parseSub(body?.subscription);
  if (!sub) return NextResponse.json({ error: "Bad subscription." }, { status: 400 });
  const state = await readState();
  const others = state.subs.filter((s) => s.endpoint !== sub.endpoint);
  state.subs = [...others, { ...sub, settings: cleanSettings(body?.settings), addedAt: Date.now() }].slice(-MAX_SUBS);
  await writeState(state);
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: Request) {
  if (!pushReady()) return NextResponse.json({ ok: true });
  const body = await req.json().catch(() => null);
  const endpoint = typeof body?.endpoint === "string" ? body.endpoint : null;
  if (!endpoint) return NextResponse.json({ error: "Bad request." }, { status: 400 });
  const state = await readState();
  const left = state.subs.filter((s) => s.endpoint !== endpoint);
  if (left.length !== state.subs.length) await writeState({ ...state, subs: left });
  return NextResponse.json({ ok: true });
}
