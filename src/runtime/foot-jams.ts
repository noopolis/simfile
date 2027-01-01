import type { BodyPose } from "../schema/movement.js";
import { footPosition, type FootLane } from "./foot-lanes.js";
import { FootSpace } from "./foot-space.js";
import type { WalkableGround } from "./foot-ground.js";
import { seededHash } from "./seeded-random.js";
import { footSlices, type FootAccount, type FootKnot } from "./foot-walker.js";
import { effectiveStopAt } from "./navigation-trip.js";

// A walker that makes no headway for this many ticks is jammed. Within a mutual wait
// one party backs out of the way, at most for the given number of ticks.
export const jamTicks = 2;
export const retreatTicks = 12;
const eps = 1e-10;

export interface JamEdge {
  other: FootAccount;
  physical: boolean;
}

export interface Retreat {
  since: number;
  until: number;
  aside?: BodyPose;
}

// Tarjan's strongly connected components over the jammed walkers, in their stable order.
function cycles(jammed: FootAccount[], edges: Map<FootAccount, JamEdge[]>): FootAccount[][] {
  const index = new Map<FootAccount, number>(),
    low = new Map<FootAccount, number>(),
    stack: FootAccount[] = [],
    on = new Set<FootAccount>(),
    found: FootAccount[][] = [];
  let next = 0;
  function visit(v: FootAccount): void {
    index.set(v, next);
    low.set(v, next++);
    stack.push(v);
    on.add(v);
    for (const { other: w } of edges.get(v) ?? []) {
      if (!edges.has(w)) continue;
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (on.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
    }
    if (low.get(v) !== index.get(v)) return;
    const group: FootAccount[] = [];
    let w: FootAccount;
    do {
      w = stack.pop()!;
      on.delete(w);
      group.push(w);
    } while (w !== v);
    if (group.length > 1) found.push(group);
  }
  for (const v of jammed) if (!index.has(v)) visit(v);
  return found;
}

const younger = (a: FootAccount, b: FootAccount) => b.born - a.born || (a.actor < b.actor ? 1 : a.actor > b.actor ? -1 : 0);

// In every mutual wait, the youngest party standing in another's physical way yields.
// A wait made only of reservations releases the youngest party's claims instead.
// When walkers stay stalled past 3 ticks, seeded-random tie-breaking rotates who yields.
export function chooseYielders(
  jammed: FootAccount[],
  blame: (token: FootAccount) => JamEdge[],
  room: (token: FootAccount, partners: FootAccount[], blocked: FootAccount[]) => BodyPose | undefined,
  tick = 0,
  canBack: (token: FootAccount) => boolean = () => true
): { yielder: FootAccount; aside?: BodyPose }[] {
  const edges = new Map(jammed.map((t) => [t, blame(t)] as const));
  const chosen: { yielder: FootAccount; aside?: BodyPose }[] = [];
  for (const group of cycles(jammed, edges)) {
    const members = new Set(group);
    const inTheWay = group.filter((m) => group.some((n) => edges.get(n)!.some((e) => e.other === m && e.physical && members.has(n))));
    const onSingleFile = group.some((m) => m.course().lane.gates.some((g) => !g.exclusive));
    const prolonged = !onSingleFile && group.some((m) => (m.stuck ?? 0) > 3);
    const epoch = Math.floor(tick / 4);
    const compare = prolonged
      ? (a: FootAccount, b: FootAccount) => seededHash(epoch, b.actor, 3) - seededHash(epoch, a.actor, 3) || younger(a, b)
      : younger;
    const order = [...(inTheWay.length ? inTheWay : group).sort(compare), ...group.filter((m) => !inTheWay.includes(m)).sort(compare)];
    // The first party in that order whose yield frees another: a released claim, or a
    // free spot off the way that lets a partner it blocks take its next steps.
    // On open corners with no exclusive claims and dense crowds, fall back to backing off
    // the youngest blocking walker with room behind it, so the cycle always unwinds instead of
    // deadlocking: one standing where its walk begins has nowhere to back into.
    let pick: { yielder: FootAccount; aside?: BodyPose } | undefined;
    let fallback: FootAccount | undefined, stuck: FootAccount | undefined;
    for (const m of order) {
      const blocked = group.filter((n) => n !== m && edges.get(n)!.some((e) => e.other === m));
      if (!blocked.length) continue;
      if (canBack(m)) fallback ??= m;
      else stuck ??= m;
      const claim = blocked.some((n) => edges.get(n)!.some((e) => e.other === m && !e.physical) && m.held.length);
      const aside = room(m, group.filter((n) => n !== m), blocked);
      if (aside || claim) {
        pick = { yielder: m, aside };
        break;
      }
    }
    const last = fallback ?? stuck;
    if (pick) chosen.push(pick);
    else if (last) chosen.push({ yielder: last });
  }
  return chosen;
}

// The nearest free spot on walkable ground within two and a half body widths that is clear
// of the partners' next few metres, measured along each partner's actual path from where it stands.
export function asideSpot(
  token: FootAccount,
  partners: FootAccount[],
  space: FootSpace,
  ground: WalkableGround,
  frees: (spot: BodyPose) => boolean = () => true,
  tick = 0
): BodyPose | undefined {
  const at = token.at;
  if (!at) return;
  const paths: { points: BodyPose[]; size: number }[] = [];
  for (const p of partners) {
    if (!p.at) continue;
    const { trip, lane } = p.course(),
      total = trip.totalSteps,
      course = lane.side(p.side),
      points = [p.at];
    for (let d = 3; d <= 144; d += 3) points.push(footPosition(course, Math.min(trip.stopAt ?? total, trip.progressSteps + d) / total));
    paths.push({ points, size: Math.max(p.diameter, lane.size(trip.progressSteps / total)) });
  }
  const segment = (q: BodyPose, a: BodyPose, b: BodyPose) => {
    const dx = b[0] - a[0], dz = b[2] - a[2], len = dx * dx + dz * dz;
    const t = len > 1e-12 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[2] - a[2]) * dz) / len)) : 0;
    return Math.hypot(q[0] - a[0] - t * dx, q[2] - a[2] - t * dz);
  };
  const inTheWay = (spot: BodyPose) =>
    paths.some(({ points, size }) =>
      points.some((a, i) => i > 0 && Math.abs(a[1] - spot[1]) < 1 && segment(spot, points[i - 1], a) < (size + token.diameter) / 2 + 0.05));
  const candidates: BodyPose[] = [];
  const wantMultiple = (token.stuck ?? 0) > 3;
  let nearestDist = Infinity;
  // Only spots on walkable ground count, nearest first.
  for (const spot of ground.near(at, 2.5 * token.diameter, 0.1)) {
    const dist = Math.hypot(spot[0] - at[0], spot[2] - at[2]);
    if (dist < 0.45 * token.diameter) continue;
    if (wantMultiple && dist > nearestDist + 0.35 * token.diameter) break;
    if (space.blocker(token, spot, spot, token.diameter) || inTheWay(spot)) continue;
    // The spot must be reachable without stepping into anyone on the way.
    let previous = at,
      clear = true;
    for (let k = 1; k <= 8 && clear; k++) {
      const point: BodyPose = [at[0] + (spot[0] - at[0]) * k / 8, at[1] + (spot[1] - at[1]) * k / 8, at[2] + (spot[2] - at[2]) * k / 8, at[3]];
      if (space.closer(token, previous, point, token.diameter)) clear = false;
      previous = point;
    }
    if (clear && frees(spot)) {
      if (!wantMultiple) return spot;
      if (!candidates.length) nearestDist = dist;
      candidates.push(spot);
      if (candidates.length >= 4) break;
    }
  }
  if (candidates.length) return candidates[seededHash(tick, token.actor, 9) % candidates.length];
}

