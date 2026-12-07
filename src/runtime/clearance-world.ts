import { fromStation, reverseCourse, reverseGates } from "../kernel/course.js";
import { CoarseMovement } from "./coarse-movement.js";
import { advanceCoarseBodies, enterCoarseClearance, syncCoarseBodyPoses, type CoarseBodyView, type CoarseJourneyView } from "./coarse-bodies.js";
import { FootJourney, footMotion, footSlices, setFoot } from "./foot-journey.js";
import { PrivateFootParty } from "./private-foot.js";
import { NavigationWorld } from "./navigation-world.js";
import { effectiveStopAt, guidance, refreshNavigation, reported, type GuidedTrip } from "./navigation-trip.js";
import type { NavigationGates } from "../schema/movement.js";
import { profileFilterKey, type ResolvedMovementProfile, type SimfileMovementProfile } from "../schema/profiles.js";
import { ScheduledServices } from "./scheduled-services.js";
import type { LinkedGroups } from "./linked-groups.js";
import type { BodyPose, BodySpec, ClearanceCourse, RouteClearance, ServiceSpec, NavigationSpec, WalkingCourse } from "../schema/movement.js";
import { courseSweep, overlaps, overlapsAny, poseOnCourse, samePose, sweptEnvelope, sweptEnvelopes, type Envelope } from "./clearance-geometry.js";
import { resolveRoadDeadlocks, stepRoadBackOff, type RoadBodyNode, type RoadDeadlockState } from "./clearance-deadlock.js";
import {
  applySharedNodeYielding, approachingBody, fromStallCourse,
  yieldingBodies, type Forecast, type YieldBodyView
} from "./profile-yield.js";
import { computeCrowdFlows, computeFlowSample } from "./tick-sample.js";
import type { BodySample, FlowSample, TransitState } from "./types.js";
import { WasmClearanceBridge } from "../wasm/clearance-bridge.js";
import { advanceBodiesViaWasm } from "../wasm/clearance-step.js";

const slicesPerTick = footSlices;
// A later leg a service vehicle may continue to, and the stop it ends at.
export interface OnwardLeg { to: string; path: ClearanceCourse; via: NavigationGates; ticks: number }
interface Journey extends GuidedTrip {
  foot?: PrivateFootParty; goals?: string[]; riders: readonly string[];
  departed: number; destination: string; motion: number[]; forecast?: Forecast;
}
interface Body {
  id: string; size: BodySpec["size"]; at: BodyPose; place?: string; journey?: Journey;
  profile?: string; yieldPriority: number; classes?: ReadonlySet<string>; altitude?: readonly [number, number];
  trail?: BodyPose[]; motion?: number[]; waiting: boolean; footprint: Envelope;
  heldAtStop?: boolean; skipped?: number; stall?: BodyPose; handoffDisplaced?: boolean; stalledTicks?: number; deadlock?: RoadDeadlockState;
}

export class ClearanceWorld {
  private readonly exiting = new Set<Journey>();
  readonly walks = new Map<FootJourney, readonly string[]>();
  readonly walkByActor = new Map<string, FootJourney>();
  private readonly bodies = new Map<string, Body>();
  private readonly reversed = new WeakMap<ClearanceCourse, ClearanceCourse>();

  readonly services?: ScheduledServices;
  readonly navigation?: NavigationWorld;
  readonly hasProfiles: boolean;
  readonly profileOf?: (actor: string) => ResolvedMovementProfile;
  groups?: LinkedGroups;
  coarseMovement?: CoarseMovement;
  private wasmBridge?: WasmClearanceBridge;
  private footprintsDirty = false;

