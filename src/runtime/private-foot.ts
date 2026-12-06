import { stationaryShare } from "../kernel/course.js";
import type { ClearanceCourse, RouteClearance, WalkingCourse } from "../schema/movement.js";
import { FootJourney, footSlices, setFoot } from "./foot-journey.js";
import { reported, type GuidedTrip } from "./navigation-trip.js";
import type { NavigationWorld } from "./navigation-world.js";
import type { FootSegment, TransitState } from "./types.js";

type Binding = Exclude<RouteClearance, { blocked: true }>;
const tolerance = 1e-9;

class PrivateFoot {
  private readonly accessTicks: number;
  private readonly exitTicks: number;
  private readonly exitBinding?: WalkingCourse;
  private access?: FootJourney;
  private exit?: FootJourney;
  private segments: FootSegment[] = [];
  private progressCurves: ((fraction: number) => number)[] = [];
  private driveFrom = 0;
  private readonly total: number;
  get docked(): boolean { return !!this.exit; }
  get finished(): boolean { return this.exit?.done ?? false; }
  get approaching(): boolean { return !!this.access; }

  constructor(private readonly network: NavigationWorld, binding: Binding, private readonly reverse: boolean,
    path: ClearanceCourse, duration: number, private readonly actor: string) {
    const access = reverse ? binding.exit : binding.access;
    this.exitBinding = reverse ? binding.access : binding.exit;
    this.total = duration;
    this.accessTicks = access ? stationaryShare(path, false) * duration : 0;
    this.exitTicks = this.exitBinding ? stationaryShare(path, true) * duration : 0;
    if (access) this.access = new FootJourney(network, access, reverse, this.accessTicks, this.actor);
  }

  private walk(leg: FootJourney, stage: FootSegment["stage"], from: number): number {
    const budget = (1 - from) * footSlices, startProgress = leg.progress;
    const { pose, used, progressAt } = leg.advance(budget, from * footSlices);
    const to = Math.min(1, from + used / footSlices);
    const segment: FootSegment = { stage, from, to, startProgress, endProgress: leg.progress, ...pose };
    // A foot leg that ends mid-tick hands its remaining time to the car.
    if (pose.trailTimes && pose.trail && leg.done && used > 0 && used < budget - tolerance) {
      const fraction = used / budget;
      const end = pose.trailTimes.findIndex(t => t >= fraction - tolerance);
      segment.trail = [...pose.trail.slice(0, end), pose.at!];
      segment.trailTimes = [...pose.trailTimes.slice(0, end).map(t => t / fraction), 1];
    }
    this.segments.push(segment);
    this.progressCurves.push(fraction => progressAt(fraction * used / budget));
    return to;
  }

  beginTick(trip?: GuidedTrip): void {
    this.segments = [];
    this.progressCurves = [];
    this.driveFrom = 0;
    if (this.exit) {
      this.walk(this.exit, "egress", 0);
    } else if (this.access) {
      this.driveFrom = this.walk(this.access, "access", 0) * footSlices;
      if (trip) trip.progressSteps = this.accessTicks * footSlices * this.access.progress;
      if (this.access.done) this.access = undefined;
    }
  }

  drivingBudget(slice: number): number {
    if (this.access || this.exit) return 0;
    return Math.min(1, Math.max(0, slice + 1 - this.driveFrom));
  }

  drivingLimit(trip: GuidedTrip): number {
    return trip.totalSteps - this.exitTicks * footSlices;
  }

  dock(trip: GuidedTrip, slice: number, advanced: number): void {
    if (!this.exitBinding || this.exit || trip.progressSteps < this.drivingLimit(trip)) return;
    this.exit = new FootJourney(this.network, this.exitBinding, this.reverse, this.exitTicks, this.actor, "rest");
    const from = Math.min(1, (Math.max(slice, this.driveFrom) + advanced) / footSlices);
    if (from < 1) this.walk(this.exit, "egress", from);
    trip.progressSteps = trip.totalSteps;
  }

  progress(trip: GuidedTrip, fraction: number): number {
    for (let i = 0; i < this.segments.length; i++) {
      const s = this.segments[i];
      if (fraction < s.from || fraction > s.to) continue;
      const mix = s.to > s.from ? (fraction - s.from) / (s.to - s.from) : 1;
      const p = this.progressCurves[i](mix);
      return s.stage === "access" ? p * this.accessTicks / this.total : 1 - (1 - p) * this.exitTicks / this.total;
    }
    if (this.exit) return 1 - (1 - this.exit.progress) * this.exitTicks / this.total;
    if (this.access) return this.access.progress * this.accessTicks / this.total;
    return reported(trip);
  }

  beginTickCoarse(trip?: GuidedTrip): void {
    this.segments = [];
    this.progressCurves = [];
    this.driveFrom = 0;
    if (this.exit) {
      const t = this.exit.trip;
      t.progressSteps = Math.min(t.totalSteps, t.progressSteps + footSlices);
    } else if (this.access) {
      const t = this.access.trip;
      const before = t.progressSteps;
      t.progressSteps = Math.min(t.totalSteps, before + footSlices);
      const used = t.progressSteps - before;
      this.driveFrom = this.access.done ? used : footSlices;
      if (trip) trip.progressSteps = this.accessTicks * footSlices * this.access.progress;
      if (this.access.done) this.access = undefined;
    }
  }

