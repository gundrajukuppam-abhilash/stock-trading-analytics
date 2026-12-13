import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";

/**
 * The Kite access token lives only in an encrypted, httpOnly cookie in the
 * user's browser. Nothing is stored server-side, so the app needs no database.
 */
export interface KiteSession {
  accessToken: string;
  userId: string;
  userName: string;
  /** Unix ms. Kite tokens expire at 6:00 AM IST the next day. */
  expiresAt: number;
}

export const SESSION_COOKIE = "kta_session";
export const STATE_COOKIE = "kta_oauth_state";

function key(): Buffer {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("SESSION_SECRET must be set to a random string of at least 32 characters");
  }
  return createHash("sha256").update(secret).digest();
}

export function seal(data: KiteSession): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(data), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

export function unseal(token: string): KiteSession | null {
  try {
    const raw = Buffer.from(token, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", key(), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    const json = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
    const session = JSON.parse(json) as KiteSession;
    return session.expiresAt > Date.now() ? session : null;
  } catch {
    return null;
  }
}

/** Next 6:00 AM IST (00:30 UTC) after now — when Kite invalidates access tokens. */
export function nextKiteExpiry(now = new Date()): number {
  const expiry = new Date(now);
  expiry.setUTCHours(0, 30, 0, 0);
  if (expiry.getTime() <= now.getTime()) expiry.setUTCDate(expiry.getUTCDate() + 1);
  return expiry.getTime();
}

export async function getSession(): Promise<KiteSession | null> {
  const jar = await cookies();
  const value = jar.get(SESSION_COOKIE)?.value;
  return value ? unseal(value) : null;
}
