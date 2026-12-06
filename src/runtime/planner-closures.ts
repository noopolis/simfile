import { reverseGates } from "../kernel/course.js";
import { shortestWay } from "../schema/map-shortest.js";
import type { Simfile, SimfileRoute } from "../schema/model.js";
import type { NavigationGates, ServiceSpec, WalkingCourse } from "../schema/movement.js";
import type { WalkGraph } from "./derived-walk.js";

/** Directed navigation link sections indexed by `from -> to -> section`. */
export type LinkSections = ReadonlyMap<number, ReadonlyMap<number, string>>;

export const linkSections = (simfile: Simfile): LinkSections => {
  const sections = new Map<number, Map<number, string>>();
  for (const [from, to, third] of simfile.navigation?.links ?? []) {
    if (typeof third !== "string") continue;
    let outgoing = sections.get(from);
    if (!outgoing) {
      outgoing = new Map();
      sections.set(from, outgoing);
    }
    outgoing.set(to, third);
  }
  return sections;
};

/** Actor ids that have per-actor route bindings (`clearance` or `by_agent`), so cache keys stay isolated for them. */
export const actorBoundSet = (simfile: Simfile): ReadonlySet<string> => {
  const bound = new Set<string>();
  const addWalk = (walk?: WalkingCourse): void => {
    for (const actor of Object.keys(walk?.by_agent ?? {})) bound.add(actor);
  };
  for (const route of Object.values(simfile.routes)) {
    if (route.walk && !("blocked" in route.walk)) addWalk(route.walk);
    if (route.ride && !("blocked" in route.ride)) {
      addWalk(route.ride.access);
      addWalk(route.ride.exit);
    }
    for (const [actor, binding] of Object.entries(route.clearance ?? {})) {
      bound.add(actor);
      if (!("blocked" in binding)) {
        addWalk(binding.access);
        addWalk(binding.exit);
      }
    }
  }
  return bound;
};

const gatesClosed = (sections: LinkSections, via: NavigationGates | undefined, closed: ReadonlySet<string>): boolean => {
  if (!via || closed.size === 0) return false;
  for (let i = 1; i < via.length; i += 1) {
    const section = sections.get(via[i - 1]![1])?.get(via[i]![1]);
    if (section !== undefined && closed.has(section)) return true;
  }
  return false;
};

const walkClosed = (sections: LinkSections, walk: WalkingCourse | undefined, actor: string, reverse: boolean,
  closed: ReadonlySet<string>): boolean => {
  if (!walk || closed.size === 0) return false;
  const course = walk.by_agent?.[actor] ?? walk;
  const via = reverse ? (course.reverse_via ?? reverseGates(course.via)) : course.via;
  return gatesClosed(sections, via, closed);
};

const serviceClosed = (sections: LinkSections, service: ServiceSpec | undefined, board: string, alight: string,
  closed: ReadonlySet<string>, openGraph: () => WalkGraph): boolean => {
  if (!service || closed.size === 0) return false;
  const stops = service.stops, count = stops.length;
  const b = stops.findIndex((stop) => stop.id === board);
  const a = stops.findIndex((stop) => stop.id === alight);
  if (b < 0 || a < 0 || b === a) return true;
  // Every leg along the ride from board to alight must stay open.
  for (let i = b; i !== a; i = (i + 1) % count)
    if (gatesClosed(sections, stops[i]!.via, closed)) return true;
  // A closure on the leg entering board cuts off or skips the boarding stop.
  const prev = (b - 1 + count) % count;
  if (gatesClosed(sections, stops[prev]!.via, closed)) return true;
  // A closure elsewhere on the loop breaks circulation if it leaves no open path back to board.
  const boardNode = stops[b]!.via?.[0]?.[1] ?? stops[prev]!.via?.at(-1)?.[1];
  if (boardNode !== undefined) {
    for (let i = a; i !== prev; i = (i + 1) % count) {
      const via = stops[i]!.via;
      if (!via || !gatesClosed(sections, via, closed)) continue;
      const fromNode = via[0]![1];
      if (fromNode !== boardNode && !shortestWay(openGraph(), fromNode, boardNode)) return true;
    }
  }
  return false;
};

/** Whether a declared route direction is unavailable to `actor` under `closed` sections. */
export const declaredRouteClosed = (sections: LinkSections, simfile: Simfile, route: SimfileRoute, actor: string,
  reverse: boolean, closed: ReadonlySet<string>, openGraph: () => WalkGraph): boolean => {
  if ((route.walk && "blocked" in route.walk) || (route.ride && "blocked" in route.ride)) return true;
  const clearance = route.clearance?.[actor];
  if (clearance && "blocked" in clearance) return true;
  if (closed.size === 0) return false;
  if (route.walk && walkClosed(sections, route.walk, actor, reverse, closed)) return true;
  if (route.ride) {
    const board = reverse ? route.ride.alight : route.ride.board;
    const alight = reverse ? route.ride.board : route.ride.alight;
    const access = reverse ? route.ride.exit : route.ride.access;
    const exit = reverse ? route.ride.access : route.ride.exit;
    if (walkClosed(sections, access, actor, reverse, closed) || walkClosed(sections, exit, actor, reverse, closed)) return true;
    if (serviceClosed(sections, simfile.services?.[route.ride.line], board, alight, closed, openGraph)) return true;
  }
  if (clearance) {
    const via = reverse ? (clearance.reverse_via ?? reverseGates(clearance.via)) : clearance.via;
    if (gatesClosed(sections, via, closed)) return true;
    const access = reverse ? clearance.exit : clearance.access;
    const exit = reverse ? clearance.access : clearance.exit;
    if (walkClosed(sections, access, actor, reverse, closed) || walkClosed(sections, exit, actor, reverse, closed)) return true;
  }
  return false;
};