  dockCoarse(trip: GuidedTrip): void {
    if (!this.exitBinding || this.exit || trip.progressSteps < this.drivingLimit(trip)) return;
    this.exit = new FootJourney(this.network, this.exitBinding, this.reverse, this.exitTicks, this.actor, "rest");
    trip.progressSteps = trip.totalSteps;
  }

  observeCoarse(state: TransitState, tick: number): void {
    delete state.footStage;
    delete state.footProgress;
    delete state.footSegments;
    setFoot(state);
    delete state.motion;
    const leg = this.access ?? this.exit;
    if (leg) {
      state.footStage = this.access ? "access" : "egress";
      state.footProgress = leg.progress;
      if (this.exit) state.arrivalTick = tick + Math.ceil(this.exit.remaining);
      else state.arrivalTick = Math.max(state.arrivalTick, tick + 1);
    }
  }

  activeLegs(): FootJourney[] {
    const out: FootJourney[] = [];
    if (this.access) out.push(this.access);
    if (this.exit) out.push(this.exit);
    return out;
  }

  release(): void {
    this.access?.release();
    this.exit?.release();
  }

  observe(state: TransitState, tick: number): void {
    delete state.footStage;
    delete state.footProgress;
    delete state.footSegments;
    const leg = this.access ?? this.exit;
    const pose = leg?.pose;
    const last = this.segments.at(-1);
    if (pose && last?.from === 0 && last.trail && last.trailTimes) {
      pose.trail = [...last.trail];
      pose.trailTimes = last.trailTimes.map(t => t * last.to);
      if (last.to < 1) {
        pose.trail.push(pose.at!);
        pose.trailTimes.push(1);
      }
    }
    setFoot(state, pose);
    if (leg) {
      state.footStage = this.access ? "access" : "egress";
      state.footProgress = leg.progress;
      if (this.exit) state.arrivalTick = tick + Math.ceil(this.exit.remaining);
      else state.arrivalTick = Math.max(state.arrivalTick, tick + 1);
    }
    if (this.segments.length) state.footSegments = this.segments;
  }
}

// A party collects the same vehicle. Each traveler has an independent path from their
// own seat, and the driver can leave only after everyone reaches the parked body.
export class PrivateFootParty {
  private readonly members: PrivateFoot[];
  private readonly byId = new Map<string,PrivateFoot>();
  constructor(network: NavigationWorld, binding: Binding, reverse: boolean, path: ClearanceCourse, duration: number, riders: readonly string[]) {
    const separate = network.feet || binding.access?.by_agent || binding.exit?.by_agent;
    this.members = (separate ? riders : riders.slice(0,1)).map(id => new PrivateFoot(network,binding,reverse,path,duration,id));
    for (const [i,id] of riders.entries()) this.byId.set(id,this.members[separate ? i : 0]);
  }
  get docked(): boolean { return this.members.some(m=>m.docked); }
  get finished(): boolean { return this.members.every(m=>m.finished); }
  get approaching(): boolean { return this.members.some(m=>m.approaching); }
  beginTick(trip?: GuidedTrip): void {
    if (!trip) { for (const m of this.members) m.beginTick(); return; }
    const before=trip.progressSteps;
    let allowed=Infinity, finished=before;
    for (const m of this.members) {
      trip.progressSteps=before;
      const approaching=m.approaching;
      m.beginTick(trip);
      if (m.approaching) allowed=Math.min(allowed,trip.progressSteps);
      else if (approaching) finished=Math.max(finished,trip.progressSteps);
    }
    trip.progressSteps=Number.isFinite(allowed) ? allowed : finished;
  }
  drivingBudget(slice: number): number { return Math.min(...this.members.map(m=>m.drivingBudget(slice))); }
  drivingLimit(trip: GuidedTrip): number { return this.members[0].drivingLimit(trip); }
  dock(trip: GuidedTrip, slice: number, advanced: number): void {
    for (const m of this.members) m.dock(trip,slice,advanced);
  }
  progress(trip: GuidedTrip, fraction: number): number {
    return Math.min(...this.members.map(m=>m.progress(trip,fraction)));
  }
  beginTickCoarse(trip?: GuidedTrip): void {
    if (!trip) { for (const m of this.members) m.beginTickCoarse(); return; }
    const before = trip.progressSteps;
    let allowed = Infinity, finished = before;
    for (const m of this.members) {
      trip.progressSteps = before;
      const approaching = m.approaching;
      m.beginTickCoarse(trip);
      if (m.approaching) allowed = Math.min(allowed, trip.progressSteps);
      else if (approaching) finished = Math.max(finished, trip.progressSteps);
    }
    trip.progressSteps = Number.isFinite(allowed) ? allowed : finished;
  }
  dockCoarse(trip: GuidedTrip): void {
    for (const m of this.members) m.dockCoarse(trip);
  }
  observeCoarse(state: TransitState, tick: number): void {
    this.byId.get(state.agent)?.observeCoarse(state, tick);
  }
  activeLegs(): FootJourney[] {
    return this.members.flatMap((m) => m.activeLegs());
  }
  release(): void {
    for (const m of this.members) m.release();
  }
  observe(state: TransitState, tick: number): void {
    this.byId.get(state.agent)?.observe(state,tick);
  }
}
