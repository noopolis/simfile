import type { PlanItemKind, Rect } from "./floorplan.js";
import type { Point } from "./geometry.js";
import { labelPriority, type LabelInk, type LabelRequest } from "./labels.js";
import type { MapPlace } from "./layout.js";
import { framePoint, type PlanFrame } from "./places.js";
import { labelSize, mapToScreen, type MapView } from "./projection.js";
import type { PlanMapStyle } from "./style.js";

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Interior walls show from this many pixels per metre, furniture and door gaps from the next. */
export const roomScale = 1.6;
export const furnitureScale = 4.5;
/** Room names join the label pass from this scale. */
export const roomNameScale = 9;

const screen = (view: MapView, frame: PlanFrame, p: Point): Point => {
  const [x, y] = framePoint(frame, p);
  return mapToScreen(view, x, y);
};

const rectPath = (ctx: Ctx, view: MapView, frame: PlanFrame, r: Rect): void => {
  const corners: Point[] = [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]];
  corners.forEach((corner, i) => {
    const [x, y] = screen(view, frame, corner);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.closePath();
};

const circlePath = (ctx: Ctx, view: MapView, frame: PlanFrame, r: Rect): void => {
  const [x, y] = screen(view, frame, [(r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2]);
  const radius = ((r.x1 - r.x0) / 2) * view.scale;
  ctx.moveTo(x + radius, y);
  ctx.arc(x, y, radius, 0, Math.PI * 2);
};

const itemColor = (style: PlanMapStyle, kind: PlanItemKind): string =>
  kind === "lawn" ? style.lawn : kind === "tree" ? style.tree : kind === "stall" ? style.stall : kind === "bed" || kind === "sofa" ? style.softFurniture : style.furniture;

const drawItems = (ctx: Ctx, view: MapView, place: MapPlace, style: PlanMapStyle, kinds: (kind: PlanItemKind) => boolean): void => {
  const groups = new Map<string, MapPlace["plan"]["items"][number][]>();
  for (const item of place.plan.items) if (kinds(item.kind)) groups.set(itemColor(style, item.kind), [...groups.get(itemColor(style, item.kind)) ?? [], item]);
  for (const [color, items] of groups) {
    ctx.beginPath();
    for (const item of items) (item.kind === "tree" ? circlePath : rectPath)(ctx, view, place.frame, item.rect);
    ctx.fillStyle = color;
    ctx.fill();
    if (items[0]!.kind === "tree" && view.scale >= 2.5) {
      ctx.strokeStyle = style.treeEdge;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }
};

/** Open ground: lawns and trees in a park, stalls on a market, trees at a square's corners. */
export const drawGroundPlan = (ctx: Ctx, view: MapView, place: MapPlace, style: PlanMapStyle): void => {
  if (place.use === "park") {
    ctx.beginPath();
    rectPath(ctx, view, place.frame, { x0: 0, x1: place.plan.width, y0: 0, y1: place.plan.depth });
    ctx.fillStyle = style.park;
    ctx.fill();
  }
  drawItems(ctx, view, place, style, (kind) => kind === "lawn");
  if (view.scale >= roomScale) drawItems(ctx, view, place, style, (kind) => kind !== "lawn");
};

/** A building's rooms over its footprint: floors, walls, door gaps and, closer in, the furniture. */
export const drawBuildingPlan = (ctx: Ctx, view: MapView, place: MapPlace, style: PlanMapStyle): void => {
  const s = view.scale;
  if (s < roomScale || place.plan.rooms.length < 2) return;
  const wall = Math.max(1, Math.min(2.4, s * 0.16));
  ctx.beginPath();
  for (const room of place.plan.rooms) rectPath(ctx, view, place.frame, room.rect);
  ctx.fillStyle = style.floor;
  ctx.fill();
  if (s >= furnitureScale) {
    drawItems(ctx, view, place, style, () => true);
    ctx.beginPath();
    for (const room of place.plan.rooms) rectPath(ctx, view, place.frame, room.rect);
  }
  ctx.strokeStyle = style.wall;
  ctx.lineWidth = wall;
  ctx.lineJoin = "miter";
  ctx.stroke();
  if (s < furnitureScale) return;
  // Door gaps: a stroke of floor across the wall where each door opens.
  ctx.beginPath();
  for (const door of place.plan.doors) {
    const half = door.width / 2;
    const [ax, ay] = screen(view, place.frame, door.vertical ? [door.at[0], door.at[1] - half] : [door.at[0] - half, door.at[1]]);
    const [bx, by] = screen(view, place.frame, door.vertical ? [door.at[0], door.at[1] + half] : [door.at[0] + half, door.at[1]]);
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
  }
  ctx.strokeStyle = style.floor;
  ctx.lineWidth = wall + 1.5;
  ctx.lineCap = "butt";
  ctx.stroke();
};

/** Room names for the label pass, each only where it fits inside its room. */
export const roomLabels = (
  measure: (text: string, font: string) => { height: number; width: number },
  places: readonly MapPlace[],
  view: MapView,
  sans: string,
  style: PlanMapStyle,
): { inks: Map<string, LabelInk>; requests: LabelRequest[] } => {
  const inks = new Map<string, LabelInk>();
  const requests: LabelRequest[] = [];
  if (view.scale < roomNameScale) return { inks, requests };
  const font = `500 ${labelSize(view.scale, 8, 10, 7, 10.5).toFixed(1)}px ${sans}`;
  for (const place of places) {
    if (place.square || place.plan.rooms.length < 2) continue;
    for (const room of place.plan.rooms) {
      const size = measure(room.name, font);
      const r = room.rect;
      const corners = ([[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]] as Point[]).map((p) => screen(view, place.frame, p));
      const xs = corners.map((c) => c[0]);
      const ys = corners.map((c) => c[1]);
      if (size.width + 8 > Math.max(...xs) - Math.min(...xs) || size.height + 6 > Math.max(...ys) - Math.min(...ys)) continue;
      const [x, y] = screen(view, place.frame, [(r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2]);
      const id = `room:${place.id}:${room.id}`;
      requests.push({ candidates: [{ angle: 0, x, y }], height: size.height, id, priority: labelPriority.room, width: size.width });
      inks.set(id, { color: style.roomText, font, spacing: "0.02em", text: room.name });
    }
  }
  return { inks, requests };
};
