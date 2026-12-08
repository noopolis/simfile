import { poseOnCourse } from "../kernel/course.js";
import type { BodyPose, NavigationGates } from "../schema/movement.js";
import type { GuidedTrip } from "./navigation-trip.js";
import { FootJourney, footSlices } from "./foot-journey.js";
import { refreshNavigation } from "./navigation-trip.js";
import type { NavigationWorld } from "./navigation-world.js";
import type { TransitState } from "./types.js";

/** Bureau of Public Roads (BPR) link-load delay parameters (`1 + alpha * (load / capacity)^beta`). */
export const COARSE_BPR_ALPHA = 0.15;
export const COARSE_BPR_BETA = 4;
const MAX_BPR_DELAY_FACTOR = 4;
const EPS = 1e-9;

export interface CoarseLinkOccupancy {
  readonly linkKey: string;
  readonly corridor: string;
  readonly actors: ReadonlySet<string>;
  readonly load: number;
  readonly capacity: number;
}

export interface CoarseLinkExitEvent {
  readonly actor: string;
  readonly linkKey: string;
  readonly corridor: string;
  readonly enterTime: number;
  readonly exitTime: number;
  readonly load: number;
  readonly capacity: number;
}

export interface CoarseWalkState {
  readonly walk: FootJourney;
  readonly riders: readonly string[];
  via: NavigationGates;
  linkIndex: number;
  enterTime: number;
  exitTime: number;
  exitBucket: number;
  linkKey: string;
  corridor: string;
  navVersion: number;
  blocked: boolean;
  waitingOpening: boolean;
  paceScale: number;
  inLinkLoad: boolean;
  done: boolean;
}

/** Computes mesoscopic link capacity from link length, width/lanes, single-file flag, and spacing. */
export const coarseLinkCapacity = (world: NavigationWorld, from: number, to: number): number => {
  const meta = world.linkMeta(from, to);
  if (!meta) return 8;
  const spacing = world.feet?.spacing ?? 0.65;
  const effectiveLanes = meta.singleFile ? 1 : (meta.lanes ?? Math.max(1, (meta.width ?? 3) / Math.max(0.65, spacing * 1.2)));
  return Math.max(4, effectiveLanes * Math.max(1, meta.length / Math.max(1.0, spacing * 2)));
};

/** Computes bounded BPR link-load delay multiplier `1 + alpha * (load / capacity)^beta` (exact 1.0 below 30% capacity). */
export const coarseDelayFactor = (load: number, capacity: number): number => {
  if (load <= 0 || capacity <= 0) return 1;
  const ratio = load / capacity;
  if (ratio < 0.3) return 1;
  return Math.min(MAX_BPR_DELAY_FACTOR, 1 + COARSE_BPR_ALPHA * Math.pow(ratio, COARSE_BPR_BETA));
};

const clearFullFootFields = (state: TransitState): void => {
  delete state.at;
  delete state.awaitingEntry;
  delete state.trail;
  delete state.trailTimes;
  delete state.motion;
};

/**
 * Mesoscopic discrete-event movement engine for `coarse` fidelity spans: advances walks
 * link-to-link on a tick-bucketed exit queue with BPR link-load delay, exact cyclic
 * opening waits, closure rerouting on link boundaries, and O(1) active link tracking.
 */
export class CoarseMovement {
  private readonly states = new Map<FootJourney, CoarseWalkState>();
  private readonly byActor = new Map<string, CoarseWalkState>();
  private readonly exitQueue = new Map<number, CoarseWalkState[]>();
  private readonly blockedWalks = new Set<CoarseWalkState>();
  private readonly linkLoad = new Map<string, number>();
  private readonly actorsOnLink = new Map<string, Set<string>>();
  private readonly linkCorridors = new Map<string, string>();
  private readonly linkCapacities = new Map<string, number>();
  private readonly arrivedAtTick = new Map<number, Set<string>>();
  private lastNavVersion: number;

  /** Optional listener notified whenever a mover exits a link (consumed by `CoarseEncounters`). */
  onLinkExit?: (event: CoarseLinkExitEvent) => void;

  constructor(private readonly world: NavigationWorld) { this.lastNavVersion = world.version; }

