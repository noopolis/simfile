import YAML from "yaml";

/**
 * A 10-district multi-profile world with `count` cohort movers mixed across three movement
 * profiles (`foot`, `hauler`, `shuttle` with altitude band), cyclic timed openings (signals)
 * at crossings, linked groups, and observer-driven crowd detail (`foot_spacing: 0.65`).
 * Pure YAML, browser-safe.
 */
export const movementProfilesBenchmarkWorld = (count: number): string => {
  const districts = 10;
  const localFoot = Math.min(Math.max(1, Math.round(count / 50)), Math.max(1, count - 3));
  const shuttles = Math.max(1, Math.round(count * 0.2));
  const haulers = Math.max(1, Math.round(count * 0.3));
  const distantFoot = Math.max(2, count - localFoot - shuttles - haulers);

  const points: Record<string, [number, number] | [number, number, number]> = {};
  const ways: Array<{ chain: string; section?: string; width?: number; classes: string[] }> = [];
  const places: Record<string, { at: string; classes: string[] }> = {};
  const allHomes: string[] = [];
  const allWorks: string[] = [];
  const distantHomes: string[] = [];
  const distantWorks: string[] = [];
  const avenue: string[] = [];

  for (let d = 0; d < districts; d += 1) {
    const x = d * 300;
    points[`h${d}`] = [x, 0];
    points[`m${d}`] = [x + 80, 0];
    points[`w${d}`] = [x + 160, 0];
    points[`ah${d}`] = [x, 0, 80];
    points[`aw${d}`] = [x + 160, 0, 80];
    ways.push(
      { chain: `h${d} - m${d}`, section: `west_${d}`, width: 6, classes: ["walkway", "service_lane"] },
      { chain: `m${d} - w${d}`, section: `east_${d}`, width: 6, classes: ["walkway", "service_lane"] },
      { chain: `h${d} - ah${d} - aw${d} - w${d}`, section: `air_${d}`, classes: ["corridor"] }
    );
    avenue.push(`m${d}`);
    places[`home-${d}`] = { at: `h${d}`, classes: ["hub"] };
    places[`work-${d}`] = { at: `w${d}`, classes: ["depot"] };
    allHomes.push(`home-${d}`);
    allWorks.push(`work-${d}`);
    if (d > 0) {
      distantHomes.push(`home-${d}`);
      distantWorks.push(`work-${d}`);
    }
  }
  ways.push({ chain: avenue.join(" - "), section: "avenue", width: 8, classes: ["walkway", "service_lane"] });
  points["h0-obs"] = [0, 4];
  points["w0-obs"] = [160, 4];
  ways.push(
    { chain: "h0 - h0-obs", width: 3, classes: ["walkway"] },
    { chain: "w0 - w0-obs", width: 3, classes: ["walkway"] }
  );

  const goals = [
    { at: "work", by: { uniform: ["02:00", "20:00"] }, late: "15m", stay: { normal: ["3h", "20m"] } },
    { at: "home" }
  ];

  return YAML.stringify({
    simfile_version: "0.2",
    name: "mixed-profile-signals",
    clock: { seed: "mixed-prof-1", tick: "1s", sim_per_tick: "1m" },
    places,
    map: { points, ways },
    movement_profiles: {
      foot: { speed: 1.4, size: [0.65, 0.65, 1.7], classes: ["walkway"], rest_classes: ["hub", "depot"], yield_priority: 15 },
      hauler: { speed: 8, size: [4, 2, 2.2], classes: ["service_lane"], rest_classes: ["hub", "depot"], yield_priority: 5 },
      shuttle: { speed: 25, size: [12, 10, 4], classes: ["corridor"], rest_classes: ["hub", "depot"], yield_priority: 20, altitude: [0, 120] }
    },
    navigation: {
      foot_spacing: 0.65,
      foot_starts: { observer: "h0-obs" },
      foot_places: { observer: { "home-0": "h0-obs", "work-0": "w0-obs" } },
      openings: [
        { section: "east_0", cycle_ticks: 6, open_ticks: 3, offset_ticks: 0, classes: ["service_lane"] },
        { node: "m3", cycle_ticks: 8, open_ticks: 4, offset_ticks: 2 },
        { node: "m6", cycle_ticks: 8, open_ticks: 4, offset_ticks: 4 }
      ]
    },
    policies: { mover: { kind: "goal_seeker", margin: "2m" } },
    access: {
      foot_pass: { senses: ["sense:agenda", "sense:here"], affordances: ["affordance:go"], profile: "foot" },
      hauler_pass: { senses: ["sense:agenda", "sense:here"], affordances: ["affordance:go"], profile: "hauler" },
      shuttle_pass: { senses: ["sense:agenda", "sense:here"], affordances: ["affordance:go"], profile: "shuttle" }
    },
    presence: { observer: "home-0" },
    actors: {
      observer: {
        policy: "mover",
        access: "foot_pass",
        goals: [{ at: "work-0", by: "08:30", stay: "8h" }, { at: "home-0", not_before: "17:00" }]
      }
    },
    cohorts: {
      local_foot: {
        count: localFoot,
        policy: "mover",
        access: "foot_pass",
        params: { speed: { uniform: [1.1, 1.7] }, margin: { uniform: ["1m", "4m"] } },
        anchors: { home: ["home-0"], work: ["work-0"] },
        goals
      },
      distant_foot: {
        count: distantFoot,
        policy: "mover",
        access: "foot_pass",
        group_size: 2,
        cohesion: 8,
        params: { speed: { uniform: [1.1, 1.7] }, margin: { uniform: ["1m", "4m"] } },
        anchors: { home: distantHomes, work: distantWorks },
        goals
      },
      haulers: {
        count: haulers,
        policy: "mover",
        access: "hauler_pass",
        params: { speed: { uniform: [6, 10] }, margin: { uniform: ["1m", "4m"] } },
        anchors: { home: allHomes, work: allWorks },
        goals
      },
      shuttles: {
        count: shuttles,
        policy: "mover",
        access: "shuttle_pass",
        params: { speed: { uniform: [20, 30] }, margin: { uniform: ["1m", "4m"] } },
        anchors: { home: allHomes, work: allWorks },
        goals
      }
    }
  });
};
