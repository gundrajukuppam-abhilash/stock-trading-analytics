import { NextResponse } from "next/server";
import { completed, frameOf, type FrameId, NIFTY_15M, scaleFor } from "@/lib/nifty-channels";
import { fetchCandles, fetchIndiaVix, fetchVolRank } from "@/lib/nifty-data";
import { isTradingDay } from "@/lib/market-hours";
import { NIFTY } from "@/lib/symbols";
import type { HigherFrame } from "@/lib/day-lean";
import { niftyAlerts, type PushAlert } from "@/lib/nifty-alerts";
import { pushReady, readState, writeState } from "@/lib/push-store";
import { pushTo } from "@/lib/push-send";
import { githubActionsOk } from "@/lib/github-oidc";

export const maxDuration = 60;

// Run every few minutes in market hours by the scheduler (GitHub Actions), with Authorization: Bearer <the
// workflow's GitHub OIDC token> (no stored secret needed) or Bearer CRON_SECRET (for a manual run).
// Works out today's Nifty 15-min calls from public prices (no Zerodha login) and pushes new ones to every signed-up phone.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.get("authorization") ?? "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!bearer || !((secret && bearer === secret) || (await githubActionsOk(bearer)))) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  if (!pushReady()) return NextResponse.json({ error: "Phone alerts aren't set up on the server yet." }, { status: 503 });
  const ist = new Date(Date.now() + 19800 * 1000).toISOString();
  const today = ist.slice(0, 10);
  const hm = ist.slice(11, 16);
  // 09:30 (first candle closed) to 15:50 (the 15:15 exit has closed).
  if (!isTradingDay(today) || hm < "09:30" || hm > "15:50") return NextResponse.json({ ok: true, skipped: "market closed" });

  const state = await readState();
  if (!state.subs.length) return NextResponse.json({ ok: true, skipped: "no phones" });
  const [raw, vix, volRank, ...hi] = await Promise.all([
    fetchCandles(NIFTY, "15m", true),
    fetchIndiaVix(),
    fetchVolRank(NIFTY, true),
    ...(["1h", "1d", "1wk"] as FrameId[]).map((tf) => fetchCandles(NIFTY, tf).then((bars) => ({ tf, bars, frame: frameOf(tf, scaleFor(bars)) })).catch(() => null)),
  ]);
  const bars = completed(raw, Math.floor(Date.now() / 1000), NIFTY_15M);
  const higher = (hi as (HigherFrame | null)[]).filter((x): x is HigherFrame => !!x && x.bars.length > 0);

  if (state.sent.day !== today) state.sent = { day: today, tags: [] };
  // Each phone keeps its own lot settings, so the text can differ; a tag goes out once per day.
  const bySub = state.subs.map((s) => niftyAlerts(bars, higher, vix, volRank, today, s.settings));
  const fresh = new Set(bySub.flat().map((a) => a.tag).filter((t) => !state.sent.tags.includes(t)));
  if (!fresh.size) return NextResponse.json({ ok: true, sent: 0, lastBar: bars[bars.length - 1]?.t ?? null });

  const keep: typeof state.subs = [];
  await Promise.all(
    state.subs.map(async (s, i) => {
      let alive = true;
      for (const a of bySub[i].filter((x: PushAlert) => fresh.has(x.tag))) alive = (await pushTo(s, a)) && alive;
      if (alive) keep.push(s);
    }),
  );
  state.subs = state.subs.filter((s) => keep.includes(s));
  state.sent.tags.push(...fresh);
  await writeState(state);
  return NextResponse.json({ ok: true, sent: fresh.size });
}
