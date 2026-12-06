import type { FidelityLevel, FidelityTickSpan, SimfileFidelity, SimfileFidelitySpan } from "../schema/fidelity.js";
import type { ClockRuntime } from "./clock.js";

const DAY_SECONDS = 86_400;

interface CompiledSpan {
  readonly kind: "clock" | "tick";
  readonly from: number;
  readonly to: number;
  readonly level: FidelityLevel;
}

const clockSeconds = (value: string): number => {
  const [hours, minutes] = value.split(":").map(Number);
  return hours! * 3600 + minutes! * 60;
};

const compileSpan = (span: SimfileFidelitySpan): CompiledSpan =>
  typeof span.from === "string"
    ? { kind: "clock", from: clockSeconds(span.from), to: clockSeconds(span.to as string), level: span.level }
    : { kind: "tick", from: span.from, to: span.to as number, level: span.level };

/**
 * Resolves the declared + overridden fidelity level for each tick and records the
 * contiguous spans actually executed by a session (including interactive `seek()` jumps).
 *
 * When a run declares no `fidelity`, receives no overrides, and never enters non-full
 * fidelity, `isActive` stays false and `executedSchedule()` returns `undefined` so
 * existing runs stay byte-identical.
 */
export class FidelitySchedule {
  private readonly defaultLevel: FidelityLevel;
  private readonly declaredSpans: readonly CompiledSpan[];
  private readonly overrides: readonly FidelityTickSpan[];
  private readonly executed: FidelityTickSpan[] = [];
  private active: boolean;

  constructor(
    spec: SimfileFidelity | undefined,
    private readonly clock: ClockRuntime,
    overrides?: readonly FidelityTickSpan[]
  ) {
    this.defaultLevel = spec?.default ?? "full";
    this.declaredSpans = (spec?.spans ?? []).map(compileSpan);
    this.overrides = overrides ? [...overrides].sort((a, b) => a.from_tick - b.from_tick) : [];
    this.active = spec !== undefined || this.overrides.length > 0;
  }

  /** True when the run has any fidelity configuration, CLI override, or non-full execution. */
  get isActive(): boolean {
    return this.active;
  }

  /** Returns the scheduled fidelity level for `tick` (overrides take precedence over Simfile spans). */
  levelAt(tick: number): FidelityLevel {
    if (!this.active) return "full";
    for (const override of this.overrides) {
      if (tick >= override.from_tick && tick < override.to_tick) return override.level;
    }
    let resolved: FidelityLevel = this.defaultLevel;
    const simSeconds = tick * this.clock.simPerTickSeconds;
    const timeOfDay = ((simSeconds % DAY_SECONDS) + DAY_SECONDS) % DAY_SECONDS;
    for (const span of this.declaredSpans) {
      if (span.kind === "tick") {
        if (tick >= span.from && tick < span.to) resolved = span.level;
      } else if (timeOfDay >= span.from && timeOfDay < span.to) {
        resolved = span.level;
      }
    }
    return resolved;
  }

  /** Records that `tick` executed at `level`, coalescing contiguous spans of the same level. */
  record(tick: number, level: FidelityLevel): void {
    if (level !== "full") this.active = true;
    const last = this.executed.at(-1);
    if (last && last.level === level && last.to_tick === tick) {
      last.to_tick = tick + 1;
      return;
    }
    this.executed.push({ from_tick: tick, to_tick: tick + 1, level });
  }

  /** Returns the executed schedule for manifests/recompute, or `undefined` for untouched full runs. */
  executedSchedule(): FidelityTickSpan[] | undefined {
    if (!this.active || this.executed.length === 0) return undefined;
    return this.executed.map((span) => ({ ...span }));
  }
}
