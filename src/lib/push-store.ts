import "server-only";
import { get, put } from "@vercel/blob";
import { DEFAULT_SETTINGS, type TraderSettings } from "./nifty-options";

/**
 * Phone alert subscriptions and the alerts already sent today, kept in one private Vercel Blob file
 * (the app has no database). Needs BLOB_READ_WRITE_TOKEN, which Vercel adds when a Blob store is connected.
 */
export interface PushSub {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  settings: TraderSettings;
  addedAt: number;
}

export interface PushState {
  subs: PushSub[];
  sent: { day: string; tags: string[] };
}

const PATH = "push/state.json";
/** Phones and browsers a single Zerodha login can sign up. */
export const MAX_SUBS = 6;

export const pushReady = () => !!(process.env.BLOB_READ_WRITE_TOKEN && process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);

export async function readState(): Promise<PushState> {
  const empty: PushState = { subs: [], sent: { day: "", tags: [] } };
  const res = await get(PATH, { access: "private", useCache: false });
  if (!res || res.statusCode !== 200 || !res.stream) return empty;
  try {
    const v = JSON.parse(await new Response(res.stream).text()) as Partial<PushState>;
    return { subs: Array.isArray(v.subs) ? v.subs : [], sent: v.sent ?? empty.sent };
  } catch {
    return empty;
  }
}

export async function writeState(s: PushState): Promise<void> {
  await put(PATH, JSON.stringify(s), { access: "private", allowOverwrite: true, addRandomSuffix: false, contentType: "application/json" });
}

/** Only the numbers the alert text uses, with sane bounds. */
export function cleanSettings(v: unknown): TraderSettings {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const num = (k: keyof TraderSettings, lo: number, hi: number) => {
    const x = Number(o[k]);
    return Number.isFinite(x) && x >= lo && x <= hi ? x : (DEFAULT_SETTINGS[k] as number);
  };
  return { capital: num("capital", 1000, 1e9), maxLots: num("maxLots", 1, 500), lotSize: num("lotSize", 1, 10000), dailyLoss: num("dailyLoss", 100, 1e8) };
}
