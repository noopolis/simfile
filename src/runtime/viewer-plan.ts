import type { BodyPose } from "../schema/movement.js";
import type { Simfile } from "../schema/model.js";
import type { RuntimeTrace, RuntimeTraceEvent, RuntimeVariableSample } from "./types.js";
import { placeSpotNodes } from "./place-spots.js";
import { spatialRoomId } from "./viewer-spatial.js";

/**
 * The street plan of a world with `navigation`, in metres, top down: plan x is
 * world x and plan y is world z, so the viewer draws y downwards like a map.
 * Places carry their viewer room id so occupancy and selection join directly.
 */
export interface ViewerPlan {
  bodies: Array<{ id: string; line?: string; size: [number, number] }>;
  lines: Array<{ id: string; mode: string; stops: Array<{ at: [number, number]; id: string }>; track: Array<Array<[number, number]>> }>;
  links: Array<{ from: number; to: number; width: number }>;
  nodes: Array<[number, number]>;
  places: Array<{ at: [number, number]; id: string; kind: "room" | "square"; label: string; room_id: string; use?: string }>;
  /** Street names the map gives, each a line through its points; absent when it gives none. */
  streets?: Array<{ name: string; points: Array<[number, number]> }>;
}

export type ViewerPlanPose = [number, number, number];

export interface ViewerPlanWalker {
  at: ViewerPlanPose;
  body?: string;
  id: string;
  place?: string;
  state: "home" | "walking" | "waiting" | "riding";
  /** Poses over the tick, from the previous sample's pose to `at`, with optional fractions. */
  times?: number[];
  trail: ViewerPlanPose[];
}

export interface ViewerPlanBody {
  at: ViewerPlanPose;
  id: string;
  passengers: string[];
  stop?: string;
  trail: ViewerPlanPose[];
}

export interface ViewerPlanSample {
  bodies: ViewerPlanBody[];
  walkers: ViewerPlanWalker[];
}

/** Default street band width in metres when a link declares none. */
export const defaultStreetWidth = 3;
const maxTrailPoints = 12;

const round = (value: number): number => Math.round(value * 1000) / 1000;
const toPose = (pose: BodyPose): ViewerPlanPose => [round(pose[0]), round(pose[2]), round(pose[3])];
const toPoint = (pose: readonly number[]): [number, number] => [round(pose[0]!), round(pose[2]!)];

/** Keeps the first and last point and evenly spaced ones between, at most `limit` in all. */
export const thinTrail = <T>(points: readonly T[], limit = maxTrailPoints): T[] => {
  if (points.length <= limit) return [...points];
  const step = (points.length - 1) / (limit - 1);
  return Array.from({ length: limit }, (_, index) => points[Math.round(index * step)]!);
};

const placePositions = (simfile: Simfile): Map<string, [number, number]> => {
  const nodes = simfile.navigation?.nodes ?? [];
  const ends = new Map([...placeSpotNodes(simfile)].map(([place, spots]) => [place, spots.map((node) => toPoint(nodes[node]!))]));
  const result = new Map<string, [number, number]>();
  for (const [place, points] of ends) {
    result.set(place, [
      round(points.reduce((sum, point) => sum + point[0], 0) / points.length),
      round(points.reduce((sum, point) => sum + point[1], 0) / points.length),
    ]);
  }
  return result;
};

