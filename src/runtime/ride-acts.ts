import type { Simfile } from "../schema/model.js";
import type { WalkingCourse } from "../schema/movement.js";
import type { GoAttempt, GoalStepContext } from "./goal-engine.js";
import type { GoRefusal, RideRefusal } from "./goal-types.js";
import { departParty } from "./rule-actions.js";
import type { QueuedBoardAct, QueuedLeaveAct, QueuedWorldAct, RuntimeTraceEvent } from "./types.js";

/**
 * Boarding a chosen line and leaving it early: two generic body acts over the
 * world's declared rides. A stop belongs to the places whose ride routes
 * board or alight there; Simfile knows lines, stops and seats, never a
 * vehicle kind, and never picks who acts.
 */
/** What a go, board or leave act did: its events, or why it could not happen. */
export type BodyAttempt = Exclude<GoAttempt, { code: GoRefusal }> | { code: GoRefusal | RideRefusal };

export interface RideStop {
  route: string;
  line: string;
  stop: string;
  /** The place on this side of the stop, and the route's other end. */
  place: string;
  other: string;
  /** The walk between place and stop, walked reversed when `reverse`. */
  walk?: WalkingCourse;
  walkTicks: number;
  reverse: boolean;
}

export interface RideStops {
  /** Where riders standing at `place` board `line`, in route id order. */
  boarding(place: string, line: string, stop?: string): RideStop[];
  /** Where a rider getting off `line` at `stop` walks to, in route id order. */
  alighting(line: string, stop: string, to?: string): RideStop[];
  /** Each line's stops, for act validation. */
  readonly lines: ReadonlyMap<string, ReadonlySet<string>>;
}

export const rideStopsOf = (simfile: Simfile): RideStops => {
  const boards: RideStop[] = [], alights: RideStop[] = [];
  for (const id of Object.keys(simfile.routes).sort()) {
    const route = simfile.routes[id]!, ride = route.ride;
    if (!ride || "blocked" in ride) continue;
    const at = (stop: string, place: string, other: string, walk: WalkingCourse | undefined, walkTicks: number, reverse: boolean): RideStop =>
      ({ route: id, line: ride.line, stop, place, other, ...(walk && { walk }), walkTicks, reverse });
    boards.push(at(ride.board, route.from, route.to, ride.access, ride.access_ticks, false));
    alights.push(at(ride.alight, route.to, route.from, ride.exit, ride.exit_ticks, false));
    if (route.direction === "bidirectional") {
      boards.push(at(ride.alight, route.to, route.from, ride.exit, ride.exit_ticks, true));
      alights.push(at(ride.board, route.from, route.to, ride.access, ride.access_ticks, true));
    }
  }
  const lines = new Map(Object.entries(simfile.services ?? {}).map(([id, spec]) => [id, new Set(spec.stops.map((stop) => stop.id))]));
  return {
    lines,
    boarding: (place, line, stop) => boards.filter((entry) => entry.place === place && entry.line === line && (stop === undefined || entry.stop === stop)),
    alighting: (line, stop, to) => alights.filter((entry) => entry.line === line && entry.stop === stop && (to === undefined || entry.place === to))
  };
};

/**
 * The doors this tick's acts hold before bodies move: each leaving rider's,
 * and every stop of a chosen line that serves a boarding actor's place. An
 * agent decides on what it saw at the end of the last tick, so the body it
 * saw standing waits for its act.
 */
export const doorsHeldBy = (acts: readonly QueuedWorldAct[] | undefined, presence: Readonly<Record<string, string>>, stops: RideStops) => {
  const riders = new Set<string>(), bays = new Set<string>();
  for (const act of acts ?? []) {
    if (act.action === "affordance:leave") riders.add(act.actor);
    const place = act.action === "affordance:board" ? presence[act.actor] : undefined;
    if (act.action === "affordance:board" && place !== undefined) {
      for (const entry of stops.boarding(place, act.input.line, act.input.stop)) bays.add(`${entry.line}/${entry.stop}`);
    }
  }
  return { riders, bays };
};

/**
 * Boards the actor onto `line` from the place it stands at. A body of the
 * line standing at that stop with no free seat refuses it ("full"); with no
 * body there yet it walks to the stop and waits for one with a seat. The
 * ride is open: the rider stays aboard until a leave act.
 */
export const boardLine = (ctx: GoalStepContext, seq: number, stops: RideStops, act: QueuedBoardAct, causes: readonly string[]): BodyAttempt => {
  const { spatial } = ctx, actor = act.actor, services = spatial.clearance?.services;
  if (spatial.transit.has(actor)) return { code: "already_travelling" };
  const from = spatial.presence[actor];
  if (from === undefined || !services) return { code: "no_way" };
  const candidates = stops.boarding(from, act.input.line, act.input.stop);
  if (candidates.length === 0) return { code: "no_way" };
  let full = false;
  for (const candidate of candidates) {
    const travel = spatial.travel([actor], from, candidate.other, candidate.route);
    if (!travel?.ride || "blocked" in travel.ride || !!travel.reverse !== candidate.reverse || travel.excluded?.includes(actor)) continue;
    const seats = services.seatsAt(candidate.line, candidate.stop);
    if (seats.length > 0 && seats.every((free) => free <= 0)) { full = true; continue; }
    const events: RuntimeTraceEvent[] = [];
    const result = departParty(ctx.runId, seq, ctx.tick, ctx.simTime,
      { riders: [actor], to: from, named: true, travel, openRide: true, extra: { act_id: act.act_id } },
      causes, spatial, (event) => events.push(event));
    if (result.departed) return { seq: result.seq, events };
  }
  return { code: full ? "full" : "no_way" };
};

/**
 * Gets the actor off at the stop its body stands at. It alights there and
 * walks to the place that stop serves (`to` picks one when several share
 * it). Leaving works only while the body is stopped.
 */
export const leaveLine = (ctx: GoalStepContext, seq: number, stops: RideStops, act: QueuedLeaveAct): BodyAttempt => {
  const state = ctx.spatial.transit.get(act.actor), services = ctx.spatial.clearance?.services;
  const aboard = state && services?.aboard(act.actor, state);
  if (!state || !services || aboard === undefined) return { code: "not_aboard" };
  if (aboard === "moving") return { code: "not_stopped" };
  const exit = stops.alighting(aboard.line, aboard.stop, act.input.to)[0];
  if (!exit) return { code: act.input.to === undefined ? "no_way" : "unknown_place" };
  if (!services.alightHere(act.actor, state, { place: exit.place, ...(exit.walk && { course: exit.walk }), ticks: exit.walkTicks, reverse: exit.reverse })) {
    return { code: "not_stopped" };
  }
  return { seq, events: [] };
};
