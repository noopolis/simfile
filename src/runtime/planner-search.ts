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

/** The latest tick a way can be set off and still reach its end by `by`. */
const latestDeparture = (way: PlannerWay, by: number, timetable: Timetable): number | undefined => {
  if (!way.ride) return by - way.ticks;
  const ride = timetable.last(way.ride.line, way.ride.board, way.ride.alight, by - way.ride.exit);
  return ride && ride.at + ride.dwell - way.ride.access;
};

interface Label {
  time: number;
  ways: PlannerWay[];
}

/** Earlier (or, searching back, later) times win; then fewer legs; then way ids in order. */
const better = (a: Label, b: Label | undefined, later: boolean): boolean => {
  if (!b) return true;
  if (a.time !== b.time) return later ? a.time > b.time : a.time < b.time;
  if (a.ways.length !== b.ways.length) return a.ways.length < b.ways.length;
  const left = a.ways.map((way) => `${way.from}>${way.to}>${way.way}`).join("|"), right = b.ways.map((way) => `${way.from}>${way.to}>${way.way}`).join("|");
  return left < right;
};

/**
 * A transfer takes a tick: a traveller arriving at a place decides at the end of that tick and
 * sets off on its next way at the next one.
 */
export const TRANSFER_TICKS = 1;

/** Label-setting search over places: from the origin forward in time, or from the destination back. */
const search = (ways: readonly PlannerWay[], start: string, time: number, later: boolean,
  step: (way: PlannerWay, at: number) => number | undefined): Map<string, Label> => {
  const labels = new Map<string, Label>([[start, { time, ways: [] }]]);
  const settled = new Set<string>();
  for (;;) {
    let place: string | undefined;
    for (const [id, label] of labels)
      if (!settled.has(id) && (place === undefined || better(label, labels.get(place), later))) place = id;
    if (place === undefined) return labels;
    settled.add(place);
    const label = labels.get(place)!;
    for (const way of ways) {
      const near = later ? way.to : way.from, far = later ? way.from : way.to;
      if (near !== place || settled.has(far)) continue;
      const at = place === start ? label.time : later ? label.time - TRANSFER_TICKS : label.time + TRANSFER_TICKS;
      const next = step(way, at);
      if (next === undefined) continue;
      const candidate = { time: next, ways: later ? [way, ...label.ways] : [...label.ways, way] };
      if (better(candidate, labels.get(far), later)) labels.set(far, candidate);
    }
  }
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

/** The journey that arrives first when leaving `from` at `depart`. */
export const earliestArrival = (ways: readonly PlannerWay[], from: string, to: string, depart: number, timetable: Timetable): JourneyLeg[] | undefined => {
  if (from === to) return undefined;
  const label = search(ways, from, depart, false, (way, at) => travelForward(way, at, timetable)?.arrive).get(to);
  return label && followWays(label.ways, depart, timetable);
};

/** The journey that leaves last and still arrives at `to` by `by`. */
export const latestDepartureBy = (ways: readonly PlannerWay[], from: string, to: string, by: number, timetable: Timetable): JourneyLeg[] | undefined => {
  if (from === to) return undefined;
  const label = search(ways, to, by, true, (way, at) => latestDeparture(way, at, timetable)).get(from);
  return label && followWays(label.ways, label.time, timetable);
};
