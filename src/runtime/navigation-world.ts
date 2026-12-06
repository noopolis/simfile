import { navigationChangeSchema, type BodyPose, type NavigationChange, type NavigationSpec } from "../schema/movement.js";

import type { CrowdDetail } from "./crowd-detail.js";
import { FootTraffic } from "./foot-traffic.js";

export function segmentLength(a: BodyPose, b: BodyPose): number {
  const x = a[0] - b[0], y = a[1] - b[1], z = a[2] - b[2];
  return Math.max(1e-7, Math.sqrt(x * x + y * y + z * z));
}

interface Link { from: number; length: number; section?: string; lanes?: number; width?: number }
type Entry = [distance: number, node: number];
const earlier = (a: Entry, b: Entry) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
const changeBatch = navigationChangeSchema.array();

function enqueue(heap: Entry[], entry: Entry): void {
  let i = heap.length;
  heap.push(entry);
  while (i) {
    const parent = (i - 1) >> 1;
    if (!earlier(entry, heap[parent])) break;
    heap[i] = heap[parent];
    i = parent;
  }
  heap[i] = entry;
}

function dequeue(heap: Entry[]): Entry {
  const first = heap[0], last = heap.pop()!;
  if (!heap.length) return first;
  let i = 0;
  while (2 * i + 1 < heap.length) {
    let child = 2 * i + 1;
    if (child + 1 < heap.length && earlier(heap[child + 1], heap[child])) child++;
    if (!earlier(heap[child], last)) break;
    heap[i] = heap[child];
    i = child;
  }
  heap[i] = last;
  return first;
}

export class NavigationWorld {
  readonly closed = new Set<string>();
  /** The event that last closed or opened each section, which a walker it holds can cite. */
  readonly closedBy = new Map<string, string>();
  readonly nodes: BodyPose[];
  readonly feet?: FootTraffic;
  /** Walkers who go indoors on arrival (cohort members), keeping no spot on the street. */
  indoors?: (actor: string) => boolean;
  /** Observer-driven crowd detail oracle, active for worlds with cohorts under adaptive detail. */
  crowdDetail?: CrowdDetail;
  private readonly narrow: Set<string>;
  private readonly footPlaces?: NavigationSpec["foot_places"];
  version = 0;
  private readonly sections = new Set<string>();
  private readonly changes = new Map<number, Map<string, boolean>>();
  private readonly outgoing: Map<number, Link>[];
  private readonly incoming: Link[][];
  private readonly paths = new Map<number, Int32Array>();

  constructor(spec: NavigationSpec) {
    this.nodes = spec.nodes;
    this.footPlaces = spec.foot_places;
    this.narrow = new Set(spec.single_file);
    if (spec.foot_spacing) this.feet = new FootTraffic(spec.foot_spacing, spec.foot_starts, spec.nodes, spec.foot_clearance, spec.foot_detail, spec.foot_interest);
    this.outgoing = this.nodes.map(() => new Map());
    this.incoming = this.nodes.map(() => []);
    for (const [from, to, third, fourth] of spec.links) {
      const section = typeof third === "string" ? third : undefined;
      const options = typeof third === "object" ? third : fourth;
      const link: Link = {
        from,
        section,
        lanes: options?.lanes,
        width: options?.width,
        length: segmentLength(this.nodes[from], this.nodes[to])
      };
      this.outgoing[from].set(to, link);
      this.incoming[to].push(link);
      if (section) this.sections.add(section);
    }
    this.store(spec.changes ?? []);
  }

  placeFoot(actor: string, place: string): BodyPose | false | undefined {
    const node = this.footPlaces?.[actor]?.[place];
    if (node === undefined || !this.feet) return;
    const at = this.nodes[node]!;
    return this.feet.arrive(actor, at, this.feet.nodeSize(node)) ? at : false;
  }

  private store(entries: readonly NavigationChange[]): void {
    for (const { tick, section, closed } of entries) {
      const row = this.changes.get(tick) ?? new Map<string, boolean>();
      row.set(section, closed);
      this.changes.set(tick, row);
    }
  }

  schedule(entries: readonly NavigationChange[], next: number, end: number): string[] {
    if (next >= end) throw new Error("cannot schedule navigation on a closed run");
    const changes = changeBatch.parse(entries);
    for (const { tick, section } of changes) {
      if (tick < next || tick >= end) throw new Error("navigation change outside the unstepped run");
      if (!this.sections.has(section)) throw new Error("unknown navigation section " + section);
    }
    this.store(changes);
    const projected = new Set(this.closed);
    for (const [section, closed] of this.changes.get(next) ?? []) {
      if (closed) projected.add(section);
      else projected.delete(section);
    }
    return [...projected].sort();
  }

  advance(tick: number): NavigationChange[] {
    const changes = this.changes.get(tick);
    if (!changes) return [];
    const observed: NavigationChange[] = [];
    for (const section of [...changes.keys()].sort()) {
      const closed = changes.get(section)!;
      if (closed === this.closed.has(section)) continue;
      if (closed) this.closed.add(section);
      else this.closed.delete(section);
      observed.push({ tick, section, closed });
    }
    this.changes.delete(tick);
    if (observed.length) {
      this.version++;
      this.paths.clear();
    }
    return observed;
  }

  blocked(from: number, to: number): string | undefined {
    const section = this.outgoing[from].get(to)?.section;
    return section && this.closed.has(section) ? section : undefined;
  }

  // The section runs through this node: it arrives from one node and continues to another.
  // A body standing here is inside the section, not at its end.
  within(node: number, section: string): boolean {
    const onward = [...this.outgoing[node]].filter(([, edge]) => edge.section === section).map(([to]) => to);
    return this.incoming[node].some((edge) => edge.section === section && onward.some((to) => to !== edge.from));
  }

  isJunction(node: number): boolean {
    return this.outgoing[node].size > 2 || this.incoming[node].length > 2;
  }

  singleFile(from: number, to: number): string | undefined {
    const section = this.outgoing[from].get(to)?.section;
    return section && this.narrow.has(section) ? section : undefined;
  }

  walkwayProfile(from: number, to: number): { lanes?: number; width?: number } | undefined {
    const link = this.outgoing[from]?.get(to);
    if (!link || (link.lanes === undefined && link.width === undefined)) return undefined;
    return { lanes: link.lanes, width: link.width };
  }

  // Every trip to the same goal shares a reverse shortest-path tree until a section changes.
  private routesTo(goal: number): Int32Array {
    const next = new Int32Array(this.nodes.length).fill(-1);
    const cost = new Float64Array(this.nodes.length).fill(Infinity);
    const settled = new Uint8Array(this.nodes.length);
    const queue: Entry[] = [[0, goal]];
    cost[goal] = 0;
    while (queue.length) {
      const [length, node] = dequeue(queue);
      if (settled[node]) continue;
      settled[node] = 1;
      for (const edge of this.incoming[node]) {
        if (settled[edge.from] || (edge.section && this.closed.has(edge.section))) continue;
        const distance = length + edge.length;
        if (distance < cost[edge.from]) {
          next[edge.from] = node;
          cost[edge.from] = distance;
          enqueue(queue, [distance, edge.from]);
        } else if (distance === cost[edge.from] && node < next[edge.from]) {
          next[edge.from] = node;
        }
      }
    }
    this.paths.set(goal, next);
    return next;
  }

  route(start: number, goal: number): number[] | undefined {
    const next = this.paths.get(goal) ?? this.routesTo(goal);
    if (start !== goal && next[start] < 0) return;
    const sequence = [start];
    while (start !== goal) {
      start = next[start];
      sequence.push(start);
    }
    return sequence;
  }
}
