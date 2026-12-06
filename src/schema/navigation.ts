import { angle, poseOnCourse, reverseCourse, reverseGates, stationaryShare } from "../kernel/course.js";
import type { Simfile } from "./model.js";
import type { ClearanceCourse, NavigationGates, WalkingCourse } from "./movement.js";

export function validateNavigation(world: Simfile): void {
  const network = world.navigation;
  const links = new Map<number, Set<number>>();
  const sections = new Set<string>();
  if (network) {
    for (const [from, to, third] of network.links) {
      const section = typeof third === "string" ? third : undefined;
      if (!network.nodes[from] || !network.nodes[to] || from === to) {
        throw new Error("invalid navigation link endpoints");
      }
      const outgoing = links.get(from) ?? new Set<number>();
      if (outgoing.has(to)) throw new Error("duplicate directed navigation link " + from + ">" + to);
      outgoing.add(to);
      links.set(from, outgoing);
      if (section) sections.add(section);
    }
    for (const change of network.changes ?? []) {
      if (!sections.has(change.section)) throw new Error("unknown navigation section " + change.section);
    }
    for (const opening of network.openings ?? []) {
      if (opening.section !== undefined && !sections.has(opening.section)) {
        throw new Error("unknown navigation opening section " + opening.section);
      }
      if (opening.node !== undefined && !network.nodes[opening.node]) {
        throw new Error("invalid navigation opening node " + opening.node);
      }
    }
    if (network.foot_clearance && !network.foot_spacing) throw new Error("foot_clearance requires foot_spacing");
    for (const key of Object.keys(network.foot_clearance ?? {}))
      if (!network.nodes[Number(key)]) throw new Error("invalid foot clearance node " + key);
    if (network.foot_starts && !network.foot_spacing) throw new Error("foot_starts requires foot_spacing");
    for (const [id,node] of Object.entries(network.foot_starts ?? {}))
      if (!network.nodes[node] || !Object.hasOwn(world.presence,id)) throw new Error("invalid initial foot position for " + id);
    if (network.foot_places && !network.foot_spacing) throw new Error("foot places require foot_spacing");
    for (const [actor, places] of Object.entries(network.foot_places ?? {})) {
      if (!Object.hasOwn(world.presence, actor)) throw new Error("invalid foot place actor " + actor);
      for (const [place, node] of Object.entries(places))
        if (!Object.hasOwn(world.places, place) || !network.nodes[node]) throw new Error("invalid foot place for " + actor + " at " + place);
    }
    if ((network.foot_detail || network.foot_interest !== undefined) && !network.foot_spacing)
      throw new Error("foot_detail and foot_interest require foot_spacing");
    if (network.detail_radius !== undefined && !network.foot_spacing)
      throw new Error("detail_radius requires foot_spacing");
    if (network.single_file?.length && !network.foot_spacing) throw new Error("single_file requires foot_spacing");
    for (const section of network.single_file ?? [])
      if (!sections.has(section)) throw new Error("unknown single-file section " + section);
  }

  function meets(node: number, pose: number[] | undefined): boolean {
    const at = network?.nodes[node];
    return !!at && !!pose && Math.hypot(at[0] - pose[0], at[1] - pose[1], at[2] - pose[2]) <= .03;
  }

  function validate(gates: NavigationGates | undefined, path: ClearanceCourse | undefined, label: string): void {
    if (!gates) return;
    let previous: number | undefined;
    for (const [progress, id] of gates) {
      const at = network?.nodes[id], expected = path && poseOnCourse(path, progress);
      if (!at || (expected && (Math.hypot(at[0] - expected[0], at[1] - expected[1], at[2] - expected[2]) > .03 ||
          Math.abs(angle(at[3], expected[3])) > .03))) {
        throw new Error("navigation gate does not meet its course on " + label + " at " + id);
      }
      if (previous !== undefined && !links.get(previous)?.has(id)) {
        throw new Error("missing directed navigation link on " + label + " at " + previous + ">" + id);
      }
      previous = id;
    }
  }

  for (const [id, line] of Object.entries(world.services ?? {})) {
    for (const stop of line.stops) validate(stop.via, stop.path, id + "/" + stop.id);
  }
  for (const [id, route] of Object.entries(world.routes)) {
    function walk(binding?: WalkingCourse): void {
      if (!binding) return;
      for (const variant of Object.values(binding.by_agent ?? {})) walk(variant);
      validate(binding.via, undefined, id);
      const reverse = binding.reverse_via;
      if (reverse && (!meets(reverse[0][1], network?.nodes[binding.via.at(-1)![1]]) ||
          !meets(reverse.at(-1)![1], network?.nodes[binding.via[0][1]])))
        throw new Error("a return foot course must meet the original endpoints on " + id);
      if (route.direction === "bidirectional")
        validate(binding.reverse_via ?? reverseGates(binding.via), undefined, id + " reversed");
    }
    if (route.walk && (route.ride || route.clearance)) throw new Error("route " + id + " declares competing movement bindings");
    if (route.walk && !("blocked" in route.walk)) walk(route.walk);
    if (route.ride && !("blocked" in route.ride)) {
      walk(route.ride.access);
      walk(route.ride.exit);
      if ((route.ride.access && !route.ride.access_ticks) || (route.ride.exit && !route.ride.exit_ticks))
        throw new Error("a physical service transfer requires a positive duration on " + id);
    }
    for (const binding of Object.values(route.clearance ?? {})) {
      if ("blocked" in binding) continue;
      walk(binding.access);
      walk(binding.exit);
      function parking(path: ClearanceCourse, reverse: boolean, access?: WalkingCourse, exit?: WalkingCourse): void {
        for (const id of new Set([...Object.keys(access?.by_agent ?? {}), ...Object.keys(exit?.by_agent ?? {})])) {
          const entry = access?.by_agent?.[id] ?? (access && { via: access.via, reverse_via: access.reverse_via });
          const leave = exit?.by_agent?.[id] ?? (exit && { via: exit.via, reverse_via: exit.reverse_via });
          parking(path, reverse, entry, leave);
        }
        const first = access ? stationaryShare(path, false) : 0, last = exit ? stationaryShare(path, true) : 0;
        if ((access && !first) || (exit && !last) || first + last >= 1)
          throw new Error("physical parking transfers require stationary ends around a moving course on " + id);
        const approach = reverse && access ? access.reverse_via ?? reverseGates(access.via) : access?.via;
        const departure = reverse && exit ? exit.reverse_via ?? reverseGates(exit.via) : exit?.via;
        if ((approach && !meets(approach.at(-1)![1], path[0].slice(1))) ||
            (departure && !meets(departure[0][1], path.at(-1)!.slice(1))))
          throw new Error("a private walking transfer must meet its parked body on " + id);
      }
      if (binding.access || binding.exit) {
        parking(binding.path, false, binding.access, binding.exit);
        if (route.direction === "bidirectional")
          parking(binding.reverse_path ?? reverseCourse(binding.path), true, binding.exit, binding.access);
      }
      validate(binding.via, binding.path, id);
      if (route.direction !== "bidirectional" || (!binding.via && !binding.reverse_via)) continue;
      const path = binding.reverse_path ?? reverseCourse(binding.path);
      const gates = binding.reverse_via ?? reverseGates(binding.via);
      validate(gates, path, id + " reversed");
    }
  }
}
