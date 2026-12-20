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
