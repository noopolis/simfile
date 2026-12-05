import type { LabelSet } from "./labels.js";
import { drawPlanMap, planLabels, type PlanMapDrawOptions } from "./draw.js";
import type { PlanMapLayout } from "./layout.js";
import { crisp, scaleBarFor, type MapView } from "./projection.js";
import { planMapStyle } from "./style.js";

type Ctx = CanvasRenderingContext2D;

/**
 * A rail vehicle at its true size, in the line colour: articulated cars
 * with a light roof stripe and a rounded cab at the front, along `angle`
 * (screen radians, the direction it faces).
 */
export const drawVehicle = (
  ctx: Ctx,
  x: number,
  y: number,
  angle: number,
  length: number,
  width: number,
  colors: { readonly body: string; readonly edge?: string; readonly roof?: string; readonly selected?: string },
): void => {
  const cars = length >= 24 ? 3 : length >= 12 ? 2 : 1;
  const gap = cars > 1 ? Math.max(1, width * 0.18) : 0;
  const carLength = (length - gap * (cars - 1)) / cars;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  if (colors.selected) {
    ctx.beginPath();
    ctx.roundRect(-length / 2 - 3, -width / 2 - 3, length + 6, width + 6, width / 2 + 3);
    ctx.strokeStyle = colors.selected;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  for (let i = 0; i < cars; i += 1) {
    const x0 = -length / 2 + i * (carLength + gap);
    const front = i === cars - 1;
    const rear = i === 0;
    const r = width * 0.32;
    ctx.beginPath();
    ctx.roundRect(x0, -width / 2, carLength, width, [rear ? r * 1.4 : r * 0.5, front ? width / 2 : r * 0.5, front ? width / 2 : r * 0.5, rear ? r * 1.4 : r * 0.5]);
    ctx.fillStyle = colors.body;
    ctx.fill();
    ctx.strokeStyle = colors.edge ?? "rgba(8, 6, 20, 0.75)";
    ctx.lineWidth = 1;
    ctx.stroke();
    if (width >= 5) {
      ctx.fillStyle = colors.roof ?? "rgba(255, 255, 255, 0.28)";
      ctx.fillRect(x0 + carLength * 0.12, -width * 0.12, carLength * 0.76, width * 0.24);
    }
  }
  ctx.restore();
};

/**
 * An articulated rail vehicle whose sections each run between two points on
 * the track (screen pixels, rear to front), so it bends with the rails: line
 * colour, a light roof stripe, rounded ends and a dark joint between sections.
 */
export const drawArticulated = (
  ctx: Ctx,
  sections: ReadonlyArray<{ readonly front: readonly [number, number]; readonly rear: readonly [number, number] }>,
  width: number,
  colors: { readonly body: string; readonly edge?: string; readonly roof?: string; readonly selected?: string },
): void => {
  const pieces = sections.map(({ front, rear }) => ({
    angle: Math.atan2(front[1] - rear[1], front[0] - rear[0]),
    cx: (front[0] + rear[0]) / 2,
    cy: (front[1] + rear[1]) / 2,
    length: Math.max(width, Math.hypot(front[0] - rear[0], front[1] - rear[1])),
  }));
  const piece = (p: (typeof pieces)[number], grow: number, index: number) => {
    const r = width * 0.3;
    const first = index === 0;
    const last = index === pieces.length - 1;
    ctx.save();
    ctx.translate(p.cx, p.cy);
    ctx.rotate(p.angle);
    ctx.beginPath();
    ctx.roundRect(-p.length / 2 - grow, -width / 2 - grow, p.length + grow * 2, width + grow * 2,
      [first ? width / 2 : r, last ? width / 2 : r, last ? width / 2 : r, first ? width / 2 : r].map((v) => v + grow));
    ctx.restore();
  };
  if (colors.selected) {
    ctx.strokeStyle = colors.selected;
    ctx.lineWidth = 1.5;
    pieces.forEach((p, i) => { piece(p, 3, i); ctx.stroke(); });
  }
  // Joints: a short dark bellows between neighbouring sections.
  ctx.strokeStyle = colors.edge ?? "rgba(8, 6, 20, 0.75)";
  ctx.lineWidth = width * 0.7;
  ctx.lineCap = "butt";
  ctx.beginPath();
  for (let i = 1; i < sections.length; i += 1) {
    ctx.moveTo(sections[i - 1]!.front[0], sections[i - 1]!.front[1]);
    ctx.lineTo(sections[i]!.rear[0], sections[i]!.rear[1]);
  }
  ctx.stroke();
  pieces.forEach((p, i) => {
    piece(p, 0, i);
    ctx.fillStyle = colors.body;
    ctx.fill();
    ctx.strokeStyle = colors.edge ?? "rgba(8, 6, 20, 0.75)";
    ctx.lineWidth = 1;
    ctx.stroke();
    if (width >= 5) {
      ctx.save();
      ctx.translate(p.cx, p.cy);
      ctx.rotate(p.angle);
      ctx.fillStyle = colors.roof ?? "rgba(255, 255, 255, 0.28)";
      ctx.fillRect(-p.length * 0.38, -width * 0.12, p.length * 0.76, width * 0.24);
      ctx.restore();
    }
  });
};

export type WalkerState = "home" | "moving" | "waiting";

/**
 * Walkers as small dots with a soft halo, one batched path per state, so
 * thousands draw in a handful of fills. `xy` holds screen x, y pairs.
 */
export const drawWalkers = (
  ctx: Ctx,
  xy: ArrayLike<number>,
  states: readonly WalkerState[],
  radius: number,
  colors = planMapStyle.walker,
): void => {
  const order: WalkerState[] = ["home", "waiting", "moving"];
  const halo = states.length <= 600;
  for (const state of order) {
    const color = colors[state];
    if (halo) {
      ctx.beginPath();
      states.forEach((s, i) => {
        if (s !== state) return;
        ctx.moveTo(xy[i * 2]! + radius * 2.4, xy[i * 2 + 1]!);
        ctx.arc(xy[i * 2]!, xy[i * 2 + 1]!, radius * 2.4, 0, Math.PI * 2);
      });
      ctx.globalAlpha = state === "home" ? 0.1 : 0.2;
      ctx.fillStyle = color;
      ctx.fill();
    }
    ctx.beginPath();
    states.forEach((s, i) => {
      if (s !== state) return;
      ctx.moveTo(xy[i * 2]! + radius, xy[i * 2 + 1]!);
      ctx.arc(xy[i * 2]!, xy[i * 2 + 1]!, radius, 0, Math.PI * 2);
    });
    ctx.globalAlpha = 1;
    ctx.fillStyle = color;
    ctx.fill();
    if (state !== "home" && radius >= 2.5) {
      ctx.strokeStyle = "rgba(6, 8, 12, 0.85)";
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
};

/** A selection ring around a mark. */
export const drawRing = (ctx: Ctx, x: number, y: number, radius: number, color: string): void => {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.stroke();
};

/** A scale bar with its right end at (x, y), and its outline for label avoidance. */
export const drawScaleBar = (ctx: Ctx, view: MapView, x: number, y: number, dpr: number, font: string, maxPx = 110): void => {
  const bar = scaleBarFor(view, maxPx);
  const left = crisp(x - bar.px, dpr);
  const right = crisp(x, dpr);
  const base = crisp(y, dpr);
  ctx.save();
  ctx.lineCap = "butt";
  ctx.strokeStyle = "rgba(8, 10, 14, 0.9)";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(left, base - 5);
  ctx.lineTo(left, base);
  ctx.lineTo(right, base);
  ctx.lineTo(right, base - 5);
  ctx.stroke();
  ctx.strokeStyle = "#c9cfd8";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.font = font;
  ctx.textAlign = "right";
  ctx.textBaseline = "bottom";
  ctx.lineWidth = 3;
  ctx.strokeStyle = planMapStyle.halo;
  ctx.strokeText(bar.label, right, base - 7);
  ctx.fillStyle = "#c9cfd8";
  ctx.fillText(bar.label, right, base - 7);
  ctx.restore();
};

/** A north arrow centred on (x, y); plan north is up the screen. */
export const drawNorthArrow = (ctx: Ctx, x: number, y: number, font: string, size = 9): void => {
  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath();
  ctx.moveTo(0, -size);
  ctx.lineTo(size * 0.55, size * 0.7);
  ctx.lineTo(0, size * 0.35);
  ctx.lineTo(-size * 0.55, size * 0.7);
  ctx.closePath();
  ctx.fillStyle = "#c9cfd8";
  ctx.strokeStyle = "rgba(8, 10, 14, 0.9)";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fill();
  ctx.font = font;
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  ctx.fillText("N", 0, -size - 2);
  ctx.restore();
};

const noLabels: LabelSet = { inks: new Map(), requests: [] };

/**
 * Keeps the still part of the map in its own canvas, with its measured
 * names, and redraws them only when the view, size, ratio or label setting
 * changes, so playback draws one image, the moving marks and one label pass
 * each frame.
 */
export class PlanMapBase {
  private canvas: HTMLCanvasElement | OffscreenCanvas | undefined;
  private key = "";
  private layout: PlanMapLayout | undefined;
  private labels: LabelSet = noLabels;

  /** Draws the still map and returns its names for the frame's label pass. */
  draw(target: Ctx, layout: PlanMapLayout, options: PlanMapDrawOptions): LabelSet {
    const { dpr, height, view, width } = options;
    const key = [view.ox, view.oy, view.scale, width, height, dpr, options.labels, options.placeSuffix ?? 0].join("|");
    if (key !== this.key || layout !== this.layout || !this.canvas) {
      const deviceW = Math.max(1, Math.round(width * dpr));
      const deviceH = Math.max(1, Math.round(height * dpr));
      if (!this.canvas) {
        this.canvas = typeof document !== "undefined" ? document.createElement("canvas") : new OffscreenCanvas(deviceW, deviceH);
      }
      if (this.canvas.width !== deviceW) this.canvas.width = deviceW;
      if (this.canvas.height !== deviceH) this.canvas.height = deviceH;
      const ctx = this.canvas.getContext("2d") as CanvasRenderingContext2D;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawPlanMap(ctx, layout, options);
      this.labels = options.labels ? planLabels(ctx, layout, options) : noLabels;
      this.key = key;
      this.layout = layout;
    }
    target.save();
    target.setTransform(1, 0, 0, 1, 0, 0);
    target.drawImage(this.canvas, 0, 0);
    target.restore();
    return this.labels;
  }
}
