import type { Simfile } from "../schema/model.js";
import { placeRestAllowed, resolveProfileById, type ResolvedMovementProfile } from "../schema/profiles.js";
import type { DerivedWalking } from "./derived-walk.js";
import { DERIVED_WALK, type TravelOption } from "./goal-types.js";
import type { PlannerGraphCache } from "./planner-graph.js";
import { TRANSFER_TICKS, type JourneyLeg } from "./planner-search.js";
import type { TravelRoute } from "./trace-compile.js";

/** Pending canonical `profile.switched` lifecycle event emitted on the tick ledger. */
export interface ProfileSwitchTransition {
  readonly kind: "profile.switched";
  readonly actor: string;
  readonly fromProfile: string;
  readonly toProfile: string;
  readonly place: string;
  readonly parked: boolean;
  readonly reclaimed: boolean;
  readonly tick: number;
  readonly causes?: readonly string[];
}

/** Whether a Simfile declares any place `rest_capacity` or profile `switch_to` rules. */
export const hasRestOrSwitchRules = (simfile: Simfile): boolean =>
  Object.values(simfile.places).some((place) => place.rest_capacity !== undefined && Object.keys(place.rest_capacity).length > 0)
  || Object.values(simfile.movement_profiles ?? {}).some((profile) => (profile.switch_to?.length ?? 0) > 0);

/**
 * Tracks live per-place resting occupancy (`places.<id>.rest_capacity`), active profile overrides
 * from mid-trip profile switches (`switch_to`), and parked profiles awaiting reclamation.
 */
export class ProfileRestTracker {
  private readonly active = new Map<string, string>();
  private readonly parked = new Map<string, Map<string, string>>();
  private readonly counts = new Map<string, Map<string, number>>();
  private readonly hubs = new Map<string, string[]>();
  private readonly placeIds: readonly string[];
  readonly transitions: ProfileSwitchTransition[] = [];
  version = 0;

  constructor(
    private readonly simfile: Simfile,
    initialPresence: Readonly<Record<string, string>>,
    initialProfileOf: (actor: string) => string | undefined,
    initialResting: ReadonlyArray<readonly [string, string]> = []
  ) {
    this.placeIds = Object.keys(simfile.places).sort();
    for (const [actor, place] of Object.entries(initialPresence)) {
      const profileId = initialProfileOf(actor);
      if (profileId !== undefined) this.adjust(place, profileId, 1);
    }
    for (const [actor, place] of initialResting) {
      const profileId = initialProfileOf(actor);
      if (profileId !== undefined) this.adjust(place, profileId, 1);
    }
  }

  private adjust(place: string, profileId: string, delta: number): void {
    let row = this.counts.get(place);
    if (!row) {
      if (delta <= 0) return;
      row = new Map();
      this.counts.set(place, row);
    }
    const next = Math.max(0, (row.get(profileId) ?? 0) + delta);
    if (next === 0) row.delete(profileId);
    else row.set(profileId, next);
    this.version += 1;
  }

  get hasOverrides(): boolean { return this.active.size > 0; }

  activeProfileId(actor: string, baseProfileId: string | undefined): string | undefined {
    return this.active.get(actor) ?? baseProfileId;
  }

  parkedAt(actor: string, profileId: string): string | undefined {
    return this.parked.get(actor)?.get(profileId);
  }

  capacity(place: string, profileId: string): number | undefined {
    return this.simfile.places[place]?.rest_capacity?.[profileId];
  }

  occupied(place: string, profileId: string): number {
    return this.counts.get(place)?.get(profileId) ?? 0;
  }

  hasRoom(place: string, profileId: string | undefined, needed = 1): boolean {
    if (profileId === undefined) return true;
    const cap = this.capacity(place, profileId);
    return cap === undefined || this.occupied(place, profileId) + needed <= cap;
  }

  onLeave(_actor: string, place: string, profileId: string | undefined): void {
    if (profileId !== undefined) this.adjust(place, profileId, -1);
  }

  onArrive(_actor: string, place: string, profileId: string | undefined): void {
    if (profileId !== undefined) this.adjust(place, profileId, 1);
  }

