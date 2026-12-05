import type { Bounds } from "./faces.js";
import type { Point } from "./geometry.js";

/**
 * Plan metres to CSS pixels: `screen = (ox + x * scale, oy + y * scale)`.
 * Plan y runs down the map, so north is up and no flip is needed.
 */
export interface MapView {
  readonly ox: number;
  readonly oy: number;
  readonly scale: number;
}

export interface MapPadding {
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
}

export const fitMapView = (bounds: Bounds, width: number, height: number, padding: MapPadding | number = 12): MapView => {
  const pad = typeof padding === "number" ? { bottom: padding, left: padding, right: padding, top: padding } : padding;
  const spanX = Math.max(1e-6, bounds.maxX - bounds.minX);
  const spanY = Math.max(1e-6, bounds.maxY - bounds.minY);
  const usableW = Math.max(1, width - pad.left - pad.right);
  const usableH = Math.max(1, height - pad.top - pad.bottom);
  const scale = Math.min(usableW / spanX, usableH / spanY);
  return {
    ox: pad.left + usableW / 2 - (bounds.minX + bounds.maxX) / 2 * scale,
    oy: pad.top + usableH / 2 - (bounds.minY + bounds.maxY) / 2 * scale,
    scale,
  };
};

export const mapToScreen = (view: MapView, x: number, y: number): [number, number] => [view.ox + x * view.scale, view.oy + y * view.scale];

export const screenToMap = (view: MapView, sx: number, sy: number): Point => [(sx - view.ox) / view.scale, (sy - view.oy) / view.scale];

/** Snaps a screen coordinate to the device pixel grid so hairlines stay crisp at any ratio. */
export const crisp = (value: number, dpr: number, width = 1): number => {
  const device = Math.round(value * dpr);
  return (Math.round(width * dpr) % 2 === 1 ? device + 0.5 : device) / dpr;
};

/** A scale bar: the longest 1, 2 or 5 step of metres that fits in `maxPx`. */
export const scaleBarFor = (view: MapView, maxPx: number): { label: string; metres: number; px: number } => {
  const raw = maxPx / Math.max(1e-9, view.scale);
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  let metres = magnitude;
  for (const step of [1, 2, 5, 10]) if (step * magnitude <= raw) metres = step * magnitude;
  const label = metres >= 1000 ? `${metres / 1000} km` : metres >= 1 ? `${metres} m` : `${Math.round(metres * 100)} cm`;
  return { label, metres, px: metres * view.scale };
};

/** Text size for a zoom level: grows gently with the scale, within limits. */
export const labelSize = (scale: number, base: number, reference = 5, min = base * 0.82, max = base * 1.45): number =>
  Math.max(min, Math.min(max, base * (scale / reference) ** 0.3));
