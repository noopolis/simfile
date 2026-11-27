import { angle, fromStation, poseOnCourse, reverseGates, upperBound } from "../kernel/course.js";
import type { BodyPose, ClearanceCourse, NavigationGates, WalkingCourse } from "../schema/movement.js";
import { guidance, refreshNavigation, reported, type GuidedTrip } from "./navigation-trip.js";
import type { NavigationWorld } from "./navigation-world.js";
import type { FootPose, TransitState } from "./types.js";

export const footSlices = 48;
const epsilon = 1e-10;

// Quantization gives both native and web engines the same published heading at corners.
function facing(path: ClearanceCourse, index: number, from: BodyPose): number {
  for (let i = index; i < path.length; i++) {
    const dx = path[i][1] - from[0], dz = path[i][3] - from[2];
    if (Math.abs(dx) + Math.abs(dz) > epsilon) return Math.round(Math.atan2(dz, dx) * 1e10) / 1e10;
  }
  for (let i = index - 1; i >= 0; i--) {
    const dx = from[0] - path[i][1], dz = from[2] - path[i][3];
    if (Math.abs(dx) + Math.abs(dz) > epsilon) return Math.round(Math.atan2(dz, dx) * 1e10) / 1e10;
  }
  return from[3];
}

function footPose(path: ClearanceCourse, progress: number): BodyPose {
  const at = poseOnCourse(path, progress);
  at[3] = facing(path, upperBound(path, progress), at);
  return at;
}

export function footFields(state: Partial<FootPose>): Partial<FootPose> {
  if (!state.at) return {};
  return {
    at: state.at, ...(state.trail && { trail: state.trail, trailTimes: state.trailTimes }),
    ...(state.navigation && { navigation: state.navigation })
  };
}

export function transitFootFields(state: TransitState) {
  return {
    ...footFields(state), ...(state.footStage && { footStage: state.footStage, footProgress: state.footProgress }),
    ...(state.footSegments && { footSegments: state.footSegments })
  };
}

export function setFoot(state: TransitState, sample?: FootPose): void {
  delete state.at;
  delete state.trail;
  delete state.trailTimes;
  delete state.navigation;
  if (sample) Object.assign(state, sample);
}

export interface FootInterval {
  pose: FootPose;
  used: number;
  progressAt(fraction: number): number;
}

export function footMotion(interval: Pick<FootInterval, "progressAt">): number[] {
  const start = interval.progressAt(0), end = interval.progressAt(1);
  if (start === end) return [start, end];
  const values = Array.from({ length: footSlices + 1 }, (_, i) => interval.progressAt(i / footSlices));
  return values.every((p, i) => Math.abs(p - (start + (end - start) * i / footSlices)) < epsilon)
    ? [start, end] : values;
}

export class FootJourney {
  readonly trip: GuidedTrip;
  private readonly world: NavigationWorld;
  constructor(world: NavigationWorld, binding: WalkingCourse, reverse: boolean, duration: number) {
    const via: NavigationGates = reverse ? binding.reverse_via ?? reverseGates(binding.via)! : binding.via;
    const path: ClearanceCourse = via.map(([p, node]) => [p, ...world.nodes[node]]);
    if (path[0][0] > 0) path.unshift([0, ...fromStation(path[0])]);
    if (path.at(-1)![0] < 1) path.push([1, ...fromStation(path.at(-1)!)]);
    const totalSteps = duration * footSlices;
    this.world = world;
    this.trip = { path, totalSteps, progressSteps: 0, navigation: guidance(path, via, totalSteps) };
    refreshNavigation(this.trip, world, poseOnCourse(path, 0));
  }
  get progress(): number { return reported(this.trip); }
  get done(): boolean { return this.trip.progressSteps === this.trip.totalSteps; }
  get remaining(): number { return (this.trip.totalSteps - this.trip.progressSteps) / footSlices; }
  get pose(): FootPose {
    const t = this.trip;
    const navigation = t.stopAt !== undefined && t.progressSteps >= t.stopAt ? "blocked" : t.navigation?.detour ? "detour" : undefined;
    return { at: footPose(t.path, t.progressSteps / t.totalSteps), ...(navigation && { navigation }) };
  }

  advance(budget: number): FootInterval {
    const t = this.trip;
    if (t.navigation!.version !== this.world.version)
      refreshNavigation(t, this.world, poseOnCourse(t.path, t.progressSteps / t.totalSteps));
    const start = t.progressSteps;
    const limit = t.stopAt ?? t.totalSteps;
    const end = start + budget >= limit - epsilon ? limit : start + budget;
    t.progressSteps = end;
    const pose = this.pose;
    const used = this.done ? Math.min(budget, end - start) : budget;
    const progressAt = (fraction: number) => reported(t, Math.min(end, start + fraction * budget) / t.totalSteps);
    if (!(end > start)) return { pose, used, progressAt };
    const trail = [footPose(t.path, start / t.totalSteps)], times = [0];
    for (let i = upperBound(t.path, start / t.totalSteps); i < t.path.length; i++) {
      const [progress] = t.path[i];
      const time = (progress * t.totalSteps - start) / budget;
      if (progress >= end / t.totalSteps) break;
      if (time > 0 && time < 1) { trail.push(footPose(t.path, progress)); times.push(time); }
    }
    const fraction = Math.min(1, (end - start) / budget);
    if (fraction < 1 - epsilon && fraction > times.at(-1)!) {
      trail.push(pose.at);
      times.push(fraction);
    }
    trail.push(pose.at);
    times.push(1);
    const first = trail[0];
    if (trail.some(p => p[0] !== first[0] || p[1] !== first[1] || p[2] !== first[2] || Math.abs(angle(p[3], first[3])) > epsilon)) {
      pose.trail = trail;
      pose.trailTimes = times;
    }
    return { pose, used, progressAt };
  }
}
