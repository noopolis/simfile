// Draws one moment of the live world as a city plan, top down: x to the right, z down.
// The plan itself (blocks, streets, buildings, track, names) is the console's own
// renderer; this file adds the walkers and the tram on top.
import {
  aroundMark, buildPlanMap, drawLabelPass, drawRing, drawVehicle, drawWalkers, fitMapView, labelPriority, mapToScreen,
  measureLabel, planMapStyle, PlanMapBase,
  type LabelCandidate, type LabelInk, type LabelRequest, type MapView, type PlanMapLayout, type WalkerState,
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
  const still = canvas.base.draw(ctx, canvas.layout, {
    dpr: canvas.dpr, fonts: { mono, sans }, height: canvas.height, labels: true, view, width: canvas.width,
  });
  const style = planMapStyle;
  // Names of moving marks join the map's names in one collision pass at the end.
  const moving: LabelRequest[] = [];
  const inks = new Map<string, LabelInk>();
  const markFont = `500 9.5px ${mono}`;
  const nameMark = (id: string, text: string, priority: number, color: string, candidates: (w: number, h: number) => LabelCandidate[]) => {
    const size = measureLabel(ctx, text, markFont);
    moving.push({ candidates: candidates(size.width, size.height), height: size.height, id, priority, width: size.width });
    inks.set(id, { color, font: markFont, spacing: '0px', text });
  };

  // The tram at its true size, along its heading, with its rider count.
  for (const [id, { at, heading }] of Object.entries(placed.bodies)) {
    const size = geometry.bodies[id]?.size ?? [4, 2, 2];
    const length = Math.max(14, size[0] * view.scale);
    const width = Math.max(4, size[2] * view.scale);
    const selected = selection?.kind === 'body' && selection.id === id;
    drawVehicle(ctx, at[0], at[1], heading, length, width, { body: style.line, ...(selected ? { selected: style.lineHi } : {}) });
    const riders = frame.bodies[id]?.passengers.length ?? 0;
    if (riders || selected) {
      const reachY = Math.max(width / 2, (length / 2) * Math.abs(Math.sin(heading))) + 3;
      const reachX = Math.max(width / 2, (length / 2) * Math.abs(Math.cos(heading))) + 4;
      nameMark(`vehicle:${id}`, riders ? `${id} · ${riders} aboard` : id, labelPriority.vehicle, style.lineHi, (w, h) => [
        { angle: 0, x: at[0], y: at[1] - reachY - h / 2 },
        { angle: 0, x: at[0], y: at[1] + reachY + h / 2 },
        { angle: 0, x: at[0] + reachX + w / 2, y: at[1] },
        { angle: 0, x: at[0] - reachX - w / 2, y: at[1] },
      ]);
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
  ids.forEach((id, i) => {
    const selected = selection?.kind === 'walker' && selection.id === id;
    if (selected) drawRing(ctx, xy[i * 2]!, xy[i * 2 + 1]!, radius + 4, style.lineHi);
    if (!selected && states[i] === 'home') return;
    nameMark(`walker:${id}`, id, labelPriority.walker, selected ? style.lineHi : '#c6ccd5',
      (w, h) => aroundMark(xy[i * 2]!, xy[i * 2 + 1]!, radius + (selected ? 4 : 0), w, h));
  });

  drawLabelPass(ctx, [still, { inks, requests: moving }], {
    height: canvas.height,
    obstacles: canvas.obstacles,
    ...(selection ? { selected: `${selection.kind === 'body' ? 'vehicle' : 'walker'}:${selection.id}` } : {}),
    width: canvas.width,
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
