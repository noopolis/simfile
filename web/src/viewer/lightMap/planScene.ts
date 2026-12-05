import { priorSampleIndex } from "../spatialObjectModel.js";
import type { ViewerPlan, ViewerPlanPose, ViewerPlanSample, ViewerSpatialSample } from "../types.js";
import { emptyBounds, padBounds } from "./lightCamera.js";
import {
  initialsOf,
  placeSlots,
  shortName,
  type LightActor,
  type LightBody,
  type LightFrame,
  type LightPlace,
  type LightStaticScene,
  type LightWorldInput,
} from "./lightScene.js";

/** Building footprint size in metres: frontage along the street, depth behind it. */
const footprintFrontage = 14;
const footprintDepth = 9;
const plazaRadius = 8;
const setback = 2.5;

type Point = readonly [number, number];

/** Plan y runs down the map; the light map's world y runs up, so flip it once here. */
const toWorld = (point: readonly number[]): [number, number] => [point[0]!, -point[1]!];

interface Segment {
  readonly a: Point;
  readonly b: Point;
}

const closestOnSegment = (point: Point, segment: Segment): { distance: number; t: number } => {
  const dx = segment.b[0] - segment.a[0];
  const dy = segment.b[1] - segment.a[1];
  const length2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((point[0] - segment.a[0]) * dx + (point[1] - segment.a[1]) * dy) / length2));
  const x = segment.a[0] + dx * t;
  const y = segment.a[1] + dy * t;
  return { distance: Math.hypot(point[0] - x, point[1] - y), t };
};

/**
 * An axis-aligned footprint set back from its door, on whichever side keeps
 * it farthest from every street band, so buildings line the streets instead
 * of sitting on them. Frontage runs along the street the footprint faces.
 */
export const footprintFor = (
  at: Point,
  segments: readonly Segment[],
): { angle: number; center: [number, number]; halfH: number; halfW: number } => {
  const candidates = [[0, 1], [0, -1], [1, 0], [-1, 0]] as const;
  let best = { angle: 0, center: [at[0], at[1]] as [number, number], halfH: footprintDepth / 2, halfW: footprintFrontage / 2 };
  let bestClearance = -Infinity;
  for (const [dx, dy] of candidates) {
    const across = dx === 0;
    const halfW = across ? footprintFrontage / 2 : footprintDepth / 2;
    const halfH = across ? footprintDepth / 2 : footprintFrontage / 2;
    const reach = across ? halfH : halfW;
    const center: [number, number] = [at[0] + dx * (setback + reach), at[1] + dy * (setback + reach)];
    let clearance = Infinity;
    for (const segment of segments) {
      clearance = Math.min(clearance, closestOnSegment(center, segment).distance - Math.min(halfW, halfH));
    }
    if (clearance > bestClearance + 1e-9) {
      bestClearance = clearance;
      best = { angle: 0, center, halfH, halfW };
    }
  }
  return best;
};

export interface PlanLayer {
  readonly bodySizes: ReadonlyMap<string, readonly [number, number]>;
  readonly roomToPlace: ReadonlyMap<string, string>;
  readonly streets: ReadonlyArray<Segment & { readonly width: number }>;
  readonly stops: ReadonlyArray<{ readonly id: string; readonly x: number; readonly y: number }>;
  readonly tracks: ReadonlyArray<ReadonlyArray<Point>>;
}

export const buildPlanStaticScene = (plan: ViewerPlan): LightStaticScene & { plan: PlanLayer } => {
  const nodes = plan.nodes.map(toWorld);
  const streets = plan.links.flatMap((link) => {
    const a = nodes[link.from];
    const b = nodes[link.to];
    return a && b ? [{ a, b, width: link.width }] : [];
  });
  const tracks = plan.lines.flatMap((line) => line.track.map((leg) => leg.map(toWorld)));
  const stops = plan.lines.flatMap((line) => line.stops.map((stop) => {
    const [x, y] = toWorld(stop.at);
    return { id: stop.id, x, y };
  }));
  const places: LightPlace[] = plan.places.map((place) => {
    const at = toWorld(place.at);
    if (place.kind === "square") {
      return { halfH: plazaRadius, halfW: plazaRadius, id: place.room_id, label: place.label, square: true, x: at[0], y: at[1] };
    }
    const footprint = footprintFor(at, streets);
    return {
      halfH: footprint.halfH,
      halfW: footprint.halfW,
      id: place.room_id,
      label: place.label,
      square: false,
      x: footprint.center[0],
      y: footprint.center[1],
    };
  });
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const include = (x: number, y: number, pad = 0) => {
    minX = Math.min(minX, x - pad);
    maxX = Math.max(maxX, x + pad);
    minY = Math.min(minY, y - pad);
    maxY = Math.max(maxY, y + pad);
  };
  for (const node of nodes) include(node[0], node[1], 2);
  for (const leg of tracks) for (const point of leg) include(point[0], point[1], 2);
  for (const place of places) include(place.x, place.y, Math.max(place.halfW, place.halfH));
  const bounds = Number.isFinite(minX) ? padBounds({ maxX, maxY, minX, minY }, 0.03, 2) : emptyBounds();
  return {
    bounds,
    layout: { paths: [], rooms: [] },
    places,
    plan: {
      bodySizes: new Map(plan.bodies.map((body) => [body.id, body.size] as const)),
      roomToPlace: new Map(plan.places.map((place) => [place.room_id, place.id] as const)),
      stops,
      streets,
      tracks,
    },
    streets: [],
  };
};

