"use client";

import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { type Range, fullRange, isZoomed, panRange, pinchRange, resizeRange, sliceBounds, zoomRange } from "@/lib/zoom";

export type Zoom = {
  n: number;
  range: Range;
  setRange: (r: Range) => void;
  zoomBy: (factor: number, anchor?: number) => void;
  reset: () => void;
  zoomed: boolean;
  /** Slice a series (of length n) to the visible window. */
  slice: <T>(data: T[]) => T[];
};

/**
 * Zoom state over a series of `n` points. Resets to `initial` (default: everything) when
 * `resetKey` changes (a different symbol or timeframe). When only `n` changes (a live chart
 * gains a candle) the window is kept, following the right edge if it was there.
 */
export function useZoom(n: number, opts: { resetKey?: string; initial?: (n: number) => Range } = {}): Zoom {
  const start = () => (opts.initial ? opts.initial(n) : fullRange(n));
  const key = opts.resetKey ?? "";
  const [range, setRange] = useState<Range>(start);
  const [last, setLast] = useState({ key, n });
  if (last.key !== key || last.n !== n) {
    setLast({ key, n });
    setRange(last.key !== key || last.n === 0 ? start() : resizeRange(range, last.n, n));
  }
  const zoomBy = useCallback((f: number, a = 0.5) => setRange((r) => zoomRange(r, n, f, a)), [n]);
  const reset = useCallback(() => setRange(fullRange(n)), [n]); // "Reset" always shows everything
  const [from, to] = sliceBounds(range, n);
  const slice = useCallback(<T,>(data: T[]) => data.slice(from, to), [from, to]);
  return { n, range, setRange, zoomBy, reset, zoomed: isZoomed(range, n), slice };
}

/**
 * Wraps a chart and drives `zoom` from:
 *  - two-finger pinch / spread (touch), with the pinch midpoint as anchor
 *  - one-finger or mouse drag to pan sideways (when zoomed in)
 *  - trackpad pinch or Ctrl/⌘ + mouse wheel
 *  - +/−/reset buttons and double-click/double-tap to reset
 * `plotLeft`/`plotRight` are the pixel insets of the plot area inside the chart
 * (margins + Y-axis width), so anchors line up with the data.
 */
export function ZoomFrame({
  zoom,
  children,
  plotLeft = 64,
  plotRight = 8,
  controls = true,
  controlsInline = false,
}: {
  zoom: Zoom;
  children: ReactNode;
  plotLeft?: number;
  plotRight?: number;
  controls?: boolean;
  /** Put the buttons in a row above the chart instead of over its top-right corner. */
  controlsInline?: boolean;
}) {
  const el = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<
    | { kind: "pan"; x0: number; range: Range }
    | { kind: "pinch"; d0: number; m0: number; range: Range }
    | null
  >(null);
  const lastTap = useRef({ t: 0, x: 0, y: 0 });
  /** Set when a gesture moved the view, so the click that ends it isn't treated as a tap on the chart. */
  const moved = useRef(false);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  // Touch: act on finger-up. Browsers may hold back or drop the click for a tap that quickly
  // follows a pinch/pan; mouse and keyboard still use the normal click.
  const skipClick = useRef(false);
  const press = (fn: () => void) => ({
    onPointerUp: (e: React.PointerEvent) => {
      if (e.pointerType === "mouse") return;
      skipClick.current = true;
      setTimeout(() => (skipClick.current = false), 600);
      fn();
    },
    onClick: () => {
      if (skipClick.current) skipClick.current = false;
      else fn();
    },
  });

  const frac = (clientX: number) => {
    const rect = el.current!.getBoundingClientRect();
    const w = Math.max(1, rect.width - plotLeft - plotRight);
    return Math.max(0, Math.min(1, (clientX - rect.left - plotLeft) / w));
  };
  const plotWidth = () => Math.max(1, el.current!.getBoundingClientRect().width - plotLeft - plotRight);

  const begin = () => {
    const pts = [...pointers.current.values()];
    const { range } = zoomRef.current;
    if (pts.length >= 2) {
      const [a, b] = pts;
      gesture.current = { kind: "pinch", d0: Math.hypot(a.x - b.x, a.y - b.y), m0: frac((a.x + b.x) / 2), range };
    } else if (pts.length === 1) {
      gesture.current = { kind: "pan", x0: pts[0].x, range };
    } else gesture.current = null;
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) moved.current = false;
    if (pointers.current.size === 1 && e.pointerType !== "mouse") {
      const now = Date.now();
      const p = lastTap.current;
      // Double-tap (same spot) resets; two quick taps in different places are left alone (e.g. drawing).
      if (now - p.t < 300 && Math.hypot(e.clientX - p.x, e.clientY - p.y) < 30) zoomRef.current.reset();
      lastTap.current = { t: now, x: e.clientX, y: e.clientY };
    }
    begin();
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    const z = zoomRef.current;
    if (!g) return;
    if (g.kind === "pinch") {
      const [a, b] = [...pointers.current.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      moved.current = true;
      z.setRange(pinchRange(g.range, z.n, g.d0, d, g.m0, frac((a.x + b.x) / 2)));
    } else if (isZoomed(g.range, z.n)) {
      const dx = e.clientX - g.x0;
      if (Math.abs(dx) < 4 && !moved.current) return;
      moved.current = true;
      el.current?.setPointerCapture?.(e.pointerId);
      z.setRange(panRange(g.range, z.n, -dx / plotWidth()));
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    begin(); // a pinch that loses a finger continues as a pan
  };

  // Wheel must be a non-passive listener to be able to preventDefault.
  useEffect(() => {
    const node = el.current;
    if (!node) return;
    const onWheel = (e: WheelEvent) => {
      // Trackpad pinch arrives as ctrlKey + wheel; plain wheel keeps scrolling the page.
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoomRef.current.zoomBy(Math.exp(-e.deltaY * 0.01), frac(e.clientX));
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plotLeft, plotRight]);

  return (
    <div className="zoom-frame">
      {controls && zoom.n > 5 && (
        <div className={`zoom-controls${controlsInline ? " is-inline" : ""}`} role="group" aria-label="Chart zoom">
          <button type="button" className="zoom-btn" {...press(() => zoomRef.current.zoomBy(1 / 1.5))} disabled={!zoom.zoomed} aria-label="Zoom out">
            −
          </button>
          <button type="button" className="zoom-btn" {...press(() => zoomRef.current.zoomBy(1.5))} aria-label="Zoom in">
            +
          </button>
          {zoom.zoomed && (
            <button type="button" className="zoom-btn zoom-reset" {...press(() => zoomRef.current.reset())}>
              Reset
            </button>
          )}
        </div>
      )}
      <div
        ref={el}
        className={`zoom-surface${zoom.zoomed ? " is-zoomed" : ""}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={zoom.reset}
        onClickCapture={(e) => {
          if (moved.current) {
            e.stopPropagation();
            e.preventDefault();
            moved.current = false;
          }
        }}
      >
        {children}
      </div>
    </div>
  );
}
