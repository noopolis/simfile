// The crowd that travels as groups: their walks on the navigation links, and their journeys.

import type { Simfile } from "../schema/model.js";
import type { CohortMembers } from "./cohort-members.js";
import { holderAccessProfile } from "../schema/access.js";
import { resolveProfileById } from "../schema/profiles.js";
import { FlowJourneys } from "./group-flow-journeys.js";
import { classGate, linkSpecClasses, profileNetworks } from "./group-flow-profiles.js";
import { FlowRides } from "./group-flow-rides.js";
import { flowGroups, travelsAsGroups } from "./group-flow-trips.js";
import { GroupFlows, linkBetween, usesGroupFlows, type FlowLink, type FlowNode, type FlowObserver, type FlowTick } from "./group-flows.js";
import type { RoutePlanner } from "./route-planner.js";
import type { ScheduledServices } from "./scheduled-services.js";
import type { TravelOptions } from "./trace-compile.js";

export interface GroupFlowDeps {
  members?: CohortMembers;
  travelOptions: TravelOptions;
  planners: ReadonlyMap<string, RoutePlanner>;
  seed: string;
  secondsPerTick: number;
  /** The service world whose bodies the groups board, when there is one. */
  services?: ScheduledServices;
}

/** A tick of the travelling groups; worlds with riding profiles also split loads by profile and count trips and parked vehicles. */
export interface GroupFlowTick extends FlowTick {
  readonly rides?: {
    readonly loads: Readonly<Record<string, Readonly<Record<string, number>>>>;
    readonly entered: Readonly<Record<string, Readonly<Record<string, number>>>>;
    readonly travelling: Readonly<Record<string, number>>;
    readonly trips: Readonly<Record<string, number>>;
    readonly parked: Readonly<Record<string, Readonly<Record<string, number>>>>;
  };
}

export interface GroupFlowWorld {
  readonly journeys: FlowJourneys;
  step(tick: number, summary?: boolean): GroupFlowTick;
}

