import { angle, fromStation, poseOnCourse, reverseGates, upperBound } from "../kernel/course.js";
import type { BodyPose, ClearanceCourse, NavigationGates, WalkingCourse } from "../schema/movement.js";
import { profileFilterKey, type ResolvedMovementProfile } from "../schema/profiles.js";
import { effectiveStopAt, guidance, refreshNavigation, reported, type GuidedTrip } from "./navigation-trip.js";
import type { NavigationWorld } from "./navigation-world.js";
import type { FootPose, TransitState } from "./types.js";

import { footLane, footPosition, type FootLane } from "./foot-lanes.js";
import { footSlices, type FootAccount, type FootKnot } from "./foot-traffic.js";

export { footSlices };
const epsilon = 1e-10;

export function footFields(state: Partial<FootPose>): Partial<FootPose> {
  if (state.awaitingEntry) return { awaitingEntry: true, navigation: state.navigation };
  if (!state.at) return {};
  return {
    at: state.at, ...(state.trail && { trail: state.trail, trailTimes: state.trailTimes }),
    ...(state.navigation && { navigation: state.navigation })
  };
}

export function transitFootFields(state: TransitState) {
  return {
    ...footFields(state), ...(state.exitBody && { exitBody: state.exitBody }), ...(state.footStage && { footStage: state.footStage, footProgress: state.footProgress }),
    ...(state.footSegments && { footSegments: state.footSegments })
  };
}

export function setFoot(state: TransitState, sample?: FootPose): void {
  delete state.at;
  delete state.awaitingEntry;
  delete state.trail;
  delete state.trailTimes;
  delete state.navigation;
  if (sample) Object.assign(state, sample);
}

export interface FootInterval {
  pose: FootPose;
  used: number;
  progressAt(fraction: number): number;
  linearMotion?: [number, number];
}

export function footMotion(interval: Pick<FootInterval, "progressAt" | "linearMotion">): number[] {
  if (interval.linearMotion) return interval.linearMotion;
  const start = interval.progressAt(0), end = interval.progressAt(1);
  if (start === end) return [start, end];
  const values = Array.from({ length: footSlices + 1 }, (_, i) => interval.progressAt(i / footSlices));
  return values.every((p, i) => Math.abs(p - (start + (end - start) * i / footSlices)) < epsilon)
    ? [start, end] : values;
}

// Derived walks share a via list across travellers. A route beginning at the
// first node has identical geometry for each walker of the same diameter.
// Rerouting and mid-link departures have private origins and cannot share.
interface WalkingGeometry {
  path: ClearanceCourse;
  lanes: Map<number | undefined, FootLane>;
}
const geometry = new WeakMap<NavigationWorld, WeakMap<NavigationGates, WalkingGeometry>>();
function walkingGeometry(world: NavigationWorld, via: NavigationGates, origin?: BodyPose): WalkingGeometry {
  let routes = geometry.get(world);
  if (!routes) geometry.set(world, routes = new WeakMap());
  const cached = routes.get(via);
  if (cached) return cached;
  const path: ClearanceCourse = via.map(([p, node]) => [p, ...world.nodes[node]]);
  if (path[0][0] > 0) path.unshift([0, ...(origin ?? fromStation(path[0]))]);
  if (path.at(-1)![0] < 1) path.push([1, ...fromStation(path.at(-1)!)]);
  const result = { path, lanes: new Map<number | undefined, FootLane>() };
  if (via[0][0] === 0) routes.set(via, result);
  return result;
}
function originalLane(trip: GuidedTrip, world: NavigationWorld, diameter?: number): FootLane {
  const { via, original } = trip.navigation!;
  if (via[0][0] !== 0 || trip.path !== original) return footLane(trip, world, diameter);
  const sizes = walkingGeometry(world, via).lanes;
  let lane = sizes.get(diameter);
  if (!lane) sizes.set(diameter, lane = footLane(trip, world, diameter));
  return lane;
}

