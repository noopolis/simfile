import { fromStation, reverseCourse, reverseGates } from "../kernel/course.js";
import { FootJourney, footMotion, footSlices, setFoot } from "./foot-journey.js";
import { PrivateFootParty } from "./private-foot.js";
import { NavigationWorld } from "./navigation-world.js";
import { guidance, refreshNavigation, reported, type GuidedTrip } from "./navigation-trip.js";
import type { NavigationGates } from "../schema/movement.js";
import { ScheduledServices } from "./scheduled-services.js";
import type { BodyPose, BodySpec, ClearanceCourse, RouteClearance, ServiceSpec, NavigationSpec, WalkingCourse } from "../schema/movement.js";
import { courseHorizon, courseSweep, overlaps, overlapsAny, poseOnCourse, samePose, sweptEnvelope, sweptEnvelopes, type Envelope } from "./clearance-geometry.js";
import { resolveRoadDeadlocks, stepRoadBackOff, type RoadBodyNode, type RoadDeadlockState } from "./clearance-deadlock.js";
import type { BodySample, TransitState } from "./types.js";

const slicesPerTick = footSlices;
// A later leg a service vehicle may continue to, and the stop it ends at.
export interface OnwardLeg { to: string; path: ClearanceCourse; via: NavigationGates; ticks: number }
interface Journey extends GuidedTrip {
  foot?: PrivateFootParty; goals?: string[]; riders: readonly string[];
  departed: number; destination: string; motion: number[]; forecast?: Forecast;
}
interface Passage { space: Envelope; heading: number }
interface Forecast { step: number; segments: Passage[]; next?: Envelope[] }
interface Body {
  id: string; size: BodySpec["size"]; at: BodyPose; place?: string; journey?: Journey;
  trail?: BodyPose[]; motion?: number[]; waiting: boolean; footprint: Envelope;
  heldAtStop?: boolean; skipped?: number; stall?: BodyPose; stalledTicks?: number; deadlock?: RoadDeadlockState;
}

// A body parked in its stall first pulls into the start of the path, over one tick.
function fromStall(stall: BodyPose, path: ClearanceCourse, via: NavigationGates | undefined, steps: number) {
  const share = slicesPerTick / (steps + slicesPerTick);
  const scale = (p: number) => share + (1 - share) * p;
  return {
    path: [[0, ...stall], ...path.map(([p, ...pose]) => [scale(p), ...pose])] as ClearanceCourse,
    via: via?.map(([p, node]) => [scale(p), node]) as NavigationGates | undefined,
    steps: steps + slicesPerTick
  };
}

function approaching(body: Body): Forecast {
  const trip = body.journey!;
  if (trip.foot?.approaching || trip.foot?.docked) return { step: trip.progressSteps, segments: [] };
  if (trip.forecast?.step === trip.progressSteps) return trip.forecast;
  const segments: Passage[] = [];
  const span = Math.max(body.size[0], body.size[1]), start = trip.progressSteps / trip.totalSteps;
  const horizon = Math.min((trip.stopAt ?? trip.totalSteps) / trip.totalSteps, courseHorizon(trip.path, start, body.at, 2 * span));
  const ahead = horizon > start ? Math.ceil(horizon * trip.totalSteps) - trip.progressSteps : 0;
  // Long-duration routes need the same short corridor as fast ones. Retain all geometric knots.
  const count = Math.min(32, Math.ceil(ahead));
  let previous = body.at, section = 0, poses = [body.at], previousProgress = start;
  for (let i = 1; i <= count; i++) {
    const progress = Math.min(trip.stopAt ?? trip.totalSteps, trip.progressSteps + Math.ceil(ahead * i / count)) / trip.totalSteps;
    const end = poseOnCourse(trip.path, progress);
    const sweep = courseSweep(trip.path, previousProgress, progress, previous, end);
    for (let j = 1; j < sweep.length; j++) poses.push(sweep[j]);
    section += Math.hypot(end[0] - previous[0], end[1] - previous[1], end[2] - previous[2]);
    if (section >= span / 2 || i === count) {
      segments.push({ space: sweptEnvelope(body.size, poses), heading: end[3] });
      poses = [end];
      section = 0;
    }
    previous = end;
    previousProgress = progress;
  }
  const end = Math.min(trip.stopAt ?? trip.totalSteps, trip.progressSteps + 1) / trip.totalSteps;
  const next = segments.length ? sweptEnvelopes(body.size, courseSweep(trip.path, start, end, body.at, poseOnCourse(trip.path, end))) : undefined;
  trip.forecast = { step: trip.progressSteps, segments, next };
  return trip.forecast;
}

