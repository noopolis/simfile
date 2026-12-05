import { drawBuildingPlan, drawGroundPlan, roomLabels, roomNameScale } from "./floorplan-draw.js";
import { boxCorners, type Box, type Point } from "./geometry.js";
import {
  alongPiece, labelPriority, placeLabels,
  type LabelCandidate, type LabelInk, type LabelRequest, type LabelSet, type PlacedLabel,
} from "./labels.js";
import { trackBed, type PlanMapLayout } from "./layout.js";
import { labelSize, mapToScreen, type MapView } from "./projection.js";
import { SIDEWALK } from "./sites.js";
import { defaultPlanMapFonts, planMapStyle, type PlanMapFonts, type PlanMapStyle } from "./style.js";

export interface PlanMapDrawOptions {
  readonly dpr: number;
  readonly fonts?: PlanMapFonts;
  readonly height: number;
  /** Draw place, street and stop names. */
  readonly labels: boolean;
  /** Extra width a place name reserves after itself, for a count drawn later. */
  readonly placeSuffix?: number;
  readonly style?: PlanMapStyle;
  readonly view: MapView;
  readonly width: number;
}

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const ring = (ctx: Ctx, view: MapView, points: readonly Point[]): void => {
  points.forEach(([x, y], i) => {
    const [sx, sy] = mapToScreen(view, x, y);
    if (i === 0) ctx.moveTo(sx, sy);
    else ctx.lineTo(sx, sy);
  });
  ctx.closePath();
};

const boxPath = (ctx: Ctx, view: MapView, box: Box): void => ring(ctx, view, boxCorners(box));

const polyline = (ctx: Ctx, view: MapView, points: readonly Point[]): void => {
  points.forEach(([x, y], i) => {
    const [sx, sy] = mapToScreen(view, x, y);
    if (i === 0) ctx.moveTo(sx, sy);
    else ctx.lineTo(sx, sy);
  });
};

/** Strokes every street at its own width in one pass per distinct width, so junctions merge. */
const strokeStreets = (ctx: Ctx, view: MapView, streets: PlanMapLayout["roads"], color: string, widthPx: (width: number) => number): void => {
  const groups = new Map<number, PlanMapLayout["roads"][number][]>();
  for (const street of streets) groups.set(street.width, [...groups.get(street.width) ?? [], street]);
  ctx.strokeStyle = color;
  for (const [width, group] of groups) {
    ctx.lineWidth = widthPx(width);
    ctx.beginPath();
    for (const street of group) polyline(ctx, view, [street.a, street.b]);
    ctx.stroke();
  }
};