// The distance one step of progress covers here, so stepping aside keeps walking pace.
export function footStride(w: BackingWalker): number {
  const course = w.lane.side(w.token.side),
    total = w.trip.totalSteps;
  const a = footPosition(course, Math.max(0, w.step - 1) / total),
    b = footPosition(course, Math.min(total, w.step + 1) / total);
  return Math.max(0.02, Math.hypot(b[0] - a[0], b[2] - a[2]) / 2);
}

// Walk toward the aside spot at most one stride per slice, never closer to anyone.
export function stepAside(w: BackingWalker, aside: BodyPose, space: FootSpace, stride: number, end: number): void {
  const token = w.token,
    from = w.at!;
  token.held = [];
  token.crowded = true;
  const gap = Math.hypot(aside[0] - from[0], aside[1] - from[1], aside[2] - from[2]);
  let to = from;
  if (gap > 1e-9) {
    const t = Math.min(1, stride / gap),
      target: BodyPose = [from[0] + (aside[0] - from[0]) * t, from[1] + (aside[1] - from[1]) * t, from[2] + (aside[2] - from[2]) * t, from[3]];
    let ok = true,
      previous = from;
    for (let k = 1; k <= 4 && ok; k++) {
      const point: BodyPose = [from[0] + (target[0] - from[0]) * k / 4, from[1] + (target[1] - from[1]) * k / 4, from[2] + (target[2] - from[2]) * k / 4, from[3]];
      if (space.closer(token, previous, point, token.diameter)) ok = false;
      previous = point;
    }
    if (ok) to = target;
  }
  space.occupy(token, from, to, token.diameter);
  w.at = to;
  token.here = to;
  w.knots.push({ time: end, step: w.step, at: to });
}