  /** Whether `actor` currently in `fromProfile` may switch into `toProfile` at `place`. */
  canSwitchAt(actor: string, place: string, fromProfile: string | undefined, toProfile: string | undefined): boolean {
    if (!fromProfile || !toProfile || fromProfile === toProfile) return false;
    const fromSpec = this.simfile.movement_profiles?.[fromProfile];
    const toSpec = this.simfile.movement_profiles?.[toProfile];
    const placeSpec = this.simfile.places[place];
    if (!fromSpec || !toSpec || !placeSpec) return false;
    if (!placeRestAllowed(placeSpec.classes, fromSpec.rest_classes)) return false;
    const ownParked = this.parkedAt(actor, toProfile);
    if (ownParked === place) return true;
    if (ownParked !== undefined) return false;
    if (!fromSpec.switch_to?.includes(toProfile)) return false;
    return placeRestAllowed(placeSpec.classes, toSpec.rest_classes);
  }

  /** Profiles `actor` can switch into right now while standing at `place` in `fromProfile`. */
  switchTargetsAt(actor: string, place: string, fromProfile: string | undefined): string[] {
    if (!fromProfile) return [];
    const candidates = new Set<string>(this.simfile.movement_profiles?.[fromProfile]?.switch_to ?? []);
    const own = this.parked.get(actor);
    if (own) {
      for (const [profileId, atPlace] of own) if (atPlace === place) candidates.add(profileId);
    }
    return [...candidates].filter((to) => this.canSwitchAt(actor, place, fromProfile, to)).sort();
  }

  /** All profiles `actor` could switch into at some place in the world from `fromProfile`. */
  allSwitchableProfiles(actor: string, fromProfile: string | undefined): string[] {
    if (!fromProfile) return [];
    const out = new Set<string>(this.simfile.movement_profiles?.[fromProfile]?.switch_to ?? []);
    const own = this.parked.get(actor);
    if (own) for (const profileId of own.keys()) out.add(profileId);
    out.delete(fromProfile);
    return [...out].sort();
  }

  /** Performs a profile switch for `actor` resting at `place`, updating parked slots and queueing `profile.switched`. */
  switchAt(actor: string, place: string, fromProfile: string, toProfile: string, tick: number, causes?: readonly string[]): boolean {
    if (!this.canSwitchAt(actor, place, fromProfile, toProfile)) return false;
    const toSpec = this.simfile.movement_profiles?.[toProfile];
    const reclaiming = this.parkedAt(actor, toProfile) === place;
    let parked = false;
    if (reclaiming) {
      const own = this.parked.get(actor)!;
      own.delete(toProfile);
      if (own.size === 0) this.parked.delete(actor);
      // Reclaiming transfers the parked `toProfile` slot into the active mover; free the `fromProfile` resting count.
      this.adjust(place, fromProfile, -1);
    } else {
      const keepParked = !toSpec?.switch_to?.includes(fromProfile) || this.capacity(place, fromProfile) !== undefined;
      if (keepParked) {
        let own = this.parked.get(actor);
        if (!own) { own = new Map(); this.parked.set(actor, own); }
        own.set(fromProfile, place);
        parked = true;
        // `fromProfile` stays counted as parked; add active resting count for `toProfile` (decremented on departure).
        this.adjust(place, toProfile, 1);
      } else {
        this.adjust(place, fromProfile, -1);
        this.adjust(place, toProfile, 1);
      }
    }
    this.active.set(actor, toProfile);
    this.transitions.push({
      kind: "profile.switched", actor, fromProfile, toProfile, place, parked, reclaimed: reclaiming, tick,
      ...(causes && { causes })
    });
    return true;
  }

  /** Eligible places where `actor` in `fromProfile` could switch to `toProfile` with room available. */
  transferPlaces(actor: string, fromProfile: string, toProfile: string, partySize = 1): string[] {
    const ownParked = this.parkedAt(actor, toProfile);
    if (ownParked !== undefined) {
      return this.canSwitchAt(actor, ownParked, fromProfile, toProfile) && this.hasRoom(ownParked, fromProfile, partySize)
        ? [ownParked] : [];
    }
    // With no vehicle to reclaim, eligibility depends only on the two profiles.
    // Occupancy can change on each arrival, so capacity is checked on every use.
    const key = fromProfile + "\0" + toProfile;
    let hubs = this.hubs.get(key);
    if (!hubs) {
      hubs = this.placeIds.filter(place => this.canSwitchAt(actor, place, fromProfile, toProfile));
      this.hubs.set(key, hubs);
    }
    return hubs.filter(place => this.hasRoom(place, fromProfile, partySize));
  }