export class FootJourney {
  readonly trip: GuidedTrip;
  readonly profile?: ResolvedMovementProfile;
  readonly actorId: string;
  private readonly world: NavigationWorld;
  private readonly actor: string;
  private readonly hold: boolean;
  private readonly crowdMember: boolean;
  private account?: FootAccount;
  private stationaryHeld = false;
  private lane?: { source: ClearanceCourse; lane: FootLane };
  private linkCursor?: { via: NavigationGates; idx: number };
  // `origin` starts the walk where a walker already on its way stands, before its first gate.
  constructor(world: NavigationWorld, binding: WalkingCourse, reverse: boolean, duration: number, actor = "", end: "release" | "wait" | "rest" = "release",
    origin?: BodyPose, profile?: ResolvedMovementProfile) {
    binding = binding.by_agent?.[actor] ?? binding;
    const via: NavigationGates = reverse ? binding.reverse_via ?? reverseGates(binding.via)! : binding.via;
    const { path } = walkingGeometry(world, via, origin);
    const totalSteps = duration * footSlices;
    this.world = world;
    this.actor = actor;
    this.actorId = actor;
    this.profile = profile;
    const filterKey = profile ? profileFilterKey(profile.classes, profile.altitude) : "";
    this.trip = {
      path, totalSteps, progressSteps: 0, navigation: guidance(path, via, totalSteps),
      ...(filterKey !== "" && { filterKey, moverClasses: profile?.classes, altitude: profile?.altitude })
    };
    refreshNavigation(this.trip, world, poseOnCourse(path, 0));
    this.hold = end === "wait" || (end === "rest" && via.at(-1)![0] === 1 && world.keepsSpot(actor, via.at(-1)![1]));
    const crowd = world.crowdDetail;
    this.crowdMember = !!crowd?.isMember(actor);
    const footScale = !world.coarseMode && !!world.feet && (!profile?.diameter || profile.diameter <= world.feet.spacing * 2.5);
    if (footScale && (!crowd || crowd.isObservedPoint(actor, poseOnCourse(path, 0)))) {
      this.account = world.feet!.join(actor, this.hold, () => this.courseAccess(), profile?.yieldPriority);
    }
  }
  private courseAccess(): { trip: GuidedTrip; lane: FootLane } {
    const t = this.trip;
    if (t.navigation!.version !== this.world.version) refreshNavigation(t, this.world, poseOnCourse(t.path, t.progressSteps / t.totalSteps));
    if (this.lane?.source !== t.path) {
      const lane = this.lane ? footLane(t, this.world, this.profile?.diameter) : originalLane(t, this.world, this.profile?.diameter);
      if (this.lane && this.account?.at) lane.path[0] = [0, ...this.account.at];
      this.lane = { source: t.path, lane };
    }
    return { trip: t, lane: this.lane.lane };
  }
  /** Updates timed-opening hold state for `tick`. */
  syncOpening(tick: number): void {
    const t = this.trip;
    if (t.navigation!.version !== this.world.version) refreshNavigation(t, this.world, poseOnCourse(t.path, t.progressSteps / t.totalSteps));
    t.waitingStopAt = this.world.openingStopStep(t.navigation!.via, t.progressSteps, t.totalSteps, tick, this.profile?.classes);
  }
  /** Current directed navigation link `[from, to]` node indices for flow sampling. */
  currentLink(): readonly [number, number] | undefined {
    const via = this.trip.navigation?.via;
    if (!via || via.length < 2) return undefined;
    const progress = this.trip.progressSteps / this.trip.totalSteps;
    let idx = this.linkCursor?.via === via ? this.linkCursor.idx : 1;
    if (via[idx - 1]![0] > progress) idx = 1;
    while (idx < via.length - 1 && via[idx]![0] <= progress) idx += 1;
    this.linkCursor = { via, idx };
    return [via[idx - 1]![1], via[idx]![1]];
  }
  /** Current network corridor (`section` or `"from>to"`) for flow sampling. */
  currentCorridor(): string | undefined {
    const link = this.currentLink();
    return link ? this.world.corridorOf(link[0], link[1]) : undefined;
  }
  /** Promotes a cohort walker into full physical detail near an observer, or demotes it back to coarse. */
  syncDetail(): void {
    const feet = this.world.feet, crowd = this.world.crowdDetail;
    if (!feet || !crowd || !this.crowdMember) return;
    if (this.profile?.diameter && this.profile.diameter > feet.spacing * 2.5) return;
    const t = this.trip;
    if (t.navigation!.version !== this.world.version) refreshNavigation(t, this.world, poseOnCourse(t.path, t.progressSteps / t.totalSteps));
    const startFrac = t.progressSteps / t.totalSteps;
    const limit = effectiveStopAt(t) ?? t.totalSteps;
    const endFrac = Math.min(limit, t.progressSteps + footSlices) / t.totalSteps;
    const observed = crowd.isObservedCourse(this.actor, t.path, startFrac, endFrac, this.account?.at);
    if (observed) {
      if (this.done) {
        if (this.hold && !this.account && !this.stationaryHeld) {
          this.stationaryHeld = feet.holdStationary(this.actor, t.path, this.profile?.diameter ?? feet.spacing);
        }
      } else if (!this.account) {
        this.account = feet.join(this.actor, this.hold, () => this.courseAccess(), this.profile?.yieldPriority);
      }
      return;
    }
    if (this.account) {
      feet.release(this.account);
      this.account = undefined;
    }
    if (this.stationaryHeld) {
      feet.vacate(this.actor);
      this.stationaryHeld = false;
    }
  }
  get isHeld(): boolean { return this.hold; }
  courseAccessForHandoff(): () => { trip: GuidedTrip; lane: FootLane } {
    return () => this.courseAccess();
  }
  setHandoffState(account: FootAccount | undefined, stationaryHeld = false): void {
    this.account = account;
    this.stationaryHeld = stationaryHeld;
  }
  release(): void {
    if (this.account) {
      this.world.feet!.release(this.account);
      this.account = undefined;
    }
    if (this.stationaryHeld) {
      this.world.feet!.vacate(this.actor);
      this.stationaryHeld = false;
    }
  }
  get progress(): number { return reported(this.trip); }
  get done(): boolean { return this.trip.progressSteps === this.trip.totalSteps; }
  get inFootTraffic(): boolean { return this.account !== undefined; }
  get isCoarse(): boolean {
    const crowd = this.world.crowdDetail;
    if (!crowd || this.account || !this.crowdMember) return false;
    const at = poseOnCourse(this.trip.path, this.trip.progressSteps / this.trip.totalSteps);
    return !crowd.isObservedPoint(this.actor, at);
  }
  get remaining(): number { return (this.trip.totalSteps - this.trip.progressSteps) / footSlices; }
  get pose(): FootPose {
    const t = this.trip;
    const navigation = t.stopAt !== undefined && t.progressSteps >= t.stopAt ? "blocked"
      : t.waitingStopAt !== undefined && t.progressSteps >= t.waitingStopAt - epsilon ? "waiting"
      : (t.yieldStopAt !== undefined && t.progressSteps >= t.yieldStopAt - epsilon)
        || (this.account && (!this.account.at || this.account.crowded)) ? "crowded"
      : t.navigation?.detour ? "detour" : undefined;
    if (this.account && !this.account.at) return { awaitingEntry: true, ...(navigation && { navigation }) };
    return { at: this.account?.at ?? footPosition(t.path, t.progressSteps / t.totalSteps), ...(navigation && { navigation }) };
  }

