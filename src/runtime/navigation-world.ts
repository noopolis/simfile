import { navigationChangeSchema, type BodyPose, type NavigationChange, type NavigationGates, type NavigationOpening, type NavigationSpec } from "../schema/movement.js";
import { linkAllowedForProfile } from "../schema/profiles.js";

import type { CrowdDetail } from "./crowd-detail.js";
import { FootTraffic } from "./foot-traffic.js";
import type { ConflictTurn } from "./conflict-yield.js";

export function segmentLength(a: BodyPose, b: BodyPose): number {
  const x = a[0] - b[0], y = a[1] - b[1], z = a[2] - b[2];
  return Math.max(1e-7, Math.sqrt(x * x + y * y + z * z));
}

interface Link { from: number; length: number; section?: string; lanes?: number; width?: number; classes?: readonly string[] }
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

// A declared conflict disc; `alternate` makes it a narrow passage that turns between its two ways.
export interface ConflictZone { node: number; radius: number; approach: number; alternate?: number }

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
  /** True while the runtime steps in coarse fidelity (bypasses FootTraffic attachment). */
  coarseMode = false;
  private readonly narrow: Set<string>;
  private readonly footPlaces?: NavigationSpec["foot_places"];
  private readonly footStarts?: NavigationSpec["foot_starts"];
  version = 0;
  private readonly sections = new Set<string>();
  private readonly changes = new Map<number, Map<string, boolean>>();
  private readonly outgoing: Map<number, Link>[];
  private readonly incoming: Link[][];
  private readonly paths = new Map<number, Int32Array>();
  private readonly profilePaths = new Map<string, Int32Array>();
  private readonly openingsBySection = new Map<string, NavigationOpening[]>();
  private readonly openingsByNode = new Map<number, NavigationOpening[]>();
  private readonly routeOpenings = new WeakMap<NavigationGates, { progress: number; openings: NavigationOpening[] }[]>();
  readonly hasOpenings: boolean;
  readonly conflicts: ConflictZone[];
  readonly conflictTurns = new Map<ConflictZone, ConflictTurn>();

  constructor(spec: NavigationSpec, maxProfileDiameter = 0) {
    this.nodes = spec.nodes;
    this.footPlaces = spec.foot_places;
    this.footStarts = spec.foot_starts;
    this.narrow = new Set(spec.single_file);
    if (spec.foot_spacing) this.feet = new FootTraffic(spec.foot_spacing, spec.foot_starts, spec.nodes, spec.foot_clearance, spec.foot_detail, spec.foot_interest, maxProfileDiameter);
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
        ...(options?.classes && { classes: options.classes }),
        length: segmentLength(this.nodes[from], this.nodes[to])
      };
      this.outgoing[from].set(to, link);
      this.incoming[to].push(link);
      if (section) this.sections.add(section);
    }
    this.store(spec.changes ?? []);
    const openings = spec.openings ?? [];
    this.hasOpenings = openings.length > 0;
    this.conflicts = (spec.conflicts ?? []).map((conflict) => ({
      node: conflict.node,
      radius: conflict.radius,
      approach: conflict.approach ?? conflict.radius * 4,
      ...(conflict.alternate !== undefined && { alternate: conflict.alternate })
    }));
    for (const opening of openings) {
      if (opening.section !== undefined) {
        const list = this.openingsBySection.get(opening.section) ?? [];
        list.push(opening);
        this.openingsBySection.set(opening.section, list);
      }
      if (opening.node !== undefined) {
        const list = this.openingsByNode.get(opening.node) ?? [];
        list.push(opening);
        this.openingsByNode.set(opening.node, list);
      }
    }
  }

  placeFoot(actor: string, place: string): BodyPose | false | undefined {
    const node = this.footPlaces?.[actor]?.[place];
    if (node === undefined || !this.feet) return;
    const at = this.nodes[node]!;
    return this.feet.arrive(actor, at, this.feet.nodeSize(node)) ? at : false;
  }

  /**
   * Whether a walker who ends its walk at `node` keeps standing there on the street: only at its own
   * declared spot (`foot_starts`, `foot_places`). Anywhere else, a place's shared point, it goes in,
   * so one arrival never fills the door for the next.
   */
  keepsSpot(actor: string, node: number): boolean {
    if (this.indoors?.(actor)) return false;
    return this.footStarts?.[actor] === node || Object.values(this.footPlaces?.[actor] ?? {}).includes(node);
  }

  restingNodeOf(actor: string, place: string): number | undefined {
    return this.footPlaces?.[actor]?.[place];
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
      this.profilePaths.clear();
    }
    return observed;
  }

  corridorOf(from: number, to: number): string {
    return this.outgoing[from]?.get(to)?.section ?? `${from}>${to}`;
  }

  linkInfo(from: number, to: number): { length: number; lanes?: number } | undefined {
    const link = this.outgoing[from]?.get(to);
    return link && { length: link.length, lanes: link.lanes };
  }

  /** Full link metadata for mesoscopic coarse movement and capacity estimation. */
  linkMeta(from: number, to: number): { length: number; lanes?: number; width?: number; section?: string; singleFile: boolean } | undefined {
    const link = this.outgoing[from]?.get(to);
    if (!link) return undefined;
    return {
      length: link.length,
      lanes: link.lanes,
      width: link.width,
      section: link.section,
      singleFile: link.section !== undefined && this.narrow.has(link.section)
    };
  }

  /** Earliest tick `>= tick` at which all timed openings guarding entry into `from -> to` are open. */
  nextOpenTickForLink(
    from: number,
    to: number,
    prevNode: number | undefined,
    tick: number,
    moverClasses?: ReadonlySet<string>
  ): number {
    if (!this.hasOpenings) return tick;
    const nodeOpenings = (this.openingsByNode.get(from) ?? []).filter((o) => this.openingApplies(o, moverClasses));
    const prevSection = prevNode !== undefined ? this.outgoing[prevNode]?.get(from)?.section : undefined;
    const linkSection = this.outgoing[from]?.get(to)?.section;
    const sectionOpenings = linkSection && linkSection !== prevSection
      ? (this.openingsBySection.get(linkSection) ?? []).filter((o) => this.openingApplies(o, moverClasses))
      : [];
    if (nodeOpenings.length === 0 && sectionOpenings.length === 0) return tick;
    const all = [...nodeOpenings, ...sectionOpenings];
    const limit = Math.min(512, all.reduce((acc, o) => Math.max(acc, o.cycle_ticks), 1) * 4);
    for (let offset = 0; offset <= limit; offset += 1) {
      const candidate = tick + offset;
      if (all.every((o) => this.openingOpenAt(o, candidate))) return candidate;
    }
    return tick + 1;
  }

  private openingApplies(opening: NavigationOpening, moverClasses?: ReadonlySet<string>): boolean {
    if (!opening.classes || opening.classes.length === 0) return true;
    return !!moverClasses && opening.classes.some((cls) => moverClasses.has(cls));
  }

  private openingOpenAt(opening: NavigationOpening, tick: number): boolean {
    const offset = opening.offset_ticks ?? 0;
    const phase = (((tick - offset) % opening.cycle_ticks) + opening.cycle_ticks) % opening.cycle_ticks;
    return phase < opening.open_ticks;
  }

  // These gates depend only on the route and topology. Timed phases and
  // mover class filters are still evaluated on every call.
  private openingsAlong(via: NavigationGates) {
    let gates = this.routeOpenings.get(via);
    if (gates) return gates;
    gates = [];
    let previousSection: string | undefined;
    for (let i = 0; i + 1 < via.length; i++) {
      const [progress, node] = via[i]!;
      const section = this.outgoing[node]?.get(via[i + 1]![1])?.section;
      const nodeOpenings = this.openingsByNode.get(node);
      const sectionOpenings = section !== undefined && section !== previousSection ? this.openingsBySection.get(section) : undefined;
      if (nodeOpenings || sectionOpenings) gates.push({ progress, openings: [...nodeOpenings ?? [], ...sectionOpenings ?? []] });
      previousSection = section;
    }
    this.routeOpenings.set(via, gates);
    return gates;
  }

  /**
   * Returns the step along `via` where an approaching mover must wait for a currently closed
   * timed opening at `tick`, or undefined when all upcoming openings are open. A mover already
   * inside a gated section or past a gated node finishes clearing it without stopping.
   */
  openingStopStep(via: NavigationGates, progressSteps: number, totalSteps: number, tick: number, moverClasses?: ReadonlySet<string>): number | undefined {
    if (!this.hasOpenings || via.length < 2) return undefined;
    const current = progressSteps / totalSteps;
    for (const { progress, openings } of this.openingsAlong(via)) {
      if (progress < current - 1e-11) continue;
      for (const opening of openings)
        if (this.openingApplies(opening, moverClasses) && !this.openingOpenAt(opening, tick))
          return Math.max(progressSteps, progress * totalSteps);
    }
    return undefined;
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
  private routesTo(goal: number, filterKey = "", classes?: ReadonlySet<string>, altitude?: readonly [number, number]): Int32Array {
    const next = new Int32Array(this.nodes.length).fill(-1);
    const cost = new Float64Array(this.nodes.length).fill(Infinity);
    const settled = new Uint8Array(this.nodes.length);
    const queue: Entry[] = [[0, goal]];
    cost[goal] = 0;
    const filter = filterKey !== "" || classes !== undefined || altitude !== undefined;
    while (queue.length) {
      const [length, node] = dequeue(queue);
      if (settled[node]) continue;
      settled[node] = 1;
      const toY = this.nodes[node]![1];
      for (const edge of this.incoming[node]) {
        if (settled[edge.from] || (edge.section && this.closed.has(edge.section))) continue;
        if (filter && !linkAllowedForProfile(edge.classes, this.nodes[edge.from]![1], toY, classes, altitude)) continue;
        if (!filter && edge.classes && edge.classes.length > 0) continue;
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
    if (filterKey === "") this.paths.set(goal, next);
    else this.profilePaths.set(`${filterKey}\u0000${goal}`, next);
    return next;
  }

  route(start: number, goal: number, filterKey = "", classes?: ReadonlySet<string>, altitude?: readonly [number, number]): number[] | undefined {
    const next = filterKey === ""
      ? (this.paths.get(goal) ?? this.routesTo(goal))
      : (this.profilePaths.get(`${filterKey}\u0000${goal}`) ?? this.routesTo(goal, filterKey, classes, altitude));
    if (start !== goal && next[start] < 0) return;
    const sequence = [start];
    while (start !== goal) {
      start = next[start];
      sequence.push(start);
    }
    return sequence;
  }
}