  /** Finds the nearest open resting place for `actor` (different from `fullPlace`) when replanning on `hold: "full"`. */
  findAlternateRest(
    actor: string,
    profile: ResolvedMovementProfile,
    speed: number | undefined,
    from: string,
    fullPlace: string,
    goalPlace: string,
    derived: DerivedWalking | undefined
  ): string | undefined {
    if (!derived || !profile.id || speed === undefined) return undefined;
    const candidates: { place: string; ticks: number }[] = [];
    const targets = this.allSwitchableProfiles(actor, profile.id);
    for (const place of this.placeIds) {
      if (place === fullPlace || place === from) continue;
      if (!placeRestAllowed(this.simfile.places[place]?.classes, profile.restClasses)) continue;
      if (!this.hasRoom(place, profile.id, 1)) continue;
      const leg1 = derived.forProfile(actor, profile, speed, from, place);
      if (!leg1) continue;
      let total = leg1.ticks;
      if (goalPlace !== fullPlace && targets.length > 0) {
        let bestLeg2: number | undefined;
        for (const nextId of targets) {
          if (!this.canSwitchAt(actor, place, profile.id, nextId)) continue;
          const nextProfile = resolveProfileById(this.simfile, nextId, actor);
          const leg2 = derived.forProfile(actor, nextProfile, nextProfile.speed ?? speed, place, goalPlace);
          if (leg2 && (bestLeg2 === undefined || leg2.ticks < bestLeg2)) bestLeg2 = leg2.ticks;
        }
        if (bestLeg2 === undefined) continue;
        total += TRANSFER_TICKS + bestLeg2;
      }
      candidates.push({ place, ticks: total });
    }
    candidates.sort((a, b) => a.ticks - b.ticks || (a.place < b.place ? -1 : 1));
    return candidates[0]?.place;
  }
}

/** Builds direct-at-origin and 2-leg hub profile-switch options for `travelOptions`. */
export const planDirectProfileSwitches = (
  simfile: Simfile,
  tracker: ProfileRestTracker,
  derived: DerivedWalking,
  riders: readonly string[],
  from: string,
  to: string,
  activeProfile: ResolvedMovementProfile,
  activeSpeed: number | undefined
): { option: TravelOption; travel: TravelRoute }[] => {
  const leader = riders[0];
  if (!leader || !activeProfile.id || activeSpeed === undefined) return [];
  const results: { option: TravelOption; travel: TravelRoute }[] = [];
  // 1. Switch right here at `from` into another profile and go directly to `to`.
  for (const nextId of tracker.switchTargetsAt(leader, from, activeProfile.id)) {
    const nextProfile = resolveProfileById(simfile, nextId, leader);
    const nextSpeed = nextProfile.speed;
    if (nextSpeed === undefined) continue;
    const walk = derived.forProfile(leader, nextProfile, nextSpeed, from, to);
    if (!walk) continue;
    results.push({
      option: { key: DERIVED_WALK, mode: nextId, ticks: walk.ticks },
      travel: { id: DERIVED_WALK, ticks: walk.ticks, walk: walk.walk, mode: nextId, profile: nextId, switchFrom: activeProfile.id }
    });
  }
  // 2. Travel on activeProfile to an open transfer hub `H`, switch to `nextId`, and continue `H -> to`.
  let bestHub: { hub: string; totalTicks: number; leg1Ticks: number; walk: TravelRoute["walk"] } | undefined;
  for (const nextId of tracker.allSwitchableProfiles(leader, activeProfile.id)) {
    const nextProfile = resolveProfileById(simfile, nextId, leader);
    if (nextProfile.speed === undefined || !placeRestAllowed(simfile.places[to]?.classes, nextProfile.restClasses)) continue;
    for (const hub of tracker.transferPlaces(leader, activeProfile.id, nextId, riders.length)) {
      if (hub === from || hub === to) continue;
      const leg1 = derived.forProfile(leader, activeProfile, activeSpeed, from, hub);
      if (!leg1) continue;
      const leg2 = derived.forProfile(leader, nextProfile, nextProfile.speed, hub, to);
      if (!leg2) continue;
      const totalTicks = leg1.ticks + TRANSFER_TICKS + leg2.ticks;
      if (!bestHub || totalTicks < bestHub.totalTicks || (totalTicks === bestHub.totalTicks && hub < bestHub.hub)) {
        bestHub = { hub, totalTicks, leg1Ticks: leg1.ticks, walk: leg1.walk };
      }
    }
  }
  if (bestHub) {
    results.push({
      option: { key: DERIVED_WALK, mode: activeProfile.id, ticks: bestHub.totalTicks, transferTo: bestHub.hub },
      travel: { id: DERIVED_WALK, ticks: bestHub.leg1Ticks, walk: bestHub.walk, mode: activeProfile.id, profile: activeProfile.id, transferTo: bestHub.hub }
    });
  }
  return results;
};

