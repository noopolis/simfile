// Unsensed people move as counts along links. A camera never enters this state.
// Full spacing runs only while a link sits inside an in-world observer radius.

import { parseDurationSeconds } from "../kernel/duration.js";
import { scheduledTripPackets } from "./group-flow-trips.js";
import type { Simfile } from "../schema/model.js";

const tickMetres = (simfile: Simfile): number => {
  const raw = simfile.clock.sim_per_tick ?? simfile.clock.tick;
  const seconds = typeof raw === "string" ? parseDurationSeconds(raw) : 1;
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 1;
};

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
}

interface Packet {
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
}

export interface FlowTick {
  readonly loads: Readonly<Record<string, number>>;
  readonly travelling: number;
  /** People standing at a place: not yet left, or arrived and not yet on a later leg. */
  readonly at: Readonly<Record<string, number>>;
  readonly queue: number;
  readonly crossingTicks: number;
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
  private readonly byKey = new Map<string, FlowLink>();
  private readonly ends = new Map<string, { x0: number; z0: number; x1: number; z1: number }>();
  private observers: readonly FlowObserver[] = [];
  private crossingTicks = 0;
  private queue = 0;
  private crossed = 0;
  private targetCross = 0;
  private now = 0;

  constructor(build: FlowBuild) {
    for (const link of build.links) {
      this.byKey.set(keyOf(link.from, link.to), link);
      const a = build.nodes[link.from];
      const b = build.nodes[link.to];
      if (a && b) this.ends.set(keyOf(link.from, link.to), { x0: a.x, z0: a.z, x1: b.x, z1: b.z });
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
    this.observers = observers;
  }

  get population(): number {
    return this.packets.reduce((sum, packet) => sum + packet.count, 0);
  }

  step(): FlowTick {
    const tick = this.now;
    this.now += 1;
    const loads: Record<string, number> = {};
    let travelling = 0;
    let queue = 0;
    for (const packet of this.packets) {
      if (packet.count <= 0 || tick < packet.departTick || packet.linkIndex >= packet.route.length - 1) continue;
      const from = packet.route[packet.linkIndex]!;
      const to = packet.route[packet.linkIndex + 1]!;
      const key = keyOf(from, to);
      const link = this.byKey.get(key);
      if (!link) continue;
      loads[key] = (loads[key] ?? 0) + packet.count;
      travelling += packet.count;
      if (this.segmentSensed(key)) {
        const sensedCount = Math.min(packet.count, 2500);
        if (!packet.sensed || packet.sensed.length !== sensedCount) packet.sensed = seedLine(sensedCount, packet.spacing, packet.offset);
        const moved = stepSpaced(packet.sensed, packet.speed, packet.spacing, link.length);
        queue += moved.queue;
        const lead = packet.sensed[0] ?? 0;
        packet.offset = lead;
        if (lead >= link.length - 1e-6) this.advance(packet);
      } else {
        packet.sensed = undefined;
        // Trip duration comes from the routine's takes. Link load stays on the sample.
        packet.offset += packet.speed;
        if (packet.offset >= link.length) this.advance(packet);
      }
    }
    if (this.crossed < this.targetCross) this.crossingTicks += 1;
    this.queue = queue;
    return { loads, travelling, at: this.standing(tick), queue, crossingTicks: this.crossingTicks };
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
      const from = packet.route[packet.linkIndex]!;
      const to = packet.route[packet.linkIndex + 1]!;
      const link = this.byKey.get(keyOf(from, to));
      if (!link) return;
      const room = link.length - packet.offset;
      if (left < room) { packet.offset += left; return; }
      left -= room;
      this.advance(packet);
    }
  }

  private advance(packet: Packet): void {
    packet.linkIndex += 1;
    packet.offset = 0;
    packet.sensed = undefined;
    if (packet.linkIndex < packet.route.length - 1) return;
    if (packet.loop) {
      packet.route.reverse();
      packet.linkIndex = 0;
      return;
    }
    this.crossed += packet.count;
  }

