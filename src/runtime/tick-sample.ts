import type { BodyPose, NavigationGates, ServiceSpec } from "../schema/movement.js";
import { coarseLinkCapacity, type CoarseMovement } from "./coarse-movement.js";
import type { FootJourney } from "./foot-journey.js";
import type { NavigationWorld } from "./navigation-world.js";
import type { FlowSample, LinkLoadSample, TransitSample, TransitState } from "./types.js";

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

const stopPose = (
  services: Readonly<Record<string, ServiceSpec>>,
  service: string,
  stopId: string,
): BodyPose | undefined => {
  const row = services[service]?.stops.find((stop) => stop.id === stopId)?.path?.[0];
  if (!row || row.length < 5) return undefined;
  return [row[1], row[2], row[3], row[4]];
};

export const transitFor = (
  tick: number,
  transit: ReadonlyMap<string, TransitState>,
  retain?: (actor: string) => boolean,
  services?: Readonly<Record<string, ServiceSpec>>,
): TransitSample[] => {
  const rows = [...transit.values()];
  return (retain ? rows.filter((entry) => retain(entry.agent)) : rows)
    .sort((left, right) => left.agent < right.agent ? -1 : left.agent > right.agent ? 1 : 0)
    .map(({ arrivalTick, ...travel }) => {
      const sample: TransitSample = { ...travel, ticksRemaining: arrivalTick - tick };
      if (services && !sample.at && sample.service) {
        if (sample.stage === "waiting" && sample.board) {
          const at = stopPose(services, sample.service, sample.board);
          if (at) sample.at = at;
        } else if (sample.stage === "egress" && sample.alight) {
          const at = stopPose(services, sample.service, sample.alight);
          if (at) sample.at = at;
        }
      }
      return sample;
    });
};

const sortedCounts = (counts: Map<string, number>): Record<string, number> =>
  Object.fromEntries([...counts].filter(([, count]) => count > 0).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));

const bump = (counts: Map<string, number>, key: string): void => {
  counts.set(key, (counts.get(key) ?? 0) + 1);
};

const viaLink = (via: NavigationGates | undefined, progress: number): readonly [number, number] | undefined => {
  if (!via || via.length < 2) return undefined;
  let lo = 0, hi = via.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (via[mid]![0] <= progress) lo = mid + 1;
    else hi = mid;
  }
  const idx = Math.min(via.length - 1, Math.max(1, lo));
  return [via[idx - 1]![1], via[idx]![1]];
};

const linkCapacitiesByWorld = new WeakMap<NavigationWorld, Map<string, number>>();
const capacityForLink = (world: NavigationWorld, key: string, from: number, to: number): number => {
  let cache = linkCapacitiesByWorld.get(world);
  if (!cache) { cache = new Map(); linkCapacitiesByWorld.set(world, cache); }
  let cap = cache.get(key);
  if (cap === undefined) {
    cap = Math.round(coarseLinkCapacity(world, from, to) * 100) / 100;
    cache.set(key, cap);
  }
  return cap;
};

export interface FlowBodyView {
  profile?: string;
  mode?: string;
  service?: string;
  riders: readonly string[];
  trip: { navigation?: { via: NavigationGates }; progressSteps: number; totalSteps: number };
}

/** Computes per-profile, per-corridor, and per-link flow counts across all active movers and bodies for one tick sample. */
export const computeFlowSample = (
  world: NavigationWorld | undefined,
  walkByActor: ReadonlyMap<string, FootJourney>,
  bodies: readonly FlowBodyView[],
  transit: ReadonlyMap<string, TransitState>,
  coarse?: CoarseMovement
): FlowSample => {
  const byProfile = new Map<string, number>();
  const byCorridor = new Map<string, number>();
  const linkAccum = new Map<string, { from: number; to: number; corridor: string; load: number; byProfile: Map<string, number> }>();
  const addLink = (link: readonly [number, number] | undefined, profile: string): void => {
    if (!world || !link) return;
    const [from, to] = link;
    const key = `${from}>${to}`;
    let entry = linkAccum.get(key);
    if (!entry) {
      entry = { from, to, corridor: world.corridorOf(from, to), load: 0, byProfile: new Map() };
      linkAccum.set(key, entry);
    }
    entry.load += 1;
    bump(entry.byProfile, profile);
  };
  for (const [actor, state] of transit) {
    const walk = walkByActor.get(actor);
    const profile = state.profile ?? walk?.profile?.id ?? state.mode ?? "walk";
    const link = coarse?.linkOf(actor) ?? walk?.currentLink();
    const corridor = (world && link ? world.corridorOf(link[0], link[1]) : undefined)
      ?? walk?.currentCorridor() ?? state.corridor ?? state.service ?? state.route ?? `${state.from}>${state.to}`;
    bump(byProfile, profile);
    bump(byCorridor, corridor);
    addLink(link, profile);
  }
  for (const body of bodies) {
    const link = viaLink(body.trip.navigation?.via, body.trip.progressSteps / Math.max(1, body.trip.totalSteps));
    const linkProfile = body.profile ?? body.mode ?? (body.service ? "service" : "body");
    addLink(link, linkProfile);
    if (body.riders.length > 0 || !body.profile) continue;
    const corridor = world && link ? world.corridorOf(link[0], link[1]) : undefined;
    bump(byProfile, body.profile);
    if (corridor) bump(byCorridor, corridor);
  }
  const byLinkEntries = [...linkAccum.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const byLink: Record<string, LinkLoadSample> | undefined = world && byLinkEntries.length > 0
    ? Object.fromEntries(byLinkEntries.map(([key, item]) => [key, {
      link: key,
      corridor: item.corridor,
      from: item.from,
      to: item.to,
      load: item.load,
      capacity: capacityForLink(world, key, item.from, item.to),
      byProfile: sortedCounts(item.byProfile)
    }]))
    : undefined;
  return { byProfile: sortedCounts(byProfile), byCorridor: sortedCounts(byCorridor), ...(byLink && { byLink }) };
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
