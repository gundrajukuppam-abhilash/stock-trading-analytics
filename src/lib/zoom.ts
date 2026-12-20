/**
 * Pure math for zooming/panning a window over a series of `n` points.
 * A range is [start, end] in fractional index space, 0 <= start < end <= n - 1.
 */
export type Range = readonly [number, number];

/** Fewest points a zoomed-in window may show. */
export const MIN_POINTS = 5;

export const fullRange = (n: number): Range => [0, Math.max(0, n - 1)];

const minSpan = (n: number) => Math.min(MIN_POINTS - 1, Math.max(0, n - 1));

/** Shift [start, start + span] so it lies inside [0, n - 1]. */
function fit(start: number, span: number, n: number): Range {
  const max = Math.max(0, n - 1);
  const s = Math.max(minSpan(n), Math.min(span, max));
  const st = Math.max(0, Math.min(start, max - s));
  return [st, st + s];
}

/**
 * Zoom by `factor` (>1 zooms in, <1 zooms out) keeping the point at
 * `anchor` (0..1 across the plot) fixed on screen.
 */
export function zoomRange(r: Range, n: number, factor: number, anchor = 0.5): Range {
  const span = r[1] - r[0];
  const a = Math.max(0, Math.min(1, anchor));
  const pivot = r[0] + a * span;
  const next = span / factor;
  return fit(pivot - a * next, next, n);
}

/** Pan by `frac` of the visible width (positive moves the view to later points). */
export function panRange(r: Range, n: number, frac: number): Range {
  const span = r[1] - r[0];
  return fit(r[0] + frac * span, span, n);
}

/**
 * Two-finger pinch. `start` is the range when the pinch began; `dist0`/`dist`
 * are finger distances; `mid0`/`mid` are the midpoint as 0..1 across the plot.
 * The point under the starting midpoint follows the fingers.
 */
export function pinchRange(start: Range, n: number, dist0: number, dist: number, mid0: number, mid: number): Range {
  const span0 = start[1] - start[0];
  const pivot = start[0] + mid0 * span0;
  const next = span0 * (dist0 / Math.max(1, dist));
  return fit(pivot - mid * next, next, n);
}

export const isZoomed = (r: Range, n: number) => r[0] > 1e-6 || r[1] < n - 1 - 1e-6;

/** Integer slice bounds [from, to) covering the visible range. */
export const sliceBounds = (r: Range, n: number): [number, number] => [
  Math.max(0, Math.floor(r[0])),
  Math.min(n, Math.ceil(r[1]) + 1),
];

/**
 * Keep a zoom window when the series grows or shrinks (e.g. a live chart gains a candle):
 * a full view stays full, a window on the right edge follows the new data, any other window stays put.
 */
export function resizeRange(r: Range, oldN: number, newN: number): Range {
  if (!isZoomed(r, oldN)) return fullRange(newN);
  const span = r[1] - r[0];
  const atRightEdge = r[1] >= oldN - 1 - 1e-6;
  return fit(atRightEdge ? r[0] + (newN - oldN) : r[0], span, newN);
}

/**
 * Vertical (price) view as fractions of the auto-fitted price range: the chart shows
 * [lo + a·(hi−lo), lo + b·(hi−lo)]. {0, 1} is the normal fitted view.
 */
export type YView = { a: number; b: number };
export const Y_FULL: YView = { a: 0, b: 1 };
const Y_MIN_SPAN = 0.05;
const Y_MAX_SPAN = 4;

export const isYZoomed = (v: YView) => Math.abs(v.a) > 1e-6 || Math.abs(v.b - 1) > 1e-6;

/** Stretch (`factor` > 1) or squeeze the price scale, keeping the price at `anchor` (0 = bottom, 1 = top) in place. */
export function yZoom(v: YView, factor: number, anchor = 0.5): YView {
  const span = v.b - v.a;
  const next = Math.max(Y_MIN_SPAN, Math.min(Y_MAX_SPAN, span / factor));
  const p = v.a + anchor * span;
  return { a: p - anchor * next, b: p - anchor * next + next };
}

/** Move the price view by `frac` of its height (positive shows higher prices). */
export const yPan = (v: YView, frac: number): YView => ({ a: v.a + frac * (v.b - v.a), b: v.b + frac * (v.b - v.a) });

/**
 * Vertical pinch from `start`: finger gap `d0` → `d` (pixels), midpoint `m0` → `m` (0 = bottom, 1 = top).
 * The price under the starting midpoint follows the fingers.
 */
export function yPinch(start: YView, d0: number, d: number, m0: number, m: number): YView {
  const span0 = start.b - start.a;
  const p = start.a + m0 * span0;
  const next = Math.max(Y_MIN_SPAN, Math.min(Y_MAX_SPAN, span0 * (d0 / Math.max(1, d))));
  return { a: p - m * next, b: p - m * next + next };
}

/** The visible price range for an auto-fitted [lo, hi]. */
export const applyY = (v: YView, lo: number, hi: number): [number, number] => [lo + v.a * (hi - lo), lo + v.b * (hi - lo)];