function inLaneAhead(from: Body, other: Body): boolean {
  const dx = other.at[0] - from.at[0], dz = other.at[2] - from.at[2];
  const x = Math.cos(from.at[3]), z = Math.sin(from.at[3]);
  const yaw = other.at[3] - from.at[3];
  const across = Math.abs(Math.cos(yaw)) * other.size[1] + Math.abs(Math.sin(yaw)) * other.size[0];
  return dx * x + dz * z > 0 && Math.abs(dz * x - dx * z) < (from.size[1] + across) / 2;
}

function yieldingBodies(active: readonly Body[], slice: number): { held: Set<Body>; waiters: Map<string, Set<string>> } {
  const held = new Set<Body>();
  const waiters = new Map<string, Set<string>>();
  const addWait = (waiter: Body, blocker: Body) => {
    let set = waiters.get(waiter.id);
    if (!set) { set = new Set(); waiters.set(waiter.id, set); }
    set.add(blocker.id);
  };
  if (active.length < 2) return { held, waiters };
  for (const body of active) if (body.deadlock?.role === "loser") held.add(body);
  const passages = active.map(body => body.journey!.foot?.drivingBudget(slice) === 0
    ? { step: body.journey!.progressSteps, segments: [], next: undefined } : approaching(body));
  for (let i = 0; i < active.length; i++) {
    const first = active[i], a = passages[i].segments;
    if (held.has(first) || !a.length) continue;
    for (let j = i + 1; j < active.length; j++) {
      const second = active[j], b = passages[j].segments;
      if (held.has(second) || !b.length) continue;
      // Following bodies use ordinary occupied space. Reserve only a conflicting crossing or turn.
      const crossing = a.some(p => b.some(q => Math.cos(p.heading - q.heading) < .92 && overlaps(p.space, q.space)));
      if (!crossing) continue;
      if (first.deadlock?.role === "winner" && first.deadlock.partners.has(second.id)) { held.add(second); addWait(second, first); continue; }
      if (second.deadlock?.role === "winner" && second.deadlock.partners.has(first.id)) { held.add(first); addWait(first, second); break; }
      const secondInside = a.some(p => overlaps(p.space, second.footprint));
      const firstInside = b.some(q => overlaps(q.space, first.footprint));
      if (secondInside && firstInside) {
        // A follower must leave the turning space open until the leading body clears its lane.
        const followsSecond = inLaneAhead(first, second), followsFirst = inLaneAhead(second, first);
        if (followsSecond && !followsFirst) { held.add(first); addWait(first, second); break; }
        if (followsFirst && !followsSecond) { held.add(second); addWait(second, first); continue; }
      }
      // Give a body already in the crossing room to exit. Otherwise keep the stable departure order.
      if (secondInside && !firstInside) {
        if (b.some(q => passages[i].next!.some(s => overlaps(q.space, s)))) { held.add(first); addWait(first, second); break; }
      } else if (a.some(p => passages[j].next!.some(s => overlaps(p.space, s)))) { held.add(second); addWait(second, first); }
    }
  }
  return { held, waiters };
}

export class ClearanceWorld {
  private readonly exiting = new Set<Journey>();
  readonly walks = new Map<FootJourney, readonly string[]>();
  private readonly bodies = new Map<string, Body>();
  private readonly reversed = new WeakMap<ClearanceCourse, ClearanceCourse>();

  readonly services?: ScheduledServices;
  readonly navigation?: NavigationWorld;

  constructor(specs: Record<string, BodySpec>, lines?: Record<string, ServiceSpec>, navigation?: NavigationSpec) {
    if (navigation) this.navigation = new NavigationWorld(navigation);
    if (lines) this.services = new ScheduledServices(lines, specs, this.navigation);
    for (const [id, spec] of Object.entries(specs)) {
      const footprint = sweptEnvelope(spec.size, [spec.at]);
      for (const existing of this.bodies.values())
        if (overlaps(footprint, existing.footprint)) throw new Error("overlapping initial bodies " + id + " and " + existing.id);
      this.bodies.set(id, { id, ...spec, place: spec.service?.start ?? spec.place, at: [...spec.at], footprint, waiting: false,
        ...(spec.stall && { stall: [...spec.stall] as BodyPose }) });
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
      if (!body.stall || !samePose(body.at, body.stall, .012) || binding.access || binding.exit) return false;
      ({ path, via, steps } = fromStall(body.stall, path, via, steps));
    }
    const trip: Journey = { path, riders, destination: to, departed: tick, progressSteps: 0,
      totalSteps: steps, motion: [0] };
    if (this.navigation && (binding.access || binding.exit))
      trip.foot = new PrivateFootParty(this.navigation, binding, reverse, path, duration, riders);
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
    delete body.heldAtStop;
    delete body.skipped;
    body.journey = trip;
    if (!trip.foot?.approaching) delete body.place;
    body.waiting = trip.stopAt === 0;
    return true;
  }