  get size(): number { return this.states.size; }
  stateOf(actor: string): CoarseWalkState | undefined { return this.byActor.get(actor); }
  linkOf(actor: string): readonly [number, number] | undefined {
    const s = this.byActor.get(actor);
    return s && !s.done && s.linkIndex + 1 < s.via.length ? [s.via[s.linkIndex]![1], s.via[s.linkIndex + 1]![1]] : undefined;
  }

  /** Returns active link occupancy snapshots for encounter evaluation and flow sampling. */
  activeLinks(): CoarseLinkOccupancy[] {
    const out: CoarseLinkOccupancy[] = [];
    for (const [linkKey, actors] of this.actorsOnLink) {
      if (actors.size === 0) continue;
      out.push({ linkKey, corridor: this.linkCorridors.get(linkKey) ?? linkKey, actors,
        load: this.linkLoad.get(linkKey) ?? actors.size, capacity: this.linkCapacities.get(linkKey) ?? 8 });
    }
    return out;
  }

  /** Actors whose coarse walks finished at `tick`. */
  takeArrivals(tick: number): Set<string> | undefined {
    const set = this.arrivedAtTick.get(tick);
    if (set) this.arrivedAtTick.delete(tick);
    return set;
  }

  private bucketInsert(bucket: number, state: CoarseWalkState): void {
    state.exitBucket = bucket;
    const list = this.exitQueue.get(bucket);
    if (list) list.push(state);
    else this.exitQueue.set(bucket, [state]);
  }

  private addLoad(state: CoarseWalkState): void {
    if (state.inLinkLoad || !state.linkKey) return;
    state.inLinkLoad = true;
    this.linkLoad.set(state.linkKey, (this.linkLoad.get(state.linkKey) ?? 0) + state.riders.length);
    let set = this.actorsOnLink.get(state.linkKey);
    if (!set) { set = new Set(); this.actorsOnLink.set(state.linkKey, set); }
    for (const actor of state.riders) set.add(actor);
  }

  private removeLoad(state: CoarseWalkState, notifyExit: boolean): void {
    if (!state.inLinkLoad || !state.linkKey) return;
    state.inLinkLoad = false;
    const prevLoad = this.linkLoad.get(state.linkKey) ?? state.riders.length;
    const capacity = this.linkCapacities.get(state.linkKey) ?? 8;
    const next = Math.max(0, prevLoad - state.riders.length);
    if (next === 0) this.linkLoad.delete(state.linkKey);
    else this.linkLoad.set(state.linkKey, next);
    const set = this.actorsOnLink.get(state.linkKey);
    if (!set) return;
    for (const actor of state.riders) {
      set.delete(actor);
      if (notifyExit && this.onLinkExit) {
        this.onLinkExit({ actor, linkKey: state.linkKey, corridor: state.corridor, enterTime: state.enterTime, exitTime: state.exitTime, load: prevLoad, capacity });
      }
    }
    if (set.size === 0) this.actorsOnLink.delete(state.linkKey);
  }

  private estimatedArrivalTick(state: CoarseWalkState, currentTick: number): number {
    if (state.done) return currentTick;
    const p1 = state.via[state.linkIndex + 1]?.[0] ?? 1;
    const totalTicks = (state.walk.trip.totalSteps / footSlices) * state.paceScale;
    return Math.max(currentTick + 1, Math.ceil(state.exitTime + Math.max(0, 1 - p1) * totalTicks - EPS));
  }

  private updateTransit(state: CoarseWalkState, transit: Map<string, TransitState>, tick: number): void {
    const arrival = state.done ? tick : this.estimatedArrivalTick(state, tick);
    const nav = state.blocked ? "blocked" : state.waitingOpening ? "waiting" : state.walk.trip.navigation?.detour ? "detour" : undefined;
    for (const actor of state.riders) {
      const tr = transit.get(actor);
      if (!tr) continue;
      clearFullFootFields(tr);
      tr.corridor = state.corridor;
      tr.progress = state.done ? 1 : state.walk.progress;
      tr.arrivalTick = arrival;
      if (nav) tr.navigation = nav;
      else delete tr.navigation;
    }
  }

