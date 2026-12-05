import { angle } from "../kernel/course.js";
import { degrees, distance, normalHeading, type MapGraph, type Position } from "./map-graph.js";
import { mapError, NEAR_METRES, type IssuePath } from "./map-model.js";

export type Station = [number, number, number, number, number];
export type Gate = [number, number];

type Entry = [cost: number, node: number];
const before = (a: Entry, b: Entry): boolean => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);

const push = (heap: Entry[], entry: Entry): void => {
  let i = heap.push(entry) - 1;
  while (i) {
    const parent = (i - 1) >> 1;
    if (!before(entry, heap[parent]!)) break;
    heap[i] = heap[parent]!;
    i = parent;
  }
  heap[i] = entry;
};

const pop = (heap: Entry[]): Entry => {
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

/** Shortest directed way by length; equal lengths go through the lower node number. */
export const shortestWay = (graph: MapGraph, from: number, to: number): number[] | undefined => {
  const count = graph.positions.length;
  const cost = new Float64Array(count).fill(Infinity), previous = new Int32Array(count).fill(-1);
  const settled = new Uint8Array(count);
  const heap: Entry[] = [[0, from]];
  cost[from] = 0;
  while (heap.length) {
    const [reached, node] = pop(heap);
    if (settled[node]) continue;
    settled[node] = 1;
    if (node === to) break;
    for (const [next, length] of graph.outgoing[node]!) {
      const through = reached + length;
      if (settled[next]) continue;
      if (through < cost[next]!) {
        cost[next] = through;
        previous[next] = node;
        push(heap, [through, next]);
      } else if (through === cost[next]! && node < previous[next]!) {
        previous[next] = node;
      }
    }
  }
  if (!settled[to]) return undefined;
  const way = [to];
  while (way[0] !== from) way.unshift(previous[way[0]!]!);
  return way;
};

const direction = (a: Position, b: Position): number => Math.atan2(b[2] - a[2], b[0] - a[0]);
const ALONG = 1e-9;

/** True where a course doubles back: it leaves a point in the direction it came from. */
const turnsBack = (arrive: number, leave: number): boolean => Math.abs(angle(arrive, leave)) >= Math.PI - ALONG;

/**
 * The direction of travel at a point of a closed course: along the longer of the two
 * segments that meet there, or halfway between them when both are equally long.
 */
const travelAt = (graph: MapGraph, before: number, at: number, after: number): number => {
  const p = graph.positions;
  const inward = distance(p[before]!, p[at]!), outward = distance(p[at]!, p[after]!);
  const arrive = direction(p[before]!, p[at]!), leave = direction(p[at]!, p[after]!);
  if (Math.abs(inward - outward) <= ALONG * Math.max(inward, outward)) return arrive + angle(arrive, leave) / 2;
  return inward > outward ? arrive : leave;
};

export interface DerivedLine {
  readonly id: string;
  readonly legs: number[][];
  /** Field path of the line's stops, for errors about the whole line. */
  readonly at: IssuePath;
}

/** Derives each leg of a line of `at` stops: the shortest way to the next stop, the last returning to the first. */
export const deriveLine = (graph: MapGraph, id: string, at: IssuePath,
  stops: readonly { id: string; node: number; path: IssuePath }[]): DerivedLine => {
  const legs = stops.map((stop, i) => {
    const next = stops[(i + 1) % stops.length]!;
    if (stop.node === next.node) throw mapError(next.path, `stops ${stop.id} and ${next.id} are both at ${graph.labels[stop.node]}`);
    const way = shortestWay(graph, stop.node, next.node);
    if (!way) throw mapError(next.path, `no way leads from ${graph.labels[stop.node]} to ${graph.labels[next.node]}`);
    return way;
  });
  return { id, legs, at };
};

/**
 * The heading a body faces at each point of a line's closed course. It faces along its
 * travel until the course turns back; there it keeps facing the same way and drives the
 * other way, like a shuttle or a two-ended tram, until the next turn back.
 */
const lineHeadings = (graph: MapGraph, line: DerivedLine): [node: number, heading: number][] => {
  const loop = line.legs.flatMap((leg) => leg.slice(0, -1));
  const p = graph.positions;
  let backwards = false;
  const passes = loop.map((node, k): [number, number] => {
    const before = loop[(k - 1 + loop.length) % loop.length]!, after = loop[(k + 1) % loop.length]!;
    const leave = direction(p[node]!, p[after]!);
    let travel: number;
    if (turnsBack(direction(p[before]!, p[node]!), leave)) {
      if (k > 0) backwards = !backwards;
      travel = leave;
    } else {
      travel = travelAt(graph, before, node, after);
    }
    return [node, normalHeading(backwards ? travel + Math.PI : travel)];
  });
  const first = loop[0]!, last = loop[loop.length - 1]!;
  const closesBack = turnsBack(direction(p[last]!, p[first]!), direction(p[first]!, p[loop[1 % loop.length]!]!));
  if (backwards !== closesBack) {
    throw mapError(line.at, `line ${line.id} comes back to ${graph.labels[first]} facing the other way, `
      + "because its course turns back an odd number of times; give it a loop to turn on or another turn back");
  }
  return passes;
};

/**
 * Settles every node's heading: an authored heading wins; otherwise the heading the
 * derived courses pass it with, or 0 where none does. Lines settle in order of their ids.
 * Passes along one track in opposite directions agree: the point keeps the first and the
 * other body drives through it backwards. Any other two passes are an error.
 */
export const settleHeadings = (graph: MapGraph, lines: readonly DerivedLine[]): number[] => {
  const derived = new Map<number, number>();
  for (const line of [...lines].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) {
    for (const [node, heading] of lineHeadings(graph, line)) {
      if (graph.authored[node] !== undefined) continue;
      const earlier = derived.get(node);
      if (earlier === undefined) {
        derived.set(node, heading);
        continue;
      }
      const apart = Math.abs(angle(earlier, heading));
      if (apart > ALONG && apart < Math.PI - ALONG) {
        const [a, b] = [degrees(earlier), degrees(heading)].sort((x, y) => x - y);
        throw mapError(graph.origins[node]!, `point ${graph.labels[node]} is passed heading ${a} and heading ${b}; give it a heading`);
      }
    }
  }
  return graph.positions.map((_, node) => graph.authored[node] ?? derived.get(node) ?? 0);
};

/** Progress along a list of nodes by distance travelled, from exactly 0 to exactly 1. */
export const progressAlong = (graph: MapGraph, nodes: readonly number[]): number[] => {
  const steps = nodes.slice(1).map((node, i) => distance(graph.positions[nodes[i]!]!, graph.positions[node]!));
  const total = steps.reduce((sum, step) => sum + step, 0);
  let travelled = 0;
  return nodes.map((_, i) => {
    if (i === 0) return 0;
    if (i === nodes.length - 1) return 1;
    travelled += steps[i - 1]!;
    return travelled / total;
  });
};

/** A derived leg as path keyframes and gate markers. */
export const legCourse = (graph: MapGraph, headings: readonly number[], leg: readonly number[]): { path: Station[]; via: Gate[] } => {
  const progress = progressAlong(graph, leg);
  return {
    path: leg.map((node, i) => [progress[i]!, ...graph.positions[node]!, headings[node]!] as Station),
    via: leg.map((node, i) => [progress[i]!, node] as Gate)
  };
};

/** Finds each named point on an authored path, in order, within 3 centimetres. */
export const locateGates = (graph: MapGraph, path: readonly Station[], nodes: readonly number[], at: IssuePath): Gate[] => {
  let after = -1;
  return nodes.map((node, k) => {
    const point = graph.positions[node]!;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]!, b = path[i]!;
      if (b[0] <= after) continue;
      const span = [b[1] - a[1], b[2] - a[2], b[3] - a[3]];
      const length2 = span[0]! ** 2 + span[1]! ** 2 + span[2]! ** 2;
      const t = length2 ? Math.min(1, Math.max(0,
        ((point[0] - a[1]) * span[0]! + (point[1] - a[2]) * span[1]! + (point[2] - a[3]) * span[2]!) / length2)) : 0;
      const near: Position = [a[1] + span[0]! * t, a[2] + span[1]! * t, a[3] + span[2]! * t];
      const progress = a[0] + (b[0] - a[0]) * t;
      if (progress > after && distance(near, point) <= NEAR_METRES) {
        after = progress;
        return [progress, node] as Gate;
      }
    }
    throw mapError([...at, k], `point ${graph.labels[node]} is not on the path${after < 0 ? "" : ` after progress ${after}`}`);
  });
};
