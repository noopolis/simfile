import { poseOnCourse } from "../kernel/course.js";
import type { BodyPose, ClearanceCourse } from "../schema/movement.js";
import { footSweep } from "./foot-lanes.js";
import { claimFootGates, openFootGates } from "./foot-right-of-way.js";
import { protectExit } from "./foot-exit.js";
import { WalkableGround } from "./foot-ground.js";
import { backOff, footStride, resolveJams, sameWay, startRetreat, stepAside, waiting } from "./foot-jams.js";
import { seededHash, seededUnit } from "./seeded-random.js";
import { steerFoot } from "./foot-steering.js";
import { EmptySpace, FootSpace } from "./foot-space.js";
import { assignDetail, interestBox, overlaps } from "./foot-interest.js";
import { effectiveStopAt } from "./navigation-trip.js";
import { FootCensusTracker, footSlices, pose, type CohortFootCensus, type FootAccount, type FootKnot, type Slice, type Walker } from "./foot-walker.js";

const eps = 1e-10;
export { footSlices };
// "adaptive" skips collision work for walkers nobody can reach this tick; "full" never does.
export type FootDetail = "adaptive" | "full";
export type { CohortFootCensus, FootAccount, FootKnot };

export class FootTraffic {
  private readonly active = new Set<FootAccount>();
  private readonly activeByActor = new Map<string, FootAccount>();
  private readonly stationary = new Map<string, { at: BodyPose; owner: object; diameter: number }>();
  private readonly maximum: number;
  private readonly ground = new WalkableGround();
  private readonly tracker = new FootCensusTracker();
  private fixed?: FootSpace;
  private slices: Slice[] = [];
  private coarse: Walker[] = [];
  private readonly empty: Slice = { space: new EmptySpace(), gates: new Map() };
  private tick = -1;
  // Walker-ticks simulated in full and in coarse detail so far, and coarse ticks replayed for mid-tick bodies.
  readonly census = this.tracker.census;
  get spacingChecks(): number { return this.tracker.spacingChecks; }
  get cohortCensus(): ReadonlyMap<string, CohortFootCensus> { return this.tracker.byCohort; }

  constructor(
    readonly spacing: number,
    starts: Record<string, number> | undefined,
    nodes: BodyPose[],
    private readonly clearances: Record<string, number> = {},
    private readonly detail: FootDetail = "adaptive",
    private readonly margin = 0,
    maxProfileDiameter = 0
  ) {
    this.maximum = Math.max(maxProfileDiameter, Object.values(clearances).reduce((max, size) => Math.max(max, size), spacing));
    const occupied = new FootSpace(this.maximum);
    for (const [id, node] of Object.entries(starts ?? {})) {
      const at = nodes[node],
        owner = { here: at };
      const diameter = this.nodeSize(node);
      if (!occupied.free(owner, at, at, diameter)) throw new Error("overlapping initial foot position for " + id);
      this.stationary.set(id, { at, owner, diameter });
      this.ground.addSpot(at);
      occupied.occupy(owner, at, at, diameter);
    }
  }

  nodeSize(node: number): number {
    return this.clearances[node] ?? this.spacing;
  }

  recordCoarse(actor: string): void { this.tracker.recordTick(actor, true); }
  poseOf(actor: string): BodyPose | undefined { return this.activeByActor.get(actor)?.at ?? this.stationary.get(actor)?.at; }
  resetForHandoff(): void { this.active.clear(); this.activeByActor.clear(); this.stationary.clear(); this.slices = []; this.coarse = []; }
  handoffPositions(): { actor: string; at: BodyPose; diameter: number; stationary: boolean }[] {
    const out: { actor: string; at: BodyPose; diameter: number; stationary: boolean }[] = [];
    for (const [actor, s] of this.stationary) out.push({ actor, at: s.at, diameter: s.diameter, stationary: true });
    for (const a of this.active) if (a.at) out.push({ actor: a.actor, at: a.at, diameter: a.diameter, stationary: false });
    return out;
  }

  holdStationary(actor: string, course: ClearanceCourse, diameter: number): boolean {
    if (this.stationary.has(actor)) return true;
    const step = Math.max(0.02, diameter * 0.5 / Math.max(1, course.length));
    for (let p = 1; p >= 0; p = p > 0 && p < step ? 0 : p - step) if (this.arrive(actor, poseOnCourse(course, p), diameter)) return true;
    return false;
  }

