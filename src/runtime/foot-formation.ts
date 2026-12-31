import { poseOnCourse } from "../kernel/course.js";
import type { Walker } from "./foot-walker.js";

export function formationRows(k: number, capacity: number): number[] {
  if (k === 4 && capacity >= 4) return [4];
  const width = Math.max(1, Math.min(3, capacity));
  const rows: number[] = [];
  while (k > 0) {
    rows.push(Math.min(k, width));
    k -= width;
  }
  if (rows.length > 2 && width === 3 && rows.at(-1) === 1) rows.splice(-2, 2, 2, 2);
  return rows;
}

export function prepareFormations(movers: readonly Walker[]): void {
  const named = new Map<string, Walker>();
  for (const w of movers) {
    const { token } = w;
    if (token.pace !== undefined) token.pace = token.preferredSide = undefined;
    if (token.walkWith?.length && !token.soloReroute) named.set(token.actor, w);
  }
  for (const w of named.values()) {
    if (w.token.walkWith?.some(id => id !== w.token.actor && named.get(id)?.token.walkWith?.includes(w.token.actor)))
      w.coarse = false;
  }
}

export function formationSide(w: Walker): number {
  const { side, preferredSide } = w.token;
  if (!w.coarse && preferredSide !== undefined) return side + Math.max(-0.35, Math.min(0.35, preferredSide - side));
  // Passing can leave a solo walker in a different lane. Once lanes meet on a narrow section,
  // start the next wide path on the normal side. The physical position is identical here and
  // FootTraffic still checks the complete next sweep before accepting this lane.
  if (side !== 1 && w.step > 0 && w.lane.sideSpan(w.step / w.trip.totalSteps) < 1e-9) return 1;
  return side;
}

export function planWalkFormations(movers: readonly Walker[]): void {
  const active = new Map<string, Walker>();
  const edges = new Map<Walker, Set<Walker>>();
  for (const w of movers) {
    w.token.preferredSide = w.token.pace = undefined;
    if (w.at && !w.done && !w.token.soloReroute) active.set(w.token.actor, w);
  }
  function link(a: Walker, b: Walker): void {
    if (!edges.has(a)) edges.set(a, new Set());
    edges.get(a)!.add(b);
  }
  const isGate = (w: Walker) => w.lane.sideSpan(w.step / w.trip.totalSteps) * 1.85 < w.token.diameter * 0.45 || !!w.token.held.length;
  const goalOf = (w: Walker) => poseOnCourse(w.lane.side(0), 1);
  for (const a of active.values()) for (const id of a.token.walkWith ?? []) {
    const b = active.get(id);
    // A request is per journey. Following someone gives no control over
    // the other walker's lane or speed, even on the same route.
    if (!b || a === b || !b.token.walkWith?.includes(a.token.actor)) continue;
    const p = a.at!, q = b.at!;
    const dist = Math.hypot(p[0] - q[0], p[2] - q[2]), dMax = Math.max(a.token.diameter, b.token.diameter);
    const endA = goalOf(a), endB = goalOf(b);
    const exiting = isGate(a) !== isGate(b) && Math.hypot(endA[0] - endB[0], endA[2] - endB[2]) <= 12 * dMax;
    if (Math.abs(p[1] - q[1]) > (exiting ? 3.5 : 1.8) || dist > (exiting ? 18 : 24) * dMax) continue;
    if (!exiting && Math.cos(p[3] - q[3]) <= 0.35) continue;
    link(a, b);
    link(b, a);
  }
  for (const root of edges.keys()) {
    const cluster = new Set([root]);
    for (const w of cluster) {
      for (const next of edges.get(w)!) cluster.add(next);
      edges.delete(w);
    }
    arrange(cluster, movers);
  }
}