// Someone still needs the retreating walker out of the way.
export function stillInTheWay(token: FootAccount, active: Iterable<FootAccount>): boolean {
  for (const other of active) if (other !== token && (other.yieldsTo === token || other.waitsFor === token)) return true;
  return false;
}

export interface BackingWalker {
  token: FootAccount;
  lane: FootLane;
  trip: { totalSteps: number };
  step: number;
  at?: BodyPose;
  knots: FootKnot[];
}

// Which way along its course a walker faces where it stands.
function heading(token: FootAccount): [number, number] {
  const { trip, lane } = token.course(), total = trip.totalSteps, course = lane.side(token.side),
    a = footPosition(course, Math.max(0, trip.progressSteps - 1) / total), b = footPosition(course, Math.min(total, trip.progressSteps + 1) / total);
  return [b[0] - a[0], b[2] - a[2]];
}

/** Whether a walker stands waiting where it was told to stop, at a disc, a light or a queue. */
export function waiting(token: FootAccount): boolean {
  const { trip } = token.course(), stop = effectiveStopAt(trip);
  return stop !== undefined && stop < trip.totalSteps && trip.progressSteps >= stop - 1e-9;
}

/** Whether a walker gives way to one it is face to face with: by priority, then on a jammed broad way by a draw, else to the elder. */
export function givesWay(token: FootAccount, other: FootAccount, tick: number, singleFile: boolean): boolean {
  const epoch = Math.floor(tick / 4), mine = token.yieldPriority ?? 0, theirs = other.yieldPriority ?? 0;
  return !!(!other.resting && other.actor && (mine !== theirs ? theirs > mine
    : (!singleFile && (token.stuck ?? 0) > 3
      ? seededHash(epoch, token.actor, 7) > seededHash(epoch, other.actor, 7)
      : other.born < token.born || (other.born === token.born && other.actor < token.actor))));
}

/** Whether two walkers face the same way along their courses where they stand. */
export const sameWay = (a: FootAccount, b: FootAccount): boolean => {
  const [ax, az] = heading(a), [bx, bz] = heading(b);
  return ax * bx + az * bz > 0;
};

// Step back along the walker's own course without claiming any passage. Anyone moving
// the same way behind the walker is asked to back away too, so a crowd can clear a corridor.
export function backOff(
  w: BackingWalker,
  space: FootSpace,
  time: number,
  end: number,
  retreat: (other: FootAccount) => void
): number {
  const { token, lane } = w,
    total = w.trip.totalSteps,
    before = w.step,
    from = w.at!;
  token.held = [];
  token.crowded = true;
  const course = lane.side(token.side);
  const at = (step: number) => footPosition(course, step / total);
  // Check the points along the way, so a walker already touching a neighbour may still
  // move apart from them but never into anyone.
  const blocker = (step: number) => {
    let previous = from;
    for (let k = 1; k <= 4; k++) {
      const p = before + ((step - before) * k) / 4,
        point = at(p);
      const hit = space.closer(token, previous, point, lane.size(p / total));
      if (hit) return hit;
      previous = point;
    }
  };
  let next = Math.max(0, before - (end - time));
  const contact = next < before - eps ? blocker(next) : undefined;
  if (contact) {
    if ("actor" in contact && sameWay(token, contact as FootAccount)) retreat(contact as FootAccount);
    let lo = before,
      hi = next;
    for (let i = 0; i < 7; i++) {
      const mid = (lo + hi) / 2;
      if (blocker(mid)) hi = mid;
      else lo = mid;
    }
    next = lo;
  }
  if (next < before - eps) {
    const target = at(next);
    space.occupy(token, from, target, ...lane.sweepSize(before / total, next / total, token.diameter, lane.size(next / total)));
    w.at = target;
    token.here = target;
    token.diameter = lane.size(next / total);
  } else space.occupy(token, from, from, token.diameter);
  w.knots.push({ time: end, step: next, at: w.at });
  return next;
}