  private enterLink(
    state: CoarseWalkState, startTime: number, currentTick: number,
    transit: Map<string, TransitState>, unregister: (walk: FootJourney) => void, initialRemainingFraction = 1
  ): void {
    let time = startTime, remFrac = initialRemainingFraction;
    while (state.linkIndex < state.via.length - 1) {
      const [p0, u] = state.via[state.linkIndex]!;
      const [p1, v] = state.via[state.linkIndex + 1]!;
      if (this.world.closed.size > 0 && this.world.blocked(u, v)) {
        const curFrac = p0 + (1 - remFrac) * (p1 - p0);
        state.walk.trip.progressSteps = curFrac * state.walk.trip.totalSteps;
        refreshNavigation(state.walk.trip, this.world, poseOnCourse(state.walk.trip.path, curFrac));
        state.navVersion = this.world.version;
        if (state.walk.trip.stopAt !== undefined && state.walk.trip.progressSteps >= state.walk.trip.stopAt - EPS) {
          state.blocked = true; state.waitingOpening = false;
          state.corridor = this.world.corridorOf(u, v);
          state.enterTime = time; state.exitTime = time + 1;
          this.blockedWalks.add(state);
          this.updateTransit(state, transit, currentTick);
          return;
        }
        state.via = state.walk.trip.navigation!.via;
        state.linkIndex = 0; remFrac = 1; state.blocked = false;
        this.blockedWalks.delete(state);
        continue;
      }
      state.blocked = false;
      this.blockedWalks.delete(state);
      if (remFrac >= 1 - EPS && this.world.hasOpenings) {
        const prevNode = state.linkIndex > 0 ? state.via[state.linkIndex - 1]![1] : undefined;
        const enterTick = Math.max(currentTick, Math.floor(time));
        const openTick = this.world.nextOpenTickForLink(u, v, prevNode, enterTick, state.walk.profile?.classes);
        if (openTick > enterTick) {
          state.waitingOpening = true; state.corridor = this.world.corridorOf(u, v);
          state.enterTime = time; state.exitTime = openTick;
          this.bucketInsert(openTick, state);
          this.updateTransit(state, transit, currentTick);
          return;
        }
      }
      state.waitingOpening = false;
      const linkKey = `${u}>${v}`, corridor = this.world.corridorOf(u, v);
      const capacity = this.linkCapacities.get(linkKey) ?? coarseLinkCapacity(this.world, u, v);
      this.linkCapacities.set(linkKey, capacity);
      this.linkCorridors.set(linkKey, corridor);
      const currentLoad = this.linkLoad.get(linkKey) ?? 0;
      const delay = coarseDelayFactor(currentLoad, capacity);
      const baseTicks = Math.max(0, (p1 - p0) * (state.walk.trip.totalSteps / footSlices) * state.paceScale);
      const linkTicks = Math.max(EPS, baseTicks * delay * remFrac);
      state.linkKey = linkKey; state.corridor = corridor;
      state.enterTime = time - (1 - remFrac) * Math.max(EPS, baseTicks * delay);
      state.exitTime = time + linkTicks;
      const bucket = Math.max(currentTick, Math.ceil(state.exitTime - EPS));
      if (bucket <= currentTick) {
        if (this.onLinkExit) {
          for (const actor of state.riders) {
            this.onLinkExit({ actor, linkKey, corridor, enterTime: state.enterTime, exitTime: state.exitTime, load: currentLoad + state.riders.length, capacity });
          }
        }
        state.linkIndex += 1; time = state.exitTime; remFrac = 1;
        continue;
      }
      this.addLoad(state);
      this.bucketInsert(bucket, state);
      this.updateTransit(state, transit, currentTick);
      return;
    }

    state.done = true;
    state.walk.trip.progressSteps = state.walk.trip.totalSteps;
    this.removeLoad(state, false);
    this.states.delete(state.walk);
    let arrived = this.arrivedAtTick.get(currentTick);
    if (!arrived) { arrived = new Set(); this.arrivedAtTick.set(currentTick, arrived); }
    for (const actor of state.riders) {
      if (this.byActor.get(actor) === state) this.byActor.delete(actor);
      arrived.add(actor);
    }
    this.updateTransit(state, transit, currentTick);
    unregister(state.walk);
  }

