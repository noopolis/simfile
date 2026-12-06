import { createRoomLayout } from "../roomLayout.js";
import { createAgentPlacements } from "../sceneMotion.js";
import { priorSampleIndex, spatialObjectsAtPresentationTick } from "../spatialObjectModel.js";
import type {
  ViewerPlan,
  RoomGeometry,
  RoomPath,
  ViewerNode,
  ViewerPresenceEvent,
  ViewerSpatialSample,
} from "../types.js";
import { emptyBounds, padBounds, type LightBounds } from "./lightCamera.js";
import type { PlanLayer } from "./planScene.js";

/** Everything the light map reads, all of it data the console already loaded. */
export interface LightWorldInput {
  readonly nodes: readonly ViewerNode[];
  /** The street plan, when the world has navigation; it replaces the abstract room layout. */
  readonly plan?: ViewerPlan;
  readonly presenceByAgent: Readonly<Record<string, ViewerPresenceEvent[]>>;
  readonly roomPaths: readonly RoomPath[];
  readonly roomScale: number;
  readonly rooms: readonly RoomGeometry[];
  /** Run seed for viewer-only on-demand crowd placement. */
  readonly seed?: string;
  readonly spatialSamples: readonly ViewerSpatialSample[];
  readonly tickDurationMs: number;
}

export interface LightPlace {
  /** Footprint rotation in radians; absent for axis-aligned places. */
  readonly angle?: number;
  readonly halfH: number;
  readonly halfW: number;
  readonly id: string;
  readonly label: string;
  readonly square: boolean;
  readonly x: number;
  readonly y: number;
}

export interface LightStreet {
  readonly id: string;
  readonly oneWay: boolean;
  readonly points: readonly (readonly [number, number])[];
}

export interface LightStaticScene {
  readonly bounds: LightBounds;
  readonly layout: { paths: RoomPath[]; rooms: RoomGeometry[] };
  readonly places: readonly LightPlace[];
  /** Street bands, tracks and stops in metres, when the world has a plan. */
  readonly plan?: PlanLayer;
  readonly streets: readonly LightStreet[];
}

export interface LightActor {
  readonly heading: number;
  readonly id: string;
  readonly initials: string;
  readonly label: string;
  readonly moving: boolean;
  readonly placeId?: string;
  /** Standing at a stop for a service rather than walking. */
  readonly waiting?: boolean;
  readonly x: number;
  readonly y: number;
}

export interface LightBody {
  readonly heading: number;
  readonly id: string;
  readonly label: string;
  /** Size in world units, when the record declares one. */
  readonly length?: number;
  readonly riders?: number;
  readonly width?: number;
  /** Node id to select on click; absent when the trace names no node for the body. */
  readonly nodeId?: string;
  /** Articulated sections on its line's track, rear to front, in world units; absent off the track. */
  readonly sections?: ReadonlyArray<{ readonly front: readonly [number, number]; readonly rear: readonly [number, number] }>;
  readonly x: number;
  readonly y: number;
}

export interface LightFrame {
  readonly actors: readonly LightActor[];
  readonly bodies: readonly LightBody[];
  /** Read-only crowd counts at this tick, for viewer-only on-demand placement. */
  readonly crowd?: { readonly at: Readonly<Record<string, number>>; readonly travelling: number };
  readonly crowdSeed?: string;
  readonly crowdTick?: number;
  /** Occupant count per place id at this tick. */
  readonly occupancy: ReadonlyMap<string, number>;
}

const movingSpeed = 0.15;
const headingSpeed = 0.25;

/** The readable part of an id or label: `agent:ana` reads as `ana`. */
export const shortName = (label: string): string => {
  const tail = label.slice(label.lastIndexOf(":") + 1).trim();
  return tail.length > 0 ? tail : label;
};

export const initialsOf = (label: string): string => {
  const words = shortName(label).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return (words[0]![0]! + words[1]![0]!).toUpperCase();
};

export const buildLightStaticScene = (input: LightWorldInput): LightStaticScene => {
  const layout = createRoomLayout([...input.rooms], [...input.roomPaths], input.roomScale);
  const places = layout.rooms.map((room) => ({
    halfH: room.size[1] / 2,
    halfW: room.size[0] / 2,
    id: room.id,
    label: room.node.label,
    square: room.node.value === "square",
    x: room.center[0],
    y: room.center[1],
  }));
  const streets = layout.paths.map((path) => ({
    id: path.id,
    oneWay: false,
    points: path.path.map(([x, y]) => [x, y] as const),
  }));
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const include = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  for (const place of places) {
    include(place.x - place.halfW, place.y - place.halfH);
    include(place.x + place.halfW, place.y + place.halfH);
  }
  for (const street of streets) for (const [x, y] of street.points) include(x, y);
  for (const sample of input.spatialSamples) {
    for (const object of sample.objects ?? []) include(object.position[0], object.position[1]);
  }
  const bounds = Number.isFinite(minX)
    ? padBounds({ maxX, maxY, minX, minY }, 0.04, 0.25)
    : emptyBounds();
  return { bounds, layout, places, streets };
};

/**
 * Tidy slots for `count` occupants inside a place, stable by occupant order.
 * They fill the lower part of the place, so walkers passing through its
 * centre line never land on a resting one.
 */