  constructor(specs: Record<string, BodySpec>, lines?: Record<string, ServiceSpec>, navigation?: NavigationSpec,
    profiles?: Readonly<Record<string, SimfileMovementProfile>>, profileOf?: (actor: string) => ResolvedMovementProfile,
    wasmCore = false) {
    this.hasProfiles = profiles !== undefined && Object.keys(profiles).length > 0;
    this.profileOf = profileOf;
    if (wasmCore && Object.keys(specs).length > 0) this.wasmBridge = WasmClearanceBridge.create(slicesPerTick);
    const maxDiam = Object.values(profiles ?? {}).reduce((max, p) => {
      const d = p.size ? Math.max(p.size[0], p.size[1]) : 0;
      return navigation?.foot_spacing && d <= navigation.foot_spacing * 2.5 ? Math.max(max, d) : max;
    }, 0);
    if (navigation) this.navigation = new NavigationWorld(navigation, maxDiam);
    if (lines) this.services = new ScheduledServices(lines, specs, this.navigation);
    for (const [id, spec] of Object.entries(specs)) {
      const footprint = sweptEnvelope(spec.size, [spec.at]);
      for (const existing of this.bodies.values())
        if (overlaps(footprint, existing.footprint)) throw new Error("overlapping initial bodies " + id + " and " + existing.id);
      const prof = spec.profile ? profiles?.[spec.profile] : undefined;
      this.bodies.set(id, {
        id, ...spec, place: spec.service?.start ?? spec.place, at: [...spec.at], footprint, waiting: false,
        yieldPriority: prof?.yield_priority ?? 0,
        ...(prof?.classes && { classes: new Set(prof.classes) }),
        ...(prof?.altitude && { altitude: prof.altitude }),
        ...(spec.stall && { stall: [...spec.stall] as BodyPose })
      });
    }
  }

  depart(binding: RouteClearance, reverse: boolean, from: string, to: string, tick: number,
    duration: number, riders: readonly string[], onward: OnwardLeg[] = []): boolean {
    if ("blocked" in binding) return false;
    const body = this.bodies.get(binding.body);
    if (!body || body.journey || body.place !== from) return false;
    let path = binding.path;
    let via = binding.via;
    if (reverse) {
      let back = binding.reverse_path ?? this.reversed.get(path);
      if (!back) {
        back = reverseCourse(path);
        this.reversed.set(path, back);
      }
      path = back;
      via = binding.reverse_via ?? reverseGates(via);
    }
    // A body can only be collected where it was left, including its bay and orientation,
    // or from its own stall, from which it first pulls into the bay.
    let steps = slicesPerTick * duration;
    if (!samePose(body.at, poseOnCourse(path, 0), .012)) {
      const pullFrom = body.handoffDisplaced ? body.at : body.stall && samePose(body.at, body.stall, .012) ? body.stall : undefined;
      if (!pullFrom || (!body.handoffDisplaced && (binding.access || binding.exit))) return false;
      ({ path, via, steps } = fromStallCourse(pullFrom, path, via, steps, Boolean(this.navigation && (reverse ? binding.exit : binding.access))));
    }
    const filterKey = profileFilterKey(body.classes, body.altitude);
    const trip: Journey = { path, riders, destination: to, departed: tick, progressSteps: 0,
      totalSteps: steps, motion: [0],
      ...(filterKey !== "" && { filterKey, moverClasses: body.classes, altitude: body.altitude }) };
    if (this.navigation && (binding.access || binding.exit))
      trip.foot = new PrivateFootParty(this.navigation, binding, reverse, path, steps / slicesPerTick, riders);
    if (via && this.navigation) {
      trip.navigation = guidance(path, via, trip.totalSteps);
      if (onward.length) {
        trip.legs = [{ path, via, steps: trip.totalSteps },
          ...onward.map(leg => ({ path: leg.path, via: leg.via, steps: slicesPerTick * leg.ticks }))];
        trip.goals = [to, ...onward.map(leg => leg.to)];
      }
      if (!trip.foot?.approaching) refreshNavigation(trip, this.navigation, body.at);
      if (!riders.length && trip.stopAt === 0) {
        body.heldAtStop = true;
        body.waiting = true;
        return false;
      }
    }
    delete body.heldAtStop; delete body.skipped; delete body.handoffDisplaced;
    body.journey = trip;
    if (!trip.foot?.approaching) delete body.place;
    body.waiting = trip.stopAt === 0;
    return true;
  }