  private segmentSensed(key: string): boolean {
    const seg = this.ends.get(key);
    if (!seg) return false;
    for (const eye of this.observers) {
      if (segmentHits(seg.x0, seg.z0, seg.x1, seg.z1, eye.x, eye.z, eye.radius)) return true;
    }
    return false;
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

const RIDER_SAMPLE = 16, SERVICE_MODE = new Set(["bus", "subway", "train", "tram", "ferry"]);

export const flowRiderIds = (
  simfile: Pick<Simfile, "cohorts" | "policies">,
  members: { cohortOf(id: string): string | undefined; ids(): Iterable<string> }
): string[] => {
  const byCohort = new Map<string, string[]>();
  const planners = new Set<string>();
  for (const id of members.ids()) {
    const cohortId = members.cohortOf(id);
    const policy = cohortId ? simfile.policies?.[simfile.cohorts?.[cohortId]?.policy ?? ""] : undefined;
    const rides = !!policy?.modes && Object.entries(policy.modes).some(([mode, weight]) => SERVICE_MODE.has(mode) && weight > 0);
    if (!cohortId || !rides) continue;
    if (policy?.estimate === "planner") planners.add(cohortId);
    const list = byCohort.get(cohortId);
    if (list) list.push(id);
    else byCohort.set(cohortId, [id]);
  }
  const picked: string[] = [];
  for (const [cohortId, list] of byCohort) {
    if (planners.size > 0 && !planners.has(cohortId)) continue;
    const n = Math.min(RIDER_SAMPLE, list.length);
    for (let i = 0; i < n; i += 1) picked.push(list[Math.min(list.length - 1, Math.floor(((i + 0.5) * list.length) / n))]!);
  }
  return picked;
};

const firstPlace = (places: string[] | Record<string, number> | undefined): string | undefined => {
  if (!places) return undefined;
  return Array.isArray(places) ? places[0] : Object.keys(places)[0];
};

/** A goal or anchor may name a place, or an anchor whose places are listed on the cohort. */
const resolvePlaceId = (
  ref: string | Record<string, number> | undefined,
  anchors: Record<string, string[] | Record<string, number>>
): string | undefined => {
  if (!ref) return undefined;
  if (typeof ref !== "string") return firstPlace(ref);
  const anchored = anchors[ref];
  return anchored ? firstPlace(anchored) : ref;
};

/** One packet per cohort, on the shortest walk from its start to its first trip. */
export const groupFlowsFromSimfile = (simfile: Simfile): GroupFlows | undefined => {
  const nav = simfile.navigation;
  const cohorts = simfile.cohorts;
  if (!usesGroupFlows(simfile) || !nav || !cohorts) return undefined;
  const spacing = nav.foot_spacing ?? 0.65;
  const nodes: FlowNode[] = nav.nodes.map((pose) => ({ x: pose[0], z: pose[2] }));
  const adj: number[][] = nodes.map(() => []);
  const links: FlowLink[] = [];
  for (const spec of nav.links) {
    const from = spec[0];
    const to = spec[1];
    const a = nodes[from];
    const b = nodes[to];
    if (!a || !b) continue;
    const corridor = typeof spec[2] === "string" ? spec[2] : `${from}>${to}`;
    links.push(linkBetween(a, b, from, to, spacing, corridor));
    adj[from]!.push(to);
  }
  const placeNode = (placeId: string | undefined): number | undefined => {
    if (!placeId) return undefined;
    const at = simfile.places[placeId]?.at;
    return typeof at === "number" ? at : undefined;
  };
  const packets = scheduledTripPackets(simfile, nodes, spacing, tickMetres(simfile), placeNode, resolvePlaceId, (from, to) => shortest(adj, from, to));
  if (!packets.length) return undefined;
  const flows = new GroupFlows({ nodes, links, packets });
  const radius = nav.detail_radius ?? 40;
  const eyes: FlowObserver[] = [];
  for (const [id, placeId] of Object.entries(simfile.presence)) {
    const node = placeNode(placeId);
    const pose = node === undefined ? undefined : nav.nodes[node];
    if (!pose) continue;
    eyes.push({ id, x: pose[0], z: pose[2], radius });
  }
  for (const [id, body] of Object.entries(simfile.bodies ?? {})) eyes.push({ id, x: body.at[0], z: body.at[2], radius });
  flows.setObservers(eyes);
  return flows;
};

const shortest = (adj: readonly number[][], from: number, to: number): number[] | undefined => {
  if (from === to) return [from];
  const prev = new Int32Array(adj.length).fill(-1);
  const seen = new Uint8Array(adj.length);
  const queue = [from];
  seen[from] = 1;
  for (let head = 0; head < queue.length; head += 1) {
    const node = queue[head]!;
    for (const next of adj[node] ?? []) {
      if (seen[next]) continue;
      seen[next] = 1;
      prev[next] = node;
      if (next === to) {
        const route = [to];
        let cursor = node;
        while (cursor !== -1) { route.push(cursor); if (cursor === from) break; cursor = prev[cursor] ?? -1; }
        route.reverse();
        return route;
      }
      queue.push(next);
    }
  }
  return undefined;
};
