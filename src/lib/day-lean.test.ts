import { describe, expect, it } from "vitest";
import { channelVote, leanSide } from "./day-lean";
import type { Channel } from "./nifty-channels";

const ch = (kind: Channel["kind"], m: number): Channel => ({ kind, i0: 0, m, at: 10, low: 100, up: 200 });

describe("channel votes", () => {
  it("buys dips in a rising channel, waits near its top, turns bearish below it", () => {
    expect(channelVote(ch("rising", 1), 130, 10).vote).toBe(1);
    expect(channelVote(ch("rising", 1), 190, 10).vote).toBe(0);
    expect(channelVote(ch("rising", 1), 90, 10)).toEqual({ vote: -1, why: "broke below rising channel" });
  });
  it("mirrors that in a falling channel", () => {
    expect(channelVote(ch("falling", -1), 170, 10).vote).toBe(-1);
    expect(channelVote(ch("falling", -1), 110, 10).vote).toBe(0);
    expect(channelVote(ch("falling", -1), 210, 10).vote).toBe(1);
  });
  it("reads a sideways channel by position", () => {
    expect(channelVote(ch("best fit", 0), 110, 10).vote).toBe(1);
    expect(channelVote(ch("best fit", 0), 150, 10).vote).toBe(0);
    expect(channelVote(ch("best fit", 0), 190, 10).vote).toBe(-1);
  });
  it("maps the lean to a side", () => {
    expect([leanSide("positive"), leanSide("negative"), leanSide("flat")]).toEqual(["up", "down", "none"]);
  });
});