// Who the walker's next step waits for: a body in its way, a junction holder, or the
// walkers using a passage in the other direction.
export function jamBlame(token: FootAccount, space: FootSpace, gates: Map<string, number | FootAccount>, active: Set<FootAccount>): JamEdge[] {
  const { trip, lane } = token.course(),
    total = trip.totalSteps,
    a = trip.progressSteps,
    limit = trip.stopAt ?? total;
  if (!token.at || a >= limit - eps) return [];
  const b = Math.min(limit, a + 1),
    edges: JamEdge[] = [];
  const add = (other: unknown, physical: boolean) => {
    if (other !== token && active.has(other as FootAccount)) edges.push({ other: other as FootAccount, physical });
  };
  for (const g of lane.gates) {
    if (a / total > g.end + eps || b / total < g.start - eps) continue;
    if (token.held.some((h) => h.section === g.section && h.direction === g.direction)) continue;
    const holder = gates.get(g.section);
    if (holder === undefined || holder === (g.exclusive ? token : g.direction)) continue;
    if (typeof holder === "object") add(holder, false);
    else for (const o of active) if (o.held.some((h) => h.section === g.section && h.direction === holder)) add(o, false);
  }
  const course = lane.side(token.side);
  add(space.blocker(token, token.at, footPosition(course, b / total), ...lane.sweepSize(a / total, b / total, token.diameter, lane.size(b / total))), true);
  add(token.yieldsTo, true);
  add(token.waitsFor, false);
  return edges;
}

// Once per tick: end finished retreats, then pick who yields in each mutual wait.
export function resolveJams(active: Set<FootAccount>, fixed: FootSpace, maximum: number, tick: number, ground: WalkableGround): void {
  const order = [...active].sort((a, b) => a.born - b.born || (a.actor < b.actor ? -1 : a.actor > b.actor ? 1 : 0));
  for (const t of order)
    if (t.retreat && (tick > t.retreat.until || (tick > t.retreat.since && !stillInTheWay(t, active)))) t.retreat = undefined;
  const jammed = order.filter((t) => t.at && !t.retreat && (t.stuck ?? 0) >= jamTicks);
  if (jammed.length < 2) return;
  const space = new FootSpace(maximum, fixed),
    gates = new Map<string, number | FootAccount>();
  for (const t of order) {
    if (t.at) space.occupy(t, t.at, t.at, t.diameter);
    for (const g of t.held) gates.set(g.section, g.exclusive ? t : g.direction);
  }
  // With the yielder at the spot, can one walker it blocks take its next steps?
  const frees = (t: FootAccount, blocked: FootAccount[]) => (spot: BodyPose) => {
    const trial = new FootSpace(maximum, fixed);
    for (const o of order) if (o.at) trial.occupy(o, o === t ? spot : o.at, o === t ? spot : o.at, o.diameter);
    // Half a tick of walking on any of the partner's passing lanes must open up.
    return blocked.some((n) => {
      const { trip, lane } = n.course(),
        total = trip.totalSteps,
        to = Math.min(trip.stopAt ?? total, trip.progressSteps + 24);
      if (to <= trip.progressSteps) return false;
      return [n.side, 0, 1, -1, 1.85, -1.85].some((side) => {
        const course = lane.side(side);
        let previous = n.at!;
        for (let k = 1; k <= 6; k++) {
          const step = trip.progressSteps + ((to - trip.progressSteps) * k) / 6,
            next = footPosition(course, step / total);
          if (trial.blocker(n, previous, next, n.diameter, lane.size(step / total))) return false;
          previous = next;
        }
        return true;
      });
    });
  };
  const room = (t: FootAccount, partners: FootAccount[], blocked: FootAccount[]) =>
    asideSpot(t, partners, space, ground, frees(t, blocked), tick);
  // A walker backs off along its own course: it needs at least half its width of course behind it.
  const canBack = (t: FootAccount) => {
    const { trip, lane } = t.course(), total = trip.totalSteps, course = lane.side(t.side);
    const here = footPosition(course, trip.progressSteps / total), behind = footPosition(course, Math.max(0, trip.progressSteps - footSlices / 2) / total);
    return Math.hypot(here[0] - behind[0], here[2] - behind[2]) >= t.diameter / 2;
  };
  for (const { yielder, aside } of chooseYielders(jammed, (t) => jamBlame(t, space, gates, active), room, tick, canBack)) {
    const onSingleFile = yielder.course().lane.gates.some((g) => !g.exclusive);
    const duration = onSingleFile ? retreatTicks : retreatTicks - 2 + (seededHash(tick, yielder.actor, 5) % 5);
    startRetreat(yielder, tick, tick + duration, aside);
  }
}

export function startRetreat(token: FootAccount, since: number, until: number, aside?: BodyPose): void {
  if (token.retreat || !token.at) return;
  token.retreat = { since, until, ...(aside && { aside }) };
  token.held = [];
  token.stuck = 0;
}