  // Move a body from the bay it stands in to its own stall, over one tick.
  park(id: string, tick: number): void {
    const body = this.bodies.get(id);
    if (!body?.stall || body.journey || samePose(body.at, body.stall, .012)) return;
    delete body.handoffDisplaced;
    body.journey = { path: [[0, ...body.at], [1, ...body.stall]], riders: [], destination: body.place!, departed: tick,
      progressSteps: 0, totalSteps: slicesPerTick, motion: [0] };
  }

  privateDeparture(body: string, state: TransitState, tick: number): void {
    this.bodies.get(body)?.journey?.foot?.observe(state, tick);
  }

  registerWalk(walk: FootJourney, riders: readonly string[]): void {
    this.walks.set(walk, riders);
    for (const id of riders) this.walkByActor.set(id, walk);
  }

  unregisterWalk(walk: FootJourney): void {
    this.coarseMovement?.untrackWalk(walk);
    const riders = this.walks.get(walk);
    this.walks.delete(walk);
    if (riders) for (const id of riders) if (this.walkByActor.get(id) === walk) this.walkByActor.delete(id);
  }

  trackCoarseWalk(walk: FootJourney, riders: readonly string[], tick: number, transit: Map<string, TransitState>): void {
    if (!this.navigation) return;
    (this.coarseMovement ??= new CoarseMovement(this.navigation)).trackWalk(walk, riders, tick, transit, (w) => this.unregisterWalk(w));
  }
  private serviceHooks(tick: number) {
    return {
      depart: (id: string, from: string, to: string, path: ClearanceCourse, duration: number, via?: NavigationGates, onward?: OnwardLeg[]) => this.depart({ body: id, path, via }, false, from, to, tick, duration, [], onward),
      skipped: (id: string) => this.bodies.get(id)!.skipped ?? 0,
      stalled: (id: string) => { const b = this.bodies.get(id)!; return !!b.stall && samePose(b.at, b.stall, .012); },
      park: (id: string) => this.park(id, tick)
    };
  }
  enterCoarse(tick: number, transit: Map<string, TransitState>): void {
    this.coarseMovement = enterCoarseClearance(this.navigation, this.coarseMovement, this.walks, this.bodies as Map<string, CoarseBodyView>, this.exiting as Set<CoarseJourneyView>, this.services, tick, transit, (w) => this.unregisterWalk(w));
  }
  advanceCoarse(tick: number, transit: Map<string, TransitState>, simTime?: number): void {
    this.coarseMovement?.advance(tick, transit, (w) => this.unregisterWalk(w));
    advanceCoarseBodies(this.bodies as Map<string, CoarseBodyView>, this.exiting as Set<CoarseJourneyView>, this.navigation, tick, transit);
    if (!this.services) return;
    const h = this.serviceHooks(tick);
    this.services.advanceCoarse(tick, transit, (id) => { const j = this.bodies.get(id)?.journey; return j ? j.progressSteps / Math.max(1, j.totalSteps) : 1; }, h.depart, h.skipped, h.stalled, simTime, h.park);
  }
  syncCoarse(tick: number, transit: Map<string, TransitState>): void { this.coarseMovement?.syncProgress(tick, transit); syncCoarseBodyPoses(this.bodies as Map<string, CoarseBodyView>); }
  bodiesForHandoff(): { bodies: ReadonlyMap<string, CoarseBodyView>; exiting: ReadonlySet<CoarseJourneyView> } { return { bodies: this.bodies as Map<string, CoarseBodyView>, exiting: this.exiting as Set<CoarseJourneyView> }; }