  join(actor: string, hold: boolean, course: FootAccount["course"], yieldPriority?: number): FootAccount {
    const previous = this.stationary.get(actor);
    this.vacate(actor);
    const token: FootAccount = { actor, hold, course, born: this.tick, diameter: this.spacing, ...(yieldPriority !== undefined && { yieldPriority }), side: 1, held: [] };
    const w = this.walker(token), frac = w.step / w.trip.totalSteps, center = pose(w, w.step);
    for (const side of [0, 1, -1, 1.85, -1.85]) this.ground.addCourse(w.lane.side(side));
    token.diameter = w.lane.size(frac);
    const space = new FootSpace(this.maximum), gates = new Map<string, number | FootAccount>();
    const margin = w.step > 0 ? this.maximum * 4 : this.maximum;
    for (const { at, owner, diameter } of this.stationary.values()) if (this.near(at, center, margin)) space.occupy(owner, at, at, diameter);
    for (const other of this.active) {
      if (other.at && this.near(other.at, center, margin)) space.occupy(other, other.at, other.at, other.diameter);
      if (other.held.length) for (const g of other.held) gates.set(g.section, g.exclusive ? other : g.direction);
    }
    const sides = w.step > 0 ? [1, 0, -1, 1.85, -1.85] : [1];
    for (const side of sides) {
      const start = side === 1 ? center : pose(w, w.step, side);
      if (this.allowed(w, w.step, w.step, { space, gates }, start, false, side)) {
        token.side = side;
        token.at = start;
        token.held = claimFootGates(token, w.lane.gates, gates, frac, frac);
        break;
      }
    }
    if (!token.at && previous) { token.at = previous.at; token.diameter = previous.diameter; }
    this.active.add(token);
    this.activeByActor.set(actor, token);
    return token;
  }

  arrive(actor: string, at: BodyPose, diameter: number): boolean {
    const target = new FootSpace(this.maximum),
      owner = { here: at, resting: true };
    target.occupy(owner, at, at, diameter);
    for (const [id, other] of this.stationary)
      if (id !== actor && this.near(other.at, at) && !target.free(other.owner, other.at, other.at, other.diameter)) return false;
    for (const other of this.active)
      if (other.actor !== actor && other.at && this.near(other.at, at) && !target.free(other, other.at, other.at, other.diameter)) return false;
    this.stationary.set(actor, { at, owner, diameter });
    return true;
  }

  // Two resting bodies can only touch within the largest body width of each other.
  private near(a: BodyPose, b: BodyPose, m = this.maximum): boolean {
    return Math.abs(a[0] - b[0]) <= m && Math.abs(a[1] - b[1]) <= m && Math.abs(a[2] - b[2]) <= m;
  }

  vacate(actor: string): void {
    this.stationary.delete(actor);
  }

  release(token: FootAccount): void {
    this.active.delete(token);
    if (this.activeByActor.get(token.actor) === token) this.activeByActor.delete(token.actor);
    if (this.stationary.get(token.actor)?.owner === token) this.stationary.delete(token.actor);
  }

  private finish(token: FootAccount): void {
    this.active.delete(token);
    if (this.activeByActor.get(token.actor) === token) this.activeByActor.delete(token.actor);
    token.held = [];
    token.here = token.at;
    token.resting = true;
    if (token.hold && token.at) this.stationary.set(token.actor, { at: token.at, owner: token, diameter: token.diameter });
  }

  private walker(token: FootAccount): Walker {
    const { trip, lane } = token.course(),
      step = trip.progressSteps;
    return { token, trip, lane, step, at: token.at, done: step >= trip.totalSteps - eps, knots: [], coarse: false, revealed: false };
  }

