import type { FidelityLevel, FidelityTickSpan, SimfileEncounters } from "../schema/fidelity.js";
import type { Simfile } from "../schema/model.js";
import { resolveClockState, type ClockRuntime } from "./clock.js";
import { CoarseEncounters } from "./coarse-encounters.js";
import { handoffCoarseToFull, type HandoffVerification } from "./fidelity-handoff.js";
import { FidelitySchedule } from "./fidelity-schedule.js";
import type { LinkedGroups } from "./linked-groups.js";
import type { ProfileRestTracker } from "./profile-rest.js";
import { occupancyFor, transitFor } from "./tick-sample.js";
import type { CompiledTraceRuntime } from "./trace-compile.js";
import type { RuntimeVariableSample, TransitState } from "./types.js";

export interface SeekOptions {
  /** Fidelity level used while advancing to `targetTick` (defaults to `"coarse"`). */
  fidelity?: FidelityLevel;
  /** Hand off back to `"full"` at `targetTick` after a coarse jump (defaults to `true`). */
  handoff?: boolean;
  /** Encounter config override for this seek (`false` disables encounters during the jump). */
  encounters?: boolean | Partial<SimfileEncounters>;
  /** Collect an intermediate sample every `sampleEvery` ticks during the seek (including link loads). */
  sampleEvery?: number;
  /** Optional callback invoked for each intermediate sample during the seek. */
  onSample?: (sample: RuntimeVariableSample) => void;
}

/**
 * Coordinates per-tick fidelity scheduling, `full <-> coarse` transitions, handoff verification,
 * and seeded co-presence encounters for one `SimfileTraceSession`.
 */
export class FidelityController {
  readonly schedule: FidelitySchedule;
  private current: FidelityLevel = "full";
  private defaultEncounters?: CoarseEncounters;

  constructor(
    private readonly simfile: Simfile,
    private readonly seed: string,
    private readonly clock: ClockRuntime,
    private readonly runtime: CompiledTraceRuntime,
    private readonly presence: Record<string, string>,
    private readonly transit: Map<string, TransitState>,
    private readonly watchedActors: ReadonlySet<string>,
    private readonly groups: LinkedGroups | undefined,
    private readonly restTracker: ProfileRestTracker | undefined,
    overrides?: readonly FidelityTickSpan[]
  ) {
    this.schedule = new FidelitySchedule(simfile.fidelity, clock, overrides);
  }

  get currentFidelity(): FidelityLevel { return this.current; }

  ensureEncounters(override?: boolean | Partial<SimfileEncounters>): CoarseEncounters | undefined {
    if (override === false) return undefined;
    if (typeof override === "object") {
      return new CoarseEncounters(this.seed, this.clock.simPerTickSeconds, override, (id) => this.watchedActors.has(id));
    }
    if (!this.defaultEncounters) {
      this.defaultEncounters = new CoarseEncounters(
        this.seed,
        this.clock.simPerTickSeconds,
        this.simfile.fidelity?.encounters,
        (id) => this.watchedActors.has(id)
      );
      for (const [actor, place] of Object.entries(this.presence)) this.defaultEncounters.onPlaceEnter(actor, place, 0);
    }
    return this.defaultEncounters;
  }

  transitionTo(
    target: FidelityLevel,
    reason: "schedule" | "seek",
    tick: number,
    encounters?: CoarseEncounters
  ): { transition?: { from: FidelityLevel; to: FidelityLevel; reason: "schedule" | "seek" }; handoff?: HandoffVerification } {
    if (target === this.current) {
      if (target === "coarse" && this.runtime.clearance?.coarseMovement) {
        this.runtime.clearance.coarseMovement.onLinkExit = encounters ? (ev) => encounters.onLinkExit(ev) : undefined;
      }
      return {};
    }
    const from = this.current;
    let handoff: HandoffVerification | undefined;
    if (target === "coarse") {
      this.runtime.clearance?.enterCoarse(tick, this.transit);
      if (this.runtime.clearance?.coarseMovement) {
        this.runtime.clearance.coarseMovement.onLinkExit = encounters ? (ev) => encounters.onLinkExit(ev) : undefined;
      }
      this.current = "coarse";
    } else {
      handoff = handoffCoarseToFull({
        tick,
        simfile: this.simfile,
        clearance: this.runtime.clearance,
        presence: this.presence,
        transit: this.transit,
        groups: this.groups,
        restTracker: this.restTracker
      });
      this.current = "full";
    }
    return { transition: { from, to: target, reason }, handoff };
  }

  snapshotSample(snapTick: number, variables: Readonly<Record<string, number>>): RuntimeVariableSample {
    if (this.current === "coarse") this.runtime.clearance?.syncCoarse(snapTick, this.transit);
    const { simTime, phase } = resolveClockState(this.clock, snapTick);
    const nav = this.runtime.clearance?.navigation;
    return {
      ...(this.schedule.isActive && { fidelity: this.current }),
      ...(nav && { closedSections: [...nav.closed].sort() }),
      occupancy: occupancyFor(this.runtime.placeIds, this.presence),
      transit: transitFor(snapTick, this.transit, undefined, this.runtime.services),
      ...(this.runtime.clearance && (this.runtime.clearance.hasProfiles || this.current === "coarse") && { flows: this.runtime.clearance.flows(this.transit) }),
      ...(this.runtime.clearance && { bodies: this.runtime.clearance.sample() }),
      phase,
      sim_time: simTime,
      tick: snapTick,
      variables: { ...variables }
    };
  }
}
