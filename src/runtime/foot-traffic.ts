import { upperBound } from "../kernel/course.js";
import type { BodyPose } from "../schema/movement.js";
import { footPosition, type FootLane, type FootGate } from "./foot-lanes.js";
import { FootSpace } from "./foot-space.js";
import type { GuidedTrip } from "./navigation-trip.js";

export const footSlices = 48;
const eps = 1e-10;
export interface FootKnot {
  time: number;
  step: number;
  at?: BodyPose;
}
export interface FootAccount {
  actor: string;
  born: number;
  hold: boolean;
  diameter: number;
  crowded?: boolean;
  at?: BodyPose;
  held: FootGate[];
  course(): { trip: GuidedTrip; lane: FootLane };
  plan?: FootKnot[];
}
interface Walker {
  token: FootAccount;
  trip: GuidedTrip;
  lane: FootLane;
  step: number;
  at?: BodyPose;
  done: boolean;
  knots: FootKnot[];
}
interface Slice {
  space: FootSpace;
  gates: Map<string, number>;
}

function pose(walker: Walker, step: number): BodyPose {
  return footPosition(walker.lane.path, step / walker.trip.totalSteps);
}

function sweep(w: Walker, from: number, to: number): { step: number; at: BodyPose }[] {
  const total = w.trip.totalSteps,
    path = w.lane.path;
  const marks = [];
  for (let i = upperBound(path, from / total); i < path.length && path[i][0] * total < to - eps; i++) {
    const step = path[i][0] * total;
    marks.push({ step, at: pose(w, step) });
  }
  marks.push({ step: to, at: pose(w, to) });
  return marks;
}

export class FootTraffic {
  private readonly active = new Set<FootAccount>();
  private readonly stationary = new Map<string, { at: BodyPose; owner: object; diameter: number }>();
  private readonly maximum: number;
  private fixed?: FootSpace;
  private slices: Slice[] = [];
  private tick = -1;

  constructor(
    readonly spacing: number,
    starts: Record<string, number> | undefined,
    nodes: BodyPose[],
    private readonly clearances: Record<string, number> = {}
  ) {
    this.maximum = Object.values(clearances).reduce((max, size) => Math.max(max, size), spacing);
    const occupied = new FootSpace(this.maximum);
    for (const [id, node] of Object.entries(starts ?? {})) {
      const at = nodes[node],
        owner = {};
      const diameter = this.nodeSize(node);
      if (!occupied.free(owner, at, at, diameter)) throw new Error("overlapping initial foot position for " + id);
      this.stationary.set(id, { at, owner, diameter });
      occupied.occupy(owner, at, at, diameter);
    }
  }

  nodeSize(node: number): number {
    return this.clearances[node] ?? this.spacing;
  }

  join(actor: string, hold: boolean, course: FootAccount["course"]): FootAccount {
    this.vacate(actor);
    const token: FootAccount = { actor, hold, course, born: this.tick, diameter: this.spacing, held: [] };
    const w = this.walker(token),
      start = pose(w, 0);
    token.diameter = w.lane.size(0);
    const space = new FootSpace(this.maximum),
      gates = new Map<string, number>();
    for (const { at, owner, diameter } of this.stationary.values()) space.occupy(owner, at, at, diameter);
    for (const other of this.active) {
      if (other.at) space.occupy(other, other.at, other.at, other.diameter);
      for (const g of other.held) gates.set(g.section, g.direction);
    }
    if (this.allowed(w, 0, 0, { space, gates }, start)) {
      token.at = start;
      token.held = w.lane.gates.filter((g) => g.start <= eps);
    }
    this.active.add(token);
    return token;
  }

  vacate(actor: string): void {
    this.stationary.delete(actor);
  }

  release(token: FootAccount): void {
    this.active.delete(token);
    if (this.stationary.get(token.actor)?.owner === token) this.stationary.delete(token.actor);
  }

  private finish(token: FootAccount): void {
    this.active.delete(token);
    token.held = [];
    if (token.hold && token.at) this.stationary.set(token.actor, { at: token.at, owner: token, diameter: token.diameter });
  }

  private walker(token: FootAccount): Walker {
    const { trip, lane } = token.course(),
      step = trip.progressSteps;
    return { token, trip, lane, step, at: token.at, done: step >= trip.totalSteps - eps, knots: [] };
  }