  begin(tick: number): void {
    this.tick = tick;
    this.slices = [];
    this.coarse = [];
    this.fixed = new FootSpace(this.maximum);
    for (const { at, owner, diameter } of this.stationary.values()) this.fixed.occupy(owner, at, at, diameter);
    resolveJams(this.active, this.fixed, this.maximum, tick, this.ground);
    const movers = [...this.active]
      .sort((a, b) => a.born - b.born || (a.actor < b.actor ? -1 : a.actor > b.actor ? 1 : 0))
      .map((t) => this.walker(t));
    if (!movers.length) return;
    for (const w of movers) {
      w.knots.push({ time: 0, step: w.step, at: w.at });
      w.token.plan = w.knots;
    }
    if (this.detail === "adaptive") assignDetail(movers, this.stationary.values(), this.maximum, this.margin);
    for (const w of movers) {
      this.tracker.recordTick(w.token.actor, !!w.coarse);
      if (w.coarse) w.start = { diameter: w.token.diameter, here: w.token.here };
    }
    this.coarse = movers.filter((w) => w.coarse);
    this.stepSlices(movers, false);
    for (const w of movers) {
      const t = w.token;
      t.stuck = !w.done && !t.retreat && w.at && Math.abs(w.step - w.knots[0].step) < 0.5 ? (t.stuck ?? 0) + 1 : 0;
      w.token.at = w.at;
      if (!w.done && w.step < Math.min(effectiveStopAt(w.trip) ?? w.trip.totalSteps, w.knots[0].step + footSlices) - eps) w.token.crowded = true;
      if (w.done) this.finish(w.token);
    }
  }

  // Each later mover sees the space occupied at the start plus everything already traversed in this
  // slice. A coarse walker takes the same steps in an empty world, which is all it would meet; its
  // reservations are made for real only when a body joining mid-tick could reach them.
  private stepSlices(movers: Walker[], reveal: boolean): void {
    for (let i = 0; i < footSlices; i++) {
      const full = this.slice(i);
      for (const w of movers) {
        const slice = w.coarse && !reveal ? this.empty : full;
        if (w.at && (!w.done || w.token.hold)) {
          w.token.here = w.at;
          slice.space.occupy(w.token, w.at, w.at, w.token.diameter);
          for (const g of w.token.held) slice.gates.set(g.section, g.exclusive ? w.token : g.direction);
        }
      }
      for (const w of movers)
        if (!w.done) {
          const slice = w.coarse && !reveal ? this.empty : full;
          this.advance(w, slice, i, i + 1);
          if (!w.done && w.at && !w.token.crowded && slice.ahead) protectExit(w, slice.ahead);
        }
    }
  }

  // Replays the coarse walkers this body could reach, from their state at the start of the tick.
  private reveal(body: Walker): void {
    const reach = interestBox(body, this.maximum, this.margin);
    for (const c of this.coarse) {
      if (c.revealed || !overlaps(reach, c.interest!)) continue;
      c.revealed = true;
      this.census.replayed++;
      const token = c.token,
        end = { diameter: token.diameter, here: token.here };
      Object.assign(token, c.start);
      this.stepSlices([{ ...c, step: c.knots[0].step, at: c.knots[0].at, knots: [{ ...c.knots[0] }] }], true);
      Object.assign(token, end);
    }
  }

  private slice(i: number): Slice {
    return (this.slices[i] ??= { space: new FootSpace(this.maximum, this.fixed), ahead: new FootSpace(this.maximum), gates: new Map() });
  }

  // Mid-tick vehicle arrivals share the reservations made by walkers at the start of the tick.
  run(token: FootAccount, from: number, budget: number): FootKnot[] {
    if (token.plan && from === 0) return token.plan;
    const w = this.walker(token),
      end = Math.min(footSlices, from + budget);
    this.reveal(w);
    w.knots.push({ time: from, step: w.step, at: w.at });
    for (let time = from; time < end - eps && !w.done; ) {
      const i = Math.floor(time + eps),
        next = Math.min(end, i + 1);
      // Walkers already stepped for this tick cannot yield to a newly docked car.
      // A late arrival can step off only where it could safely wait through the remainder.
      const canStand = (at: BodyPose, size: number) => this.slices.every((s, index) => index <= i || s.space.free(token, at, at, size));
      const slice = { ...this.slice(i), canStand };
      if (w.at && w.step === 0 && (!slice.space.free(token, w.at, w.at, token.diameter) || !canStand(w.at, token.diameter))) {
        w.at = undefined;
        w.knots.at(-1)!.at = undefined;
      }
      this.advance(w, slice, time, next);
      time = next;
    }
    token.at = w.at;
    if (w.done) {
      if (token.hold && w.at)
        for (let i = Math.floor(w.knots.at(-1)!.time); i < footSlices; i++) this.slice(i).space.occupy(token, w.at, w.at, token.diameter);
      this.finish(token);
    }
    return w.knots;
  }