const drawGround = (ctx: Ctx, layout: PlanMapLayout, options: PlanMapDrawOptions, style: PlanMapStyle): void => {
  const { view } = options;
  const s = view.scale;
  ctx.fillStyle = style.land;
  ctx.fillRect(0, 0, options.width, options.height);
  ctx.fillStyle = style.block;
  ctx.beginPath();
  for (const block of layout.blocks) ring(ctx, view, block);
  ctx.fill("nonzero");

  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  // Sidewalks: the block edge stops half a street plus a sidewalk from the centre line.
  strokeStreets(ctx, view, layout.roads, style.sidewalk, (w) => (w + SIDEWALK * 2) * s);

  for (const place of layout.places) {
    if (!place.square) continue;
    const [x0, y0] = mapToScreen(view, place.box.cx - place.box.halfW, place.box.cy - place.box.halfH);
    ctx.beginPath();
    ctx.roundRect(x0, y0, place.box.halfW * 2 * s, place.box.halfH * 2 * s, Math.min(4, s * 2));
    ctx.fillStyle = style.plaza;
    ctx.fill();
    ctx.strokeStyle = style.plazaEdge;
    ctx.lineWidth = 1;
    ctx.stroke();
    drawGroundPlan(ctx, view, place, style);
  }

  ctx.beginPath();
  for (const building of layout.buildings) boxPath(ctx, view, building);
  ctx.fillStyle = style.building;
  ctx.fill();
  if (s >= 2.5) {
    ctx.strokeStyle = style.buildingEdge;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.beginPath();
  for (const place of layout.places) if (!place.square) boxPath(ctx, view, place.box);
  ctx.fillStyle = style.place;
  ctx.fill();
  ctx.strokeStyle = style.placeEdge;
  ctx.lineWidth = 1;
  ctx.stroke();
  for (const place of layout.places) if (!place.square) drawBuildingPlan(ctx, view, place, style);
};

const drawNetwork = (ctx: Ctx, layout: PlanMapLayout, options: PlanMapDrawOptions, style: PlanMapStyle): void => {
  const { view } = options;
  const s = view.scale;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = style.trackBed;
  ctx.lineWidth = Math.max(3, trackBed * 2 * s);
  ctx.beginPath();
  for (const leg of layout.tracks) polyline(ctx, view, leg);
  ctx.stroke();

  strokeStreets(ctx, view, layout.roads, style.casing, (w) => Math.max(2.5, w * s) + 2);
  strokeStreets(ctx, view, layout.roads, style.road, (w) => Math.max(1.5, w * s));

  ctx.setLineDash([Math.max(2, s * 0.9), Math.max(2, s * 0.8)]);
  ctx.lineCap = "butt";
  strokeStreets(ctx, view, layout.paths, style.path, () => Math.max(1, Math.min(1.6, s * 0.3)));
  ctx.setLineDash([]);

  // Rails: the line colour along the track, with sleepers once they are far enough apart to read.
  const spacing = 1.6;
  if (spacing * s >= 5) {
    ctx.strokeStyle = style.sleeper;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const leg of layout.tracks) {
      let carry = 0;
      for (let i = 1; i < leg.length; i += 1) {
        const a = leg[i - 1]!;
        const b = leg[i]!;
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (length === 0) continue;
        const ux = (b[0] - a[0]) / length;
        const uy = (b[1] - a[1]) / length;
        for (let t = carry; t < length; t += spacing) {
          const [x, y] = [a[0] + ux * t, a[1] + uy * t];
          const [x0, y0] = mapToScreen(view, x - uy * 0.6, y + ux * 0.6);
          const [x1, y1] = mapToScreen(view, x + uy * 0.6, y - ux * 0.6);
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          carry = t + spacing - length;
        }
      }
    }
    ctx.stroke();
  }
  ctx.strokeStyle = style.line;
  ctx.lineWidth = s >= 4 ? 1.5 : 1.25;
  ctx.lineCap = "round";
  ctx.beginPath();
  for (const leg of layout.tracks) polyline(ctx, view, leg);
  ctx.stroke();

  ctx.beginPath();
  for (const stop of layout.stops) boxPath(ctx, view, { ...stop.platform, halfH: Math.max(stop.platform.halfH, 1.6 / s) });
  ctx.fillStyle = style.platform;
  ctx.fill();
  ctx.strokeStyle = style.lineHi;
  ctx.lineWidth = 1;
  ctx.stroke();
};

/** Measures a label as it will be drawn, letter spacing included. */
export const measureLabel = (ctx: Ctx, text: string, font: string, spacing = "0px"): { height: number; width: number } => {
  ctx.font = font;
  if ("letterSpacing" in ctx) (ctx as { letterSpacing: string }).letterSpacing = spacing;
  const metrics = ctx.measureText(text);
  return { height: metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent + 2, width: metrics.width };
};

/**
 * The still names of a plan at one view: places, stops and streets, each
 * with its candidate spots, ready for the one collision pass every frame
 * runs with the moving marks' names.
 */