  advance(budget: number, from = 0, trailNeeded = true): FootInterval {
    const t = this.trip;
    if (this.account && this.done) return { pose: this.pose, used: 0, progressAt: () => 1 };
    if (this.account) return this.physical(this.world.feet!.run(this.account, from, budget), from, budget);
    if (this.world.feet && this.crowdMember) this.world.feet.recordCoarse(this.actor);
    if (t.navigation!.version !== this.world.version)
      refreshNavigation(t, this.world, poseOnCourse(t.path, t.progressSteps / t.totalSteps));
    const start = t.progressSteps;
    const limit = effectiveStopAt(t) ?? t.totalSteps;
    const end = start + budget >= limit - epsilon ? limit : start + budget;
    t.progressSteps = end;
    const pose = this.pose;
    const used = this.done ? Math.min(budget, end - start) : budget;
    const progressAt = (fraction: number) => reported(t, Math.min(end, start + fraction * budget) / t.totalSteps);
    // An arrival still publishes its trail in the event stream.
    if (!(end > start) || (!trailNeeded && !this.done)) return { pose, used, progressAt };
    const trail = [footPosition(t.path, start / t.totalSteps)], times = [0];
    for (let i = upperBound(t.path, start / t.totalSteps); i < t.path.length; i++) {
      const [progress] = t.path[i];
      const time = (progress * t.totalSteps - start) / budget;
      if (progress >= end / t.totalSteps) break;
      if (time > 0 && time < 1) { trail.push(footPosition(t.path, progress)); times.push(time); }
    }
    const fraction = Math.min(1, (end - start) / budget);
    if (fraction < 1 - epsilon && fraction > times.at(-1)!) {
      trail.push(pose.at!);
      times.push(fraction);
    }
    trail.push(pose.at!);
    times.push(1);
    const first = trail[0];
    if (trail.some(p => p[0] !== first[0] || p[1] !== first[1] || p[2] !== first[2] || Math.abs(angle(p[3], first[3])) > epsilon)) {
      pose.trail = trail;
      pose.trailTimes = times;
    }
    // Every sample lies on the same line when this walk spends the whole
    // slice moving at its own pace on the original course.
    return end === start + budget && !t.navigation?.report
      ? { pose, used, progressAt, linearMotion: [progressAt(0), progressAt(1)] }
      : { pose, used, progressAt };
  }