  // Move a body from the bay it stands in to its own stall, over one tick.
  park(id: string, tick: number): void {
    const body = this.bodies.get(id);
    if (!body?.stall || body.journey || samePose(body.at, body.stall, .012)) return;
    body.journey = { path: [[0, ...body.at], [1, ...body.stall]], riders: [], destination: body.place!, departed: tick,
      progressSteps: 0, totalSteps: slicesPerTick, motion: [0] };
  }

  privateDeparture(body: string, state: TransitState, tick: number): void {
    this.bodies.get(body)?.journey?.foot?.observe(state, tick);
  }

  startWalk(binding: WalkingCourse, reverse: boolean, ticks: number, riders: readonly string[]): Map<string, FootJourney> {
    const out = new Map<string, FootJourney>();
    const parties = this.navigation!.feet || binding.by_agent ? riders.map(id => [id]) : [riders];
    for (const party of parties) {
      const walk = new FootJourney(this.navigation!, binding, reverse, ticks, party[0], "rest");
      this.walks.set(walk, party);
      for (const id of party) out.set(id, walk);
    }
    return out;
  }

  bodyPose(id: string): BodyPose | undefined {
    return this.bodies.get(id)?.at;
  }

  // Reserve swept space for one slice at a time. Each later mover sees the space
  // occupied at the start plus everything already traversed in this slice.
  advance(tick: number, transit: Map<string, TransitState>, simTime?: number, presence?: Readonly<Record<string, string>>): void {
    const feet = this.navigation?.feet, crowd = this.navigation?.crowdDetail;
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
      if (walk.done) this.walks.delete(walk);
    }
    this.advanceBodies(tick, transit);
    this.services?.advance(tick, transit, id => this.bodies.get(id)!.motion,
      (id, from, to, path, duration, via, onward) => this.depart({ body: id, path, via }, false, from, to, tick, duration, [], onward),
      id => this.bodies.get(id)!.skipped ?? 0,
      id => { const body = this.bodies.get(id)!; return !!body.stall && samePose(body.at, body.stall, .012); },
      simTime, id => this.park(id, tick));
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
      active.push(body);
      body.trail = [body.at];
      body.journey.motion = [previous];
    }
    if (!active.length) return;
    const startSteps = new Map(active.map(b => [b.id, b.journey!.progressSteps]));
    active.sort((a, b) => a.journey!.departed - b.journey!.departed || (a.id < b.id ? -1 : 1));
    const deadlockNodes: RoadBodyNode[] = active.map(b => {
      const trip = b.journey!, canDrive = !trip.foot?.approaching && !trip.foot?.docked && (trip.stopAt === undefined || trip.progressSteps < trip.stopAt);
      return { id: b.id, footprint: b.footprint, stalledTicks: b.stalledTicks, deadlock: b.deadlock, canDrive, nextSwept: canDrive ? approaching(b).next : undefined };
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
        const boundary = Math.min(trip.stopAt ?? trip.totalSteps, limit);
        const step = trip.foot && before + budget >= boundary - 1e-10 ? boundary : Math.min(boundary, before + budget);
        const next = step / trip.totalSteps;
        // The exact dock pose survives fractional timestamps and becomes the next departure.
        const docking = !!trip.foot && step === limit;
        const to = docking ? fromStation(trip.path.at(-1)!) : poseOnCourse(trip.path, next);
        const poses = courseSweep(trip.path, progress, next, body.at, to);
        body.waiting = yieldToTraffic.has(body) || (trip.stopAt !== undefined && step <= trip.progressSteps);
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
        const closureBlocked = trip.stopAt !== undefined && trip.progressSteps >= trip.stopAt;
        const driving = !trip.foot?.approaching && !trip.foot?.docked && !closureBlocked;
        if (moved) body.stalledTicks = 0;
        else if (driving) body.stalledTicks = (body.stalledTicks ?? 0) + 1;
      }
      if (body.trail!.every(at => at === body.trail![0])) delete body.trail;
    }
  }

  sample(): BodySample[] {
    return Array.from(this.bodies.values(), body => {
      const service = this.services?.sample(body.id);
      const trip = body.journey;
      const blocked = body.heldAtStop || (trip?.stopAt !== undefined && trip.progressSteps >= trip.stopAt);
      const navigation = blocked ? "blocked" : trip?.navigation?.detour ? "detour" : undefined;
      // A closure that cuts off the next stop sends the run on to a later one.
      const skipping = trip?.skipped && trip.goals ? { nextStop: trip.goals[trip.skipped], skipping: trip.goals.slice(0, trip.skipped) } : undefined;
      return { id: body.id, ...(navigation && { navigation }), at: [...body.at], ...(!service && body.place && { place: body.place }), ...service, ...skipping,
        ...(body.waiting && { waiting: true }), ...(body.trail && { trail: body.trail.map(at => [...at] as BodyPose) }) };
    });
  }
}
