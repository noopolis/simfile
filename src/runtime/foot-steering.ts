import { upperBound } from "../kernel/course.js";
import type { BodyPose } from "../schema/movement.js";
import { footPosition, type FootLane } from "./foot-lanes.js";
import type { FootSpace } from "./foot-space.js";

interface RibbonPoint {
  p: number;
  at: BodyPose;
  width: number;
}
const length = (a: BodyPose, b: BodyPose) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const dot = (x: number, y: number, z: number, a: number, b: number, c: number) => x * a + y * b + z * c;

// Restrict avoidance to the walkable ribbon of this very course. A flight's
// ribbon has zero width, so someone yielding on stairs can only step back.
export function steerFoot(
  lane: FootLane,
  position: number,
  until: number,
  cap: number,
  start: BodyPose,
  blocker: BodyPose,
  diameter: number,
  yieldWay: boolean,
  owner: object,
  space: FootSpace,
  seed = 0
): { p: number; at: BodyPose } | undefined {
  const line = lane.side(0),
    right = lane.side(1);
  const point = (p: number): RibbonPoint => {
    const at = footPosition(line, p),
      r = footPosition(right, p);
    return { p, at, width: Math.hypot(r[0] - at[0], r[2] - at[2]) * 1.9 };
  };
  const origin = point(position),
    horizon = diameter * 1.8;
  function reach(direction: number, bound: number): RibbonPoint[] {
    const chain: RibbonPoint[] = [],
      near = upperBound(line, position);
    const end = direction > 0 ? Math.min(until, position + cap) : Math.max(0, position - cap);
    let last = origin,
      remaining = bound,
      i = direction > 0 ? near : near - 1;
    for (;;) {
      const stop = i < 0 || i >= line.length || direction * (line[i][0] - end) >= 0;
      let p = stop ? end : line[i][0];
      const d = length(last.at, footPosition(line, p));
      if (d > remaining) p = last.p + ((p - last.p) * remaining) / d;
      const next = point(p);
      if (Math.abs(p - last.p) > 1e-11) chain.push(next);
      if (stop || d >= remaining) break;
      remaining -= d;
      last = next;
      i += direction;
    }
    return chain;
  }
  const ahead = reach(1, horizon),
    behind = reach(-1, diameter * 0.85);
  const ring = [...behind.reverse(), origin, ...ahead];
  const goal = ahead.at(-1)?.at ?? origin.at;
  if (ring.length < 2) return;
  let best: { p: number; at: BodyPose } | undefined,
    bestScore = 0;
  function consider(p: BodyPose) {
    let nearest = Infinity,
      projection = position;
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1],
        b = ring[i],
        dx = b.at[0] - a.at[0],
        dy = b.at[1] - a.at[1],
        dz = b.at[2] - a.at[2];
      const norm = dot(dx, dy, dz, dx, dy, dz);
      if (!norm) continue;
      const t = Math.min(1, Math.max(0, dot(p[0] - a.at[0], p[1] - a.at[1], p[2] - a.at[2], dx, dy, dz) / norm));
      const y = a.at[1] + t * dy,
        gap = Math.hypot(p[0] - a.at[0] - t * dx, p[1] - y, p[2] - a.at[2] - t * dz);
      if (gap > a.width + (b.width - a.width) * t + 1e-7 || gap >= nearest || Math.abs(p[1] - y) > diameter * 0.23) continue;
      nearest = gap;
      projection = a.p + t * (b.p - a.p);
    }
    if (!Number.isFinite(nearest) || projection >= 1 - 1e-8 || (!yieldWay && projection < position - 1e-8)) return;
    const gain = length(start, goal) - length(p, goal),
      away = length(p, blocker) - length(start, blocker);
    const score = yieldWay ? away + 0.16 * gain : gain + 0.12 * away;
    if (score < diameter * 0.012 || score <= bestScore) return;
    if (!space.free(owner, start, p, ...lane.sweepSize(position, projection, diameter, lane.size(projection)))) return;
    bestScore = score;
    best = { p: projection, at: p };
  }
  if (yieldWay) {
    for (const back of behind) if (length(start, back.at) <= diameter * 0.7) consider(back.at);
  }
  const radii = yieldWay ? [0.72, 0.45, 0.19] : [0.45, 0.19];
  const angleJitter = origin.width > 1e-6 ? seed * (Math.PI / 8) : 0;
  const radiusScale = seed && origin.width > 1e-6 ? 0.94 + ((seed * 13) % 1) * 0.12 : 1;
  for (const radius of radii)
    for (let i = 0; i < 16; i++) {
      const angle = (Math.PI * i) / 8 + angleJitter;
      const r = diameter * radius * radiusScale;
      consider([start[0] + r * Math.cos(angle), start[1], start[2] + r * Math.sin(angle), start[3]]);
    }
  return best;
}