  startWalk(binding: WalkingCourse, reverse: boolean, ticks: number, riders: readonly string[]): Map<string, FootJourney> {
    const out = new Map<string, FootJourney>();
    const parties = this.navigation!.feet || binding.by_agent || this.hasProfiles || (this.groups && riders.length > 1) ? riders.map(id => [id]) : [riders];
    for (const party of parties) {
      const profile = this.hasProfiles ? this.profileOf?.(party[0]!) : undefined;
      const walk = new FootJourney(this.navigation!, binding, reverse, ticks, party[0], "rest", undefined, profile);
      this.registerWalk(walk, party);
      for (const id of party) out.set(id, walk);
    }
    return out;
  }

  private activeBodyViews(): YieldBodyView[] {
    const views: YieldBodyView[] = [];
    for (const body of this.bodies.values()) {
      if (!body.journey) continue;
      views.push({ id: body.id, profile: body.profile, yieldPriority: body.yieldPriority, at: body.at,
        size: body.size, departed: body.journey.departed, riders: body.journey.riders, trip: body.journey });
    }
    return views;
  }

  flows(transit: ReadonlyMap<string, TransitState>): FlowSample {
    return computeFlowSample(this.navigation, this.walkByActor, this.activeBodyViews(), transit);
  }

  crowdFlows(transit: ReadonlyMap<string, TransitState>, cohortOf: (actor: string) => string | undefined) {
    return computeCrowdFlows(this.walkByActor, transit, cohortOf);
  }

  bodyPose(id: string): BodyPose | undefined {
    return this.bodies.get(id)?.at;
  }

  // Reserve swept space for one slice at a time. Each later mover sees the space
  // occupied at the start plus everything already traversed in this slice.
  advance(tick: number, transit: Map<string, TransitState>, simTime?: number, presence?: Readonly<Record<string, string>>): void {
    const feet = this.navigation?.feet, crowd = this.navigation?.crowdDetail;
    if (this.navigation?.hasOpenings) {
      for (const walk of this.walks.keys()) walk.syncOpening(tick);
      this.services?.syncOpenings(tick);
    }
    if (this.hasProfiles && this.navigation) {
      applySharedNodeYielding(this.navigation, this.walks, this.activeBodyViews(), transit);
    }
    this.groups?.enforceCohesion(this.walkByActor, transit, tick);
    if (feet && crowd) {
      crowd.updateTick(presence ?? {}, transit, (actor) => feet.poseOf(actor), (id) => this.bodies.get(id)?.at);
      for (const walk of this.walks.keys()) walk.syncDetail();
      this.services?.syncDetail();
    }
    feet?.begin(tick);
    for (const trip of this.exiting) {
      const foot = trip.foot!;
      foot.beginTick();
      const motion = footMotion({ progressAt: fraction => foot.progress(trip, fraction) });
      for (const id of trip.riders) {
        const state = transit.get(id);
        if (!state) continue;
        state.motion = motion;
        state.progress = motion.at(-1)!;
        foot.observe(state, tick);
      }
      if (foot.finished) this.exiting.delete(trip);
    }
    for (const [walk, riders] of this.walks) {
      const interval = walk.advance(footSlices);
      const motion = footMotion(interval);
      for (const actor of riders) {
        const state = transit.get(actor)!;
        state.motion = motion;
        state.progress = walk.progress;
        state.arrivalTick = tick + Math.ceil(walk.remaining);
        setFoot(state, interval.pose);
      }
      if (walk.done) this.unregisterWalk(walk);
    }
    this.advanceBodies(tick, transit);
    if (this.services) {
      const h = this.serviceHooks(tick);
      this.services.advance(tick, transit, (id) => this.bodies.get(id)!.motion, h.depart, h.skipped, h.stalled, simTime, h.park);
    }
  }

