// Draws one moment of the live world as a city plan, top down: x to the right, z down.
// The plan itself (blocks, streets, buildings, track, names) is the console's own
// renderer; this file adds the walkers and the tram on top.
import {
  buildPlanMap, drawRing, drawVehicle, drawWalkers, fitMapView, mapToScreen, planMapStyle, PlanMapBase,
  type MapView, type PlanMapLayout, type WalkerState,
} from '../../../../../src/plan-map/index.ts';
import type { Geometry, Pose } from './geometry';
import { poseAt, type Frame } from './world';

export type Selection = { kind: 'walker' | 'body'; id: string } | undefined;
export type View = MapView;

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export const layoutFor = (geometry: Geometry): PlanMapLayout => buildPlanMap(geometry.plan);

export const fitView = (geometry: Geometry, width: number, height: number): View => {
  const { minX, maxX, minZ, maxZ } = geometry.bounds;
  return fitMapView({ minX: minX - 4, maxX: maxX + 4, minY: minZ - 10, maxY: maxZ + 8 }, width, height, { bottom: 34, left: 6, right: 6, top: 34 });
};

export const toScreen = (view: View, p: Pose | [number, number]): [number, number] =>
  p.length === 4 ? mapToScreen(view, p[0], p[2]) : mapToScreen(view, p[0], p[1]);

export interface Placed {
  walkers: Record<string, [number, number]>;
  bodies: Record<string, { at: [number, number]; heading: number }>;
}

/** Screen positions of every walker and body at fraction `f` of the frame's tick. */
export const place = (view: View, frame: Frame, f: number): Placed => {
  const bodies: Placed['bodies'] = {};
  for (const [id, body] of Object.entries(frame.bodies)) {
    const pose = poseAt(body, f);
    bodies[id] = { at: toScreen(view, pose), heading: pose[3] };
  }
  const walkers: Placed['walkers'] = {};
  for (const [id, walker] of Object.entries(frame.walkers)) {
    if (walker.state !== 'riding') walkers[id] = toScreen(view, poseAt(walker, f));
  }
  return { walkers, bodies };
};

export interface Canvas {
  base: PlanMapBase;
  dpr: number;
  height: number;
  layout: PlanMapLayout;
  /** Screen outlines of the readouts over the map, which names keep clear of. */
  obstacles: [number, number][][];
  width: number;
}

export const drawWorld = (ctx: CanvasRenderingContext2D, canvas: Canvas, geometry: Geometry, view: View, frame: Frame, placed: Placed, selection: Selection): void => {
  const sans = css('--sans') || 'system-ui', mono = css('--mono') || 'ui-monospace';
  canvas.base.draw(ctx, canvas.layout, {
    dpr: canvas.dpr, fonts: { mono, sans }, height: canvas.height, labels: true, obstacles: canvas.obstacles, view, width: canvas.width,
  });
  const style = planMapStyle;

  // The tram at its true size, along its heading, with its rider count.
  ctx.font = `500 9.5px ${mono}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const [id, { at, heading }] of Object.entries(placed.bodies)) {
    const size = geometry.bodies[id]?.size ?? [4, 2, 2];
    const length = Math.max(14, size[0] * view.scale);
    const width = Math.max(4, size[2] * view.scale);
    const selected = selection?.kind === 'body' && selection.id === id;
    drawVehicle(ctx, at[0], at[1], heading, length, width, { body: style.line, ...(selected ? { selected: style.lineHi } : {}) });
    const riders = frame.bodies[id]?.passengers.length ?? 0;
    if (riders) {
      const [x, y] = [at[0], at[1] - width / 2 - 9];
      ctx.lineWidth = 3;
      ctx.strokeStyle = style.halo;
      ctx.strokeText(`${riders} aboard`, x, y);
      ctx.fillStyle = style.lineHi;
      ctx.fillText(`${riders} aboard`, x, y);
    }
  }

  // Walkers: dots with a soft halo, coloured by what they are doing.
  const ids = Object.keys(placed.walkers);
  const xy = ids.flatMap((id) => placed.walkers[id]!);
  const states: WalkerState[] = ids.map((id) => {
    const state = frame.walkers[id]!.state;
    return state === 'waiting' ? 'waiting' : state === 'walking' ? 'moving' : 'home';
  });
  const radius = Math.max(2.4, Math.min(4, view.scale * 0.55));
  drawWalkers(ctx, xy, states, radius);
  ctx.font = `500 9.5px ${mono}`;
  ctx.textAlign = 'left';
  ids.forEach((id, i) => {
    const selected = selection?.kind === 'walker' && selection.id === id;
    if (selected) drawRing(ctx, xy[i * 2]!, xy[i * 2 + 1]!, radius + 4, style.lineHi);
    if (!selected && states[i] === 'home') return;
    const [x, y] = [xy[i * 2]! + radius + 4, xy[i * 2 + 1]! - radius - 4];
    ctx.lineWidth = 3;
    ctx.strokeStyle = style.halo;
    ctx.strokeText(id, x, y);
    ctx.fillStyle = selected ? style.lineHi : '#c6ccd5';
    ctx.fillText(id, x, y);
  });
};

/** The walker or body under a screen point, if any. */
export const hitTest = (placed: Placed, x: number, y: number): Selection => {
  let best: Selection, bestD = 14;
  for (const [id, [wx, wy]] of Object.entries(placed.walkers)) {
    const d = Math.hypot(wx - x, wy - y);
    if (d < bestD) [best, bestD] = [{ kind: 'walker', id }, d];
  }
  if (best) return best;
  for (const [id, { at }] of Object.entries(placed.bodies)) {
    if (Math.hypot(at[0] - x, at[1] - y) < 26) return { kind: 'body', id };
  }
  return undefined;
};
