// Unsensed people move as counts along links. A camera never enters this state.
// Full spacing runs only while a link sits inside an in-world observer radius.

import type { Simfile } from "../schema/model.js";

export interface FlowObserver {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly radius: number;
}

export interface FlowNode {
  readonly x: number;
  readonly z: number;
}

export interface FlowLink {
  readonly from: number;
  readonly to: number;
  readonly corridor: string;
  readonly length: number;
  readonly capacity: number;
}

export interface FlowBuild {
  readonly nodes: readonly FlowNode[];
  readonly links: readonly FlowLink[];
  /** People who share one route, already outdoors. */
  readonly packets: readonly { id: string; count: number; route: readonly number[]; speed: number; spacing: number; loop?: boolean; departTick?: number; startedMetres?: number; fromPlace?: string; toPlace?: string; chain?: string; seq?: number }[];
  /** True when the crowd must wait before entering this node on this tick. */
  readonly closed?: (node: number, tick: number) => boolean;
  /** Count the people who enter each link on each tick (`FlowTick.entered`). */
  readonly countEntries?: boolean;
}

interface Packet {
  previousLink?: number;
  previousOffset?: number;
  id: string;
  count: number;
  route: number[];
  linkIndex: number;
  /** Metres along the current link, for the lead of an unsensed blob. */
  offset: number;
  speed: number;
  spacing: number;
  /** Set only while this link is sensed. One offset per person, lead first. */
  sensed: Float64Array | undefined;
  /** Walk back along the same links when the trip ends, so the count stays on the street. */
  loop: boolean;
  /** Sim tick when this slice leaves. Earlier ticks it is indoors. */
  departTick: number;
  fromPlace?: string;
  toPlace?: string;
  chain?: string;
  seq?: number;
  /** The journey walking this packet: told when the walk ends, then the packet is spent. */
  owner?: number;
}

export interface FlowTick {
  readonly loads: Readonly<Record<string, number>>;
  readonly travelling: number;
  /** People standing at a place: not yet left, or arrived and not yet on a later leg. */
  readonly at: Readonly<Record<string, number>>;
  readonly queue: number;
  readonly crossingTicks: number;
  /** People who entered each link this tick, when the build counts entries. */
  readonly entered?: Readonly<Record<string, number>>;
}

const keyOf = (from: number, to: number): string => `${from}>${to}`;

/** Single-file spacing. The lead walks at free speed. Followers keep `spacing`. */
export const stepSpaced = (offsets: Float64Array, speed: number, spacing: number, length: number): { queue: number; exited: number } => {
  let queue = 0;
  const leadRoom = length - (offsets[0] ?? 0);
  const leadStep = Math.min(speed, Math.max(0, leadRoom));
  if (offsets.length > 0) {
    if (leadStep <= 1e-9 && (offsets[0] ?? 0) < length - 1e-9) queue += 1;
    offsets[0] = (offsets[0] ?? 0) + leadStep;
  }
  for (let i = 1; i < offsets.length; i += 1) {
    const room = (offsets[i - 1] ?? 0) - spacing - (offsets[i] ?? 0);
    const step = Math.min(speed, Math.max(0, room));
    if (step <= 1e-9) queue += 1;
    offsets[i] = (offsets[i] ?? 0) + step;
  }
  return { queue, exited: (offsets[0] ?? 0) >= length - 1e-9 ? 1 : 0 };
};

export class GroupFlows {
  private readonly packets: Packet[] = [];
  private readonly links: Map<number, FlowLink & { key: string }>[] = [];
  private readonly hasChains: boolean;
  private readonly ends = new Map<string, { x0: number; z0: number; x1: number; z1: number }>();
  private readonly sensedLinks = new Map<string, boolean>();
  private observers: readonly FlowObserver[] = [];
  private crossingTicks = 0;
  private queue = 0;
  private crossed = 0;
  private targetCross = 0;
  private now = 0;
  private readonly closed?: (node: number, tick: number) => boolean;
  private arrivals: number[] = [];
  private spent = 0;
  /** People launched since the last step: they set off on the next one and are on their way meanwhile. */
  private setOff = 0;
  private entries?: Record<string, number>;
  private readonly countEntries: boolean;

