import { reverseCourse, reverseGates } from "../kernel/course.js";
import { NavigationWorld } from "./navigation-world.js";
import { guidance, refreshNavigation, reported, type GuidedTrip } from "./navigation-trip.js";
import { ScheduledServices } from "./scheduled-services.js";
import type { BodyPose, BodySpec, ClearanceCourse, RouteClearance, ServiceSpec, NavigationSpec } from "../schema/movement.js";
import { courseHorizon, courseSweep, overlaps, poseOnCourse, samePose, sweptEnvelope, type Envelope } from "./clearance-geometry.js";
import type { BodySample, TransitState } from "./types.js";

const slicesPerTick = 48;
interface Journey extends GuidedTrip {
  riders: readonly string[];
  departed: number;
  destination: string;
  motion: number[];
  forecast?: Forecast;
}
interface Passage { space: Envelope; heading: number }
interface Forecast { step: number; segments: Passage[]; next?: Envelope }
interface Body {
  id: string;
  size: BodySpec["size"];
  at: BodyPose;
  place?: string;
  journey?: Journey;
  trail?: BodyPose[];
  motion?: number[];
  waiting: boolean;
  footprint: Envelope;
  heldAtStop?: boolean;
}

function approaching(body: Body): Forecast {
  const trip = body.journey!;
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
  const next = segments.length ? sweptEnvelope(body.size, courseSweep(trip.path, start, end, body.at, poseOnCourse(trip.path, end))) : undefined;
  trip.forecast = { step: trip.progressSteps, segments, next };
  return trip.forecast;
}

function yieldingBodies(active: readonly Body[]): Set<Body> {
  const held = new Set<Body>();
  if (active.length < 2) return held;
  const passages = active.map(approaching);
  for (let i = 0; i < active.length; i++) {
    const first = active[i], a = passages[i].segments;
    if (held.has(first) || !a.length) continue;
    for (let j = i + 1; j < active.length; j++) {
      const second = active[j], b = passages[j].segments;
      if (held.has(second) || !b.length) continue;
      // Following bodies use ordinary occupied space. Reserve only a conflicting crossing or turn.
      const crossing = a.some(p => b.some(q => Math.cos(p.heading - q.heading) < .92 && overlaps(p.space, q.space)));
      if (!crossing) continue;
      const secondInside = a.some(p => overlaps(p.space, second.footprint));
      const firstInside = b.some(q => overlaps(q.space, first.footprint));
      // Give a body already in the crossing room to exit. Otherwise keep the stable departure order.
      if (secondInside && !firstInside) {
        if (b.some(q => overlaps(q.space, passages[i].next!))) {
          held.add(first);
          break;
        }
      } else if (a.some(p => overlaps(p.space, passages[j].next!))) {
        held.add(second);
      }
    }
  }
  return held;
}

export class ClearanceWorld {
  private readonly bodies = new Map<string, Body>();
  private readonly reversed = new WeakMap<ClearanceCourse, ClearanceCourse>();

  readonly services?: ScheduledServices;
  readonly navigation?: NavigationWorld;

  constructor(specs: Record<string, BodySpec>, lines?: Record<string, ServiceSpec>, navigation?: NavigationSpec) {
    if (navigation) this.navigation = new NavigationWorld(navigation);
    if (lines) this.services = new ScheduledServices(lines, specs);
    for (const [id, spec] of Object.entries(specs)) {
      const footprint = sweptEnvelope(spec.size, [spec.at]);
      for (const existing of this.bodies.values())
        if (overlaps(footprint, existing.footprint)) throw new Error("overlapping initial bodies " + id + " and " + existing.id);
      this.bodies.set(id, { id, ...spec, place: spec.service?.start ?? spec.place, at: [...spec.at], footprint, waiting: false });
    }
  }