/** Where a pose trail is at fraction `f` of its tick, using its own timing when it has one. */
export const poseAlong = (trail: readonly ViewerPlanPose[], f: number, times?: readonly number[]): ViewerPlanPose => {
  if (trail.length === 0) return [0, 0, 0];
  if (trail.length === 1 || f <= 0) return trail[0]!;
  const stamps = times && times.length === trail.length ? times : trail.map((_, index) => index / (trail.length - 1));
  for (let index = 1; index < trail.length; index += 1) {
    if (f <= stamps[index]!) {
      const span = stamps[index]! - stamps[index - 1]! || 1;
      const k = (f - stamps[index - 1]!) / span;
      const a = trail[index - 1]!;
      const b = trail[index]!;
      return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, b[2]];
    }
  }
  return trail.at(-1)!;
};

/**
 * The plan at a possibly fractional tick: sample `k` holds the motion during
 * tick `k`, so tick `k + f` reads sample `k + 1`'s trail at `f`.
 */
export const placePlanFrame = (
  input: LightWorldInput,
  scene: LightStaticScene & { plan: PlanLayer },
  tick: number,
): LightFrame => {
  const samples = input.spatialSamples as readonly ViewerSpatialSample[];
  const index = priorSampleIndex(samples, tick);
  const current = index >= 0 ? samples[index] : samples[0];
  const next = index >= 0 ? samples[index + 1] : undefined;
  const fraction = next && current ? Math.max(0, Math.min(1, (tick - current.tick) / Math.max(1e-9, next.tick - current.tick))) : 0;
  const moving: ViewerPlanSample | undefined = fraction > 0 && next?.plan ? next.plan : current?.plan;
  const f = fraction > 0 && next?.plan ? fraction : 1;
  const labels = new Map(input.nodes.map((node) => [node.id, node.label]));
  const bodies: LightBody[] = (moving?.bodies ?? []).map((body) => {
    const pose = poseAlong(body.trail, f);
    const size = scene.plan.bodySizes.get(body.id);
    return {
      heading: -pose[2],
      id: body.id,
      label: shortName(labels.get(body.id) ?? body.id),
      ...(size ? { length: size[0], width: size[1] } : {}),
      riders: body.passengers.length,
      ...(labels.has(body.id) ? { nodeId: body.id } : {}),
      x: pose[0],
      y: -pose[1],
    };
  });
  const resting = new Map<string, string[]>();
  const actors: LightActor[] = [];
  for (const walker of moving?.walkers ?? []) {
    if (walker.state === "riding") continue;
    const label = labels.get(walker.id) ?? walker.id;
    const settled = walker.state === "home" && walker.place !== undefined && (f >= 1 || walker.trail.length <= 1
      || walker.trail[0]![0] === walker.at[0] && walker.trail[0]![1] === walker.at[1]);
    if (settled && scene.places.some((place) => place.id === walker.place)) {
      const roster = resting.get(walker.place!) ?? [];
      roster.push(walker.id);
      resting.set(walker.place!, roster);
      continue;
    }
    const pose = poseAlong(walker.trail, f, walker.times);
    actors.push({
      heading: -pose[2],
      id: walker.id,
      initials: initialsOf(label),
      label: shortName(label),
      moving: walker.state === "walking" || walker.state === "home",
      waiting: walker.state === "waiting",
      x: pose[0],
      y: -pose[1],
    });
  }
  const occupancy = new Map<string, number>();
  for (const place of scene.places) {
    const roster = (resting.get(place.id) ?? []).sort();
    const slots = placeSlots(place, roster.length);
    roster.forEach((id, slot) => {
      const label = labels.get(id) ?? id;
      const [x, y] = slots[slot]!;
      actors.push({ heading: 0, id, initials: initialsOf(label), label: shortName(label), moving: false, placeId: place.id, x, y });
    });
    occupancy.set(place.id, current?.occupancy[place.id]?.length ?? roster.length);
  }
  return { actors, bodies, occupancy };
};