  private advanceBodies(tick: number, transit: Map<string, TransitState>): void {
    const active: Body[] = [];
    for (const body of this.bodies.values()) {
      delete body.trail;
      delete body.motion;
      body.waiting = false;
      if (!body.journey) continue;
      const previous = body.journey.foot?.progress(body.journey, 1) ?? reported(body.journey);
      body.journey.foot?.beginTick(body.journey);
      const guidance = body.journey.navigation;
      if (!body.journey.foot?.approaching && guidance && this.navigation && guidance.version !== this.navigation.version) {
        delete body.journey.forecast;
        refreshNavigation(body.journey, this.navigation, body.at);
      }
      if (guidance && this.navigation?.hasOpenings) {
        body.journey.waitingStopAt = this.navigation.openingStopStep(guidance.via, body.journey.progressSteps, body.journey.totalSteps, tick, body.classes);
        delete body.journey.forecast;
      } else delete body.journey.waitingStopAt;
      active.push(body);
      body.trail = [body.at];
      body.journey.motion = [previous];
    }
    if (!active.length) return;
    const startSteps = new Map(active.map(b => [b.id, b.journey!.progressSteps]));
    if (this.wasmBridge && active.every(b => !b.journey!.foot)) {
      advanceBodiesViaWasm(this.wasmBridge, this.bodies.values(), active, tick, slicesPerTick);
      this.footprintsDirty = true;
    } else {
      if (this.footprintsDirty) {
        for (const body of this.bodies.values()) body.footprint = sweptEnvelope(body.size, [body.at]);
        this.footprintsDirty = false;
      }
      active.sort((a, b) => a.journey!.departed - b.journey!.departed || (a.id < b.id ? -1 : 1));
      const deadlockNodes: RoadBodyNode[] = active.map(b => {
        const trip = b.journey!, stop = effectiveStopAt(trip);
        const canDrive = !trip.foot?.approaching && !trip.foot?.docked && (stop === undefined || trip.progressSteps < stop);
        return { id: b.id, footprint: b.footprint, stalledTicks: b.stalledTicks, deadlock: b.deadlock, canDrive, nextSwept: canDrive ? approachingBody(b).next : undefined };
      });
      resolveRoadDeadlocks(deadlockNodes, yieldingBodies(active, 0).waiters, tick);
      for (let i = 0; i < active.length; i++) active[i].deadlock = deadlockNodes[i].deadlock;
      const rank = (b: Body) => b.deadlock?.role === "winner" ? 0 : b.deadlock?.role === "loser" ? 2 : 1;
      active.sort((a, b) => rank(a) - rank(b) || a.journey!.departed - b.journey!.departed || (a.id < b.id ? -1 : 1));
      const occupied = new Map<string, readonly Envelope[]>();
      for (let slice = 0; slice < slicesPerTick; slice++) {
        for (const body of this.bodies.values()) occupied.set(body.id, [body.footprint]);
        const { held: yieldToTraffic } = yieldingBodies(active, slice);
        for (const body of active) {
          const trip = body.journey!;
          const budget = trip.foot?.drivingBudget(slice) ?? 1;
          if (budget <= 0) {
            trip.motion.push(trip.foot!.progress(trip, (slice + 1) / slicesPerTick));
            body.trail!.push(body.at);
            continue;
          }
          const before = trip.progressSteps;
          if (body.deadlock?.role === "loser") {
            body.waiting = true;
            const backed = stepRoadBackOff(body.id, body.size, body.at, trip.path, before, trip.totalSteps, budget, occupied);
            if (backed) {
              body.at = backed.at; body.footprint = backed.footprint; trip.progressSteps = backed.progressSteps; delete trip.forecast;
            }
            trip.motion.push(trip.foot?.progress(trip, (slice + 1) / slicesPerTick) ?? reported(trip));
            body.trail!.push(body.at);
            continue;
          }
          const progress = before / trip.totalSteps;
          const limit = trip.foot?.drivingLimit(trip) ?? trip.totalSteps;
          const stop = effectiveStopAt(trip);
          const boundary = Math.min(stop ?? trip.totalSteps, limit);
          const step = trip.foot && before + budget >= boundary - 1e-10 ? boundary : Math.min(boundary, before + budget);
          const next = step / trip.totalSteps;
          // The exact dock pose survives fractional timestamps and becomes the next departure.
          const docking = !!trip.foot && step === limit;
          const to = docking ? fromStation(trip.path.at(-1)!) : poseOnCourse(trip.path, next);
          const poses = courseSweep(trip.path, progress, next, body.at, to);
          body.waiting = yieldToTraffic.has(body) || (stop !== undefined && step <= trip.progressSteps);
          const exactDock = docking && to.some((value, axis) => value !== body.at[axis]);
          if (!body.waiting && (poses.length > 2 || exactDock || !samePose(body.at, to))) {
            const swept = sweptEnvelopes(body.size, poses);
            const squeezePartners = body.deadlock?.role === "winner" && body.deadlock.squeeze ? body.deadlock.partners : undefined;
            for (const [other, space] of occupied) {
              if (other === body.id || squeezePartners?.has(other) || !overlapsAny(swept, space)) continue;
              const otherBody = this.bodies.get(other);
              if (otherBody && overlapsAny([body.footprint], space) &&
                Math.hypot(to[0] - otherBody.at[0], to[2] - otherBody.at[2]) > Math.hypot(body.at[0] - otherBody.at[0], body.at[2] - otherBody.at[2]) + 1e-6) continue;
              body.waiting = true; break;
            }
            if (!body.waiting) {
              delete body.place;
              body.at = to;
              body.footprint = sweptEnvelope(body.size, [to]);
              occupied.set(body.id, swept);
            }
          }
          if (!body.waiting) {
            trip.progressSteps = step;
            trip.foot?.dock(trip, slice, step - before);
          }
          trip.motion.push(trip.foot?.progress(trip, (slice + 1) / slicesPerTick) ?? reported(trip));
          body.trail!.push(body.at);
        }
      }
    }
    for (const body of active) {
      const trip = body.journey!, remaining = trip.totalSteps - trip.progressSteps;
      body.motion = trip.motion;
      for (const id of trip.riders) {
        const travel = transit.get(id);
        if (travel) {
          travel.progress = trip.motion.at(-1)!;
          travel.motion = trip.motion;
          travel.arrivalTick = tick + Math.ceil(remaining / slicesPerTick);
          trip.foot?.observe(travel, tick);
        }
      }
      if (!remaining) {
        body.place = trip.goals?.[trip.skipped ?? 0] ?? trip.destination;
        if (trip.skipped) body.skipped = trip.skipped;
        delete body.journey;
        delete body.stalledTicks;
        delete body.deadlock;
        if (trip.foot?.docked && !trip.foot.finished) this.exiting.add(trip);
      } else {
        const moved = trip.progressSteps > startSteps.get(body.id)!;
        const stop = effectiveStopAt(trip);
        const closureBlocked = stop !== undefined && trip.progressSteps >= stop;
        const driving = !trip.foot?.approaching && !trip.foot?.docked && !closureBlocked;
        if (moved) body.stalledTicks = 0;
        else if (driving) body.stalledTicks = (body.stalledTicks ?? 0) + 1;
      }
      if (body.trail && body.trail.every(at => at === body.trail![0])) delete body.trail;
    }
  }

  sample(): BodySample[] {
    return Array.from(this.bodies.values(), body => {
      const service = this.services?.sample(body.id);
      const trip = body.journey;
      const blocked = body.heldAtStop || (trip?.stopAt !== undefined && trip.progressSteps >= trip.stopAt);
      const waitingSignal = !blocked && trip?.waitingStopAt !== undefined && trip.progressSteps >= trip.waitingStopAt - 1e-10;
      const navigation = blocked ? "blocked" : waitingSignal ? "waiting" : trip?.navigation?.detour ? "detour" : undefined;
      const skipping = trip?.skipped && trip.goals ? { nextStop: trip.goals[trip.skipped], skipping: trip.goals.slice(0, trip.skipped) } : undefined;
      return { id: body.id, ...(navigation && { navigation }), ...(body.profile && { profile: body.profile }), at: [...body.at], ...(!service && body.place && { place: body.place }), ...service, ...skipping,
        ...(body.waiting && { waiting: true }), ...(body.trail && { trail: body.trail.map(at => [...at] as BodyPose) }) };
    });
  }
}
