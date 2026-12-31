import { DYNAMICS_PROVIDER_API_VERSION } from "../dynamics/types.js";
import { CAUSAL_ENVELOPE_VERSION, stableStringify } from "../ledger/stable.js";
import { toCausalFixtureRecord } from "./causal-fixture.js";
import type { RuntimeTrace } from "./types.js";

export const composedCausalPath = "raw/world/causal.jsonl";

export function* composedCausalLines(trace: RuntimeTrace): Generator<string> {
  for (const event of trace.events) {
    const wire = toCausalFixtureRecord(event);
    // A provider's payload cannot override the host's causal envelope.
    Object.assign(wire.payload, {
      sim_time: event.sim_time, provenance: event.provenance, actor: event.actor, target: event.target, scope: event.scope
    });
    yield stableStringify(wire) + "\n";
  }
}

export function composedManifest(trace: RuntimeTrace, artifacts: { path: string; sha256: string }[]): string {
  const version = "simfile.run-manifest.v1";
  const contracts = [version, CAUSAL_ENVELOPE_VERSION, DYNAMICS_PROVIDER_API_VERSION];
  return JSON.stringify({
    version, run_id: trace.runId, engine: "simfile.trace.composed",
    created_at: trace.events[0]?.recorded_at ?? "1970-01-01T00:00:00.000Z",
    contract_versions: Object.fromEntries(contracts.map(id => [id, id])),
    world: { ticks: trace.ticks, seed: trace.seed, dynamics_provenance: trace.dynamicsProvenance },
    artifacts: artifacts.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  }, null, 2) + "\n";
}
