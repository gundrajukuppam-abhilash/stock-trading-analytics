import "server-only";
import { sendNotification } from "web-push";
import type { PushSub } from "./push-store";

export interface PushPayload {
  title: string;
  body: string;
  tag: string;
  url?: string;
}

/** Sends one notification; returns false when the phone has dropped the subscription (remove it). */
export async function pushTo(sub: PushSub, msg: PushPayload): Promise<boolean> {
  try {
    await sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, JSON.stringify({ url: "/", ...msg }), {
      vapidDetails: { subject: process.env.APP_URL || "https://stock-trading-analytics-alpha.vercel.app", publicKey: process.env.VAPID_PUBLIC_KEY!, privateKey: process.env.VAPID_PRIVATE_KEY! },
      TTL: 20 * 60,
      urgency: "high",
      topic: msg.tag.replace(/[^A-Za-z0-9_-]/g, "").slice(-32),
    });
    return true;
  } catch (err) {
    const code = (err as { statusCode?: number }).statusCode;
    if (code === 404 || code === 410) return false;
    console.error("Push failed", code, err);
    return true;
  }
}
