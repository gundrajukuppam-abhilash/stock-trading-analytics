import { NextRequest, NextResponse } from "next/server";
import { createSession } from "@/lib/kite";
import { SESSION_COOKIE, STATE_COOKIE, nextKiteExpiry, seal } from "@/lib/session";

/** Step 2: Zerodha redirects here with ?request_token=...&status=success&state=... */
export async function GET(req: NextRequest) {
  const appUrl = process.env.APP_URL ?? req.nextUrl.origin;
  const fail = (reason: string) => NextResponse.redirect(new URL(`/?error=${encodeURIComponent(reason)}`, appUrl));

  const params = req.nextUrl.searchParams;
  const requestToken = params.get("request_token");
  if (params.get("status") !== "success" || !requestToken) return fail("Login was cancelled");

  const expectedState = req.cookies.get(STATE_COOKIE)?.value;
  if (!expectedState || params.get("state") !== expectedState) return fail("Login session expired, please try again");

  try {
    const data = await createSession(requestToken);
    const expiresAt = nextKiteExpiry();
    const res = NextResponse.redirect(new URL("/dashboard", appUrl));
    res.cookies.set(
      SESSION_COOKIE,
      seal({ accessToken: data.access_token, userId: data.user_id, userName: data.user_name, expiresAt }),
      {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/",
        expires: new Date(expiresAt),
      },
    );
    res.cookies.delete(STATE_COOKIE);
    return res;
  } catch (err) {
    console.error("Kite session exchange failed", err);
    return fail("Could not complete Zerodha login");
  }
}
