import { walkTicks } from "./derived-walk.js";
import { DERIVED_WALK } from "./goal-types.js";
import { buildModeAdjacency, type PlannerSearchGraph } from "./planner-graph.js";
import type { Timetable } from "./planner-timetable.js";

/** One way between two places as a planner knows it: a timetabled ride, or a fixed number of ticks. */
export interface PlannerWay {
  from: string;
  to: string;
  /** The way id `go` names: a declared route id, or `walk` for the walk derived from the map. */
  way: string;
  mode: string;
  ticks: number;
  ride?: { line: string; board: string; alight: string; access: number; exit: number };
  /** The waypoints a walk passes. */
  through?: string[];
}

/** One leg of a journey, in ticks: a way taken from one place to the next. */
export interface JourneyLeg {
  from: string;
  to: string;
  way: string;
  mode: string;
  depart: number;
  arrive: number;
  ride?: { line: string; board: string; alight: string; boards: number; wait: number };
}

/** A way's arrival when it is set off at `depart`, with its ride details. */
const travelForward = (way: PlannerWay, depart: number, timetable: Timetable): JourneyLeg | undefined => {
  const base = { from: way.from, to: way.to, way: way.way, mode: way.mode, depart };
  if (!way.ride) return { ...base, arrive: depart + way.ticks };
  const ready = depart + way.ride.access;
  const ride = timetable.next(way.ride.line, way.ride.board, way.ride.alight, ready);
  if (!ride) return undefined;
  const boards = Math.max(ride.at, ready);
  return { ...base, arrive: ride.arrive + way.ride.exit,
    ride: { line: way.ride.line, board: way.ride.board, alight: way.ride.alight, boards, wait: boards - ready } };
};

/** Scalar arrival tick for search relaxations, avoiding JourneyLeg allocations. */
const travelForwardArrive = (way: PlannerWay, depart: number, timetable: Timetable): number | undefined => {
  if (!way.ride) return depart + way.ticks;
  const ride = timetable.next(way.ride.line, way.ride.board, way.ride.alight, depart + way.ride.access);
  return ride && ride.arrive + way.ride.exit;
};

/** The latest tick a way can be set off and still reach its end by `by`. */
const latestDeparture = (way: PlannerWay, by: number, timetable: Timetable): number | undefined => {
  if (!way.ride) return by - way.ticks;
  const ride = timetable.last(way.ride.line, way.ride.board, way.ride.alight, by - way.ride.exit);
  return ride && ride.at + ride.dwell - way.ride.access;
};

/**
 * A transfer takes a tick: a traveller arriving at a place decides at the end of that tick and
 * sets off on its next way at the next one.
 */
export const TRANSFER_TICKS = 1;

interface HeapItem {
  readonly place: number;
  readonly time: number;
  readonly len: number;
}

const heapBetter = (a: HeapItem, b: HeapItem, later: boolean): boolean =>
  a.time !== b.time ? (later ? a.time > b.time : a.time < b.time) : a.len < b.len;

const heapPush = (heap: HeapItem[], item: HeapItem, later: boolean): void => {
  let i = heap.push(item) - 1;
  while (i > 0) {
    const parent = (i - 1) >> 1;
    if (!heapBetter(item, heap[parent]!, later)) break;
    heap[i] = heap[parent]!;
    i = parent;
  }
  heap[i] = item;
};

const heapPop = (heap: HeapItem[], later: boolean): HeapItem => {
  const first = heap[0]!, last = heap.pop()!;
  if (heap.length === 0) return first;
  let i = 0;
  const n = heap.length;
  for (;;) {
    let child = (i << 1) + 1;
    if (child >= n) break;
    if (child + 1 < n && heapBetter(heap[child + 1]!, heap[child]!, later)) child += 1;
    if (!heapBetter(heap[child]!, last, later)) break;
    heap[i] = heap[child]!;
    i = child;
  }
  heap[i] = last;
  return first;
};

/**
 * Indexed label-setting search over places using declared adjacency lists and a shared walk-length
 * matrix. Stops as soon as `targetIdx` is settled and skips dominated consecutive derived walks.
 */