  private allowed(w: Walker, from: number, to: number, slice: Slice, start: BodyPose, priority = false, side = w.token.side): boolean {
    if (!(slice.space instanceof EmptySpace)) this.tracker.recordCheck(w.token.actor);
    const a = from / w.trip.totalSteps, b = to / w.trip.totalSteps;
    if (!openFootGates(w.token, w.step, w.lane.gates, slice.gates, a, b, priority)) return false;
    let prev = start, progress = a, diameter = w.lane.size(a);
    for (const mark of footSweep(w.lane.side(side), from, to, w.trip.totalSteps)) {
      const p = mark.step / w.trip.totalSteps, nextDiameter = w.lane.size(p);
      const sizes = w.lane.sweepSize(progress, p, diameter, nextDiameter);
      progress = p;
      const contact = slice.space.blocker(w.token, prev, mark.at, ...sizes);
      if (contact) {
        if (priority) {
          w.token.yieldsTo = contact;
          if ("actor" in contact) (contact as FootAccount).clearFor = w.token;
        }
        return false;
      }
      const ahead = slice.ahead?.blocker(w.token, prev, mark.at, ...sizes) as FootAccount | undefined;
      if (ahead && ahead.yieldsTo !== w.token && to > from) return false;
      diameter = nextDiameter;
      prev = mark.at;
    }
    return !slice.canStand || slice.canStand(prev, diameter);
  }