export const placeSlots = (place: LightPlace, count: number): Array<[number, number]> => {
  if (count <= 0) return [];
  const innerW = place.halfW * 2 * 0.8;
  const innerH = place.halfH * 2 * 0.42;
  const centerY = place.y - place.halfH * 0.42;
  const columns = Math.max(1, Math.ceil(Math.sqrt(count * innerW / Math.max(1e-6, innerH))));
  const rows = Math.ceil(count / columns);
  const cell = Math.min(innerW / columns, innerH / rows);
  const slots: Array<[number, number]> = [];
  const cos = Math.cos(place.angle ?? 0);
  const sin = Math.sin(place.angle ?? 0);
  for (let index = 0; index < count; index += 1) {
    const row = Math.floor(index / columns);
    const inRow = Math.min(columns, count - row * columns);
    const column = index % columns;
    const dx = (column - (inRow - 1) / 2) * cell;
    const dy = centerY - place.y + ((rows - 1) / 2 - row) * cell;
    slots.push([place.x + dx * cos - dy * sin, place.y + dx * sin + dy * cos]);
  }
  return slots;
};

const headingOf = (velocity: readonly [number, number] | undefined, fallback: number): number =>
  velocity && Math.hypot(velocity[0], velocity[1]) >= headingSpeed
    ? Math.atan2(velocity[1], velocity[0])
    : fallback;

/** Positions of every walker and body at `tick`; never invents motion the records do not state. */
export const placeLightFrame = (
  input: LightWorldInput,
  scene: LightStaticScene,
  tick: number,
): LightFrame => {
  const agentNodes = input.nodes.filter((node) => node.kind === "agent");
  const agentIds = new Set(agentNodes.map((node) => node.id));
  const nodeById = new Map(input.nodes.map((node) => [node.id, node]));
  const objects = new Map(
    spatialObjectsAtPresentationTick(input.spatialSamples, tick, input.tickDurationMs)
      .map((object) => [object.id, object]),
  );
  const sampleIndex = priorSampleIndex(input.spatialSamples, tick);
  const sample = sampleIndex >= 0 ? input.spatialSamples[sampleIndex] : undefined;
  const inTransit = new Set(sample?.transit.map((entry) => entry.agent) ?? []);
  const sampledPlace = new Map<string, string>();
  for (const [placeId, occupants] of Object.entries(sample?.occupancy ?? {})) {
    for (const occupant of occupants) sampledPlace.set(occupant, placeId);
  }
  const placements = createAgentPlacements({
    nodes: agentNodes,
    paths: scene.layout.paths,
    presenceByAgent: input.presenceByAgent as Record<string, ViewerPresenceEvent[]>,
    roomScale: input.roomScale,
    rooms: scene.layout.rooms,
    tick,
  });

  const placeById = new Map(scene.places.map((place) => [place.id, place]));
  const resting = new Map<string, string[]>();
  const loose: LightActor[] = [];
  for (const placement of placements) {
    const node = placement.node;
    const label = shortName(node.label);
    const object = objects.get(node.id);
    if (object !== undefined) {
      const speed = object.velocity ? Math.hypot(object.velocity[0], object.velocity[1]) : 0;
      loose.push({
        heading: headingOf(object.velocity, placement.heading),
        id: node.id,
        initials: initialsOf(node.label),
        label,
        moving: speed > movingSpeed,
        x: object.position[0],
        y: object.position[1],
      });
      continue;
    }
    const placeId = sampledPlace.get(node.id) ?? placement.roomId;
    const moving = placement.moving || inTransit.has(node.id) && !sampledPlace.has(node.id);
    if (!moving && placeById.has(placeId)) {
      const roster = resting.get(placeId) ?? [];
      roster.push(node.id);
      resting.set(placeId, roster);
      continue;
    }
    loose.push({
      heading: placement.heading,
      id: node.id,
      initials: initialsOf(node.label),
      label,
      moving,
      x: placement.position[0],
      y: placement.position[1],
    });
  }

  const actors: LightActor[] = [];
  const occupancy = new Map<string, number>();
  for (const place of scene.places) {
    const roster = (resting.get(place.id) ?? []).sort();
    const slots = placeSlots(place, roster.length);
    roster.forEach((id, index) => {
      const node = nodeById.get(id)!;
      const [x, y] = slots[index]!;
      actors.push({
        heading: 0, id, initials: initialsOf(node.label), label: shortName(node.label),
        moving: false, placeId: place.id, x, y,
      });
    });
    const sampled = sample?.occupancy[place.id];
    const inside = loose.filter((actor) => !actor.moving
      && Math.abs(actor.x - place.x) <= place.halfW && Math.abs(actor.y - place.y) <= place.halfH).length;
    const crowdAt = sample?.crowd?.at[place.id] ?? 0;
    occupancy.set(place.id, (sampled !== undefined ? sampled.length : roster.length + inside) + crowdAt);
  }
  actors.push(...loose);

  const bodies: LightBody[] = [];
  for (const object of objects.values()) {
    if (agentIds.has(object.id)) continue;
    const node = nodeById.get(object.id);
    bodies.push({
      heading: headingOf(object.velocity, 0),
      id: object.id,
      label: shortName(node?.label ?? object.id),
      ...(node === undefined ? {} : { nodeId: node.id }),
      x: object.position[0],
      y: object.position[1],
    });
  }
  return {
    actors,
    bodies,
    ...(sample?.crowd ? { crowd: sample.crowd, crowdSeed: input.seed ?? "", crowdTick: tick } : {}),
    occupancy,
  };
};

/** True when the world has anything to place on a map: places, streets or sampled objects. */
export const hasLightMapContent = (
  input: Pick<LightWorldInput, "roomPaths" | "rooms" | "spatialSamples">,
): boolean =>
  input.rooms.length > 0
  || input.roomPaths.length > 0
  || input.spatialSamples.some((sample) => (sample.objects?.length ?? 0) > 0);