const searchGraph = (graph: PlannerSearchGraph, startIdx: number, targetIdx: number, time: number,
  later: boolean, timetable: Timetable): { time: number; ways: PlannerWay[] } | undefined => {
  const { places, adj, walks, speed, secondsPerTick } = graph;
  const count = places.length;
  const empty = later ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY;
  const bestTime = new Float64Array(count).fill(empty);
  const bestLen = new Int32Array(count);
  const bestPrev = new Int32Array(count).fill(-1);
  const bestWay: (PlannerWay | undefined)[] = new Array(count);
  const bestWalkTicks = new Int32Array(count);
  const settled = new Uint8Array(count);

  bestTime[startIdx] = time;
  const heap: HeapItem[] = [{ place: startIdx, time, len: 0 }];

  const chainKey = (node: number): string => {
    const parts: string[] = [];
    for (let cur = node; cur !== startIdx; ) {
      const prev = bestPrev[cur]!;
      const wayId = bestWay[cur]?.way ?? DERIVED_WALK;
      parts.push(later ? `${places[cur]}>${places[prev]}>${wayId}` : `${places[prev]}>${places[cur]}>${wayId}`);
      cur = prev;
    }
    if (!later) parts.reverse();
    return parts.join("|");
  };

  const relax = (place: number, far: number, next: number, nextLen: number, way: PlannerWay | undefined, ticks: number): void => {
    const prevTime = bestTime[far]!;
    let tied = false;
    if (prevTime !== empty) {
      if (next !== prevTime) {
        if (later ? next < prevTime : next > prevTime) return;
      } else if (nextLen !== bestLen[far]!) {
        if (nextLen > bestLen[far]!) return;
      } else {
        const seg = later
          ? `${places[far]}>${places[place]}>${way?.way ?? DERIVED_WALK}`
          : `${places[place]}>${places[far]}>${way?.way ?? DERIVED_WALK}`;
        const candKey = place === startIdx ? seg : later ? `${seg}|${chainKey(place)}` : `${chainKey(place)}|${seg}`;
        if (candKey >= chainKey(far)) return;
        tied = true;
      }
    }
    bestTime[far] = next;
    bestLen[far] = nextLen;
    bestPrev[far] = place;
    bestWay[far] = way;
    bestWalkTicks[far] = ticks;
    if (!tied) heapPush(heap, { place: far, time: next, len: nextLen }, later);
  };

  const hubs = later ? adj.backwardHubs : adj.forwardHubs;
  const declared = later ? adj.backward : adj.forward;

  while (heap.length > 0) {
    const place = heapPop(heap, later).place;
    if (settled[place]) continue;
    settled[place] = 1;
    if (place === targetIdx) {
      const ways: PlannerWay[] = [];
      for (let cur = targetIdx; cur !== startIdx; ) {
        const prev = bestPrev[cur]!;
        ways.push(bestWay[cur] ?? {
          from: later ? places[cur]! : places[prev]!,
          to: later ? places[prev]! : places[cur]!,
          way: DERIVED_WALK, mode: graph.derivedMode ?? "walk", ticks: bestWalkTicks[cur]!
        });
        cur = prev;
      }
      if (!later) ways.reverse();
      return { time: bestTime[targetIdx]!, ways };
    }
    const labelTime = bestTime[place]!;
    const nextLen = bestLen[place]! + 1;
    const at = place === startIdx ? labelTime : later ? labelTime - TRANSFER_TICKS : labelTime + TRANSFER_TICKS;

    for (const edge of declared[place]!) {
      const far = later ? edge.fromIdx : edge.toIdx;
      if (settled[far]) continue;
      const next = later ? latestDeparture(edge.way, at, timetable) : travelForwardArrive(edge.way, at, timetable);
      if (next !== undefined) relax(place, far, next, nextLen, edge.way, 0);
    }

    if (walks && speed !== undefined) {
      const arrivedByWalk = place !== startIdx && bestWay[place] === undefined;
      const walkEdgeTicks = (idx: number, len: number): number =>
        walkTicks(len, speed, secondsPerTick) + (walks.wait ? Math.round(walks.wait[idx]!) : 0);
      if (walks.hasSharedSpots) {
        for (let far = 0; far < count; far += 1) {
          if (far === place || settled[far]) continue;
          const idx = (later ? far : place) * count + (later ? place : far);
          const len = walks.dist[idx]!;
          if (len < 0) continue;
          const ticks = walkEdgeTicks(idx, len);
          relax(place, far, later ? at - ticks : at + ticks, nextLen, undefined, ticks);
        }
      } else if (!arrivedByWalk) {
        if (targetIdx !== place && !settled[targetIdx]) {
          const idx = (later ? targetIdx : place) * count + (later ? place : targetIdx);
          const len = walks.dist[idx]!;
          if (len >= 0) {
            const ticks = walkEdgeTicks(idx, len);
            relax(place, targetIdx, later ? at - ticks : at + ticks, nextLen, undefined, ticks);
          }
        }
        for (const far of hubs) {
          if (far === place || far === targetIdx || settled[far]) continue;
          const idx = (later ? far : place) * count + (later ? place : far);
          const len = walks.dist[idx]!;
          if (len < 0) continue;
          const ticks = walkEdgeTicks(idx, len);
          relax(place, far, later ? at - ticks : at + ticks, nextLen, undefined, ticks);
        }
      }
    }
  }
  return undefined;
};