  depart(binding: RouteClearance, reverse: boolean, from: string, to: string, tick: number,
    duration: number, riders: readonly string[]): boolean {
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
    // A body can only be collected where it was left, including its bay and orientation.
    if (!samePose(body.at, poseOnCourse(path, 0), .012)) return false;
    const trip: Journey = { path, riders, destination: to, departed: tick, progressSteps: 0,
      totalSteps: slicesPerTick * duration, motion: [0] };
    if (via && this.navigation) {
      trip.navigation = guidance(path, via, trip.totalSteps);
      refreshNavigation(trip, this.navigation, body.at);
      if (!riders.length && trip.stopAt === 0) {
        body.heldAtStop = true;
        body.waiting = true;
        return false;
      }
    }
    delete body.heldAtStop;
    body.journey = trip;
    delete body.place;
    body.waiting = trip.stopAt === 0;
    return true;
  }

  // Reserve swept space for one slice at a time. Each later mover sees the space
  // occupied at the start plus everything already traversed in this slice.
  advance(tick: number, transit: Map<string, TransitState>): void {
    this.advanceBodies(tick, transit);
    this.services?.advance(tick, transit, id => this.bodies.get(id)!.motion,
      (id, from, to, path, duration, via) => this.depart({ body: id, path, via }, false, from, to, tick, duration, []));
  }

  private advanceBodies(tick: number, transit: Map<string, TransitState>): void {
    const active: Body[] = [];
    for (const body of this.bodies.values()) {
      delete body.trail;
      delete body.motion;
      body.waiting = false;
      if (!body.journey) continue;
      const guidance = body.journey.navigation;
      if (guidance && this.navigation && guidance.version !== this.navigation.version) {
        delete body.journey.forecast;
        refreshNavigation(body.journey, this.navigation, body.at);
      }
      active.push(body);
      body.trail = [body.at];
      body.journey.motion = [reported(body.journey)];
    }
    if (!active.length) return;
    active.sort((a, b) => a.journey!.departed - b.journey!.departed || (a.id < b.id ? -1 : 1));
    const occupied = new Map<string, Envelope>();
    for (let slice = 0; slice < slicesPerTick; slice++) {
      for (const body of this.bodies.values()) occupied.set(body.id, body.footprint);
      const yieldToTraffic = yieldingBodies(active);
      for (const body of active) {
        const trip = body.journey!;
        const progress = trip.progressSteps / trip.totalSteps;
        const step = Math.min(trip.stopAt ?? trip.totalSteps, trip.progressSteps + 1), next = step / trip.totalSteps;
        const to = poseOnCourse(trip.path, next);
        const poses = courseSweep(trip.path, progress, next, body.at, to);
        body.waiting = yieldToTraffic.has(body) || (trip.stopAt !== undefined && step <= trip.progressSteps);
        if (!body.waiting && (poses.length > 2 || !samePose(body.at, to))) {
          const swept = sweptEnvelope(body.size, poses);
          for (const [other, space] of occupied) {
            if (other !== body.id && overlaps(swept, space)) { body.waiting = true; break; }
          }
          if (!body.waiting) {
            body.at = to;
            body.footprint = sweptEnvelope(body.size, [to]);
            occupied.set(body.id, swept);
          }
        }
        if (!body.waiting) trip.progressSteps = step;
        trip.motion.push(reported(trip));
        body.trail!.push(body.at);
      }
    }
    for (const body of active) {
      const trip = body.journey!, remaining = trip.totalSteps - trip.progressSteps;
      body.motion = trip.motion;
      for (const id of trip.riders) {
        const travel = transit.get(id);
        if (travel) {
          travel.progress = reported(trip);
          travel.motion = trip.motion;
          travel.arrivalTick = tick + Math.ceil(remaining / slicesPerTick);
        }
      }
      if (!remaining) { body.place = trip.destination; delete body.journey; }
      if (body.trail!.every(at => at === body.trail![0])) delete body.trail;
    }
  }

  sample(): BodySample[] {
    return Array.from(this.bodies.values(), body => {
      const service = this.services?.sample(body.id);
      const trip = body.journey;
      const blocked = body.heldAtStop || (trip?.stopAt !== undefined && trip.progressSteps >= trip.stopAt);
      const navigation = blocked ? "blocked" : trip?.navigation?.detour ? "detour" : undefined;
      return { id: body.id, ...(navigation && { navigation }), at: [...body.at], ...(!service && body.place && { place: body.place }), ...service,
        ...(body.waiting && { waiting: true }), ...(body.trail && { trail: body.trail.map(at => [...at] as BodyPose) }) };
    });
  }
}
