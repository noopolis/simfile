// The networks flow groups ride on a movement profile: the profile's classed links, the timed gates
// that hold its classes, and the cheapest rides over them by link length weighted by the profile's class_costs.

import type { Simfile } from "../schema/model.js";
import { GroupFlows, linkBetween, type FlowLink, type FlowNode } from "./group-flows.js";

type NavigationSpec = NonNullable<Simfile["navigation"]>;
type Opening = NonNullable<NavigationSpec["openings"]>[number];

export interface Route { readonly route: readonly number[]; readonly metres: number }

/** A profile's flow network: who rides it, how fast, and where its links run. */
export interface ProfileNetwork {
  readonly id: string;
  readonly flows: GroupFlows;
  /** Free speed in world units per second. */
  readonly speed: number;
  /** Whether a ridden link starts or ends at this node. */
  has(node: number): boolean;
  /** The cheapest ride between two nodes, by length weighted by the profile's class costs; `metres` is its real length. */
  ride(from: number, to: number): Route | undefined;
}

/** The classes written on a navigation link spec, if any. */
export const linkSpecClasses = (spec: readonly unknown[]): readonly string[] | undefined => {
  const third = spec[2], fourth = spec[3];
  const options = (third && typeof third === "object" ? third : fourth && typeof fourth === "object" ? fourth : undefined) as { classes?: readonly string[] } | undefined;
  return options?.classes;
};

/** A gate per node: true while an opening that applies to these classes holds the node shut. */
export const classGate = (openings: readonly Opening[] | undefined, applies: (classes: readonly string[] | undefined) => boolean):
  ((node: number, tick: number) => boolean) | undefined => {
  const byNode = new Map<number, Opening[]>();
  for (const opening of openings ?? []) {
    if (opening.node === undefined || !applies(opening.classes)) continue;
    const list = byNode.get(opening.node) ?? [];
    list.push(opening);
    byNode.set(opening.node, list);
  }
  if (byNode.size === 0) return undefined;
  return (node, tick) => (byNode.get(node) ?? []).some((opening) => {
    const offset = opening.offset_ticks ?? 0;
    const phase = (((tick - offset) % opening.cycle_ticks) + opening.cycle_ticks) % opening.cycle_ticks;
    return phase >= opening.open_ticks;
  });
};

interface Edge { readonly to: number; readonly length: number }

/** Shortest path by length from `from` until `found(node)`, over `adj`. */
export const shortestBy = (adj: readonly (readonly Edge[])[], from: number, found: (node: number) => boolean): { node: number; prev: Int32Array; dist: Float64Array } | undefined => {
  const dist = new Float64Array(adj.length).fill(Infinity), prev = new Int32Array(adj.length).fill(-1);
  const heap: [number, number][] = [[0, from]];
  dist[from] = 0;
  while (heap.length > 0) {
    const [d, node] = pop(heap);
    if (d > dist[node]!) continue;
    if (found(node)) return { node, prev, dist };
    for (const edge of adj[node] ?? []) {
      const next = d + edge.length;
      if (next < dist[edge.to]! - 1e-9 || (Math.abs(next - dist[edge.to]!) <= 1e-9 && node < prev[edge.to]!)) {
        dist[edge.to] = next;
        prev[edge.to] = node;
        push(heap, [next, edge.to]);
      }
    }
  }
  return undefined;
};

/** The nodes from `from` to `to` along a predecessor array. */
export const pathTo = (prev: Int32Array, from: number, to: number): number[] => {
  const route = [to];
  for (let node = to; node !== from;) { node = prev[node]!; if (node < 0) return []; route.push(node); }
  return route.reverse();
};

/** The flow network of each profile flow groups ride, keyed by profile id. */
export const profileNetworks = (simfile: Simfile, ids: Iterable<string>, nodes: readonly FlowNode[], spacing: number): Map<string, ProfileNetwork> => {
  const nav = simfile.navigation!;
  const out = new Map<string, ProfileNetwork>();
  for (const id of [...new Set(ids)].sort()) {
    const spec = simfile.movement_profiles?.[id];
    if (!spec?.flow_groups || !spec.classes?.length) continue;
    const classes = new Set(spec.classes);
    const rides = (linkClasses: readonly string[] | undefined): boolean => !!linkClasses && linkClasses.some((cls) => classes.has(cls));
    const costs = spec.class_costs ?? {};
    const cost = (linkClasses: readonly string[]): number => {
      const listed = linkClasses.flatMap((cls) => costs[cls] ?? []);
      return listed.length ? Math.min(...listed) : 1;
    };
    const links: FlowLink[] = [], adj: Edge[][] = nodes.map(() => []), touched = new Uint8Array(nodes.length);
    const metresOf = new Map<string, number>();
    for (const link of nav.links) {
      const linkClasses = linkSpecClasses(link);
      if (!linkClasses || !rides(linkClasses)) continue;
      const [from, to] = link;
      const a = nodes[from], b = nodes[to];
      if (!a || !b) continue;
      const flow = linkBetween(a, b, from, to, Math.max(spacing, spec.size?.[0] ?? spacing), typeof link[2] === "string" ? link[2] : `${from}>${to}`);
      links.push(flow);
      adj[from]!.push({ to, length: flow.length * cost(linkClasses) });
      metresOf.set(`${from}>${to}`, Math.min(metresOf.get(`${from}>${to}`) ?? Infinity, flow.length));
      touched[from] = 1;
      touched[to] = 1;
    }
    const closed = classGate(nav.openings, (gated) => !gated || gated.length === 0 || gated.some((cls) => classes.has(cls)));
    const flows = new GroupFlows({ nodes, links, packets: [], countEntries: true, ...(closed && { closed }) });
    const cache = new Map<string, Route | undefined>();
    out.set(id, {
      id, flows, speed: spec.speed,
      has: (node) => touched[node] === 1,
      ride(from, to) {
        const key = `${from}>${to}`;
        if (cache.has(key)) return cache.get(key);
        const found = from === to ? undefined : shortestBy(adj, from, (node) => node === to);
        const path = found ? pathTo(found.prev, from, to) : [];
        let metres = 0;
        for (let i = 0; i + 1 < path.length; i += 1) metres += metresOf.get(`${path[i]}>${path[i + 1]}`) ?? 0;
        const route = found ? { route: path, metres } : undefined;
        cache.set(key, route);
        return route;
      }
    });
  }
  return out;
};

const before = (a: [number, number], b: [number, number]): boolean => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);

const push = (heap: [number, number][], entry: [number, number]): void => {
  let i = heap.length;
  heap.push(entry);
  while (i > 0) {
    const parent = (i - 1) >> 1;
    if (!before(entry, heap[parent]!)) break;
    heap[i] = heap[parent]!;
    i = parent;
  }
  heap[i] = entry;
};

const pop = (heap: [number, number][]): [number, number] => {
  const first = heap[0]!, last = heap.pop()!;
  if (heap.length === 0) return first;
  let i = 0;
  while (2 * i + 1 < heap.length) {
    let child = 2 * i + 1;
    if (child + 1 < heap.length && before(heap[child + 1]!, heap[child]!)) child++;
    if (!before(heap[child]!, last)) break;
    heap[i] = heap[child]!;
    i = child;
  }
  heap[i] = last;
  return first;
};
