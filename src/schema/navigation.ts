import { angle, poseOnCourse, reverseCourse, reverseGates } from "../kernel/course.js";
import type { Simfile } from "./model.js";
import type { ClearanceCourse, NavigationGates } from "./movement.js";

export function validateNavigation(world: Simfile): void {
  const network = world.navigation;
  const links = new Map<number, Set<number>>();
  const sections = new Set<string>();
  if (network) {
    for (const [from, to, section] of network.links) {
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
  }

  function validate(gates: NavigationGates | undefined, path: ClearanceCourse, label: string): void {
    if (!gates) return;
    let previous: number | undefined;
    for (const [progress, id] of gates) {
      const at = network?.nodes[id], expected = poseOnCourse(path, progress);
      if (!at || Math.hypot(at[0] - expected[0], at[1] - expected[1], at[2] - expected[2]) > .03 ||
          Math.abs(angle(at[3], expected[3])) > .03) {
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
    for (const binding of Object.values(route.clearance ?? {})) {
      if ("blocked" in binding) continue;
      validate(binding.via, binding.path, id);
      if (route.direction !== "bidirectional" || (!binding.via && !binding.reverse_via)) continue;
      const path = binding.reverse_path ?? reverseCourse(binding.path);
      const gates = binding.reverse_via ?? reverseGates(binding.via);
      validate(gates, path, id + " reversed");
    }
  }
}
