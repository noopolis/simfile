import { distance, type MapGraph, type Position } from "./map-graph.js";

/** A way found so far, as a chain back to its start: its length, its turns and its last point. */
interface Label {
  readonly length: number;
  readonly turns: number;
  readonly node: number;
  readonly back: Label | undefined;
  readonly order: number;
}

const STRAIGHT = 1e-9;

/** True where a way through `at` changes direction; going straight on is no turn. */
const turnsAt = (p: readonly Position[], before: number, at: number, after: number): boolean => {
  const a = p[before]!, b = p[at]!, c = p[after]!;
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
  const cross = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
  const dot = u[0]! * v[0]! + u[1]! * v[1]! + u[2]! * v[2]!;
  const size = Math.sqrt(cross[0]! ** 2 + cross[1]! ** 2 + cross[2]! ** 2);
  return dot <= 0 || size > STRAIGHT * distance(a, b) * distance(b, c);
};

const nodesOf = (label: Label): number[] => {
  const nodes: number[] = [];
  for (let at: Label | undefined = label; at; at = at.back) nodes.push(at.node);
  return nodes.reverse();
};

/**
 * Whether way `a` is preferred to way `b`: shorter; then fewer turns; then the one that
 * keeps straight on longer, at the first step where one turns and the other does not;
 * then the one through the lower node number where they first part.
 */
const preferred = (p: readonly Position[], a: Label, b: Label): boolean => {
  if (a.length !== b.length) return a.length < b.length;
  if (a.turns !== b.turns) return a.turns < b.turns;
  const x = nodesOf(a), y = nodesOf(b);
  const steps = Math.min(x.length, y.length) - 1;
  for (let i = 1; i < steps; i++) {
    const turnX = turnsAt(p, x[i - 1]!, x[i]!, x[i + 1]!), turnY = turnsAt(p, y[i - 1]!, y[i]!, y[i + 1]!);
    if (turnX !== turnY) return turnY;
  }
  for (let i = 0; i <= steps; i++) if (x[i] !== y[i]) return x[i]! < y[i]!;
  return x.length < y.length;
};

const before = (a: Label, b: Label): boolean =>
  a.length < b.length || (a.length === b.length && (a.turns < b.turns || (a.turns === b.turns && a.order < b.order)));

const push = (heap: Label[], entry: Label): void => {
  let i = heap.push(entry) - 1;
  while (i) {
    const parent = (i - 1) >> 1;
    if (!before(entry, heap[parent]!)) break;
    heap[i] = heap[parent]!;
    i = parent;
  }
  heap[i] = entry;
};

const pop = (heap: Label[]): Label => {
  const first = heap[0]!, last = heap.pop()!;
  if (!heap.length) return first;
  let i = 0;
  for (;;) {
    let child = 2 * i + 1;
    if (child >= heap.length) break;
    if (child + 1 < heap.length && before(heap[child + 1]!, heap[child]!)) child++;
    if (!before(heap[child]!, last)) break;
    heap[i] = heap[child]!;
    i = child;
  }
  heap[i] = last;
  return first;
};

/**
 * Shortest directed way by length. Equal lengths go the way with fewer turns, then the way
 * that keeps straight on longer, then through the lower node number. The search runs over
 * the links arrived by, since a turn depends on where a way came from.
 */
export const shortestWay = (graph: Pick<MapGraph, "positions" | "outgoing">, from: number, to: number): number[] | undefined => {
  const p = graph.positions, count = p.length;
  const best = new Map<number, Label>(), settled = new Set<number>();
  const state = (label: Label) => (label.back ? label.back.node : count) * (count + 1) + label.node;
  let order = 0;
  const start: Label = { length: 0, turns: 0, node: from, back: undefined, order: order++ };
  const heap: Label[] = [start];
  best.set(state(start), start);
  let found: Label | undefined;
  while (heap.length) {
    const label = pop(heap);
    if (found && (label.length > found.length || (label.length === found.length && label.turns > found.turns))) break;
    const key = state(label);
    if (settled.has(key) || best.get(key) !== label) continue;
    settled.add(key);
    if (label.node === to) {
      if (!found || preferred(p, label, found)) found = label;
      continue;
    }
    for (const [next, length] of graph.outgoing[label.node]!) {
      const turn = label.back !== undefined && turnsAt(p, label.back.node, label.node, next);
      const candidate: Label = { length: label.length + length, turns: label.turns + (turn ? 1 : 0), node: next, back: label, order: order++ };
      const nextKey = state(candidate), held = best.get(nextKey);
      if (settled.has(nextKey) || (held && !preferred(p, candidate, held))) continue;
      best.set(nextKey, candidate);
      push(heap, candidate);
    }
  }
  return found && nodesOf(found);
};
