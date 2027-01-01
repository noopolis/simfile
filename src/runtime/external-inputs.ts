import { createCanonicalEventEnvelope, stableStringify } from "../ledger/stable.js";
import { sha256Hex } from "../kernel/sha256.js";
import { INPUT_LIMIT } from "../schema/external-inputs.js";
import type { Simfile } from "../schema/model.js";
import type { RuntimeTraceEvent } from "./types.js";
import type { RangeSpec } from "./numeric.js";

/** Each quota assignment is a barrier. Later generators see only admitted rows. */
export class ExternalInputs {
  private readonly gates = new Map<string, [string, NonNullable<Simfile["external_inputs"]>[string]]>();
  private position = 0;
  constructor(world: Simfile, private readonly tape?: readonly unknown[]) {
    for (const entry of Object.entries(world.external_inputs ?? {})) this.gates.set(entry[1].quota, entry);
    if (tape !== undefined && (!Array.isArray(tape) || tape.length > INPUT_LIMIT)) throw Error("invalid external input tape");
  }

  admit(variable: string, state: Record<string, number>, ranges: Map<string, RangeSpec>, tick: number,
    simTime: number, runId: string, seq: number, clock: string, emit: (e: RuntimeTraceEvent) => void): number {
    const gate = this.gates.get(variable);
    if (!gate) return seq;
    const [source, { accepted, to, rows }] = gate;
    const quota = state[variable]!;
    if (!Number.isSafeInteger(quota) || quota < 0 || quota > ranges.get(variable)!.max) throw Error("invalid input quota for " + source);
    const size = typeof rows === "number" ? rows : rows.length;
    const count = Math.min(quota, size - state[accepted]!);
    if (state[to]! + count > ranges.get(to)!.max) throw Error("external input overflow at " + to);
    for (let i = 0; i < count; i++) {
      const sequence = state[accepted]! + 1;
      const row = typeof rows === "number" ? { id: String(sequence), payload: 1 } : rows[sequence - 1]!;
      const body = { source, tick, sequence, ...row };
      const expected = { ...body, digest: sha256Hex(stableStringify(body)) };
      // Verify identity, content and application tick before accepting even one effect.
      const payload = this.tape === undefined ? expected : this.tape[this.position];
      if (this.tape && stableStringify(payload) !== stableStringify(expected))
        throw Error("missing or altered input at row " + (this.position + 1));
      const event = createCanonicalEventEnvelope({
        runId, seq: seq++, simTime, actor: source, target: to, scope: "global", provenance: "external",
        kind: "world.input", payload: payload as typeof expected, causeEventIds: [clock]
      });
      emit(event);
      state[accepted] = sequence;
      state[to] = state[to]! + 1;
      this.position++;
    }
    return seq;
  }

  finish(): void {
    if (this.tape && this.position !== this.tape.length) throw Error("unused external input rows");
  }
}