  begin(tick: number): void {
    this.tick = tick;
    this.slices = [];
    this.fixed = new FootSpace(this.maximum);
    for (const { at, owner, diameter } of this.stationary.values()) this.fixed.occupy(owner, at, at, diameter);
    const movers = [...this.active]
      .sort((a, b) => a.born - b.born || (a.actor < b.actor ? -1 : a.actor > b.actor ? 1 : 0))
      .map((t) => this.walker(t));
    if (!movers.length) return;
    for (const w of movers) {
      w.knots.push({ time: 0, step: w.step, at: w.at });
      w.token.plan = w.knots;
    }
    for (let i = 0; i < footSlices; i++) {
      const slice = this.slice(i);
      for (const w of movers)
        if (w.at && (!w.done || w.token.hold)) {
          slice.space.occupy(w.token, w.at, w.at, w.token.diameter);
          for (const g of w.token.held) slice.gates.set(g.section, g.direction);
        }
      for (const w of movers) if (!w.done) this.advance(w, slice, i, i + 1);
    }
    for (const w of movers) {
      w.token.at = w.at;
      if (w.done) this.finish(w.token);
    }
  }

  private slice(i: number): Slice {
    return (this.slices[i] ??= { space: new FootSpace(this.maximum, this.fixed), gates: new Map() });
  }

  // A private vehicle can reach its destination partway through a tick.
  // Its passengers use the very same timed reservations as the walks already stepped.
  run(token: FootAccount, from: number, budget: number): FootKnot[] {
    if (token.plan && from === 0) return token.plan;
    const w = this.walker(token),
      end = Math.min(footSlices, from + budget);
    w.knots.push({ time: from, step: w.step, at: w.at });
    for (let time = from; time < end - eps && !w.done; ) {
      const next = Math.min(end, Math.floor(time + eps) + 1),
        slice = this.slice(Math.floor(time + eps));
      if (w.at && !slice.space.free(token, w.at, w.at, token.diameter) && w.step === 0) {
        w.at = undefined;
        w.knots.at(-1)!.at = undefined;
      }
      this.advance(w, slice, time, next);
      time = next;
    }
    token.at = w.at;
    if (w.done) this.finish(token);
    return w.knots;
  }

  private allowed(w: Walker, from: number, to: number, slice: Slice, start: BodyPose): boolean {
    const a = from / w.trip.totalSteps,
      b = to / w.trip.totalSteps;
    for (const gate of w.lane.gates) {
      if (a > gate.end + eps || b < gate.start - eps) continue;
      const direction = slice.gates.get(gate.section);
      if (direction !== undefined && direction !== gate.direction) return false;
    }
    let prev = start,
      diameter = w.lane.size(a);
    for (const mark of sweep(w, from, to)) {
      const nextDiameter = w.lane.size(mark.step / w.trip.totalSteps);
      if (!slice.space.free(w.token, prev, mark.at, Math.max(diameter, nextDiameter))) return false;
      diameter = nextDiameter;
      prev = mark.at;
    }
    return true;
  }

  private advance(w: Walker, slice: Slice, time: number, end: number): void {
    const before = w.step,
      start = w.at ?? pose(w, before),
      limit = w.trip.stopAt ?? w.trip.totalSteps;
    w.token.crowded = false;
    if (!w.at && !this.allowed(w, before, before, slice, start)) {
      w.token.crowded = true;
      w.knots.push({ time: end, step: before });
      return;
    }
    if (!w.at) {
      w.at = start;
      w.knots.push({ time, step: before, at: start });
    }
    let next = Math.min(limit, before + end - time);
    if (next > before && !this.allowed(w, before, next, slice, start)) {
      w.token.crowded = true;
      // A short last step can fill a gap even when the full slice would intersect its neighbor.
      let lo = before,
        hi = next;
      for (let i = 0; i < 7; i++) {
        const mid = (lo + hi) / 2;
        if (this.allowed(w, before, mid, slice, start)) lo = mid;
        else hi = mid;
      }
      next = lo;
    }
    if (next > before + eps) {
      let prev = start;
      for (const mark of sweep(w, before, next)) {
        const nextDiameter = w.lane.size(mark.step / w.trip.totalSteps);
        slice.space.occupy(w.token, prev, mark.at, Math.max(w.token.diameter, nextDiameter));
        w.token.diameter = nextDiameter;
        w.knots.push({ time: time + mark.step - before, step: mark.step, at: mark.at });
        prev = mark.at;
      }
      w.at = prev;
      w.step = next;
    } else slice.space.occupy(w.token, start, start, w.token.diameter);
    for (const gate of w.lane.gates) {
      if (before / w.trip.totalSteps <= gate.end + eps && next / w.trip.totalSteps >= gate.start - eps)
        slice.gates.set(gate.section, gate.direction);
    }
    w.token.held = w.lane.gates.filter(
      (g) => next / w.trip.totalSteps >= g.start - eps && next / w.trip.totalSteps <= g.end + eps
    );
    if (limit === w.trip.totalSteps && next >= limit - eps) {
      w.done = true;
      w.step = limit;
    }
    if (!w.done && w.knots.at(-1)!.time < end - eps) w.knots.push({ time: end, step: w.step, at: w.at });
  }
}
