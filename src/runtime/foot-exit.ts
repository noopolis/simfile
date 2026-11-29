import { upperBound } from "../kernel/course.js";
import type { BodyPose } from "../schema/movement.js";
import { footPosition, type FootLane } from "./foot-lanes.js";
import type { FootSpace } from "./foot-space.js";
import type { FootAccount } from "./foot-traffic.js";

// Reserve the next bend so following feet leave room for the leading walker to turn.
export function protectExit(
  w: { token: FootAccount; lane: FootLane; trip: { totalSteps: number; stopAt?: number }; step: number; at?: BodyPose },
  ahead: FootSpace | undefined
): void {
  const lane = w.lane.side(w.token.side),
    total = w.trip.totalSteps,
    limit = (w.trip.stopAt ?? total) / total;
  let previous = w.at!,
    remaining = w.token.diameter * 1.8;
  for (let i = upperBound(lane, w.step / total); i < lane.length && remaining > 0; i++) {
    const progress = Math.min(lane[i][0], limit),
      next = footPosition(lane, progress);
    const distance = Math.hypot(next[0] - previous[0], next[1] - previous[1], next[2] - previous[2]);
    if (distance > remaining) {
      const t = remaining / distance;
      for (const axis of [0, 1, 2]) next[axis] = previous[axis] + (next[axis] - previous[axis]) * t;
    }
    ahead?.occupy(w.token, previous, next, Math.min(w.token.diameter, w.lane.size(progress)));
    remaining -= distance;
    previous = next;
    if (progress >= limit) break;
  }
}