  /** Starts tracking `walk` in coarse mode from its current `progressSteps` at `tick`. */
  trackWalk(walk: FootJourney, riders: readonly string[], tick: number, transit: Map<string, TransitState>, unregister: (walk: FootJourney) => void, paceScale = 1): void {
    const via = walk.trip.navigation?.via;
    if (!via || via.length < 2) { walk.trip.progressSteps = walk.trip.totalSteps; unregister(walk); return; }
    const frac = Math.min(1, Math.max(0, walk.trip.progressSteps / Math.max(1, walk.trip.totalSteps)));
    let linkIndex = 0;
    while (linkIndex + 1 < via.length - 1 && via[linkIndex + 1]![0] <= frac + EPS) linkIndex += 1;
    const p0 = via[linkIndex]![0], p1 = via[linkIndex + 1]![0];
    const remFrac = p1 > p0 + EPS ? Math.min(1, Math.max(0, (p1 - frac) / (p1 - p0))) : 0;
    const state: CoarseWalkState = {
      walk, riders, via, linkIndex, enterTime: tick, exitTime: tick, exitBucket: tick, linkKey: "",
      corridor: this.world.corridorOf(via[linkIndex]![1], via[linkIndex + 1]![1]),
      navVersion: this.world.version, blocked: false, waitingOpening: false,
      paceScale: Math.max(1, paceScale), inLinkLoad: false, done: false
    };
    this.states.set(walk, state);
    for (const actor of riders) this.byActor.set(actor, state);
    this.enterLink(state, tick, tick, transit, unregister, Math.max(EPS, remFrac));
  }

  /** Stops tracking `walk` (on reroute, cancellation, or external unregister). */
  untrackWalk(walk: FootJourney): void {
    const state = this.states.get(walk);
    if (!state) return;
    state.done = true;
    this.removeLoad(state, false);
    this.blockedWalks.delete(state);
    this.states.delete(walk);
    for (const actor of state.riders) if (this.byActor.get(actor) === state) this.byActor.delete(actor);
  }

  /** Applies a bounded link-exit delay (from `encounter.delayed` or `encounter.talked`) to `actor`. */
  applyDelay(actor: string, extraTicks: number, currentTick: number, transit: Map<string, TransitState>): boolean {
    const state = this.byActor.get(actor);
    if (!state || state.done || state.blocked || state.waitingOpening || extraTicks <= 0) return false;
    state.exitTime += extraTicks;
    const newBucket = Math.max(currentTick + 1, Math.ceil(state.exitTime - EPS));
    if (newBucket !== state.exitBucket) this.bucketInsert(newBucket, state);
    this.updateTransit(state, transit, currentTick);
    return true;
  }

  /** Advances all coarse walks due at `tick` (plus any affected by a navigation closure change). */
  advance(tick: number, transit: Map<string, TransitState>, unregister: (walk: FootJourney) => void): void {
    if (this.world.version !== this.lastNavVersion) {
      this.lastNavVersion = this.world.version;
      this.handleNavigationChange(tick, transit, unregister);
    }
    const due = this.exitQueue.get(tick);
    if (!due) return;
    this.exitQueue.delete(tick);
    for (const state of due) {
      if (state.done || state.exitBucket !== tick) continue;
      if (state.waitingOpening) { this.enterLink(state, tick - 1, tick, transit, unregister, 1); continue; }
      this.removeLoad(state, true);
      state.linkIndex += 1;
      this.enterLink(state, state.exitTime, tick, transit, unregister, 1);
    }
  }