  constructor(build: FlowBuild) {
    this.closed = build.closed;
    this.countEntries = !!build.countEntries;
    this.hasChains = build.packets.some(p => !!(p.fromPlace || p.toPlace));
    for (const link of build.links) {
      const key = keyOf(link.from, link.to);
      (this.links[link.from] ??= new Map()).set(link.to, { ...link, key });
      const a = build.nodes[link.from];
      const b = build.nodes[link.to];
      if (a && b) this.ends.set(key, { x0: a.x, z0: a.z, x1: b.x, z1: b.z });
    }
    for (const spec of build.packets) {
      this.packets.push({
        id: spec.id, count: spec.count, route: [...spec.route], linkIndex: 0, offset: 0,
        speed: spec.speed, spacing: spec.spacing, sensed: undefined, loop: spec.loop === true,
        departTick: spec.departTick ?? 0, fromPlace: spec.fromPlace, toPlace: spec.toPlace,
        chain: spec.chain, seq: spec.seq,
      });
      if ((spec.startedMetres ?? 0) > 0) this.place(this.packets[this.packets.length - 1]!, spec.startedMetres ?? 0);
      this.targetCross += spec.count;
    }
  }

  /** In-world observers only. A camera must not be passed here. */
  setObservers(observers: readonly FlowObserver[]): void {
    this.sensedLinks.clear();
    this.observers = observers;
  }

  /** Sets a journey's group walking along `route` from this tick; its end is reported by `takeArrivals`. */
  launch(id: string, count: number, route: readonly number[], speed: number, spacing: number, owner: number): void {
    this.packets.push({ id, count, route: [...route], linkIndex: 0, offset: 0, speed, spacing, sensed: undefined, loop: false, departTick: this.now, owner });
    this.targetCross += count;
    this.setOff += count;
  }

  /** People launched after the last step, as when one leg of a trip ends and the next begins: the next step moves them. */
  get starting(): number {
    return this.setOff;
  }

  /** Journeys whose walks ended since the last call, in walking order. */
  takeArrivals(): number[] {
    const done = this.arrivals;
    this.arrivals = [];
    if (this.spent > 64 && this.spent * 2 > this.packets.length) {
      // Compact in order without copying the array or spreading it onto the stack.
      let live = 0;
      for (const packet of this.packets)
        if (packet.owner === undefined || packet.count > 0) this.packets[live++] = packet;
      this.packets.length = live;
      this.spent = 0;
    }
    return done;
  }

  /** Only walking legs still active after the tick, including launches following a transfer. */
  eachWalk(visit: (owner: number, path: number[], approach: number[]) => void): void {
    for (const packet of this.packets) {
      if (!packet.count || packet.owner === undefined) continue;
      const path: number[] = [];
      const start = packet.previousLink ?? packet.linkIndex;
      for (let i = start; i <= packet.linkIndex; i++) {
        const key = keyOf(packet.route[i]!, packet.route[i + 1]!);
        const edge = this.ends.get(key);
        if (!edge) break;
        const { x0, z0, x1, z1 } = edge;
        const length = this.links[packet.route[i]!]!.get(packet.route[i + 1]!)!.length || 1;
        const point = (at: number): void => { path.push(x0 + (x1 - x0) * at, z0 + (z1 - z0) * at); };
        if (i === start) point((packet.previousOffset ?? 0) / length);
        point(i < packet.linkIndex ? 1 : packet.offset / length);
      }
      const approach: number[] = [];
      let span = 0;
      for (let i = start; i >= 0 && span < (packet.count + 8) * packet.spacing; i--) {
        const edge = this.ends.get(keyOf(packet.route[i]!, packet.route[i + 1]!));
        if (!edge) break;
        span += Math.hypot(edge.x0 - (approach.at(-2) ?? path[0]!), edge.z0 - (approach.at(-1) ?? path[1]!));
        approach.push(edge.x0, edge.z0);
      }
      if (path.length >= 4) visit(packet.owner, path, approach);
    }
  }

  get population(): number {
    return this.packets.reduce((sum, packet) => sum + packet.count, 0);
  }

