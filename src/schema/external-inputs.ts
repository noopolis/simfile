import { z } from "zod";
import { parseRange } from "../kernel/range.js";
import { simfileIdentifierSchema as id } from "./identifier.js";
import type { Simfile } from "./model.js";

export const INPUT_LIMIT = 100_000;
export const TICK_LIMIT = 1_000;

// A finite supply of identical units, or distinct data rows in source order. No I/O.
const row = z.strictObject({ id: z.string().min(1).max(128), payload: z.string().max(4096) });
export const externalInputsSchema = z.record(id.max(128), z.strictObject({
  quota: id, accepted: id, to: id,
  rows: z.union([z.number().int().nonnegative().max(INPUT_LIMIT), z.array(row).max(INPUT_LIMIT)])
}));

export function validateExternalInputs(world: Simfile): void {
  if (!world.external_inputs) return;
  if (world.simfile_version !== "0.3" || world.dynamics) throw Error("external_inputs requires a 0.3 trace world");
  const reserved = new Set<string>();
  const targets = new Set<string>();
  const writers = Object.entries(world.generators);
  const actions = Object.values(world.rules).flatMap(rule => rule.do);
  let total = 0, peak = 0;
  for (const [source, { quota, accepted, to, rows }] of Object.entries(world.external_inputs)) {
    const size = typeof rows === "number" ? rows : rows.length;
    total += size;
    if (typeof rows !== "number" && new Set(rows.map(r => r.id)).size !== size)
      throw Error(source + " has duplicate input ids");
    for (const name of [quota, accepted, to]) {
      const v = world.variables[name];
      if (!Object.hasOwn(world.variables, name) || !v || v.scope !== "global" || v.measure || v.derive || v.fed_by)
        throw Error(source + " needs a writable global variable " + name);
      const { min, max } = parseRange(v.range);
      if (min !== 0 || !Number.isSafeInteger(max) || !Number.isSafeInteger(v.initial ?? 0) || (v.initial ?? 0) < 0 || (v.initial ?? 0) > max)
        throw Error(name + " needs an integer range starting at zero and a valid initial count");
      if (name === quota) peak += max;
      if (name === accepted && (max < size || (v.initial ?? 0) !== 0)) throw Error(accepted + " must count from zero through the input supply");
    }
    for (const name of [quota, accepted]) {
      if (reserved.has(name) || actions.some(a => "variable" in a && a.variable === name))
        throw Error("external input needs a dedicated counter " + name);
      reserved.add(name);
    }
    targets.add(to);
    const gates = writers.filter(([, g]) => g.variable === quota);
    const gate = gates[0]?.[1];
    if (gates.length !== 1 || gate?.kind !== "deterministic" || !gate.set_eq || gate.when || writers.some(([, g]) => g.variable === accepted))
      throw Error(source + " needs one unconditional quota set_eq and an exclusive accepted counter");
  }
  for (const target of targets) if (reserved.has(target)) throw Error("input destination is a reserved counter " + target);
  if (total > INPUT_LIMIT || peak > TICK_LIMIT) throw Error("external inputs exceed the run or tick limit");
}
