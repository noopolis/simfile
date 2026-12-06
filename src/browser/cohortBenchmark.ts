import YAML from "yaml";

/**
 * The cohort benchmark world: `examples/small-town` at one minute a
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
      senses: ["sense:instrument/planner"] }
  };
  world.actors.hal.goals = [{ at: "works", by: "09:00" }, { at: "library", not_before: "17:00" }];
  return YAML.stringify(world);
};

/**
 * A ten-district town with `foot_spacing: 0.65` and `count` cohort members (one observer actor
 * in district 0 among `localCount` local residents, and the rest commuting across nine distant
 * districts). Exercises observer-driven crowd detail in `simfile/browser`. Pure YAML, browser-safe.
 */
export const crowdDetailWorld = (
  count: number,
  options: { footDetail?: "adaptive" | "full"; localCount?: number; detailRadius?: number } = {}
): string => {
  const districts = 10;
  const localCount = Math.min(count - 1, options.localCount ?? Math.max(1, Math.round(count / 25)));
  const distantCount = count - localCount;
  const points: Record<string, [number, number]> = {};
  const ways: Array<{ chain: string; width: number }> = [];
  const places: Record<string, { at: string }> = {};
  const distantHomes: string[] = [];
  const distantWorks: string[] = [];
  const avenue: string[] = [];
  for (let d = 0; d < districts; d += 1) {
    const x = d * 250;
    points[`h${d}`] = [x, 0];
    points[`m${d}`] = [x + 60, 0];
    points[`w${d}`] = [x + 120, 0];
    ways.push({ chain: `h${d} - m${d} - w${d}`, width: 5 });
    avenue.push(`m${d}`);
    places[`home-${d}`] = { at: `h${d}` };
    places[`work-${d}`] = { at: `w${d}` };
    if (d > 0) {
      distantHomes.push(`home-${d}`);
      distantWorks.push(`work-${d}`);
    }
  }
  ways.push({ chain: avenue.join(" - "), width: 6 });
  points["h0-obs"] = [0, 3];
  points["w0-obs"] = [120, 3];
  ways.push({ chain: "h0 - h0-obs", width: 3 }, { chain: "w0 - w0-obs", width: 3 });
  const goals = [
    { at: "work", by: { uniform: ["02:00", "20:00"] }, late: "10m", stay: { normal: ["3h", "20m"] } },
    { at: "home" }
  ];
  return YAML.stringify({
    simfile_version: "0.2",
    name: "crowd-detail-town",
    clock: { seed: "crowd-detail-1", tick: "1s", sim_per_tick: "1m" },
    places,
    map: { points, ways },
    movement: { walk_speed: 1.4 },
    navigation: {
      foot_spacing: 0.65,
      foot_starts: { observer: "h0-obs" },
      foot_places: { observer: { "home-0": "h0-obs", "work-0": "w0-obs" } },
      ...(options.footDetail ? { foot_detail: options.footDetail } : {}),
      ...(options.detailRadius !== undefined ? { detail_radius: options.detailRadius } : {})
    },
    policies: { commuter: { kind: "goal_seeker", margin: "2m" } },
    access: { commuter: { senses: ["sense:agenda", "sense:here"], affordances: ["affordance:go"] } },
    presence: { observer: "home-0" },
    actors: {
      observer: {
        policy: "commuter",
        access: "commuter",
        goals: [{ at: "work-0", by: "08:30", stay: "8h" }, { at: "home-0", not_before: "17:00" }]
      }
    },
    cohorts: {
      local: {
        count: localCount,
        policy: "commuter",
        access: "commuter",
        params: { walk_speed: { uniform: [1.1, 1.7] }, margin: { uniform: ["1m", "5m"] } },
        anchors: { home: ["home-0"], work: ["work-0"] },
        goals
      },
      distant: {
        count: distantCount,
        policy: "commuter",
        access: "commuter",
        params: { walk_speed: { uniform: [1.1, 1.7] }, margin: { uniform: ["1m", "5m"] } },
        anchors: { home: distantHomes, work: distantWorks },
        goals
      }
    }
  });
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