  private physical(knots: FootKnot[], from: number, budget: number): FootInterval {
    const t = this.trip, last = knots.at(-1)!;
    t.progressSteps = last.step;
    const used = this.done ? Math.min(budget, last.time - from) : budget;
    const progressAt = (fraction: number) => {
      const time = from + fraction * budget;
      let lo = 0, hi = knots.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (knots[mid].time <= time) lo = mid + 1; else hi = mid;
      }
      const a = knots[Math.max(0, lo - 1)], b = knots[lo];
      const step = b && b.time > a.time ? a.step + (b.step-a.step) * Math.max(0, (time-a.time)/(b.time-a.time)) : a.step;
      return reported(t, step/t.totalSteps);
    };
    const pose = this.pose;
    const first = knots[0];
    const moving = knots.some(k => k.step !== first.step || (k.at && first.at && k.at !== first.at &&
      (k.at[0] !== first.at[0] || k.at[1] !== first.at[1] || k.at[2] !== first.at[2])));
    if (pose.at && (!first.at || moving)) {
      const trail: BodyPose[] = [], times: number[] = [];
      for (const {at,time} of knots) {
        if (!at) continue;
        const f = Math.min(1, Math.max(0, (time-from)/budget));
        if (f === times.at(-1)) { trail[trail.length-1] = at; continue; }
        // Publish only corners, pauses and changes in speed.
        if (trail.length > 1) {
          const n = trail.length-1, a = trail[n-1], b = trail[n], k = (times[n]-times[n-1])/(f-times[n-1]);
          if ([0,1,2].every(j => Math.abs(b[j]-a[j]-(at[j]-a[j])*k) < 1e-8) && Math.abs(angle(a[3],b[3])) < 1e-8) {
            trail.pop(); times.pop();
          }
        }
        trail.push(at); times.push(f);
      }
      if (times.at(-1)! < 1) { trail.push(pose.at); times.push(1); }
      if (trail.length > 1) { pose.trail = trail; pose.trailTimes = times; }
    }
    return { pose, used, progressAt };
  }
}
