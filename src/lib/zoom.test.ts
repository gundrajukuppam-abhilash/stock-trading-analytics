import { describe, expect, it } from "vitest";
import { Y_FULL, applyY, fullRange, isYZoomed, isZoomed, panRange, pinchRange, resizeRange, sliceBounds, yPan, yPinch, yZoom, zoomRange } from "./zoom";

describe("zoom math", () => {
  const n = 101; // indices 0..100

  it("zooms in around the anchor and keeps it fixed", () => {
    const r = zoomRange(fullRange(n), n, 2, 0.25);
    expect(r[1] - r[0]).toBeCloseTo(50);
    // anchor point 25 stays at 25% of the window
    expect(r[0] + 0.25 * (r[1] - r[0])).toBeCloseTo(25);
  });

  it("never zooms out past the full series", () => {
    expect(zoomRange([10, 20], n, 0.01, 0.5)).toEqual([0, 100]);
    expect(isZoomed(zoomRange([10, 20], n, 0.01), n)).toBe(false);
  });

  it("stops at a minimum number of visible points", () => {
    const r = zoomRange(fullRange(n), n, 1000);
    expect(r[1] - r[0]).toBe(4);
  });

  it("pans and clamps to the edges", () => {
    expect(panRange([0, 10], n, 0.5)).toEqual([5, 15]);
    expect(panRange([0, 10], n, -1)).toEqual([0, 10]);
    expect(panRange([80, 90], n, 5)).toEqual([90, 100]);
  });

  it("pinch: spreading fingers zooms in, the point under the fingers follows them", () => {
    const r = pinchRange([0, 100], n, 100, 200, 0.5, 0.5);
    expect(r).toEqual([25, 75]);
    const moved = pinchRange([20, 60], n, 100, 100, 0.5, 0.25); // drag right by a quarter
    expect(moved).toEqual([30, 70]);
  });

  it("handles tiny series", () => {
    expect(zoomRange(fullRange(3), 3, 4)).toEqual([0, 2]);
    expect(sliceBounds(fullRange(0), 0)).toEqual([0, 0]);
    expect(sliceBounds([2.4, 7.6], n)).toEqual([2, 9]);
  });

  it("keeps the window when a live series gains candles", () => {
    expect(resizeRange([0, 100], 101, 103)).toEqual([0, 102]); // full stays full
    expect(resizeRange([80, 100], 101, 103)).toEqual([82, 102]); // right edge follows
    expect(resizeRange([10, 30], 101, 103)).toEqual([10, 30]); // elsewhere stays
    expect(resizeRange([10, 30], 101, 20)).toEqual([0, 19]); // shrinks to fit
  });

  it("vertical zoom stretches the price scale around the anchor", () => {
    const v = yZoom(Y_FULL, 2, 0.5);
    expect(v).toEqual({ a: 0.25, b: 0.75 });
    expect(applyY(v, 100, 200)).toEqual([125, 175]);
    expect(isYZoomed(v)).toBe(true);
    expect(isYZoomed(Y_FULL)).toBe(false);
    expect(yZoom(Y_FULL, 1000).b - yZoom(Y_FULL, 1000).a).toBeCloseTo(0.05); // capped
    expect(yPan({ a: 0.25, b: 0.75 }, 0.5)).toEqual({ a: 0.5, b: 1 });
    // fingers spread from 100 to 200 px around the middle: half the price range
    expect(yPinch(Y_FULL, 100, 200, 0.5, 0.5)).toEqual({ a: 0.25, b: 0.75 });
  });
});
