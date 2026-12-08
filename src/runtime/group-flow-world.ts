// The crowd that travels as groups: their walks on the navigation links, and their journeys.

import type { Simfile } from "../schema/model.js";
import type { CohortMembers } from "./cohort-members.js";
import { FlowJourneys } from "./group-flow-journeys.js";
import { flowGroups } from "./group-flow-trips.js";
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

export interface GroupFlowWorld {
  readonly journeys: FlowJourneys;
  step(tick: number): FlowTick;
}

/** The travelling groups of a world with `navigation.flow_groups`, or nothing when it has none. */
export const groupFlowsFromSimfile = (simfile: Simfile, deps: GroupFlowDeps): GroupFlowWorld | undefined => {
  const nav = simfile.navigation;
  if (!usesGroupFlows(simfile) || !nav || !deps.members) return undefined;
  const specs = flowGroups(simfile, deps.members);
  if (specs.length === 0) return undefined;
  const spacing = nav.foot_spacing ?? 0.65;
  const nodes: FlowNode[] = nav.nodes.map((pose) => ({ x: pose[0], z: pose[2] }));
  const adj: number[][] = nodes.map(() => []);
  const links: FlowLink[] = [];
  const lengths = new Map<string, number>();
  for (const spec of nav.links) {
    if (!pedestrianLink(spec)) continue;
    const [from, to] = spec;
    const a = nodes[from], b = nodes[to];
    if (!a || !b) continue;
    const link = linkBetween(a, b, from, to, spacing, typeof spec[2] === "string" ? spec[2] : `${from}>${to}`);
    links.push(link);
    lengths.set(`${from}>${to}`, link.length);
    adj[from]!.push(to);
  }
  const closed = walkGate(nav.openings ?? []);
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
  const walks = new Map<string, { route: readonly number[]; metres: number } | undefined>();
  const walkRoute = (from: string, to: string) => {
    const key = `${from}\u0000${to}`;
    if (walks.has(key)) return walks.get(key);
    const a = nodeOf(from), b = nodeOf(to);
    const route = a === undefined || b === undefined ? undefined : shortest(adj, a, b);
    let metres = 0;
    for (let i = 0; route && i < route.length - 1; i += 1) metres += lengths.get(`${route[i]}>${route[i + 1]}`) ?? 0;
    const walk = route && { route, metres };
    walks.set(key, walk);
    return walk;
  };
  const journeys = new FlowJourneys({ ...deps, simfile, members: deps.members, flows, spacing, walkRoute }, specs);
  if (deps.services) {
    deps.services.crowd = journeys;
    journeys.boarding = true;
    journeys.onTransit = (kind, agent, line, body, stop) => { deps.services!.transitions.push({ kind, agent, service: line, body, stop }); };
  }
  return {
    journeys,
    step(tick) {
      journeys.beforeWalk(tick);
      const walked = flows.step(tick);
      journeys.afterWalk(flows.takeArrivals(), tick);
      const { at, travelling } = journeys.counts();
      return { ...walked, at, travelling: Math.max(0, walked.travelling + travelling) };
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

const walkGate = (openings: Simfile["navigation"] extends infer N ? N extends { openings?: infer O } ? O : never : never): ((node: number, tick: number) => boolean) | undefined => {
  const byNode = new Map<number, { cycle_ticks: number; open_ticks: number; offset_ticks?: number; classes?: readonly string[] }[]>();
  for (const opening of openings ?? []) {
    if (opening.node === undefined) continue;
    if (opening.classes && opening.classes.length > 0 && !opening.classes.includes("w")) continue;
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
