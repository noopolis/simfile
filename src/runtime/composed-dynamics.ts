import { canonicalDynamicsJson } from "../dynamics/canonicalJson.js";
import { createInjectedDynamics, readCheckedDynamicsSession } from "../dynamics/session.js";
import type { DynamicsActionAttempt, DynamicsSessionSnapshot, DynamicsStepResult } from "../dynamics/types.js";
import { assertDynamicsProvider, providerDependencies } from "../dynamics/validation.js";
import { sha256Hex } from "../kernel/sha256.js";
import type { Simfile } from "../schema/model.js";
import { assertLegacyRuntimeCanExecute } from "./dynamics-guard.js";
import { clampAndRound, type RangeSpec } from "./numeric.js";
import type { RuntimeOptions, RuntimeTrace } from "./types.js";

export interface ComposedDynamics {
  provenance: RuntimeTrace["dynamicsProvenance"];
  snapshot(): DynamicsSessionSnapshot;
  restore(snapshot: DynamicsSessionSnapshot): void;
  advance(tick: number, simTime: number, occupancy: Record<string, string[]>, variables: Record<string, number>,
    ranges: ReadonlyMap<string, RangeSpec>, precision: number, actions?: readonly DynamicsActionAttempt[]): DynamicsStepResult;
}

export function composeDynamics(simfile: Simfile, options: RuntimeOptions, dt: number, runtimeName: string): ComposedDynamics | undefined {
  const { dynamicsProvider: provider, dynamicsProvenance: bundle, dynamicsSession: local, seed } = options;
  if (!provider && !local) {
    assertLegacyRuntimeCanExecute(simfile, runtimeName);
    if (bundle) throw new Error("dynamicsProvenance requires a provider");
    return;
  }
  const spec = simfile.dynamics;
  if (!spec || (local && (provider || bundle))) throw new Error("expected one provider and a dynamics declaration");
  const config_sha256 = sha256Hex(canonicalDynamicsJson(spec.config));
  const initialize = () => {
    if (local) {
      const checked = readCheckedDynamicsSession(local);
      if (!checked) throw new Error("expected a checked dynamics session");
      const initial = checked.snapshot();
      if (initial.next_tick !== 0 || initial.seed !== seed || initial.sim_seconds_per_tick !== dt
        || initial.provenance.config_sha256 !== config_sha256 || initial.provenance.module !== spec.module)
        throw new Error("local dynamics session does not match trace initialization");
      return checked;
    }
    assertDynamicsProvider(provider);
    if (bundle !== undefined && (!bundle || bundle.kind !== "browser-bundle" || typeof bundle.sha256 !== "string"
      || !/^[a-f0-9]{64}$/u.test(bundle.sha256) || (bundle.label !== undefined && typeof bundle.label !== "string")))
      throw new Error("expected browser-bundle provenance with a lowercase SHA-256 digest");
    // Without attested bundle bytes, bind ephemeral checkpoints to provider identity only.
    const identity = [provider.id, provider.version, provider.state_schema_version];
    return createInjectedDynamics(provider, {
      composition: spec, config: spec.config, seed, simSecondsPerTick: dt,
      provenance: {
        api_version: provider.api_version, config_sha256, module: spec.module,
        module_sha256: bundle?.sha256 ?? sha256Hex(JSON.stringify(identity)),
        node_version: bundle ? "browser-bundle" : "injected-unverified",
        numeric_model: "ieee754-binary64", provider_dependencies: providerDependencies(provider),
        provider_id: provider.id, provider_version: provider.version, state_schema_version: provider.state_schema_version
      }
    });
  };
  const session = initialize();
  const writes = new Set(spec.writes);
  const kinds = new Set(spec.event_kinds);
  return {
    provenance: local?.provenance ?? (bundle && { kind: bundle.kind, sha256: bundle.sha256, label: bundle.label }),
    snapshot: () => session.snapshot(),
    restore: snapshot => session.restore(snapshot),
    advance(tick, sim_time, occupancy, variables, ranges, precision, actions) {
      if (session.nextTick !== tick) throw new Error("dynamics and trace ticks diverged");
      for (const action of actions ?? []) {
        const receipt = session.queueAction(action);
        if (!receipt.queued) throw new Error(`dynamics action ${receipt.act_id}: ${receipt.code}`);
      }
      const result = session.step({ sim_time, occupancy, variables: { ...variables } });
      for (const event of result.events) if (!kinds.has(event.kind))
        throw new Error(`undeclared dynamics event kind ${event.kind}`);
      for (const [id, value] of Object.entries(result.variable_updates ?? {})) {
        const range = ranges.get(id);
        if (!writes.has(id) || !range) throw new Error(`undeclared dynamics write ${id}`);
        if (value < range.min || value > range.max) throw new Error(`dynamics write ${id} outside variable range`);
        variables[id] = clampAndRound(value, range, precision);
      }
      return result;
    }
  };
}
