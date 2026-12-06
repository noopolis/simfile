import YAML from "yaml";

/**
 * The cohort benchmark world: `examples/small-town` over a full simulated day at one minute a
 * tick, its residents scaled to `count`, each going to work in the morning and home in the
 * evening, a tenth of them asking a route planner. With `feet: false` walkers keep no bodily
 * spacing (no `foot_spacing`), which isolates the cohort machinery from crowd physics.
 * Pure text in, pure text out, browser-safe.
 */
export const scaledSmallTown = (source: string, count: number, options: { feet?: boolean } = {}): string => {
  const world = YAML.parse(source) as Record<string, any>;
  world.clock.sim_per_tick = "1m";
  if (options.feet === false) {
    delete world.navigation.foot_spacing;
    delete world.navigation.foot_starts;
  }
  world.instruments = { planner: { kind: "route_planner", latency: "5m", refresh: "10m" } };
  world.policies.planned = { kind: "goal_seeker", estimate: "planner", planner: "planner", margin: "5m", modes: { tram: 2 } };
  const residents = world.cohorts.residents;
  const goals = [
    { at: "work", by: { uniform: ["07:30", "09:30"] }, late: "10m", stay: { normal: ["8h", "30m"] } },
    { at: "home", not_before: { uniform: ["16:30", "18:30"] } }
  ];
  const riders = Math.max(1, Math.round(count / 10));
  world.cohorts = {
    residents: { ...residents, count: count - riders, goals },
    riders: { ...residents, count: riders, policy: "planned", goals,
      grants: { senses: ["sense:agenda", "sense:here", "sense:instrument/planner"], affordances: ["affordance:go"] } }
  };
  world.actors.hal.goals = [{ at: "works", by: "09:00" }, { at: "library", not_before: "17:00" }];
  return YAML.stringify(world);
};

/** Timing of one stepped run: per-tick milliseconds summarised, and where the slowest tick fell. */
export interface TickTimes {
  ticks: number;
  meanMs: number;
  medianMs: number;
  p99Ms: number;
  peakMs: number;
  peakTick: number;
  /** The slowest tick after tick 0, which makes every member's first decision. */
  steadyPeakMs: number;
}

export const summariseTicks = (times: readonly number[]): TickTimes => {
  const sorted = [...times].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0;
  const peakTick = times.indexOf(sorted.at(-1) ?? 0);
  const round = (ms: number) => Math.round(ms * 100) / 100;
  return { ticks: times.length, meanMs: round(times.reduce((sum, ms) => sum + ms, 0) / Math.max(1, times.length)),
    medianMs: round(at(0.5)), p99Ms: round(at(0.99)), peakMs: round(sorted.at(-1) ?? 0), peakTick,
    steadyPeakMs: round(Math.max(0, ...times.slice(1))) };
};