  private handleNavigationChange(tick: number, transit: Map<string, TransitState>, unregister: (walk: FootJourney) => void): void {
    const affected: CoarseWalkState[] = [...this.blockedWalks];
    for (const state of this.states.values()) {
      if (state.done || state.blocked) continue;
      for (let i = state.linkIndex + 1; i < state.via.length - 1; i += 1) {
        if (this.world.blocked(state.via[i]![1], state.via[i + 1]![1])) { affected.push(state); break; }
      }
    }
    for (const state of affected) {
      if (state.done) continue;
      this.syncOne(state, tick);
      this.removeLoad(state, false);
      const frac = Math.min(1, Math.max(0, state.walk.trip.progressSteps / Math.max(1, state.walk.trip.totalSteps)));
      refreshNavigation(state.walk.trip, this.world, poseOnCourse(state.walk.trip.path, frac));
      state.navVersion = this.world.version;
      state.via = state.walk.trip.navigation!.via;
      const nextFrac = Math.min(1, Math.max(0, state.walk.trip.progressSteps / Math.max(1, state.walk.trip.totalSteps)));
      let idx = 0;
      while (idx + 1 < state.via.length - 1 && state.via[idx + 1]![0] <= nextFrac + EPS) idx += 1;
      state.linkIndex = idx;
      const p0 = state.via[idx]![0], p1 = state.via[idx + 1]![0];
      const remFrac = p1 > p0 + EPS ? Math.min(1, Math.max(EPS, (p1 - nextFrac) / (p1 - p0))) : EPS;
      this.enterLink(state, tick, tick, transit, unregister, remFrac);
    }
  }

  private syncOne(state: CoarseWalkState, tick: number): void {
    const p0 = state.via[state.linkIndex]![0], p1 = state.via[state.linkIndex + 1]?.[0] ?? 1;
    const f = state.blocked || state.waitingOpening ? 0
      : Math.min(1, Math.max(0, (tick - state.enterTime) / Math.max(EPS, state.exitTime - state.enterTime)));
    state.walk.trip.progressSteps = Math.min(state.walk.trip.totalSteps, Math.max(0, (p0 + f * (p1 - p0)) * state.walk.trip.totalSteps));
  }

  /** Synchronizes continuous link progress onto `FootJourney` and `TransitState` at `tick`. */
  syncProgress(tick: number, transit: Map<string, TransitState>): void {
    for (const state of this.states.values()) {
      if (state.done) continue;
      this.syncOne(state, tick);
      this.updateTransit(state, transit, tick);
    }
  }

  yieldFeet(): { at: BodyPose; priority: number; trip: GuidedTrip; skip: boolean }[] {
    const out: { at: BodyPose; priority: number; trip: GuidedTrip; skip: boolean }[] = [];
    for (const state of this.states.values()) {
      if (state.done || state.linkIndex + 1 >= state.via.length) continue;
      const u = state.via[state.linkIndex]![1], v = state.via[state.linkIndex + 1]![1];
      const a = this.world.nodes[u], b = this.world.nodes[v];
      if (!a || !b) continue;
      const p0 = state.via[state.linkIndex]![0], p1 = state.via[state.linkIndex + 1]![0];
      const frac = state.walk.trip.progressSteps / Math.max(1, state.walk.trip.totalSteps);
      const f = Math.min(1, Math.max(0, (frac - p0) / Math.max(EPS, p1 - p0)));
      out.push({
        at: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, b[3] ?? 0],
        priority: state.walk.profile?.yieldPriority ?? 0, trip: state.walk.trip, skip: false,
      });
    }
    return out;
  }

  deferYielded(tick: number, transit: Map<string, TransitState>): void {
    for (const state of this.states.values()) {
      if (state.done || state.blocked) continue;
      const stop = state.walk.trip.yieldStopAt;
      if (stop === undefined || state.walk.trip.progressSteps + EPS < stop) continue;
      state.walk.trip.progressSteps = Math.min(state.walk.trip.progressSteps, stop);
      const p0 = state.via[state.linkIndex]?.[0] ?? 0, p1 = state.via[state.linkIndex + 1]?.[0] ?? 1;
      const frac = state.walk.trip.progressSteps / Math.max(1, state.walk.trip.totalSteps);
      const f = Math.min(0.999, Math.max(0, (frac - p0) / Math.max(EPS, p1 - p0)));
      state.exitTime = tick + 1; state.enterTime = tick - f / (1 - f);
      this.bucketInsert(tick + 1, state);
      this.updateTransit(state, transit, tick);
    }
  }

  clear(): void {
    this.states.clear(); this.byActor.clear(); this.exitQueue.clear(); this.blockedWalks.clear(); this.linkLoad.clear(); this.actorsOnLink.clear(); this.arrivedAtTick.clear();
  }
}