export const planLabels = (ctx: Ctx, layout: PlanMapLayout, options: PlanMapDrawOptions): LabelSet => {
  const style = options.style ?? planMapStyle;
  const fonts = options.fonts ?? defaultPlanMapFonts;
  const { view } = options;
  const s = view.scale;
  const requests: LabelRequest[] = [];
  const inks = new Map<string, LabelInk>();
  const suffix = options.placeSuffix ?? 0;
  const placeFont = `600 ${labelSize(s, 9.5).toFixed(1)}px ${fonts.sans}`;
  for (const place of layout.places) {
    const text = place.label.toUpperCase();
    const size = measureLabel(ctx, text, placeFont, "0.09em");
    const width = size.width + suffix;
    const [cx, cy] = mapToScreen(view, place.box.cx, place.box.cy);
    const corners = boxCorners(place.box).map(([x, y]) => mapToScreen(view, x, y));
    const top = Math.min(...corners.map((c) => c[1]));
    const bottom = Math.max(...corners.map((c) => c[1]));
    const left = Math.min(...corners.map((c) => c[0]));
    const right = Math.max(...corners.map((c) => c[0]));
    // Close in, a building's own rooms carry names, so its name stands outside.
    const roomy = !place.square && s >= roomNameScale && place.plan.rooms.length > 1;
    const inside = !roomy && (place.square || (right - left >= width + 8 && bottom - top >= size.height + 4));
    const candidates: LabelCandidate[] = [
      ...(inside ? [{ angle: 0, x: cx, y: cy }] : []),
      { angle: 0, x: cx, y: top - size.height / 2 - 3 },
      { angle: 0, x: cx, y: bottom + size.height / 2 + 3 },
      { angle: 0, x: right + width / 2 + 5, y: cy },
      { angle: 0, x: left - width / 2 - 5, y: cy },
    ];
    requests.push({ candidates, height: size.height, id: `place:${place.id}`, priority: labelPriority.place, width });
    inks.set(`place:${place.id}`, { color: style.placeText, font: placeFont, shift: -suffix / 2, spacing: "0.09em", text });
  }
  const streetFont = `500 ${labelSize(s, 9).toFixed(1)}px ${fonts.sans}`;
  for (const street of layout.streetNames) {
    const size = measureLabel(ctx, street.name, streetFont, "0.02em");
    const candidates = street.pieces.flatMap((piece) => {
      const [ax, ay] = mapToScreen(view, piece.a[0], piece.a[1]);
      const [bx, by] = mapToScreen(view, piece.b[0], piece.b[1]);
      return alongPiece(ax, ay, bx, by, size.width);
    });
    requests.push({ candidates, height: size.height, id: `street:${street.name}`, priority: labelPriority.street, width: size.width });
    inks.set(`street:${street.name}`, { color: style.streetText, font: streetFont, spacing: "0.02em", text: street.name });
  }
  const stopFont = `500 ${labelSize(s, 8.5).toFixed(1)}px ${fonts.mono}`;
  for (const stop of layout.stops) {
    const size = measureLabel(ctx, stop.label, stopFont, "0.02em");
    const corners = boxCorners(stop.platform).map(([x, y]) => mapToScreen(view, x, y));
    const [cx, cy] = mapToScreen(view, stop.platform.cx, stop.platform.cy);
    const reach = Math.max(...corners.map((c) => Math.abs(c[1] - cy))) + size.height / 2 + Math.max(4, trackBed * s + 3);
    const side = Math.max(...corners.map((c) => Math.abs(c[0] - cx))) + size.width / 2 + 6;
    const id = `stop:${stop.ids.join("+")}`;
    requests.push({
      candidates: [{ angle: 0, x: cx, y: cy + reach }, { angle: 0, x: cx, y: cy - reach }, { angle: 0, x: cx + side, y: cy }, { angle: 0, x: cx - side, y: cy }],
      height: size.height,
      id,
      priority: labelPriority.stop,
      width: size.width,
    });
    inks.set(id, { color: style.lineHi, font: stopFont, spacing: "0.02em", text: stop.label });
  }
  const rooms = roomLabels((text, font) => measureLabel(ctx, text, font, "0.02em"), layout.places, view, fonts.sans, style);
  for (const [id, ink] of rooms.inks) inks.set(id, ink);
  requests.push(...rooms.requests);
  return { inks, requests };
};

export interface LabelPassOptions {
  readonly height: number;
  readonly obstacles?: ReadonlyArray<readonly Point[]>;
  /** The label of the selected item, which wins over every other name. */
  readonly selected?: string;
  readonly style?: PlanMapStyle;
  readonly width: number;
}

/**
 * The one collision pass for every name on the map, still and moving:
 * selected item, then places, stops, streets, vehicles and walkers. Losers
 * take their next free spot or stay hidden. Draws the winners with a halo
 * and returns where they went.
 */
export const drawLabelPass = (ctx: Ctx, sets: readonly LabelSet[], options: LabelPassOptions): PlacedLabel[] => {
  const style = options.style ?? planMapStyle;
  const inks = new Map<string, LabelInk>();
  const requests: LabelRequest[] = [];
  for (const set of sets) {
    for (const [id, ink] of set.inks) inks.set(id, ink);
    for (const request of set.requests) {
      requests.push(request.id === options.selected ? { ...request, priority: labelPriority.selected } : request);
    }
  }
  const placed = placeLabels(requests, options, options.obstacles);
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  for (const label of placed) {
    const ink = inks.get(label.id);
    if (!ink) continue;
    ctx.save();
    ctx.translate(label.x, label.y);
    ctx.rotate(label.angle);
    ctx.font = ink.font;
    if ("letterSpacing" in ctx) (ctx as { letterSpacing: string }).letterSpacing = ink.spacing;
    ctx.strokeStyle = style.halo;
    ctx.lineWidth = 3;
    ctx.strokeText(ink.text, ink.shift ?? 0, 0.5);
    ctx.fillStyle = ink.color;
    ctx.fillText(ink.text, ink.shift ?? 0, 0.5);
    ctx.restore();
  }
  ctx.restore();
  return placed;
};

/**
 * Draws the still part of a city plan: land, blocks, sidewalks, plazas,
 * buildings, the track bed, cased streets, dashed paths, rails with
 * sleepers and platforms. Names go through `drawLabelPass`.
 */
export const drawPlanMap = (ctx: Ctx, layout: PlanMapLayout, options: PlanMapDrawOptions): void => {
  const style = options.style ?? planMapStyle;
  ctx.save();
  drawGround(ctx, layout, options, style);
  drawNetwork(ctx, layout, options, style);
  ctx.restore();
};