  step(tick = this.now, summary = false): FlowTick {
    const at = tick;
    this.now = at + 1;
    this.setOff = 0;
    const loads: Record<string, number> = {};
    let travelling = 0;
    let queue = 0;
    const entries = this.entries = this.countEntries && !summary ? {} : undefined;
    for (const packet of this.packets) {
      if (packet.count <= 0 || at < packet.departTick || packet.linkIndex >= packet.route.length - 1) continue;
      const from = packet.route[packet.linkIndex]!, to = packet.route[packet.linkIndex + 1]!;
      const link = this.links[from]?.get(to);
      if (!link) continue;
      packet.previousLink = packet.linkIndex; packet.previousOffset = packet.offset;
      const key = link.key;
      if (!summary) loads[key] = (loads[key] ?? 0) + packet.count;
      if (this.observers.length && this.segmentSensed(key)) {
        const sensedCount = Math.min(packet.count, 2500);
        if (!packet.sensed || packet.sensed.length !== sensedCount) packet.sensed = seedLine(sensedCount, packet.spacing, packet.offset);
        const moved = stepSpaced(packet.sensed, packet.speed, packet.spacing, link.length);
        queue += moved.queue;
        const lead = packet.sensed[0] ?? 0;
        packet.offset = lead;
        if (lead >= link.length - 1e-6) this.enter(packet, to, at, link.length);
      } else {
        packet.sensed = undefined;
        // The walk's duration sets its speed; what is left of a step carries onto the next link.
        packet.offset += packet.speed;
        for (let next: FlowLink | undefined = link; next && packet.count > 0 && packet.offset >= next.length;) {
          if (this.held(packet, next.to, at)) { packet.offset = next.length - 1e-4; break; }
          const left = packet.offset - next.length;
          this.advance(packet);
          if (packet.linkIndex >= packet.route.length - 1) break;
          packet.offset = left;
          next = this.links[packet.route[packet.linkIndex]!]?.get(packet.route[packet.linkIndex + 1]!);
        }
      }
      // Counted after its step: a group that arrived this tick stands at its place and is not also on its way.
      if (packet.count > 0 && packet.linkIndex < packet.route.length - 1) travelling += packet.count;
    }
    if (this.crossed < this.targetCross) this.crossingTicks += 1;
    this.queue = queue;
    return { loads, travelling, at: this.hasChains ? this.standing(at) : {}, queue, crossingTicks: this.crossingTicks, ...(entries && { entered: entries }) };
  }

  /** One place per chain: the latest leg that has left, or the first leg's origin when none has. */
  private standing(tick: number): Record<string, number> {
    const chosen = new Map<string, { seq: number; started: boolean; place?: string; count: number }>();
    for (const packet of this.packets) {
      if (!packet.fromPlace && !packet.toPlace) continue;
      const chain = packet.chain ?? packet.id;
      const seq = packet.seq ?? 0;
      const started = tick >= packet.departTick;
      const arrived = packet.linkIndex >= packet.route.length - 1;
      const place = !started ? packet.fromPlace : arrived ? packet.toPlace : undefined;
      const prev = chosen.get(chain);
      const take = !prev
        || (started && (!prev.started || seq >= prev.seq))
        || (!started && !prev.started && seq < prev.seq);
      if (take) chosen.set(chain, { seq, started, place, count: packet.count });
    }
    const at: Record<string, number> = {};
    for (const { place, count } of chosen.values()) {
      if (!place || count <= 0) continue;
      at[place] = (at[place] ?? 0) + count;
    }
    return at;
  }
  private place(packet: Packet, metres: number): void {
    let left = metres;
    while (left > 0 && packet.linkIndex < packet.route.length - 1) {
      const from = packet.route[packet.linkIndex]!, to = packet.route[packet.linkIndex + 1]!;
      const link = this.links[from]?.get(to);
      if (!link) return;
      const room = link.length - packet.offset;
      if (left < room) { packet.offset += left; return; }
      if (this.held(packet, to, 0)) { packet.offset = link.length - 1e-4; return; }
      left -= room;
      this.advance(packet);
    }
  }
  private shut(node: number, tick: number): boolean {
    return this.closed?.(node, tick) === true;
  }

