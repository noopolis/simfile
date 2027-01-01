import type { Simfile, SimfileRoute } from "../schema/model.js";
import type { RuntimeTrace, RuntimeTraceEvent, RuntimeVariableSample } from "./types.js";
import { parseMemberId } from "../schema/cohorts.js";
import type {
  ViewerPresence,
  ViewerSpatialSample,
  ViewerTraceAgent,
  ViewerTraceCorridor,
  ViewerTraceRoom
} from "./viewer-trace.js";

const roomScopePattern = /^room:([^:]+):([^:]+)$/u;
const agentScopePattern = /^agent:([^:]+)$/u;

export const spatialRoomId = (simfile: Pick<Simfile, "name">, placeId: string): string =>
  `room:${simfile.name}:${placeId}`;

const sceneForIndex = (index: number, count: number): [number, number, number] => {
  const cols = Math.max(1, Math.ceil(Math.sqrt(count)));
  const row = Math.floor(index / cols);
  const col = index % cols;
  const x = (col - (cols - 1) / 2) * 3.2;
  const y = (row - Math.max(0, Math.ceil(count / cols) - 1) / 2) * 2.4;
  return [Number(x.toFixed(2)), Number(y.toFixed(2)), 0];
};

/**
 * What the viewer's rooms and agents need from a whole run, gathered as it steps: who was ever at or between
 * each place, every room scope and agent the events name, and whether any sample counted a crowd.
 */
export interface ViewerSpatialIndex {
  addSample(sample: RuntimeVariableSample): void;
  addEvent(event: RuntimeTraceEvent): void;
  readonly hasCrowd: boolean;
  rooms(): ViewerTraceRoom[];
  agents(): ViewerTraceAgent[];
}

export const createViewerSpatialIndex = (simfile: Simfile): ViewerSpatialIndex => {
  const members = new Map<string, Set<string>>();
  const placed = new Set(Object.keys(simfile.presence));
  const named = new Set<string>();
  const scopes = new Set<string>();
  for (const variable of Object.values(simfile.variables)) {
    if (roomScopePattern.test(variable.scope)) scopes.add(variable.scope);
  }
  for (const marker of Object.values(simfile.markers)) {
    for (const scope of marker.scopes) if (roomScopePattern.test(scope)) scopes.add(scope);
  }
  const add = (place: string, agent: string): void => {
    const set = members.get(place) ?? new Set<string>();
    set.add(agent);
    members.set(place, set);
  };
  let hasCrowd = false;
  return {
    addSample(sample) {
      if (sample.crowd !== undefined) hasCrowd = true;
      for (const [place, agents] of Object.entries(sample.occupancy)) {
        for (const agent of agents) {
          add(place, agent);
          placed.add(agent);
        }
      }
      for (const transit of sample.transit) {
        add(transit.from, transit.agent);
        add(transit.to, transit.agent);
        // Cohort members are the crowd, shown as counts: never agents with an `agent:` scope.
        if (!simfile.cohorts?.[parseMemberId(transit.agent)?.cohort ?? ""]) placed.add(transit.agent);
      }
    },
    addEvent(event) {
      for (const scope of [event.scope, event.target]) {
        if (roomScopePattern.test(scope)) scopes.add(scope);
      }
      const target = event.target.match(agentScopePattern)?.[1];
      if (target) named.add(target);
      if (event.provenance === "agentic" && event.actor !== "@world" && !simfile.cohorts?.[parseMemberId(event.actor)?.cohort ?? ""]) named.add(event.actor);
    },
    get hasCrowd() {
      return hasCrowd;
    },
    rooms: () => viewerRooms(simfile, members, [...scopes].sort()),
    agents: () => viewerAgents(placed, named)
  };
};

const viewerRooms = (simfile: Simfile, members: ReadonlyMap<string, ReadonlySet<string>>, legacyScopes: readonly string[]): ViewerTraceRoom[] => {
  const drafts: Array<Omit<ViewerTraceRoom, "scene" | "scale">> = Object.entries(simfile.places)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([placeId, place]) => ({
      id: spatialRoomId(simfile, placeId),
      kind: place.kind,
      label: place.label ?? placeId,
      members: [...(members.get(placeId) ?? [])].sort(),
      place_id: placeId,
      scope: spatialRoomId(simfile, placeId)
    }));

  const knownIds = new Set(drafts.map((room) => room.id));
  for (const scope of legacyScopes) {
    if (knownIds.has(scope)) continue;
    drafts.push({
      id: scope,
      kind: "room",
      label: scope.match(roomScopePattern)?.[2] ?? scope,
      members: [],
      scope
    });
  }

  return drafts.map((room, index) => ({
    ...room,
    scene: sceneForIndex(index, drafts.length),
    scale: [1.4, 0.9]
  }));
};

const routePath = (from: ViewerTraceRoom, to: ViewerTraceRoom): Array<{ x: number; y: number }> => {
  const start = { x: from.scene[0], y: from.scene[1] };
  const end = { x: to.scene[0], y: to.scene[1] };
  return start.x === end.x || start.y === end.y
    ? [start, end]
    : [start, { x: end.x, y: start.y }, end];
};

