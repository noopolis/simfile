import YAML from "yaml";

/**
 * Multi-service settlement benchmark matching the Section 6 baseline in `specs/FIDELITY.md`:
 * `sim_per_tick: 5s` (8,640 ticks from 06:00 to 18:00), 5,000 cohort members + 60 named actors,
 * 18 circulating service bodies across 13 lines on a shared grid, `foot_spacing: 0.65`,
 * `foot_detail: adaptive`, and `trip_detail: crowd`. Pure YAML, genre-neutral, browser-safe.
 */
export const multiServiceSettlementWorld = (
  options: {
    members?: number;
    namedCount?: number;
    services?: number;
    bodies?: number;
    simPerTick?: string;
  } = {}
): string => {
  const members = options.members ?? 5000;
  const namedCount = options.namedCount ?? 60;
  const serviceCount = options.services ?? 13;
  const bodyCount = options.bodies ?? 18;
  const simPerTick = options.simPerTick ?? "5s";

  const cols = 6, rows = 5;
  const points: Record<string, [number, number] | { at: [number, number]; heading: number }> = {};
  const ways: Array<string | { chain: string; width?: number; section?: string }> = [];
  const places: Record<string, { at: string }> = {};
  const homes: string[] = [];
  const works: string[] = [];

  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const idx = r * cols + c;
      const x = c * 300, y = r * 300;
      points[`n${idx}`] = { at: [x, y], heading: 0 };
      points[`h${idx}`] = [x, y + 30];
      points[`w${idx}`] = [x + 30, y];
      ways.push({ chain: `h${idx} - n${idx}`, width: 4 }, { chain: `n${idx} - w${idx}`, width: 4 });
      places[`home-${idx}`] = { at: `h${idx}` };
      places[`work-${idx}`] = { at: `w${idx}` };
      homes.push(`home-${idx}`);
      works.push(`work-${idx}`);
    }
  }
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const idx = r * cols + c;
      if (c + 1 < cols) ways.push({ chain: `n${idx} - n${idx + 1}`, width: 8, section: `ew_${r}_${c}` });
      if (r + 1 < rows) ways.push({ chain: `n${idx} - n${idx + cols}`, width: 8, section: `ns_${r}_${c}` });
    }
  }

  // 13 service loops on shared grid intersections n0..n29 so transit lines share stops and crossings
  // with each other and with pedestrians, with 18 bodies starting on distinct nodes.
  const blockLoops: number[][] = [];
  for (let r = 0; r < rows - 1; r += 1) {
    for (let c = 0; c < cols - 1; c += 1) {
      const a = r * cols + c;
      blockLoops.push([a, a + 1, a + 1 + cols, a + cols]);
    }
  }

  const services: Record<string, unknown> = {};
  const bodies: Record<string, unknown> = {};
  const routes: Record<string, unknown> = {};
  const lineStops: { lineId: string; stops: { id: string; at: string; dwell_ticks: number; travel_ticks: number }[] }[] = [];

  for (let s = 0; s < serviceCount; s += 1) {
    const loop = blockLoops[s % blockLoops.length]!;
    const lineId = `line_${s}`;
    const loopPts = loop.map((nodeIdx) => `n${nodeIdx}`);
    const stops = loopPts.map((pt, stopIdx) => ({
      id: `s${s}_${stopIdx}`,
      at: pt,
      dwell_ticks: 3,
      travel_ticks: 12
    }));
    services[lineId] = { mode: "transit", capacity: 45, stops };
    lineStops.push({ lineId, stops });

    // Add a couple of ride routes per line so commuters actively board services.
    const a = loop[0]!, b = loop[2]!;
    routes[`ride_${s}_ab`] = {
      from: `home-${a}`,
      to: `work-${b}`,
      direction: "one_way",
      travel_ticks: 30,
      ride: { line: lineId, board: `s${s}_0`, alight: `s${s}_2`, access_ticks: 4, exit_ticks: 4 }
    };
    routes[`ride_${s}_ba`] = {
      from: `work-${b}`,
      to: `home-${a}`,
      direction: "one_way",
      travel_ticks: 30,
      ride: { line: lineId, board: `s${s}_2`, alight: `s${s}_0`, access_ticks: 4, exit_ticks: 4 }
    };
  }

  // Assign 1 body per line first, then extra bodies up to bodyCount, each on a distinct start node.
  const usedStartNodes = new Set<string>();
  let createdBodies = 0;
  const assignBody = (lineId: string, stops: { id: string; at: string }[]): boolean => {
    const startStop = stops.find((st) => !usedStartNodes.has(st.at));
    if (!startStop) return false;
    usedStartNodes.add(startStop.at);
    bodies[`body_${createdBodies}`] = {
      at: startStop.at,
      size: [18, 2.4, 2.4],
      service: { line: lineId, start: startStop.id }
    };
    createdBodies += 1;
    return true;
  };
  for (const { lineId, stops } of lineStops) {
    if (createdBodies >= bodyCount) break;
    assignBody(lineId, stops);
  }
  for (let pass = 0; pass < 4 && createdBodies < bodyCount; pass += 1) {
    for (const { lineId, stops } of lineStops) {
      if (createdBodies >= bodyCount) break;
      assignBody(lineId, stops);
    }
  }

  // 60 named actors placed at non-overlapping dedicated spots beside grid nodes.
  const presence: Record<string, string> = {};
  const actors: Record<string, unknown> = {};
  const footStarts: Record<string, string> = {};
  for (let i = 0; i < namedCount; i += 1) {
    const homeIdx = i % homes.length;
    const workIdx = (i * 7 + 5) % works.length;
    const id = `actor_${i}`;
    const hx = (homeIdx % cols) * 300 + (i % 5) * 3 - 6;
    const hy = Math.floor(homeIdx / cols) * 300 + 34 + Math.floor(i / 30) * 3;
    const pt = `p_a${i}`;
    points[pt] = [hx, hy];
    ways.push({ chain: `h${homeIdx} - ${pt}`, width: 3 });
    footStarts[id] = pt;
    presence[id] = homes[homeIdx]!;
    const arriveHour = 7 + (i % 3);
    const arriveMin = (i * 7) % 60;
    const byStr = `${String(arriveHour).padStart(2, "0")}:${String(arriveMin).padStart(2, "0")}`;
    const leaveHour = 16 + (i % 2);
    const leaveMin = (i * 11) % 60;
    const nbStr = `${String(leaveHour).padStart(2, "0")}:${String(leaveMin).padStart(2, "0")}`;
    actors[id] = {
      policy: "commuter",
      access: "commuter",
      goals: [
        { at: works[workIdx]!, by: byStr, late: "10m", stay: "6h" },
        { at: homes[homeIdx]!, not_before: nbStr }
      ]
    };
  }

  return YAML.stringify({
    simfile_version: "0.2",
    name: "multi-service-settlement",
    clock: { seed: "settlement-bench-1", tick: "1s", sim_per_tick: simPerTick },
    places,
    map: { points, ways },
    movement: { walk_speed: 1.4 },
    navigation: {
      foot_spacing: 0.65,
      foot_detail: "adaptive",
      trip_detail: "crowd",
      foot_starts: footStarts
    },
    services,
    bodies,
    routes,
    policies: { commuter: { kind: "goal_seeker", margin: "5m", modes: { transit: 2 } } },
    access: { commuter: { senses: ["sense:agenda", "sense:here"], affordances: ["affordance:go"] } },
    presence,
    actors,
    cohorts: {
      commuters: {
        count: members,
        policy: "commuter",
        access: "commuter",
        params: {
          walk_speed: { normal: [1.35, 0.15] },
          margin: { uniform: ["2m", "8m"] }
        },
        anchors: { home: homes, work: works },
        goals: [
          { at: "work", by: { uniform: ["07:30", "09:30"] }, late: "10m", stay: { normal: ["7h", "30m"] } },
          { at: "home", not_before: { uniform: ["16:00", "17:45"] } }
        ]
      }
    }
  });
};
