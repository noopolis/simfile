import type { NavigationGates } from "../schema/movement.js";
import type { FootJourney } from "./foot-journey.js";
import type { NavigationWorld } from "./navigation-world.js";
import type { FlowSample, TransitSample, TransitState } from "./types.js";

/** Who is at each place, by id order. Cohort members at rest hold no presence, so they are counted apart. */
export const occupancyFor = (
  placeIds: readonly string[],
  presence: Readonly<Record<string, string>>
): Record<string, string[]> => {
  const occupancy: Record<string, string[]> = Object.fromEntries(
    placeIds.map((placeId) => [placeId, []])
  );
  for (const [agentId, placeId] of Object.entries(presence).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)) {
    (occupancy[placeId] ??= []).push(agentId);
  }
  return occupancy;
};

export const transitFor = (
  tick: number,
  transit: ReadonlyMap<string, TransitState>
): TransitSample[] => [...transit.values()]
  .sort((left, right) => left.agent < right.agent ? -1 : left.agent > right.agent ? 1 : 0)
  .map(({ arrivalTick, ...travel }) => ({ ...travel, ticksRemaining: arrivalTick - tick }));

const sortedCounts = (counts: Map<string, number>): Record<string, number> =>
  Object.fromEntries([...counts].filter(([, count]) => count > 0).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));

const bump = (counts: Map<string, number>, key: string): void => {
  counts.set(key, (counts.get(key) ?? 0) + 1);
};

const viaCorridor = (world: NavigationWorld, via: NavigationGates | undefined, progress: number): string | undefined => {
  if (!via || via.length < 2) return undefined;
  let lo = 0, hi = via.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (via[mid]![0] <= progress) lo = mid + 1;
    else hi = mid;
  }
  const idx = Math.min(via.length - 1, Math.max(1, lo));
  return world.corridorOf(via[idx - 1]![1], via[idx]![1]);
};

/** Computes per-profile and per-corridor flow counts across all active movers for one tick sample. */
export const computeFlowSample = (
  world: NavigationWorld | undefined,
  walkByActor: ReadonlyMap<string, FootJourney>,
  bodies: readonly { profile?: string; riders: readonly string[]; trip: { navigation?: { via: NavigationGates }; progressSteps: number; totalSteps: number } }[],
  transit: ReadonlyMap<string, TransitState>
): FlowSample => {
  const byProfile = new Map<string, number>();
  const byCorridor = new Map<string, number>();
  for (const [actor, state] of transit) {
    const walk = walkByActor.get(actor);
    const profile = state.profile ?? walk?.profile?.id ?? state.mode ?? "walk";
    const corridor = walk?.currentCorridor() ?? state.service ?? state.route ?? `${state.from}>${state.to}`;
    bump(byProfile, profile);
    bump(byCorridor, corridor);
  }
  for (const body of bodies) {
    if (body.riders.length > 0 || !body.profile) continue;
    const corridor = world ? viaCorridor(world, body.trip.navigation?.via, body.trip.progressSteps / body.trip.totalSteps) : undefined;
    bump(byProfile, body.profile);
    if (corridor) bump(byCorridor, corridor);
  }
  return { byProfile: sortedCounts(byProfile), byCorridor: sortedCounts(byCorridor) };
};

/** Computes per-cohort, per-profile, and per-corridor crowd flow counts across all active cohort movers (coarse and full). */
export const computeCrowdFlows = (
  walkByActor: ReadonlyMap<string, FootJourney>,
  transit: ReadonlyMap<string, TransitState>,
  cohortOf: (actor: string) => string | undefined
): { byCohort: Record<string, number>; byProfile: Record<string, number>; byCorridor: Record<string, number> } => {
  const byCohort = new Map<string, number>();
  const byProfile = new Map<string, number>();
  const byCorridor = new Map<string, number>();
  for (const [actor, state] of transit) {
    const cohort = cohortOf(actor);
    if (cohort === undefined) continue;
    bump(byCohort, cohort);
    const walk = walkByActor.get(actor);
    const profile = state.profile ?? walk?.profile?.id ?? state.mode ?? "walk";
    const corridor = walk?.currentCorridor() ?? state.service ?? state.route ?? `${state.from}>${state.to}`;
    bump(byProfile, profile);
    bump(byCorridor, corridor);
  }
  return { byCohort: sortedCounts(byCohort), byProfile: sortedCounts(byProfile), byCorridor: sortedCounts(byCorridor) };
};
