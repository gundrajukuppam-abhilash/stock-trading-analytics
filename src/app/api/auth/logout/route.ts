import { NextRequest, NextResponse } from "next/server";
import { invalidateSession } from "@/lib/kite";
import { SESSION_COOKIE, getSession } from "@/lib/session";

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (session) {
    // Revoke the token at Zerodha too, not just locally.
    await invalidateSession(session.accessToken).catch(() => undefined);
  }
  const res = NextResponse.redirect(new URL("/", process.env.APP_URL ?? req.nextUrl.origin), 303);
  res.cookies.delete(SESSION_COOKIE);
  return res;
}