export const buildViewerCorridors = (
  simfile: Simfile,
  rooms: readonly ViewerTraceRoom[]
): ViewerTraceCorridor[] => {
  const byId = new Map(rooms.map((room) => [room.id, room]));
  const routes = Object.entries(simfile.routes).sort(([left], [right]) => left.localeCompare(right));
  if (routes.length > 0 || Object.keys(simfile.places).length > 0) {
    return routes.flatMap(([id, route]) => {
      const from = byId.get(spatialRoomId(simfile, route.from));
      const to = byId.get(spatialRoomId(simfile, route.to));
      if (!from || !to) return [];
      return [{
        direction: route.direction,
        from_room: from.id,
        id,
        path: routePath(from, to),
        to_room: to.id,
        travel_ticks: route.travel_ticks,
        width: 0.08
      }];
    });
  }

  return rooms.slice(1).map((room, index) => {
    const from = rooms[index]!;
    return {
      from_room: from.id,
      id: `${from.id}--${room.id}`,
      path: routePath(from, room),
      to_room: room.id,
      width: 0.08
    };
  });
};

const viewerAgents = (placed: ReadonlySet<string>, named: ReadonlySet<string>): ViewerTraceAgent[] =>
  [...new Set([...placed, ...named])].sort().map((id) => placed.has(id) ? {
    detail: "Presence-driven body placed from spatial telemetry.",
    id,
    label: id,
    scope: `agent:${id}`
  } : {
    detail: "Heuristic placement: trace has this agent but no presence stream yet.",
    id,
    label: id,
    label_hint: "heuristic",
    scope: `agent:${id}`
  });

const payloadRecord = (event: RuntimeTraceEvent): Record<string, unknown> =>
  typeof event.payload === "object" && event.payload !== null && !Array.isArray(event.payload)
    ? event.payload as Record<string, unknown>
    : {};

const eventTick = (event: RuntimeTraceEvent): number => {
  const tick = payloadRecord(event).tick;
  return typeof tick === "number" ? tick : 0;
};

const routeAllows = (route: SimfileRoute, from: string, to: string): boolean =>
  (route.from === from && route.to === to)
  || (route.direction === "bidirectional" && route.from === to && route.to === from);

const routeIdFor = (simfile: Simfile, from: string, to: string): string | undefined =>
  Object.entries(simfile.routes)
    .sort(([left], [right]) => left.localeCompare(right))
    .find(([, route]) => routeAllows(route, from, to))?.[0];

export const buildViewerPresence = (simfile: Simfile, trace: RuntimeTrace): ViewerPresence[] =>
  viewerPresence(simfile, trace.events, (tick) => trace.samples.find((sample) => sample.tick === tick));

/** The presence entries of `events`, each departure read against the sample of its tick that `sampleAt` finds. */
export const viewerPresence = (
  simfile: Simfile,
  events: readonly RuntimeTraceEvent[],
  sampleAt: (tick: number) => RuntimeVariableSample | undefined
): ViewerPresence[] => {
  const transitAtDeparture = (actor: string, from: string, tick: number) =>
    sampleAt(tick)?.transit.find((entry) => entry.agent === actor && entry.from === from);
  const result: ViewerPresence[] = [];
  for (const event of events) {
    const tick = eventTick(event);
    const place = payloadRecord(event).place;
    if (event.kind === "presence.arrived" && typeof place === "string") {
      result.push({ actor: event.actor, room: spatialRoomId(simfile, place), tick, type: "presence.arrived" });
      continue;
    }
    if (event.kind !== "presence.left" || typeof place !== "string") continue;
    const transit = transitAtDeparture(event.actor, place, tick);
    if (!transit) continue;
    const pathId = transit.route ?? routeIdFor(simfile, transit.from, transit.to);
    if (!pathId) continue;
    const fromRoom = spatialRoomId(simfile, transit.from);
    const toRoom = spatialRoomId(simfile, transit.to);
    const arrivedAt = tick + transit.ticksRemaining;
    result.push({
      actor: event.actor,
      from_room: fromRoom,
      path_id: pathId,
      tick,
      to_room: toRoom,
      type: "presence.departed"
    });
    result.push({
      actor: event.actor,
      arrived_at: arrivedAt,
      from_room: fromRoom,
      path_id: pathId,
      started_at: tick,
      tick,
      to_room: toRoom,
      type: "presence.in_transit"
    });
  }
  return result;
};

export const buildViewerSpatialSamples = (simfile: Simfile, trace: RuntimeTrace): ViewerSpatialSample[] =>
  Object.keys(simfile.places).length === 0 ? [] : trace.samples.map((sample) => viewerSpatialSample(simfile, sample));

/** One sample as the viewer draws it (a world with places only). */
export const viewerSpatialSample = (simfile: Simfile, sample: RuntimeVariableSample): ViewerSpatialSample => ({
  ...(sample.crowd === undefined ? {} : {
    crowd: {
      at: Object.fromEntries(Object.entries(sample.crowd.at).map(([place, count]) => [
        spatialRoomId(simfile, place),
        count
      ])),
      travelling: sample.crowd.travelling
    }
  }),
  occupancy: Object.fromEntries(Object.entries(sample.occupancy).map(([place, agents]) => [
    spatialRoomId(simfile, place),
    [...agents]
  ])),
  tick: sample.tick,
  transit: sample.transit.map((entry) => ({
    agent: entry.agent,
    from_room: spatialRoomId(simfile, entry.from),
    path_id: entry.route ?? routeIdFor(simfile, entry.from, entry.to) ?? "",
    ticks_remaining: entry.ticksRemaining,
    to_room: spatialRoomId(simfile, entry.to)
  }))
});
