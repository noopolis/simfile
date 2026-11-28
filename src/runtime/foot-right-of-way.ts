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
    if (a > gate.end + eps || b < gate.start - eps || walker.held.includes(gate)) continue;
    const direction = assigned.get(gate.section);
    if (direction === undefined || direction === (gate.exclusive ? walker : gate.direction)) continue;
    if (gate.exclusive && typeof direction === "object") {
      // Let an actual occupant leave the space a waiting reservation needs.
      if (direction.yieldsTo === walker && (!gate.approach || step === 0)) continue;
      let holder: FootAccount | undefined = direction,
        cycle = false;
      for (let depth = 0; holder && depth < 12; depth++, holder = holder.waitsFor) {
        if (holder.waitsFor === walker) {
          cycle = true;
          break;
        }
      }
      if (cycle && !gate.approach && (walker.born < direction.born || (walker.born === direction.born && walker.actor <= direction.actor)))
        continue;
      if (priority) walker.waitsFor = direction;
    }
    return false;
  }
  return true;
}