  /** Stop before a closed node, and before the short stub that only exists to cross into one. */
  private held(packet: Packet, to: number, tick: number): boolean {
    if (this.shut(to, tick)) return true;
    const next = packet.route[packet.linkIndex + 2];
    if (next === undefined || !this.shut(next, tick)) return false;
    const link = this.links[to]?.get(next);
    return link !== undefined && link.length <= 2.6;
  }
  private enter(packet: Packet, to: number, tick: number, length: number): void {
    if (this.held(packet, to, tick)) {
      if (packet.sensed && packet.sensed.length > 0) packet.sensed[0] = Math.min(packet.sensed[0] ?? length, length - 1e-4);
      return;
    }
    this.advance(packet);
  }
  private advance(packet: Packet): void {
    packet.linkIndex += 1;
    packet.offset = 0;
    packet.sensed = undefined;
    if (packet.linkIndex < packet.route.length - 1) {
      if (this.entries) {
        const key = keyOf(packet.route[packet.linkIndex]!, packet.route[packet.linkIndex + 1]!);
        this.entries[key] = (this.entries[key] ?? 0) + packet.count;
      }
      return;
    }
    if (packet.loop) {
      packet.route.reverse();
      packet.linkIndex = 0;
      return;
    }
    this.crossed += packet.count;
    if (packet.owner === undefined) return;
    this.arrivals.push(packet.owner);
    packet.count = 0;
    this.spent += 1;
  }
  private segmentSensed(key: string): boolean {
    const cached = this.sensedLinks.get(key);
    if (cached !== undefined) return cached;
    const s = this.ends.get(key);
    const hit = !!s && this.observers.some(eye => segmentHits(s.x0, s.z0, s.x1, s.z1, eye.x, eye.z, eye.radius));
    this.sensedLinks.set(key, hit);
    return hit;
  }

  /** Link loads plus how far each packet has walked. Cameras are not in here. */
  digest(): string {
    const loads: Record<string, number> = {};
    const walk: { id: string; linkIndex: number; offset: number; count: number }[] = [];
    for (const packet of this.packets) {
      walk.push({ id: packet.id, linkIndex: packet.linkIndex, offset: Math.round(packet.offset * 1000) / 1000, count: packet.count });
      if (packet.linkIndex >= packet.route.length - 1) continue;
      const key = keyOf(packet.route[packet.linkIndex]!, packet.route[packet.linkIndex + 1]!);
      loads[key] = (loads[key] ?? 0) + packet.count;
    }
    walk.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    return JSON.stringify({ loads, walk, queue: this.queue, crossingTicks: this.crossingTicks });
  }
}

const seedLine = (count: number, spacing: number, lead: number): Float64Array => {
  const out = new Float64Array(count);
  for (let i = 0; i < count; i += 1) out[i] = Math.max(0, lead - i * spacing);
  return out;
};

const segmentHits = (x0: number, z0: number, x1: number, z1: number, x: number, z: number, radius: number): boolean => {
  const dx = x1 - x0;
  const dz = z1 - z0;
  const len2 = dx * dx + dz * dz;
  const t = len2 <= 1e-9 ? 0 : Math.min(1, Math.max(0, ((x - x0) * dx + (z - z0) * dz) / len2));
  const px = x0 + dx * t - x;
  const pz = z0 + dz * t - z;
  return px * px + pz * pz <= radius * radius;
};

/** Draw-only people inside a camera rectangle. The seed places them. Nothing here is simulated. */
export const visualPeople = (
  build: FlowBuild,
  loads: Readonly<Record<string, number>>,
  camera: { minX: number; maxX: number; minZ: number; maxZ: number },
  seed: number,
  cap: number
): { x: number; z: number; heading: number }[] => {
  const out: { x: number; z: number; heading: number }[] = [];
  let n = seed >>> 0;
  const next = (): number => {
    n = (Math.imul(n, 1664525) + 1013904223) >>> 0;
    return n / 4294967296;
  };
  for (const link of build.links) {
    const count = loads[keyOf(link.from, link.to)] ?? 0;
    if (count <= 0) continue;
    const a = build.nodes[link.from];
    const b = build.nodes[link.to];
    if (!a || !b) continue;
    for (let i = 0; i < count && out.length < cap; i += 1) {
      const t = (i + 0.5) / count;
      const x = a.x + (b.x - a.x) * t + (next() - 0.5) * 0.4;
      const z = a.z + (b.z - a.z) * t + (next() - 0.5) * 0.4;
      if (x < camera.minX || x > camera.maxX || z < camera.minZ || z > camera.maxZ) continue;
      out.push({ x, z, heading: Math.atan2(b.x - a.x, b.z - a.z) });
    }
  }
  return out;
};

export const linkBetween = (from: FlowNode, to: FlowNode, indexFrom: number, indexTo: number, spacing: number, corridor: string): FlowLink => {
  const length = Math.max(0.5, Math.hypot(to.x - from.x, to.z - from.z));
  return { from: indexFrom, to: indexTo, corridor, length, capacity: Math.max(4, length / Math.max(0.5, spacing)) };
};

export const usesGroupFlows = (simfile: Pick<Simfile, "navigation">): boolean => simfile.navigation?.flow_groups === true;