function arrange(cluster: Set<Walker>, movers: readonly Walker[]): void {
  const members = [...cluster];
  const d = Math.max(...members.map(w => w.token.diameter));
  const raw = members.map(w => {
    const p = w.step / w.trip.totalSteps, span = w.lane.sideSpan(p);
    const center = poseOnCourse(w.lane.side(0), p);
    const half = span * 1.85;
    return { w, span, half, center, gate: half < d * 0.45 || !!w.token.held.length };
  });
  const basis = raw.some(s => !s.gate) ? raw.filter(s => !s.gate).map(s => s.w) : members;
  const meanOf = (list: Walker[], read: (w: Walker) => number) => list.reduce((s, w) => s + read(w), 0) / list.length;
  const mean = (read: (w: Walker) => number) => meanOf(members, read);
  const heading = Math.atan2(meanOf(basis, w => Math.sin(w.at![3])), meanOf(basis, w => Math.cos(w.at![3])));
  const x = Math.cos(heading), z = Math.sin(heading);
  const forward = (w: Walker) => x * w.at![0] + z * w.at![2];
  const slots = raw.map(s => ({ ...s, f: forward(s.w), lag: 0 }))
    .sort((a, b) => b.f - a.f || (a.w.token.actor < b.w.token.actor ? -1 : 1));
  const open = slots.filter(s => !s.gate);
  const half = open.length ? Math.min(...open.map(s => s.half)) : 0;
  const occupied: number[] = [];
  const front = slots[0].f;
  const center = slots.reduce((sum, s) => sum + x * s.center[2] - z * s.center[0], 0) / slots.length;
  const speed = (w: Walker) => {
    const p = poseOnCourse(w.lane.side(0), Math.min(1, (w.step + 1) / w.trip.totalSteps));
    const q = poseOnCourse(w.lane.side(0), w.step / w.trip.totalSteps);
    return Math.hypot(p[0] - q[0], p[2] - q[2]);
  };
  const cruise = mean(speed);
  for (const w of movers) {
    if (cluster.has(w) || !w.at || w.done || Math.abs(w.at[1] - slots[0].w.at![1]) > 1.8) continue;
    const ahead = forward(w) - front, lat = x * w.at[2] - z * w.at[0] - center;
    if (ahead < -0.5 * d || ahead > 4.5 * d || Math.abs(lat) > half + d) continue;
    const alignment = Math.cos(w.at[3] - heading);
    if (alignment >= -0.3 && (!w.token.crowded && speed(w) * alignment >= cruise * 0.95)) continue;
    if (!occupied.some(v => Math.abs(v - lat) < 0.9 * d)) occupied.push(lat);
  }
  const free = Math.max(0, 2 * half - occupied.length * 1.15 * d);
  const bias = occupied.reduce((sum, v) => sum + (v > 0 ? -1 : 1), 0) * 0.575 * d;
  const capacity = free < 1.85 * d ? 1 : free >= 4.6 * d ? 4 : Math.min(3, Math.floor((free + 0.2 * d) / (1.15 * d)));
  let start = 0, curved = false;
  for (const [row, count] of formationRows(slots.length, capacity).entries()) {
    const spacing = Math.min(1.25 * d, free / count);
    const line = slots.slice(start, start + count).sort((a, b) => a.w.token.side - b.w.token.side);
    for (const [col, slot] of line.entries()) {
      const lateral = bias + spacing * (col - (count - 1) / 2);
      slot.w.token.preferredSide = slot.gate || slot.span < 1e-4 ? 0 : Math.max(-1.85, Math.min(1.85, lateral / slot.span));
      const inner = col > 0 && col < count - 1;
      if (inner) curved = true;
      slot.lag = (row * 1.3 + (inner ? count === 3 ? 0.22 : 0.18 : 0)) * d;
    }
    start += count;
  }
  const rear = slots.at(-1)!.f;
  const index = (slots.length - 1) * (front - rear > 2.5 * d ? 0.6 : 0.5);
  const low = Math.floor(index);
  const anchor = slots[low].f + (slots[Math.ceil(index)].f - slots[low].f) * (index - low);
  const meanLag = slots.reduce((sum, s) => sum + s.lag, 0) / slots.length;
  for (const { w, f, lag, gate } of slots) {
    const err = (f - anchor - meanLag + lag) / d;
    let pace = 1;
    // A single straggler may not move the median of a wide row.
    if (!gate && f - rear > 3.5 * d && lag === 0) pace = 0.05;
    else if (err < -0.2) pace = Math.min(1.15, 1 - 0.14 * err);
    else if (err > 0.25) pace = gate ? Math.max(0.9, 1 - 0.25 * err) :
      f - rear > 3.5 * d ? 0.05 : Math.max(0.25, 1 - 0.25 * err);
    // The arc is shallower than the ordinary pace deadband.
    else if (!gate && curved) pace -= 0.14 * err;
    w.token.pace = pace;
  }
}