/** Computes best direct-switch or 2-leg profile-switch journey for `RoutePlanner`. */
export const planPlannerProfileSwitches = (
  simfile: Simfile,
  tracker: ProfileRestTracker,
  graphs: PlannerGraphCache,
  closedKey: string,
  closed: readonly string[],
  actor: string,
  from: string,
  to: string,
  mode: string | undefined,
  spotsKey: string,
  spots: ReadonlyMap<string, number>,
  activeProfile: ResolvedMovementProfile,
  activeSpeed: number | undefined,
  timeTick: number,
  later: boolean
): JourneyLeg[] | undefined => {
  if (!activeProfile.id || activeSpeed === undefined) return undefined;
  let best: { legs: JourneyLeg[]; score: number } | undefined;
  const better = (score: number): boolean => !best || (later ? score > best.score : score < best.score);
  const directTicks = (profile: ResolvedMovementProfile, speed: number, a: string, b: string): number | undefined => {
    const g = graphs.searchGraph(closedKey, closed, actor, profile.id, spotsKey, spots, speed, profile);
    const fromIdx = g.placeIndex.get(a), toIdx = g.placeIndex.get(b);
    if (!g.walks || fromIdx === undefined || toIdx === undefined) return undefined;
    const idx = fromIdx * g.walks.placeCount + toIdx;
    const len = g.walks.dist[idx]!;
    if (len < 0) return undefined;
    const travel = Math.max(1, Math.ceil(len / speed / g.secondsPerTick - 1e-9));
    return travel + (g.walks.wait ? Math.round(g.walks.wait[idx]!) : 0);
  };
  // 1. Switch at `from` into `nextId` and travel directly `from -> to`.
  for (const nextId of tracker.switchTargetsAt(actor, from, activeProfile.id)) {
    if (mode !== undefined && mode !== nextId) continue;
    const nextProfile = resolveProfileById(simfile, nextId, actor);
    if (nextProfile.speed === undefined || !placeRestAllowed(simfile.places[to]?.classes, nextProfile.restClasses)) continue;
    const ticks = directTicks(nextProfile, nextProfile.speed, from, to);
    if (ticks === undefined) continue;
    const depart = later ? timeTick - ticks : timeTick;
    const arrive = later ? timeTick : timeTick + ticks;
    const score = later ? depart : arrive;
    if (better(score)) best = { legs: [{ from, to, way: DERIVED_WALK, mode: nextId, depart, arrive }], score };
  }
  // 2. Travel `from --(active)--> hub --(nextId)--> to`.
  for (const nextId of tracker.allSwitchableProfiles(actor, activeProfile.id)) {
    if (mode !== undefined && mode !== activeProfile.id && mode !== nextId) continue;
    const nextProfile = resolveProfileById(simfile, nextId, actor);
    if (nextProfile.speed === undefined || !placeRestAllowed(simfile.places[to]?.classes, nextProfile.restClasses)) continue;
    for (const hub of tracker.transferPlaces(actor, activeProfile.id, nextId, 1)) {
      if (hub === from || hub === to) continue;
      const t1 = directTicks(activeProfile, activeSpeed, from, hub);
      if (t1 === undefined) continue;
      const t2 = directTicks(nextProfile, nextProfile.speed, hub, to);
      if (t2 === undefined) continue;
      const total = t1 + TRANSFER_TICKS + t2;
      const depart1 = later ? timeTick - total : timeTick;
      const arrive1 = depart1 + t1;
      const depart2 = arrive1 + TRANSFER_TICKS;
      const arrive2 = depart2 + t2;
      const score = later ? depart1 : arrive2;
      if (better(score)) {
        best = {
          legs: [
            { from, to: hub, way: DERIVED_WALK, mode: activeProfile.id, depart: depart1, arrive: arrive1 },
            { from: hub, to, way: DERIVED_WALK, mode: nextId, depart: depart2, arrive: arrive2 }
          ],
          score
        };
      }
    }
  }
  return best?.legs;
};
