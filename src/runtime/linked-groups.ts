import { DEFAULT_GROUP_COHESION, type GroupRejoinMode, type GroupSplitMode } from "../schema/profiles.js";
import type { Simfile } from "../schema/model.js";
import type { FootJourney } from "./foot-journey.js";
import type { TransitState } from "./types.js";

/** One declared or cohort-partitioned linked group definition. */
export interface LinkedGroupSpec {
  readonly id: string;
  readonly leader: string;
  readonly members: readonly string[];
  readonly cohesion: number;
  readonly split: GroupSplitMode;
  readonly rejoin: GroupRejoinMode;
}

/** Mutable runtime state of one linked group. */
export interface LinkedGroupState {
  readonly spec: LinkedGroupSpec;
  /** Members currently linked together as the active party. */
  readonly linked: Set<string>;
  /** Detached members waiting to rejoin (optional explicit target place for manual rejoin). */
  readonly detached: Map<string, { manualRejoinAt?: string }>;
}

/** Pending canonical group lifecycle event (`group.split` or `group.rejoined`) to emit on the tick ledger. */
export interface GroupTransition {
  readonly kind: "group.split" | "group.rejoined";
  readonly group: string;
  readonly leader: string;
  readonly actor: string;
  readonly members: readonly string[];
  readonly place: string;
  readonly reason: string;
  readonly tick: number;
  readonly causes?: readonly string[];
}

/**
 * Runtime coordinator for linked groups (named top-level `groups` and cohort `group_size` parties):
 * tracks active party membership, shared departures, walking cohesion, service boarding capacity,
 * and split/rejoin transitions deterministically.
 */
export class LinkedGroups {
  private readonly groups = new Map<string, LinkedGroupState>();
  private readonly byMember = new Map<string, LinkedGroupState>();
  readonly transitions: GroupTransition[] = [];

  constructor(simfile: Pick<Simfile, "groups">, cohortGroups: readonly LinkedGroupSpec[] = []) {
    for (const id of Object.keys(simfile.groups ?? {}).sort()) {
      const spec = simfile.groups![id]!;
      this.register({
        id,
        leader: spec.leader ?? spec.members[0]!,
        members: [...spec.members],
        cohesion: spec.cohesion ?? DEFAULT_GROUP_COHESION,
        split: spec.split,
        rejoin: spec.rejoin
      });
    }
    for (const spec of cohortGroups) this.register(spec);
  }

  private register(spec: LinkedGroupSpec): void {
    const state: LinkedGroupState = { spec, linked: new Set(spec.members), detached: new Map() };
    this.groups.set(spec.id, state);
    for (const member of spec.members) this.byMember.set(member, state);
  }

  get size(): number {
    return this.groups.size;
  }

  groupOf(actor: string): LinkedGroupState | undefined {
    return this.byMember.get(actor);
  }

  isLinked(actor: string): boolean {
    return this.byMember.get(actor)?.linked.has(actor) ?? false;
  }

  /** Whether `actor` is a linked non-leader follower currently co-located with its leader (and should defer mechanical departure). */
  defersToLeader(actor: string, placeOf: (id: string) => string | undefined): boolean {
    const state = this.byMember.get(actor);
    if (!state || state.spec.leader === actor || !state.linked.has(actor)) return false;
    const myPlace = placeOf(actor);
    const leaderPlace = placeOf(state.spec.leader);
    return myPlace !== undefined && myPlace === leaderPlace && state.linked.has(state.spec.leader);
  }

  /**
   * Resolves the departing party when `actor` initiates travel from `from`.
   * Returns `{ riders, groupId }`, putting `actor` first followed by all co-located linked members.
   */
  departureParty(
    actor: string,
    from: string,
    placeOf: (id: string) => string | undefined,
    transit: ReadonlyMap<string, TransitState>,
    mode: "together" | "split" | "rejoin" | undefined,
    tick: number,
    causes?: readonly string[]
  ): { riders: string[]; groupId?: string } {
    const state = this.byMember.get(actor);
    if (!state) return { riders: [actor] };
    if (mode === "split") {
      if (state.linked.has(actor) && state.linked.size > 1) {
        this.splitMembers(state.spec.id, [actor], "requested", tick, from, causes);
      }
      return { riders: [actor] };
    }
    if (mode === "rejoin") {
      if (state.detached.has(actor)) {
        const leaderPlace = placeOf(state.spec.leader);
        if (leaderPlace === from && state.linked.has(state.spec.leader)) {
          this.rejoinMembers(state.spec.id, [actor], "requested", tick, from, causes);
        } else {
          return { riders: [actor] };
        }
      }
    }
    if (!state.linked.has(actor)) return { riders: [actor] };
    const companions: string[] = [];
    for (const member of state.spec.members) {
      if (member === actor || !state.linked.has(member)) continue;
      if (transit.has(member)) continue;
      if (placeOf(member) === from) companions.push(member);
    }
    return companions.length > 0
      ? { riders: [actor, ...companions], groupId: state.spec.id }
      : { riders: [actor], groupId: state.spec.id };
  }

  /** Marks a detached member to rejoin on arrival at `target` (for explicit `group: "rejoin"` acts). */
  markManualRejoin(actor: string, target: string): void {
    const state = this.byMember.get(actor);
    const entry = state?.detached.get(actor);
    if (entry) entry.manualRejoinAt = target;
  }