/** Legs of a fixed sequence of ways set off at `depart`, each leg leaving as the last arrives. */
export const followWays = (ways: readonly PlannerWay[], depart: number, timetable: Timetable): JourneyLeg[] | undefined => {
  const legs: JourneyLeg[] = [];
  let at = depart;
  for (const way of ways) {
    const leg = travelForward(way, at, timetable);
    if (!leg) return undefined;
    legs.push(leg);
    at = leg.arrive + TRANSFER_TICKS;
  }
  return legs;
};

/** Direct 1-leg derived walk fast path when no declared ways apply and standing spots are distinct. */
const directWalk = (graph: PlannerSearchGraph, fromIdx: number, toIdx: number, from: string, to: string,
  time: number, later: boolean): JourneyLeg[] | undefined => {
  const { walks, speed, secondsPerTick } = graph;
  if (!walks || speed === undefined) return undefined;
  const idx = fromIdx * walks.placeCount + toIdx;
  const len = walks.dist[idx]!;
  if (len < 0) return undefined;
  const ticks = walkTicks(len, speed, secondsPerTick) + (walks.wait ? Math.round(walks.wait[idx]!) : 0);
  return [{ from, to, way: DERIVED_WALK, mode: graph.derivedMode ?? "walk", depart: later ? time - ticks : time, arrive: later ? time : time + ticks }];
};

/** Indexed earliest-arrival journey from `from` leaving at `depart`. */
export const earliestArrivalGraph = (graph: PlannerSearchGraph, from: string, to: string, depart: number,
  timetable: Timetable): JourneyLeg[] | undefined => {
  if (from === to) return undefined;
  const fromIdx = graph.placeIndex.get(from), toIdx = graph.placeIndex.get(to);
  if (fromIdx === undefined || toIdx === undefined) return undefined;
  if (graph.adj.forwardHubs.length === 0 && !graph.walks?.hasSharedSpots)
    return directWalk(graph, fromIdx, toIdx, from, to, depart, false);
  const found = searchGraph(graph, fromIdx, toIdx, depart, false, timetable);
  return found && followWays(found.ways, depart, timetable);
};

/** Indexed latest-departure journey from `from` arriving at `to` by `by`. */
export const latestDepartureByGraph = (graph: PlannerSearchGraph, from: string, to: string, by: number,
  timetable: Timetable): JourneyLeg[] | undefined => {
  if (from === to) return undefined;
  const fromIdx = graph.placeIndex.get(from), toIdx = graph.placeIndex.get(to);
  if (fromIdx === undefined || toIdx === undefined) return undefined;
  if (graph.adj.backwardHubs.length === 0 && !graph.walks?.hasSharedSpots)
    return directWalk(graph, fromIdx, toIdx, from, to, by, true);
  const found = searchGraph(graph, toIdx, fromIdx, by, true, timetable);
  return found && followWays(found.ways, found.time, timetable);
};

const adHocGraph = (ways: readonly PlannerWay[], from: string, to: string): PlannerSearchGraph => {
  const places = new Set<string>([from, to]);
  for (const way of ways) {
    places.add(way.from);
    places.add(way.to);
  }
  const list = [...places];
  const placeIndex = new Map(list.map((place, i) => [place, i]));
  return { places: list, placeIndex, adj: buildModeAdjacency(ways, placeIndex, undefined), secondsPerTick: 1 };
};

/** The journey that arrives first when leaving `from` at `depart`. */
export const earliestArrival = (ways: readonly PlannerWay[], from: string, to: string, depart: number, timetable: Timetable): JourneyLeg[] | undefined =>
  from === to || ways.length === 0 ? undefined : earliestArrivalGraph(adHocGraph(ways, from, to), from, to, depart, timetable);

/** The journey that leaves last and still arrives at `to` by `by`. */
export const latestDepartureBy = (ways: readonly PlannerWay[], from: string, to: string, by: number, timetable: Timetable): JourneyLeg[] | undefined =>
  from === to || ways.length === 0 ? undefined : latestDepartureByGraph(adHocGraph(ways, from, to), from, to, by, timetable);
