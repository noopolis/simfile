import { boxCorners, type Box, type Point } from "./geometry.js";
import { placeLabels, uprightAngle, type LabelCandidate, type LabelRequest, type PlacedLabel } from "./labels.js";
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
  /** Screen outlines names must stay clear of, such as a scale bar. */
  readonly obstacles?: ReadonlyArray<readonly Point[]>;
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

const textBox = (ctx: Ctx, text: string, font: string, spacing: string): { height: number; width: number } => {
  ctx.font = font;
  if ("letterSpacing" in ctx) (ctx as { letterSpacing: string }).letterSpacing = spacing;
  const metrics = ctx.measureText(text);
  return { height: metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent + 2, width: metrics.width };
};

interface LabelInk {
  readonly color: string;
  readonly font: string;
  readonly spacing: string;
  readonly text: string;
}

const placeLabelsFor = (ctx: Ctx, layout: PlanMapLayout, options: PlanMapDrawOptions, style: PlanMapStyle, fonts: PlanMapFonts) => {
  const { view } = options;
  const s = view.scale;
  const requests: LabelRequest[] = [];
  const inks = new Map<string, LabelInk>();
  const placeFont = `600 ${labelSize(s, 9.5).toFixed(1)}px ${fonts.sans}`;
  for (const place of layout.places) {
    const text = place.label.toUpperCase();
    const size = textBox(ctx, text, placeFont, "0.09em");
    const width = size.width + (options.placeSuffix ?? 0);
    const [cx, cy] = mapToScreen(view, place.box.cx, place.box.cy);
    const corners = boxCorners(place.box).map(([x, y]) => mapToScreen(view, x, y));
    const top = Math.min(...corners.map((c) => c[1]));
    const bottom = Math.max(...corners.map((c) => c[1]));
    const left = Math.min(...corners.map((c) => c[0]));
    const right = Math.max(...corners.map((c) => c[0]));
    const fitsInside = right - left >= width + 8 && bottom - top >= size.height + 4 && !place.square;
    const candidates: LabelCandidate[] = [
      ...(fitsInside ? [{ angle: 0, x: cx, y: cy }] : []),
      ...(place.square ? [{ angle: 0, x: cx, y: cy }] : []),
      { angle: 0, x: cx, y: top - size.height / 2 - 3 },
      { angle: 0, x: cx, y: bottom + size.height / 2 + 3 },
      { angle: 0, x: right + width / 2 + 5, y: cy },
      { angle: 0, x: left - width / 2 - 5, y: cy },
    ];
    requests.push({ candidates, height: size.height, id: `place:${place.id}`, priority: 30, width });
    inks.set(`place:${place.id}`, { color: style.placeText, font: placeFont, spacing: "0.09em", text });
  }
  const streetFont = `500 ${labelSize(s, 9).toFixed(1)}px ${fonts.sans}`;
  for (const street of layout.streetNames) {
    const size = textBox(ctx, street.name, streetFont, "0.02em");
    const candidates: LabelCandidate[] = [];
    for (const piece of street.pieces) {
      const [ax, ay] = mapToScreen(view, piece.a[0], piece.a[1]);
      const [bx, by] = mapToScreen(view, piece.b[0], piece.b[1]);
      const length = Math.hypot(bx - ax, by - ay);
      if (length < size.width + 6) continue;
      const angle = uprightAngle(Math.atan2(by - ay, bx - ax));
      for (const t of [0.5, 0.3, 0.7]) candidates.push({ angle, x: ax + (bx - ax) * t, y: ay + (by - ay) * t });
    }
    requests.push({ candidates, height: size.height, id: `street:${street.name}`, priority: 20, width: size.width });
    inks.set(`street:${street.name}`, { color: style.streetText, font: streetFont, spacing: "0.02em", text: street.name });
  }
  const stopFont = `500 ${labelSize(s, 8.5).toFixed(1)}px ${fonts.mono}`;
  for (const stop of layout.stops) {
    const size = textBox(ctx, stop.label, stopFont, "0.02em");
    const corners = boxCorners(stop.platform).map(([x, y]) => mapToScreen(view, x, y));
    const [cx, cy] = mapToScreen(view, stop.platform.cx, stop.platform.cy);
    const reach = Math.max(...corners.map((c) => Math.abs(c[1] - cy))) + size.height / 2 + Math.max(4, trackBed * s + 3);
    const side = Math.max(...corners.map((c) => Math.abs(c[0] - cx))) + size.width / 2 + 6;
    requests.push({
      candidates: [{ angle: 0, x: cx, y: cy + reach }, { angle: 0, x: cx, y: cy - reach }, { angle: 0, x: cx + side, y: cy }, { angle: 0, x: cx - side, y: cy }],
      height: size.height,
      id: `stop:${stop.ids.join("+")}`,
      priority: 25,
      width: size.width,
    });
    inks.set(`stop:${stop.ids.join("+")}`, { color: style.lineHi, font: stopFont, spacing: "0.02em", text: stop.label });
  }
  return { inks, placed: placeLabels(requests, options, options.obstacles) };
};

/**
 * Draws the still part of a city plan: land, blocks, sidewalks, plazas,
 * buildings, the track bed, cased streets, dashed paths, rails with
 * sleepers, platforms and, when asked, every name that has room. Returns
 * where each name went so callers can hang live counts off them.
 */
export const drawPlanMap = (ctx: Ctx, layout: PlanMapLayout, options: PlanMapDrawOptions): PlacedLabel[] => {
  const style = options.style ?? planMapStyle;
  const fonts = options.fonts ?? defaultPlanMapFonts;
  ctx.save();
  drawGround(ctx, layout, options, style);
  drawNetwork(ctx, layout, options, style);
  if (!options.labels) {
    ctx.restore();
    return [];
  }
  const { inks, placed } = placeLabelsFor(ctx, layout, options, style, fonts);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  for (const label of placed) {
    const ink = inks.get(label.id)!;
    ctx.save();
    ctx.translate(label.x, label.y);
    ctx.rotate(label.angle);
    ctx.font = ink.font;
    if ("letterSpacing" in ctx) (ctx as { letterSpacing: string }).letterSpacing = ink.spacing;
    const shift = label.id.startsWith("place:") ? -(options.placeSuffix ?? 0) / 2 : 0;
    ctx.strokeStyle = style.halo;
    ctx.lineWidth = 3;
    ctx.strokeText(ink.text, shift, 0.5);
    ctx.fillStyle = ink.color;
    ctx.fillText(ink.text, shift, 0.5);
    ctx.restore();
  }
  ctx.restore();
  return placed;
};
