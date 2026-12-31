import { poseOnCourse } from "../kernel/course.js";
import { createCanonicalEventEnvelope, DEFAULT_PRINCIPAL_ID } from "../ledger/stable.js";
import type { ThroughEntry } from "../schema/goals.js";
import type { BodyPose } from "../schema/movement.js";
import type { ClearanceWorld } from "./clearance-world.js";
import type { DerivedWalking } from "./derived-walk.js";
import { FootJourney, setFoot, transitFootFields } from "./foot-journey.js";
import { holdOf } from "./goal-senses.js";
import { DERIVED_WALK } from "./goal-types.js";
import { segmentLength } from "./navigation-world.js";
import type { LedgerSlot } from "./trip-streams.js";
import type { RuntimeTraceEvent, TransitState } from "./types.js";

/** Transit fields a walk from where the traveller stands replaces. */
const TRIP_FIELDS = ["route", "mode", "service", "board", "alight", "stage", "stageProgress", "full", "through", "body", "driver",
  "exitBody", "footStage", "footProgress", "footSegments", "awaitingPlace"] as const;

/** Where a traveller on foot stands: the walk it is on, its pose, and the node of its way nearest it. */
const standing = (clearance: ClearanceWorld, actor: string, state: TransitState) => {
  let walk: FootJourney | undefined;
  for (const [candidate, riders] of clearance.walks) if (riders.length === 1 && riders[0] === actor) walk = candidate;
  const riding = walk ? undefined : clearance.services?.footOf(actor, state);
  const foot = walk ?? riding;
  const at = (state.at as BodyPose | undefined) ?? (foot ? poseOnCourse(foot.trip.path, foot.trip.progressSteps / foot.trip.totalSteps) : undefined);
  if (!at || !clearance.navigation) return undefined;
  if (!foot) {
    if (!state.full) return undefined;
    let node = 0, best = Infinity;
    for (let i = 0; i < clearance.navigation.nodes.length; i += 1) {
      const d = segmentLength(clearance.navigation.nodes[i]!, at);
      if (d < best) { best = d; node = i; }
    }
    return { foot: undefined, riding: false, at, node, blocking: [] as string[] };
  }
  const via = foot.trip.navigation?.via;
  if (!via) return undefined;
  const progress = foot.trip.progressSteps / foot.trip.totalSteps;
  const next = Math.max(0, via.findIndex(([gate]) => gate >= progress - 1e-11));
  const nodes = [via[Math.max(0, next - 1)]![1], via[next]![1]];
  const node = nodes.reduce((best, candidate) => segmentLength(clearance.navigation!.nodes[candidate]!, at) < segmentLength(clearance.navigation!.nodes[best]!, at) ? candidate : best);
  // The closures that hold it: each closed section on the rest of its way.
  const blocking = new Set<string>();
  for (let i = Math.max(1, next); i < via.length; i++) {
    const section = clearance.navigation.blocked(via[i - 1]![1], via[i]![1]);
    if (section) blocking.add(section);
  }
  return { foot, riding: !!riding, at, node, blocking: [...blocking].sort() };
};

export interface Reroute {
  with?: readonly string[];
  runId: string;
  /** The event's slot, taken only once the walk has changed. */
  slot: () => LedgerSlot;
  tick: number;
  simTime: number;
  actor: string;
  to: string;
  through?: readonly ThroughEntry[];
  causes: readonly string[];
  extra?: Record<string, unknown>;
}

/**
 * A traveller on foot (walking, or walking to or waiting at a stop) acts `go` again: it leaves
 * its way where it stands and walks the map's shortest way from there, through any waypoints,
 * to the place it names. Its trip keeps its origin; `presence.rerouted` records the change.
 * Undefined, changing nothing, when it is not on foot or no way leads there.
 */
export const rerouteOnFoot = (clearance: ClearanceWorld | undefined, derived: DerivedWalking | undefined,
  transit: Map<string, TransitState>, request: Reroute): RuntimeTraceEvent | undefined => {
  const state = transit.get(request.actor);
  const here = state && clearance && standing(clearance, request.actor, state);
  if (!state || !here || !derived) return undefined;
  const walk = derived.fromHere(request.actor, [here.at[0], here.at[1], here.at[2]], here.node, request.to, request.through);
  if (!walk) return undefined;
  // The hold that stopped it is part of why it turns: a closure cites the event that closed it.
  const hold = holdOf(state);
  const closures = hold === "blocked" ? here.blocking.flatMap((section) => clearance!.navigation!.closedBy.get(section) ?? []) : [];
  if (here.foot) {
    here.foot.release();
    if (here.riding) clearance!.services!.leave(request.actor);
    else clearance!.unregisterWalk(here.foot);
  }
  const profile = clearance!.hasProfiles ? clearance!.profileOf?.(request.actor) : undefined;
  const journey = new FootJourney(clearance!.navigation!, walk.walk, false, walk.ticks, request.actor, "rest", here.at, profile, request.with);
  clearance!.registerWalk(journey, [request.actor]);
  for (const field of TRIP_FIELDS) delete state[field];
  delete state.corridor;
  Object.assign(state, { to: request.to, route: DERIVED_WALK, departedAt: request.tick, progress: 0, arrivalTick: request.tick + walk.ticks,
    ...(profile?.id !== undefined && { mode: profile.id, profile: profile.id }),
    ...(walk.through && { through: walk.through }) });
  if (clearance!.navigation!.coarseMode) {
    setFoot(state);
    delete state.motion;
    clearance!.trackCoarseWalk(journey, [request.actor], request.tick, transit);
  } else {
    setFoot(state, journey.pose);
  }
  const slot = request.slot();
  return createCanonicalEventEnvelope({
    runId: request.runId, seq: slot.seq, kind: "presence.rerouted", simTime: request.simTime, provenance: "mechanical",
    actor: request.actor, target: request.to, scope: request.to,
    payload: { agent: request.actor, from: state.from, to: request.to, tick: request.tick, route: DERIVED_WALK, ...(hold && { hold }),
      ...(walk.through && { through: walk.through.map((mark) => mark.place) }), ...request.extra, ...transitFootFields(state) },
    streamId: slot.stream, principalId: DEFAULT_PRINCIPAL_ID, causeEventIds: [...request.causes, ...closures]
  }) as RuntimeTraceEvent;
};