  private advance(w: Walker, slice: Slice, time: number, end: number): void {
    const retreat = w.token.retreat;
    if (retreat && w.at) {
      if (retreat.aside) stepAside(w, retreat.aside, slice.space, footStride(w) * (end - time), end);
      else w.step = backOff(w, slice.space, time, end, (other) => startRetreat(other, this.tick, retreat.until));
      return;
    }
    const before = w.step,
      start = w.at ?? pose(w, before),
      limit = effectiveStopAt(w.trip) ?? w.trip.totalSteps;
    if (w.at && w.retry && time < w.retry.after && w.retry.other.here === w.retry.pose && !w.retry.other.resting) {
      w.token.crowded = true;
      slice.space.occupy(w.token, start, start, w.token.diameter);
      w.knots.push({ time: end, step: before, at: start });
      return;
    }
    w.retry = undefined;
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
    if (limit - next <= eps) next = limit;
    w.token.yieldsTo = undefined;
    // Keep right: a walker who stepped out to pass someone goes back to its own lane once that is free.
    if (next > before && !w.coarse && w.token.side !== 1 && this.allowed(w, before, next, slice, start, false, 1)) w.token.side = 1;
    if (next > before && !w.coarse && !this.allowed(w, before, next, slice, start, true)) {
      const wanted = next, original = w.token.side, contact = w.token.yieldsTo as FootAccount | undefined;
      let best = before, side = original;
      // A person can pass on either side of an occupied spot on a broad link, but gets round someone
      // coming the other way, or queues behind someone waiting, on its own right: never through the
      // oncoming lane. All alternatives coincide on a single-file section and at exact destinations.
      const lanes = contact && "actor" in contact && (!sameWay(w.token, contact) || waiting(contact)) ? [1, 1.85] : [1, 0, -1, 1.85, -1.85];
      const shift = (w.token.stuck ?? 0) >= 3 ? seededHash(this.tick, w.token.actor, Math.floor(time)) % lanes.length : 0;
      const alternatives = w.token.yieldsTo ? [original, ...lanes.slice(shift), ...lanes.slice(0, shift)] : [original];
      for (const lane of new Set(alternatives)) {
        // Pull out of its own side only where the lane stays clear for a few strides ahead.
        if (lane < 1 && !this.allowed(w, before, Math.min(limit, before + 3 * (wanted - before)), slice, start, false, lane)) continue;
        if (lane !== original && this.allowed(w, before, wanted, slice, start, false, lane)) {
          best = wanted;
          side = lane;
          break;
        }
        let lo = best, hi = wanted;
        if (lo > before && !this.allowed(w, before, lo, slice, start, false, lane)) continue;
        for (let i = 0; i < 7; i++) {
          const mid = (lo + hi) / 2;
          if (this.allowed(w, before, mid, slice, start, false, lane)) lo = mid;
          else hi = mid;
        }
        if (lo > best + eps) {
          best = lo;
          side = lane;
        }
      }
      next = best;
      w.token.side = side;
      w.token.crowded = next < wanted - eps;
    }
    let steered = false;
    if (next <= before + eps && (w.token.yieldsTo || w.token.clearFor)) {
      const other = (w.token.yieldsTo ?? w.token.clearFor) as FootAccount | undefined;
      if (other?.here && Math.hypot(start[0] - other.here[0], start[1] - other.here[1], start[2] - other.here[2]) < w.token.diameter * 2.5) {
        const epoch = Math.floor(this.tick / 4), onSingleFile = w.lane.gates.some((g) => !g.exclusive);
        const myPrio = w.token.yieldPriority ?? 0, otherPrio = other.yieldPriority ?? 0;
        const yielding = !!(!other.resting && other.actor && (myPrio !== otherPrio ? otherPrio > myPrio
          : (!onSingleFile && (w.token.stuck ?? 0) > 3
            ? seededHash(epoch, w.token.actor, 7) > seededHash(epoch, other.actor, 7)
            : other.born < w.token.born || (other.born === w.token.born && other.actor < w.token.actor))));
        const avoid = steerFoot(w.lane, before / w.trip.totalSteps, limit / w.trip.totalSteps, 2 / w.trip.totalSteps,
          start, other.here, w.token.diameter, yielding, w.token, slice.space, seededUnit(this.tick, w.token.actor, 17));
        if (avoid && (!slice.canStand || slice.canStand(avoid.at, w.lane.size(avoid.p)))
          && openFootGates(w.token, w.step, w.lane.gates, slice.gates, Math.min(before / w.trip.totalSteps, avoid.p), Math.max(before / w.trip.totalSteps, avoid.p))) {
          const sizes = w.lane.sweepSize(before / w.trip.totalSteps, avoid.p, w.token.diameter, w.lane.size(avoid.p));
          slice.space.occupy(w.token, start, avoid.at, ...sizes);
          w.at = avoid.at; w.token.here = avoid.at; w.token.diameter = w.lane.size(avoid.p);
          next = avoid.p * w.trip.totalSteps; w.step = next; steered = true;
          w.knots.push({ time: end, step: next, at: avoid.at });
        }
      }
    }
    if (!steered && next > before + eps) {
      w.token.waitsFor = undefined;
      let prev = start,
        progress = before / w.trip.totalSteps;
      for (const mark of footSweep(w.lane.side(w.token.side), before, next, w.trip.totalSteps)) {
        const p = mark.step / w.trip.totalSteps,
          nextDiameter = w.lane.size(p);
        slice.space.occupy(w.token, prev, mark.at, ...w.lane.sweepSize(progress, p, w.token.diameter, nextDiameter));
        progress = p;
        w.token.diameter = nextDiameter;
        w.knots.push({ time: Math.min(end, time + mark.step - before), step: mark.step, at: mark.at });
        prev = mark.at;
      }
      w.at = prev;
      w.token.here = prev;
      w.step = next;
    } else if (!steered) slice.space.occupy(w.token, start, start, w.token.diameter);
    if (!steered && next <= before + eps && w.token.crowded) {
      const other = (w.token.yieldsTo ?? w.token.waitsFor) as FootAccount | undefined;
      if (other?.here) w.retry = { other, pose: other.here, after: time + 2 + (seededHash(this.tick, w.token.actor, Math.floor(time)) % 3) };
    }
    if (Math.abs(next - before) > eps)
      w.token.held = claimFootGates(w.token, w.lane.gates, slice.gates, before / w.trip.totalSteps, next / w.trip.totalSteps);
    if (limit === w.trip.totalSteps && next >= limit - eps) {
      w.done = true;
      w.step = limit;
      w.knots.at(-1)!.step = limit;
    }
    if (!w.done && w.knots.at(-1)!.time < end - eps) w.knots.push({ time: end, step: w.step, at: w.at });
  }
}
