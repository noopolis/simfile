import {
  buildPlanMap, framePoint, PlanMapBase, restSpots, trackPath, vehicleSections, type MapPlace, type PlanMapLayout, type TrackPath,
} from "../../../../src/plan-map/index.js";
import { priorSampleIndex } from "../spatialObjectModel.js";
import type { ViewerPlan, ViewerPlanPose, ViewerPlanSample, ViewerSpatialSample } from "../types.js";
import type { CrowdSegment } from "./crowdPlacement.js";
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

/** Plan y runs down the map; the light map's world y runs up, so flip it once here. */
const toWorld = (point: readonly number[]): [number, number] => [point[0]!, -point[1]!];

export interface PlanLayer {
  /** The still map, drawn once per view and reused while time moves. */
  readonly base: PlanMapBase;
  readonly bodySizes: ReadonlyMap<string, readonly [number, number]>;
  /** The track each service body runs on, in plan metres. */
  readonly bodyTracks: ReadonlyMap<string, TrackPath>;
  /** The city plan in plan metres (y down): blocks, streets, buildings, track, stops and names. */
  readonly layout: PlanMapLayout;
  /** Floor-planned places keyed by room id, for viewer-only crowd placement. */
  readonly planPlaces: ReadonlyMap<string, MapPlace>;
  readonly roomToPlace: ReadonlyMap<string, string>;
  /** Street link segments in y-up world metres, for viewer-only travelling crowd placement. */
  readonly streetSegments: readonly CrowdSegment[];
}

/**
 * The scene of a world with a street plan. The city plan is laid out by the
 * shared plan-map module (the same one simfile.org draws), keyed by each
 * place's viewer room id so selection and occupancy join directly; places in
 * the scene are its building footprints in the light map's y-up metres.
 */
export const buildPlanStaticScene = (plan: ViewerPlan): LightStaticScene & { plan: PlanLayer } => {
  const layout = buildPlanMap({ ...plan, places: plan.places.map((place) => ({ ...place, id: place.room_id })) });
  const places: LightPlace[] = layout.places.map((place) => ({
    angle: -place.box.angle,
    halfH: place.box.halfH,
    halfW: place.box.halfW,
    id: place.id,
    label: place.label,
    square: place.square,
    x: place.box.cx,
    y: -place.box.cy,
  }));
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
  for (const node of plan.nodes) include(...toWorld(node), 2);
  for (const leg of layout.tracks) for (const point of leg) include(...toWorld(point), 2);
  for (const place of places) include(place.x, place.y, Math.max(place.halfW, place.halfH));
  const bounds = Number.isFinite(minX) ? padBounds({ maxX, maxY, minX, minY }, 0.03, 2) : emptyBounds();
  return {
    bounds,
    layout: { paths: [], rooms: [] },
    places,
    plan: {
      base: new PlanMapBase(),
      bodySizes: new Map(plan.bodies.map((body) => [body.id, body.size] as const)),
      bodyTracks: new Map(plan.bodies.flatMap((body) => {
        const line = plan.lines.find((candidate) => candidate.id === body.line);
        return line ? [[body.id, trackPath(line.track)] as const] : [];
      })),
      layout,
      planPlaces: new Map(layout.places.map((place) => [place.id, place] as const)),
      roomToPlace: new Map(plan.places.map((place) => [place.room_id, place.id] as const)),
      streetSegments: plan.links.flatMap((link) => {
        const a = plan.nodes[link.from], b = plan.nodes[link.to];
        return a && b ? [{ a: toWorld(a), b: toWorld(b) }] : [];
      }),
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
    const track = scene.plan.bodyTracks.get(body.id);
    const sections = track && size ? vehicleSections(track, [pose[0], pose[1]], pose[2], size[0]) : undefined;
    return {
      ...(sections ? { sections: sections.map((section) => ({ front: toWorld(section.front), rear: toWorld(section.rear) })) } : {}),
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
    // Occupants stand in the room the place's floor plan keeps for them.
    const planned = scene.plan.layout.places.find((candidate) => candidate.id === place.id);
    const slots = planned
      ? restSpots(planned.plan, roster.length, 1.2).map((spot) => toWorld(framePoint(planned.frame, spot)))
      : placeSlots(place, roster.length);
    roster.forEach((id, slot) => {
      const label = labels.get(id) ?? id;
      const [x, y] = slots[slot]!;
      actors.push({ heading: 0, id, initials: initialsOf(label), label: shortName(label), moving: false, placeId: place.id, x, y });
    });
    const crowdAt = current?.crowd?.at[place.id] ?? 0;
    occupancy.set(place.id, (current?.occupancy[place.id]?.length ?? roster.length) + crowdAt);
  }
  return {
    actors,
    bodies,
    ...(current?.crowd ? { crowd: current.crowd, crowdSeed: input.seed ?? "", crowdTick: tick } : {}),
    occupancy,
  };
};
