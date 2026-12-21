import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { KITE_LOGIN_URL, kiteConfig } from "@/lib/kite";
import { STATE_COOKIE } from "@/lib/session";

/** Step 1: send the user to Zerodha's login page. */
export async function GET(req: NextRequest) {
  let apiKey: string;
  try {
    ({ apiKey } = kiteConfig());
  } catch (err) {
    console.error(err);
    const home = new URL("/", process.env.APP_URL ?? req.nextUrl.origin);
    home.searchParams.set("error", "Zerodha login isn't set up on this site yet (missing Kite API keys)");
    return NextResponse.redirect(home);
  }
  const state = randomBytes(16).toString("hex");

  const url = new URL(KITE_LOGIN_URL);
  url.searchParams.set("v", "3");
  url.searchParams.set("api_key", apiKey);
  // Kite echoes redirect_params back on the callback; we use it as a CSRF state check.
  url.searchParams.set("redirect_params", new URLSearchParams({ state }).toString());

  const res = NextResponse.redirect(url);
  res.cookies.set(STATE_COOKIE, state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 600,
  });
  return res;
}
