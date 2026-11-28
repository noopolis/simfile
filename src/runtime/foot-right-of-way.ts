import type { FootGate } from "./foot-lanes.js";
import type { FootAccount } from "./foot-traffic.js";

const eps = 1e-10;

// Physical occupancy always takes precedence over these intersection reservations.
// A resident already in the way can leave; cyclic requests at adjacent junctions
// resolve in stable departure order while their actual footprints still stay clear.
export function openFootGates(
  walker: FootAccount,
  step: number,
  gates: FootGate[],
  assigned: Map<string, number | FootAccount>,
  a: number,
  b: number,
  priority = false
): boolean {
  for (const gate of gates) {
    if (a > gate.end + eps || b < gate.start - eps || walker.held.some((g) => g.section === gate.section && g.direction === gate.direction))
      continue;
    // Admission controls entry. A pedestrian who is already physically in this
    // passage must be able to clear it even if its feeder changed hands.
    if (
      gate.passage &&
      a >= (gate.entrance ?? 1) - eps &&
      walker.held.some((g) => g.section === gate.passage && g.direction === gate.direction)
    )
      continue;
    const direction = assigned.get(gate.section);
    if (direction === undefined || direction === (gate.exclusive ? walker : gate.direction)) continue;
    if (gate.exclusive && typeof direction === "object") {
      // Let an actual occupant leave the space a waiting reservation needs.
      if (direction.yieldsTo === walker && (!gate.approach || step === 0)) continue;
      let holder: FootAccount | undefined = direction;
      const seen = new Set<FootAccount>();
      let physical = false;
      while (holder && !seen.has(holder)) {
        seen.add(holder);
        if (holder.yieldsTo) physical = true;
        const next: FootAccount | undefined =
          holder.yieldsTo && "actor" in holder.yieldsTo ? (holder.yieldsTo as FootAccount) : holder.waitsFor;
        if (next === walker) break;
        holder = next;
      }
      if (
        (!gate.approach || (physical && b <= (gate.entrance ?? -1))) &&
        holder &&
        (holder.yieldsTo === walker || holder.waitsFor === walker)
      )
        continue;
      if (priority) walker.waitsFor = direction;
    }
    return false;
  }
  return true;
}

// A person stepping aside can enter a feeder without taking its owner's claim.
export function claimFootGates(
  walker: FootAccount,
  gates: FootGate[],
  assigned: Map<string, number | FootAccount>,
  a: number,
  b: number
): FootGate[] {
  const held = [];
  for (const g of gates) {
    if (Math.min(a, b) > g.end + eps || Math.max(a, b) < g.start - eps) continue;
    const old = assigned.get(g.section),
      owner = g.exclusive ? walker : g.direction;
    if (old !== undefined && old !== owner) continue;
    assigned.set(g.section, owner);
    if (b >= g.start - eps && b <= g.end + eps) held.push(g);
  }
  return held;
}
