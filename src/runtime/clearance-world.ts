import type { BodyPose, BodySpec, ClearanceCourse, RouteClearance } from "../schema/movement.js";
import { courseSweep, overlaps, poseOnCourse, samePose, sweptEnvelope, type Envelope } from "./clearance-geometry.js";
import type { BodySample, TransitState } from "./types.js";

const slicesPerTick = 48;
interface Journey {
  progressSteps: number;
  totalSteps: number;
  path: ClearanceCourse;
  riders: readonly string[];
  departed: number;
  destination: string;
  motion: number[];
}
interface Body {
  id: string;
  size: BodySpec["size"];
  at: BodyPose;
  place?: string;
  journey?: Journey;
  trail?: BodyPose[];
  waiting: boolean;
  footprint: Envelope;
}

export class ClearanceWorld {
  private readonly bodies = new Map<string, Body>();
  private readonly reversed = new WeakMap<ClearanceCourse, ClearanceCourse>();

  constructor(specs: Record<string, BodySpec>) {
    for (const [id, spec] of Object.entries(specs)) {
      const footprint = sweptEnvelope(spec.size, [spec.at]);
      for (const existing of this.bodies.values())
        if (overlaps(footprint, existing.footprint)) throw new Error("overlapping initial bodies " + id + " and " + existing.id);
      this.bodies.set(id, { id, ...spec, at: [...spec.at], footprint, waiting: false });
    }
  }

  depart(binding: RouteClearance, reverse: boolean, from: string, to: string, tick: number,
    duration: number, riders: readonly string[]): boolean {
    if ("blocked" in binding) return false;
    const body = this.bodies.get(binding.body);
    if (!body || body.journey || body.place !== from) return false;
    let path = binding.path;
    if (reverse) {
      let back = binding.reverse_path ?? this.reversed.get(path);
      if (!back) {
        back = [...path].reverse().map(([p, x, y, z, heading]) => [1 - p, x, y, z, heading]);
        this.reversed.set(path, back);
      }
      path = back;
    }
    // A body can only be collected where it was left, including its bay and orientation.
    if (!samePose(body.at, poseOnCourse(path, 0), .012)) return false;
    body.journey = { path, riders, destination: to, departed: tick, progressSteps: 0,
      totalSteps: slicesPerTick * duration, motion: [0] };
    delete body.place;
    body.waiting = false;
    return true;
  }

  // Reserve swept space for one slice at a time. Each later mover sees the space
  // occupied at the start plus everything already traversed in this slice.
  advance(tick: number, transit: Map<string, TransitState>): void {
    const active: Body[] = [];
    for (const body of this.bodies.values()) {
      delete body.trail;
      body.waiting = false;
      if (!body.journey) continue;
      active.push(body);
      body.trail = [body.at];
      body.journey.motion = [body.journey.progressSteps / body.journey.totalSteps];
    }
    if (!active.length) return;
    active.sort((a, b) => a.journey!.departed - b.journey!.departed || (a.id < b.id ? -1 : 1));
    const occupied = new Map<string, Envelope>();
    for (let slice = 0; slice < slicesPerTick; slice++) {
      for (const body of this.bodies.values()) occupied.set(body.id, body.footprint);
      for (const body of active) {
        const trip = body.journey!;
        const progress = trip.progressSteps / trip.totalSteps;
        const step = Math.min(trip.totalSteps, trip.progressSteps + 1), next = step / trip.totalSteps;
        const to = poseOnCourse(trip.path, next);
        const poses = courseSweep(trip.path, progress, next, body.at, to);
        body.waiting = false;
        if (poses.length > 2 || !samePose(body.at, to)) {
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
        trip.motion.push(trip.progressSteps / trip.totalSteps);
        body.trail!.push(body.at);
      }
    }
    for (const body of active) {
      const trip = body.journey!, remaining = trip.totalSteps - trip.progressSteps;
      for (const id of trip.riders) {
        const travel = transit.get(id);
        if (travel) {
          travel.progress = trip.progressSteps / trip.totalSteps;
          travel.motion = trip.motion;
          travel.arrivalTick = tick + Math.ceil(remaining / slicesPerTick);
        }
      }
      if (!remaining) { body.place = trip.destination; delete body.journey; }
      if (body.trail!.every(at => at === body.trail![0])) delete body.trail;
    }
  }

  sample(): BodySample[] {
    return Array.from(this.bodies.values(), body => ({
      id: body.id, at: [...body.at], ...(body.place && { place: body.place }),
      ...(body.waiting && { waiting: true }),
      ...(body.trail && { trail: body.trail.map(at => [...at] as BodyPose) })
    }));
  }
}