/** The travelling groups of a world with `navigation.flow_groups`, or nothing when it has none. */
export const groupFlowsFromSimfile = (simfile: Simfile, deps: GroupFlowDeps): GroupFlowWorld | undefined => {
  const nav = simfile.navigation;
  if (!usesGroupFlows(simfile) || !nav || !deps.members) return undefined;
  if (!deps.members.cohortIds.some(id => travelsAsGroups(simfile, id))) return undefined;
  const spacing = nav.foot_spacing ?? 0.65;
  const nodes: FlowNode[] = nav.nodes.map((pose) => ({ x: pose[0], z: pose[2] }));
  const adj: number[][] = nodes.map(() => []);
  const links: FlowLink[] = [];
  const lengths = new Map<string, number>();
  const walkBack: { to: number; length: number }[][] = nodes.map(() => []);
  for (const spec of nav.links) {
    if (!pedestrianLink(spec)) continue;
    const [from, to] = spec;
    const a = nodes[from], b = nodes[to];
    if (!a || !b) continue;
    const link = linkBetween(a, b, from, to, spacing, typeof spec[2] === "string" ? spec[2] : `${from}>${to}`);
    links.push(link);
    lengths.set(`${from}>${to}`, link.length);
    adj[from]!.push(to);
    walkBack[to]!.push({ to: from, length: link.length });
  }
  const closed = classGate(nav.openings, (classes) => !classes || classes.length === 0 || classes.includes("w"));
  const flows = new GroupFlows({ nodes, links, packets: [], ...(closed && { closed }) });
  const radius = nav.detail_radius ?? 40;
  const nodeOf = (place: string): number | undefined => {
    const at = simfile.places[place]?.at;
    return typeof at === "number" ? at : undefined;
  };
  const eyes: FlowObserver[] = [];
  for (const [id, place] of Object.entries(simfile.presence)) {
    const node = nodeOf(place), pose = node === undefined ? undefined : nav.nodes[node];
    if (pose) eyes.push({ id, x: pose[0], z: pose[2], radius });
  }
  for (const [id, body] of Object.entries(simfile.bodies ?? {})) eyes.push({ id, x: body.at[0], z: body.at[2], radius });
  flows.setObservers(eyes);
  // Local visit demand reserves the crossing links for those journeys. Other routes use
  // parallel streets where connected. If no alternative exists, share the crossing budget.
  const reserved = new Set(nav.flow_demand?.visits.flatMap(v => (v.edges ?? []).flatMap(([a,b]) => [a + ">" + b, b + ">" + a])));
  const through = reserved.size ? adj.map((row, i) => row.filter(j => !reserved.has(i + ">" + j))) : adj;
  const walks = new Map<string, { route: readonly number[]; metres: number } | undefined>();
  const walkRoute = (from: string, to: string, local = false) => {
    const key = `${local}\u0000${from}\u0000${to}`;
    if (walks.has(key)) return walks.get(key);
    const a = nodeOf(from), b = nodeOf(to);
    const route = a === undefined || b === undefined ? undefined
      : local || through === adj ? shortest(adj, a, b) : shortest(through, a, b) ?? shortest(adj, a, b);
    let metres = 0;
    for (let i = 0; route && i < route.length - 1; i += 1) metres += lengths.get(`${route[i]}>${route[i + 1]}`) ?? 0;
    const walk = route && { route, metres };
    walks.set(key, walk);
    return walk;
  };
  const ridden = new Set<string>();
  for (const cohort of deps.members.cohortIds) {
    const own = holderAccessProfile(simfile, deps.members.cohort(cohort)!);
    if (own !== undefined && simfile.movement_profiles?.[own]?.flow_groups === true) ridden.add(own);
  }
  const networks = profileNetworks(simfile, ridden, nodes, spacing);
  const rideFlows = new Map([...networks].map(([id, network]) => [id, network.flows]));
  const walkSpeed = resolveProfileById(simfile, "walk").speed ?? simfile.movement?.walk_speed ?? 1.34;
  const rides = networks.size > 0 ? new FlowRides({ simfile, networks, walkSpeed, secondsPerTick: deps.secondsPerTick, walkBack, walkRoute }) : undefined;
  const journeys = new FlowJourneys({ ...deps, simfile, members: deps.members, flows, spacing, walkRoute, ...(rides && { rides, rideFlows }) }, flowGroups(simfile, deps.members));
  if (deps.services) {
    deps.services.crowd = journeys;
    journeys.boarding = true;
    journeys.onTransit = (kind, agent, line, body, stop) => { deps.services!.transitions.push({ kind, agent, service: line, body, stop }); };
  }
  return {
    journeys,
    step(tick, summary) {
      journeys.beforeWalk(tick);
      const walked = flows.step(tick, summary);
      const ridden = [...rideFlows].map(([id, ride]) => [id, ride.step(tick, summary)] as const);
      journeys.afterWalk(flows.takeArrivals(), tick);
      for (const [, ride] of rideFlows) journeys.afterWalk(ride.takeArrivals(), tick);
      const { at, travelling } = journeys.counts();
      // A group whose next leg was launched after its flows stepped is still on its way this tick.
      const base = { ...walked, at, travelling: Math.max(0, walked.travelling + flows.starting + travelling) };
      if (!rides) return base;
      const loads = { ...walked.loads };
      let riding = 0;
      for (const [id, tickOf] of ridden) {
        Object.assign(loads, tickOf.loads);
        riding += tickOf.travelling + rideFlows.get(id)!.starting;
      }
      const { trips, parked } = journeys.takeTrips();
      return {
        ...base, loads, travelling: base.travelling + riding, queue: walked.queue + ridden.reduce((sum, [, t]) => sum + t.queue, 0),
        rides: {
          loads: Object.fromEntries(ridden.map(([id, t]) => [id, t.loads])),
          entered: Object.fromEntries(ridden.map(([id, t]) => [id, t.entered ?? {}])),
          travelling: Object.fromEntries(ridden.map(([id, t]) => [id, t.travelling + rideFlows.get(id)!.starting])),
          trips, parked
        }
      };
    }
  };
};

/** A link the walking crowd may use: class `w`, a walk section, or an unclassified legacy link. Roads, cycleways and rails stay out. */
export const pedestrianLink = (spec: readonly unknown[]): boolean => {
  const third = spec[2];
  const fourth = spec[3];
  const options = (third && typeof third === "object" ? third : fourth && typeof fourth === "object" ? fourth : undefined) as { classes?: readonly string[] } | undefined;
  const classes = options?.classes;
  if (classes && classes.length > 0) return classes.includes("w");
  const section = typeof third === "string" ? third : undefined;
  return section === undefined || section.startsWith("walk/");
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