  /** Detaches `members` from their linked group and queues a `group.split` transition. */
  splitMembers(groupId: string, members: readonly string[], reason: string, tick: number, place: string, causes?: readonly string[]): void {
    const state = this.groups.get(groupId);
    if (!state) return;
    const removed = members.filter((member) => state.linked.delete(member));
    if (removed.length === 0) return;
    for (const member of removed) state.detached.set(member, {});
    this.transitions.push({
      kind: "group.split", group: groupId, leader: state.spec.leader, actor: removed[0]!,
      members: removed, place, reason, tick, ...(causes && { causes })
    });
  }

  /** Rejoins `members` into their linked group and queues a `group.rejoined` transition. */
  rejoinMembers(groupId: string, members: readonly string[], reason: string, tick: number, place: string, causes?: readonly string[]): void {
    const state = this.groups.get(groupId);
    if (!state) return;
    const joined = members.filter((member) => state.detached.delete(member));
    if (joined.length === 0) return;
    for (const member of joined) state.linked.add(member);
    this.transitions.push({
      kind: "group.rejoined", group: groupId, leader: state.spec.leader, actor: joined[0]!,
      members: joined, place, reason, tick, ...(causes && { causes })
    });
  }

  /** Called when `actor` arrives at `place`: rejoins any co-located detached group members per rejoin rules. */
  onArrival(actor: string, place: string, placeOf: (id: string) => string | undefined, tick: number, causeId: string): void {
    const state = this.byMember.get(actor);
    if (!state || state.detached.size === 0) return;
    const anchorPlace = placeOf(state.spec.leader);
    const ready: string[] = [];
    for (const [member, meta] of state.detached) {
      const memberPlace = placeOf(member);
      if (memberPlace !== place) continue;
      const auto = state.spec.rejoin === "at_destination" || state.spec.rejoin === "next_node";
      const manual = meta.manualRejoinAt === place;
      if ((auto || manual) && anchorPlace === place) ready.push(member);
    }
    if (ready.length > 0) this.rejoinMembers(state.spec.id, ready, "arrival", tick, place, [causeId]);
  }

  /**
   * Enforces cohesion distance among linked members walking together, and handles `on_wait`
   * splits and `next_node` rejoins before foot traffic advances for `tick`.
   */
  enforceCohesion(
    walkByActor: ReadonlyMap<string, FootJourney>,
    transit: ReadonlyMap<string, TransitState>,
    tick: number
  ): void {
    if (this.groups.size === 0 || walkByActor.size === 0) return;
    const activeGroups = new Set<LinkedGroupState>();
    for (const [actor, walk] of walkByActor) {
      delete walk.trip.cohesionStopAt;
      const state = this.byMember.get(actor);
      if (state) activeGroups.add(state);
    }

    for (const state of activeGroups) {
      const walking: { id: string; walk: FootJourney; progress: number; at: readonly [number, number, number, number]; to: string }[] = [];
      for (const member of state.linked) {
        const walk = walkByActor.get(member);
        const travel = transit.get(member);
        if (!walk || walk.done || !travel) continue;
        const at = walk.pose.at;
        if (!at) continue;
        walking.push({ id: member, walk, progress: walk.trip.progressSteps / walk.trip.totalSteps, at, to: travel.to });
      }
      if (walking.length >= 2) {
        let min = walking[0]!, max = walking[0]!;
        for (const item of walking) {
          if (item.progress < min.progress) min = item;
          if (item.progress > max.progress) max = item;
        }
        const spread = Math.hypot(max.at[0] - min.at[0], max.at[2] - min.at[2]);
        if (spread > state.spec.cohesion) {
          if (state.spec.split === "on_wait") {
            const lagging = walking
              .filter((item) => item.id !== max.id && Math.hypot(max.at[0] - item.at[0], max.at[2] - item.at[2]) > state.spec.cohesion)
              .map((item) => item.id);
            if (lagging.length > 0) {
              this.splitMembers(state.spec.id, lagging, "cohesion", tick, max.to);
            }
          } else {
            // Those ahead wait for the last; one still beside the last walks on, or it would
            // stand in the last one's way and neither could move again.
            for (const item of walking) {
              if (item.id === min.id) continue;
              const dist = Math.hypot(item.at[0] - min.at[0], item.at[2] - min.at[2]);
              if (dist > state.spec.cohesion * 0.9) {
                item.walk.trip.cohesionStopAt = item.walk.trip.progressSteps;
              }
            }
          }
        }
      }
      if (state.spec.rejoin === "next_node" && state.detached.size > 0 && walking.length > 0) {
        const anchor = walking.find((item) => item.id === state.spec.leader) ?? walking[0]!;
        const rejoined: string[] = [];
        for (const member of state.detached.keys()) {
          const walk = walkByActor.get(member);
          const at = walk?.pose.at;
          if (!walk || walk.done || !at) continue;
          if (Math.hypot(anchor.at[0] - at[0], anchor.at[2] - at[2]) <= state.spec.cohesion) rejoined.push(member);
        }
        if (rejoined.length > 0) this.rejoinMembers(state.spec.id, rejoined, "next_node", tick, anchor.to);
      }
    }
  }
}