export const buildViewerPlan = (simfile: Simfile, streets: ViewerPlan["streets"] = [], uses: Readonly<Record<string, string>> = {}): ViewerPlan | undefined => {
  const navigation = simfile.navigation;
  if (navigation === undefined) return undefined;
  const nodes = navigation.nodes.map(toPoint);
  const seen = new Set<string>();
  const links: ViewerPlan["links"] = [];
  for (const link of navigation.links) {
    const [from, to] = link;
    const key = from < to ? `${from}:${to}` : `${to}:${from}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const options = link.find((part, index) => index >= 2 && typeof part === "object") as { width?: number } | undefined;
    links.push({ from, to, width: options?.width ?? defaultStreetWidth });
  }
  const lines = Object.entries(simfile.services ?? {}).map(([id, service]) => ({
    id,
    mode: service.mode,
    stops: service.stops.map((stop) => ({ at: toPoint(stop.path[0]!.slice(1)), id: stop.id })),
    track: service.stops.map((stop) => stop.path.map((station) => toPoint(station.slice(1)))),
  }));
  const bodies = Object.entries(simfile.bodies ?? {}).map(([id, body]) => ({
    id,
    ...(body.service ? { line: body.service.line } : {}),
    size: [body.size[0], body.size[2]] as [number, number],
  }));
  const positions = placePositions(simfile);
  const places = Object.entries(simfile.places).flatMap(([id, place]) => {
    const at = positions.get(id);
    return at === undefined ? [] : [{ at, id, kind: place.kind, label: place.label ?? id, room_id: spatialRoomId(simfile, id), ...(uses[id] ? { use: uses[id] } : {}) }];
  });
  return { bodies, lines, links, nodes, places, ...(streets.length ? { streets } : {}) };
};

const payloadOf = (event: RuntimeTraceEvent): Record<string, unknown> =>
  event.payload !== null && typeof event.payload === "object" && !Array.isArray(event.payload)
    ? event.payload as Record<string, unknown>
    : {};

/** Walker and body poses per sample, continuing each walker from where it last stood. */
export const buildViewerPlanSamples = (simfile: Simfile, trace: RuntimeTrace): ViewerPlanSample[] | undefined => {
  const sampler = createViewerPlanSampler(simfile);
  if (sampler === undefined) return undefined;
  sampler.addEvents(trace.events);
  return trace.samples.map((sample) => sampler.sample(sample));
};

/** The plan poses of a run taken as it steps: each tick's events, then its sample. */
export interface ViewerPlanSampler {
  addEvents(events: readonly RuntimeTraceEvent[]): void;
  sample(sample: RuntimeVariableSample): ViewerPlanSample;
}

/** Poses sample by sample, keeping only where each walker and body last stood and the arrivals not yet sampled. */
export const createViewerPlanSampler = (simfile: Simfile): ViewerPlanSampler | undefined => {
  const navigation = simfile.navigation;
  if (navigation === undefined) return undefined;
  const last = new Map<string, ViewerPlanPose>();
  for (const [agent, node] of Object.entries(navigation.foot_starts ?? {})) {
    const pose = navigation.nodes[node];
    if (pose) last.set(agent, toPose(pose));
  }
  const lastBody = new Map<string, ViewerPlanPose>();
  const arrivals = new Map<number, Map<string, Record<string, unknown>>>();
  const addEvents = (events: readonly RuntimeTraceEvent[]): void => {
    for (const event of events) {
      if (event.kind !== "presence.arrived") continue;
      const payload = payloadOf(event);
      if (!Array.isArray(payload.at) || typeof payload.tick !== "number") continue;
      const byAgent = arrivals.get(payload.tick) ?? new Map<string, Record<string, unknown>>();
      byAgent.set(event.actor, payload);
      arrivals.set(payload.tick, byAgent);
    }
  };
  const agents = [...new Set([...Object.keys(simfile.presence), ...last.keys()])].sort();

  const sample = (sample: RuntimeVariableSample): ViewerPlanSample => {
    const bodies: ViewerPlanBody[] = (sample.bodies ?? []).map((body) => {
      const at = toPose(body.at);
      const from = lastBody.get(body.id) ?? at;
      lastBody.set(body.id, at);
      const trail = body.trail && body.trail.length > 1 ? thinTrail(body.trail.map(toPose)) : [from, at];
      return {
        at, id: body.id, passengers: [...(body.passengers ?? [])], trail,
        ...(body.stop === undefined ? {} : { stop: body.stop }),
      };
    });
    const bodyAt = new Map(bodies.map((body) => [body.id, body]));
    const placeOf = new Map<string, string>();
    for (const [place, occupants] of Object.entries(sample.occupancy)) {
      for (const occupant of occupants) placeOf.set(occupant, spatialRoomId(simfile, place));
    }
    const transitOf = new Map(sample.transit.map((entry) => [entry.agent, entry]));
    const walkers = agents.map((agent): ViewerPlanWalker => {
      const from = last.get(agent);
      const transit = transitOf.get(agent);
      const arrived = arrivals.get(sample.tick)?.get(agent);
      let walker: ViewerPlanWalker;
      if (transit?.stage === "riding" && transit.body && bodyAt.has(transit.body)) {
        const body = bodyAt.get(transit.body)!;
        walker = { at: body.at, body: transit.body, id: agent, state: "riding", trail: body.trail };
      } else if (transit?.at) {
        const at = toPose(transit.at);
        const trail = transit.trail && transit.trail.length > 1 ? transit.trail.map(toPose) : [from ?? at, at];
        walker = {
          at, id: agent, state: transit.stage === "waiting" ? "waiting" : "walking", trail: thinTrail(trail),
          ...(transit.trailTimes && transit.trailTimes.length === trail.length && trail.length <= maxTrailPoints
            ? { times: transit.trailTimes.map(round) } : {}),
        };
      } else if (arrived && Array.isArray(arrived.at)) {
        const at = toPose(arrived.at as BodyPose);
        const raw = Array.isArray(arrived.trail) ? (arrived.trail as BodyPose[]).map(toPose) : [];
        const trail = raw.length > 1 ? raw : [from ?? at, at];
        const times = arrived.trailTimes as number[] | undefined;
        walker = {
          at, id: agent, state: "home", trail: thinTrail(trail),
          ...(placeOf.has(agent) ? { place: placeOf.get(agent)! } : {}),
          ...(times && times.length === trail.length && trail.length <= maxTrailPoints ? { times: times.map(round) } : {}),
        };
      } else {
        const at = from ?? [0, 0, 0];
        walker = {
          at, id: agent, state: transit ? "walking" : "home", trail: [at, at],
          ...(placeOf.has(agent) ? { place: placeOf.get(agent)! } : {}),
        };
      }
      last.set(agent, walker.at);
      return walker;
    });
    // A sample reads only its own tick's arrivals, and samples come in tick order.
    for (const tick of arrivals.keys()) if (tick <= sample.tick) arrivals.delete(tick);
    return { bodies, walkers };
  };
  return { addEvents, sample };
};
