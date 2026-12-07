import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createBrowserWorld, type BrowserWorldStep } from "../browser/index.js";
import { stableStringify } from "../ledger/stable.js";
import type { BodySpec } from "../schema/movement.js";
import "./register-embedded.js";

type CourseStation = [number, number, number, number, number];
type GroundPose = [number, number, number];

const curvedCourse = (poses: GroundPose[]): CourseStation[] => {
  let length = 0;
  const raw = poses.map(([x, z, heading], idx) => {
    if (idx > 0) length += Math.hypot(x - poses[idx - 1]![0], z - poses[idx - 1]![1]);
    return [length, x, 0, z, heading] as CourseStation;
  });
  const total = Math.max(1e-9, length);
  return raw.map(([d, x, y, z, h]) => [d / total, x, y, z, h]);
};

const arcPoses = (cx: number, cz: number, r: number, start: number, end: number, count = 12): GroundPose[] =>
  Array.from({ length: count }, (_, i) => {
    const theta = start + (end - start) * i / (count - 1);
    return [cx + r * Math.cos(theta), cz + r * Math.sin(theta), theta + Math.sign(end - start) * Math.PI / 2];
  });

const assertJsWasmByteIdentical = (source: string, ticks: number, runId: string): BrowserWorldStep[] => {
  const jsWorld = createBrowserWorld(source, { runId, ticks, wasmCore: false });
  const wasmWorld = createBrowserWorld(source, { runId, ticks, wasmCore: true });
  assert.equal(wasmWorld.wasmCoreActive, true, `wasmCore must be active for ${runId}`);
  assert.equal(wasmWorld.wasmCoreFallbackReason, undefined);
  const jsSteps: BrowserWorldStep[] = [];
  for (let t = 0; t < ticks; t += 1) {
    const j = jsWorld.step();
    const w = wasmWorld.step();
    assert.equal(stableStringify(w), stableStringify(j), `${runId} diverged at tick ${t}`);
    jsSteps.push(j);
  }
  assert.equal(stableStringify(wasmWorld.finish()), stableStringify(jsWorld.finish()));
  return jsSteps;
};

describe("Wasm vs JS clearance equivalence matrix and 2,000-tick fuzz", () => {
  it("matches JS byte-identically on curved multi-pose turns", () => {
    const pi = Math.PI;
    const paths: Record<string, CourseStation[]> = {
      bus_turn: curvedCourse([[0, -8, pi / 2], ...arcPoses(3, -1, 3, pi, pi / 2, 16), [12, 2, 0]]),
      car_uturn: curvedCourse([[10, 2, pi], ...arcPoses(4, 0, 2, pi / 2, -pi / 2, 16), [10, -2, 0]]),
      van_sweep: curvedCourse([[-8, 0, 0], ...arcPoses(0, 4, 4, -pi / 2, 0, 14), [4, 12, pi / 2]])
    };
    const sizes: Record<string, BodySpec["size"]> = {
      bus_turn: [6.0, 2.2, 2.5],
      car_uturn: [3.4, 1.5, 1.3],
      van_sweep: [4.2, 1.8, 1.9]
    };
    const entries = Object.entries(paths);
    const source = JSON.stringify({
      simfile_version: "0.1",
      name: "equiv-curved-turns",
      clock: { seed: "curves", tick: "1s" },
      variables: { go: { scope: "global", initial: 1, range: "0..1" } },
      places: Object.fromEntries(entries.flatMap(([id]) => [[`${id}_s`, {}], [`${id}_e`, {}]])),
      presence: Object.fromEntries(entries.map(([id]) => [id, `${id}_s`])),
      bodies: Object.fromEntries(entries.map(([id, c]) => [id, { place: `${id}_s`, at: c[0]!.slice(1), size: sizes[id]! }])),
      routes: Object.fromEntries(entries.map(([id, c]) => [id, {
        from: `${id}_s`, to: `${id}_e`, travel_ticks: 5, direction: "one_way",
        clearance: { [id]: { body: id, path: c } }
      }])),
      rules: Object.fromEntries(entries.map(([id]) => [id, {
        fire: "once", when: { variable: "go", above: 0 },
        do: [{ action: "move", agent: id, route: id, to: `${id}_e` }]
      }]))
    });
    const steps = assertJsWasmByteIdentical(source, 20, "equiv-curved");
    assert.ok(steps.some((s) => s.sample.bodies?.some((b) => b.waiting === true)));
  });

  it("matches JS byte-identically on tight multi-bike racks with 0.14m side clearance", () => {
    const rackBike: BodySpec["size"] = [1.204, 0.434, 0.924];
    const mkExit = (x: number): CourseStation[] => [
      [0, x, 0, -2.155, Math.PI / 2],
      [0.25, x, 0, -0.85, Math.PI / 2],
      [0.35, x - 0.15, 0, -0.58, 2.356],
      [0.45, x - 0.38, 0, -0.47, Math.PI],
      [1, -8, 0, -0.47, Math.PI]
    ];
    const source = JSON.stringify({
      simfile_version: "0.1",
      name: "equiv-tight-racks",
      clock: { seed: "rack-eq", tick: "1s" },
      variables: { go: { scope: "global", initial: 1, range: "0..1" } },
      places: { a0: {}, b0: {}, a1: {}, b1: {}, parked: {} },
      presence: { bike_a: "a0", bike_b: "a1" },
      bodies: {
        bike_a: { place: "a0", at: [0, 0, -2.155, Math.PI / 2], size: rackBike },
        bike_b: { place: "a1", at: [1.148, 0, -2.155, Math.PI / 2], size: rackBike },
        p_left: { place: "parked", at: [-0.574, 0, -2.155, Math.PI / 2], size: rackBike },
        p_mid: { place: "parked", at: [0.574, 0, -2.155, Math.PI / 2], size: rackBike },
        p_right: { place: "parked", at: [1.722, 0, -2.155, Math.PI / 2], size: rackBike }
      },
      routes: {
        exit_a: { from: "a0", to: "b0", travel_ticks: 2, direction: "one_way", clearance: { bike_a: { body: "bike_a", path: mkExit(0) } } },
        exit_b: { from: "a1", to: "b1", travel_ticks: 2, direction: "one_way", clearance: { bike_b: { body: "bike_b", path: mkExit(1.148) } } }
      },
      rules: {
        go_a: { fire: "once", when: { variable: "go", above: 0 }, do: [{ action: "move", agent: "bike_a", route: "exit_a", to: "b0" }] },
        go_b: { fire: "once", when: { variable: "go", above: 0 }, do: [{ action: "move", agent: "bike_b", route: "exit_b", to: "b1" }] }
      }
    });
    assertJsWasmByteIdentical(source, 10, "equiv-racks");
  });

  it("matches JS byte-identically with more than 64 active bodies and long curved courses", () => {
    const count = 76;
    const places: Record<string, Record<string, never>> = {};
    const presence: Record<string, string> = {};
    const bodies: Record<string, unknown> = {};
    const routes: Record<string, unknown> = {};
    const rules: Record<string, unknown> = {};

    for (let i = 0; i < count; i += 1) {
      const id = `unit_${String(i).padStart(2, "0")}`;
      const lane = i % 38;
      const cross = i >= 38;
      const pts: GroundPose[] = [];
      const steps = i === 0 ? 1200 : 12; // unit_00 carries a long 1,200-waypoint curved course
      for (let k = 0; k < steps; k += 1) {
        const f = k / (steps - 1);
        const x = cross ? lane * 4 : -10 + f * 40;
        const z = cross ? -10 + f * 40 : lane * 4 + Math.sin(f * Math.PI) * 0.6;
        const h = cross ? Math.PI / 2 : 0;
        pts.push([x, z, h]);
      }
      const course = curvedCourse(pts);
      places[`${id}_s`] = {};
      places[`${id}_e`] = {};
      presence[id] = `${id}_s`;
      bodies[id] = { place: `${id}_s`, at: course[0]!.slice(1), size: [2.2, 1.1, 1.0] };
      routes[id] = {
        from: `${id}_s`, to: `${id}_e`, travel_ticks: 4 + (i % 3), direction: "one_way",
        clearance: { [id]: { body: id, path: course } }
      };
      rules[id] = {
        fire: "once", when: { variable: "go", above: 0 },
        do: [{ action: "move", agent: id, route: id, to: `${id}_e` }]
      };
    }
    const source = JSON.stringify({
      simfile_version: "0.1",
      name: "equiv-76-bodies-long-course",
      clock: { seed: "gt64", tick: "1s" },
      variables: { go: { scope: "global", initial: 1, range: "0..1" } },
      places, presence, bodies, routes, rules
    });
    assertJsWasmByteIdentical(source, 14, "equiv-gt64");
  });

  it("matches JS byte-identically on fromStallCourse pull-out and live navigation closure reroute", () => {
    const source = `
simfile_version: "0.2"
name: equiv-stall-reroute
clock: { seed: stall-detour, tick: 1s, sim_per_tick: 5s }
places:
  west: { at: w }
  east: { at: e }
map:
  points:
    w: { at: [0, 0], heading: 0 }
    stall_pt: { at: [0, -5], heading: 0 }
    m1: [30, 0]
    m2: [30, 20]
    m3: [60, 20]
    e: { at: [60, 0], heading: 0 }
  ways:
    - { chain: w - m1 - e, width: 6, section: main_road }
    - { chain: w - m2 - m3 - e, width: 6, section: bypass_road }
services:
  shuttle_line:
    mode: shuttle
    stops:
      - { id: s_w, at: w, dwell_ticks: 1, travel_ticks: 6 }
      - { id: s_e, at: e, dwell_ticks: 1, travel_ticks: 6 }
bodies:
  bus_stall:
    at: stall_pt
    stall: stall_pt
    size: [10, 2.4, 2.4]
    service: { line: shuttle_line, start: s_w }
  bus_east:
    at: e
    size: [10, 2.4, 2.4]
    service: { line: shuttle_line, start: s_e }
`;
    const runWithClosure = (wasmCore: boolean) => {
      const world = createBrowserWorld(source, { runId: "stall-reroute", ticks: 24, wasmCore });
      if (wasmCore) assert.equal(world.wasmCoreActive, true);
      const out: string[] = [];
      for (let t = 0; t < 24; t += 1) {
        if (t === 2) world.scheduleNavigation([{ tick: 3, section: "main_road", closed: true }]);
        if (t === 13) world.scheduleNavigation([{ tick: 14, section: "main_road", closed: false }]);
        out.push(stableStringify(world.step()));
      }
      out.push(stableStringify(world.finish()));
      return out;
    };
    const js = runWithClosure(false);
    const wasm = runWithClosure(true);
    assert.deepEqual(wasm, js);
    assert.ok(js.some((line) => line.includes('"navigation":"detour"')), "expected detour during closure");
  });

  it("matches JS byte-identically on movement_profiles yield_priority crossings", () => {
    const source = `
simfile_version: "0.2"
name: equiv-yield-priority
clock: { seed: prio-test, tick: 1s, sim_per_tick: 5s }
movement_profiles:
  heavy: { size: [12, 2.5, 2.5], speed: 12, yield_priority: 10 }
  light: { size: [6, 2.0, 2.0], speed: 12, yield_priority: 1 }
places:
  n: { at: n0 }
  s: { at: s0 }
  e: { at: e0 }
  w: { at: w0 }
map:
  points:
    n0: [0, 40]
    s0: [0, -40]
    e0: [40, 0]
    w0: [-40, 0]
    c0: { at: [0, 0], heading: 0 }
  ways:
    - { chain: n0 - c0 - s0, width: 5 }
    - { chain: w0 - c0 - e0, width: 5 }
services:
  ns:
    mode: shuttle
    stops:
      - { id: sn, at: n0, dwell_ticks: 1, travel_ticks: 5 }
      - { id: ss, at: s0, dwell_ticks: 1, travel_ticks: 5 }
  ew:
    mode: shuttle
    stops:
      - { id: sw, at: w0, dwell_ticks: 1, travel_ticks: 5 }
      - { id: se, at: e0, dwell_ticks: 1, travel_ticks: 5 }
bodies:
  low_prio_a: { at: n0, size: [6, 2.0, 2.0], profile: light, service: { line: ns, start: sn } }
  high_prio_b: { at: w0, size: [12, 2.5, 2.5], profile: heavy, service: { line: ew, start: sw } }
  low_prio_c: { at: s0, size: [6, 2.0, 2.0], profile: light, service: { line: ns, start: ss } }
  high_prio_d: { at: e0, size: [12, 2.5, 2.5], profile: heavy, service: { line: ew, start: se } }
`;
    const steps = assertJsWasmByteIdentical(source, 40, "equiv-priority");
    assert.ok(steps.some((s) => s.sample.bodies?.some((b) => b.waiting === true)));
  });

  it("matches JS byte-identically on deadlock squeeze and curved-path backoff", () => {
    // Two long bodies meet head-on along a curved arc; stall triggers deadlock backoff + squeeze.
    const fwd = curvedCourse([[-8, 0, 0], ...arcPoses(0, 6, 6, -Math.PI / 2, 0, 14), [6, 12, Math.PI / 2]]);
    const rev = [...fwd].reverse().map(([p, x, y, z, h]) => [1 - p, x, y, z, h > 0 ? h - Math.PI : h + Math.PI] as CourseStation);
    const cross = curvedCourse([[0, -6, Math.PI / 2], [0, 10, Math.PI / 2]]);
    const source = JSON.stringify({
      simfile_version: "0.1",
      name: "equiv-curve-backoff-squeeze",
      clock: { seed: "curve-dl", tick: "1s" },
      variables: { go: { scope: "global", initial: 1, range: "0..1" } },
      places: { a0: {}, a1: {}, b0: {}, b1: {}, c0: {}, c1: {} },
      presence: { fwd_bus: "a0", rev_bus: "b0", cross_bus: "c0" },
      bodies: {
        fwd_bus: { place: "a0", at: fwd[0]!.slice(1), size: [5.0, 2.0, 2.0] },
        rev_bus: { place: "b0", at: rev[0]!.slice(1), size: [5.0, 2.0, 2.0] },
        cross_bus: { place: "c0", at: cross[0]!.slice(1), size: [4.5, 2.0, 2.0] }
      },
      routes: {
        r_fwd: { from: "a0", to: "a1", travel_ticks: 4, direction: "one_way", clearance: { fwd_bus: { body: "fwd_bus", path: fwd } } },
        r_rev: { from: "b0", to: "b1", travel_ticks: 4, direction: "one_way", clearance: { rev_bus: { body: "rev_bus", path: rev } } },
        r_cross: { from: "c0", to: "c1", travel_ticks: 4, direction: "one_way", clearance: { cross_bus: { body: "cross_bus", path: cross } } }
      },
      rules: {
        g1: { fire: "once", when: { variable: "go", above: 0 }, do: [{ action: "move", agent: "fwd_bus", route: "r_fwd", to: "a1" }] },
        g2: { fire: "once", when: { variable: "go", above: 0 }, do: [{ action: "move", agent: "rev_bus", route: "r_rev", to: "b1" }] },
        g3: { fire: "once", when: { variable: "go", above: 0 }, do: [{ action: "move", agent: "cross_bus", route: "r_cross", to: "c1" }] }
      }
    });
    const steps = assertJsWasmByteIdentical(source, 35, "equiv-curve-dl");
    // Verify backoff actually occurred (a non-monotonic motion sample where progress decreased).
    const sawBackoff = steps.some((s) =>
      s.sample.transit.some((t) => t.motion && t.motion.some((p, idx, arr) => idx > 0 && p < arr[idx - 1]!))
    );
    assert.equal(sawBackoff, true, "expected deadlock loser backoff on curved path");
  });

  it("matches JS byte-identically on a randomized multi-body fuzz world over 2,000 ticks", () => {
    // Deterministic LCG generates 12 bodies with randomized sizes, speeds, priorities, and crossing/curved loops.
    let seed = 0x2026f00d;
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const points: Record<string, [number, number] | { at: [number, number]; heading: number }> = {};
    const ways: Array<{ chain: string; width: number }> = [];
    const places: Record<string, { at: string }> = {};
    const grid = 4;
    for (let r = 0; r < grid; r += 1) {
      for (let c = 0; c < grid; c += 1) {
        const id = `p_${r}_${c}`;
        const jitterX = (next() - 0.5) * 6;
        const jitterZ = (next() - 0.5) * 6;
        points[id] = { at: [c * 35 + jitterX, r * 35 + jitterZ], heading: 0 };
        places[`pl_${r}_${c}`] = { at: id };
      }
    }
    for (let r = 0; r < grid; r += 1) {
      for (let c = 0; c < grid; c += 1) {
        if (c + 1 < grid) ways.push({ chain: `p_${r}_${c} - p_${r}_${c + 1}`, width: 4.5 });
        if (r + 1 < grid) ways.push({ chain: `p_${r}_${c} - p_${r + 1}_${c}`, width: 4.5 });
      }
    }

    const profiles: Record<string, unknown> = {
      p_high: { size: [10, 2.4, 2.4], speed: 12, yield_priority: 8 },
      p_mid: { size: [6, 2.0, 2.0], speed: 10, yield_priority: 4 },
      p_low: { size: [3.2, 1.4, 1.4], speed: 9, yield_priority: 1 }
    };
    const profileNames = ["p_high", "p_mid", "p_low"] as const;
    const services: Record<string, unknown> = {};
    const bodies: Record<string, unknown> = {};
    const usedStarts = new Set<string>();

    for (let i = 0; i < 12; i += 1) {
      const r0 = Math.floor(next() * (grid - 1));
      const c0 = Math.floor(next() * (grid - 1));
      const loopPts = [
        `p_${r0}_${c0}`,
        `p_${r0}_${c0 + 1}`,
        `p_${r0 + 1}_${c0 + 1}`,
        `p_${r0 + 1}_${c0}`
      ];
      const startNode = loopPts.find((pt) => !usedStarts.has(pt));
      if (!startNode) continue;
      usedStarts.add(startNode);
      const lineId = `line_${i}`;
      const travel = 4 + Math.floor(next() * 5);
      const dwell = 1 + Math.floor(next() * 2);
      const stops = loopPts.map((pt, idx) => ({ id: `s_${i}_${idx}`, at: pt, dwell_ticks: dwell, travel_ticks: travel }));
      services[lineId] = { mode: "shuttle", stops };
      const startIdx = loopPts.indexOf(startNode);
      const prof = profileNames[i % profileNames.length]!;
      const len = 3 + Math.round(next() * 70) / 10;
      const wid = 1.4 + Math.round(next() * 11) / 10;
      bodies[`fuzz_${i}`] = {
        at: startNode,
        size: [len, wid, 2.0],
        profile: prof,
        service: { line: lineId, start: stops[startIdx]!.id }
      };
    }

    const source = JSON.stringify({
      simfile_version: "0.2",
      name: "wasm-fuzz-2000",
      clock: { seed: "fuzz-2000", tick: "1s", sim_per_tick: "5s" },
      movement_profiles: profiles,
      places,
      map: { points, ways },
      services,
      bodies
    });

    const jsWorld = createBrowserWorld(source, { runId: "fuzz2k", ticks: 2000, wasmCore: false });
    const wasmWorld = createBrowserWorld(source, { runId: "fuzz2k", ticks: 2000, wasmCore: true });
    assert.equal(wasmWorld.wasmCoreActive, true);
    let waitingTicks = 0;
    for (let t = 0; t < 2000; t += 1) {
      const j = jsWorld.step();
      const w = wasmWorld.step();
      assert.equal(stableStringify(w), stableStringify(j), `fuzz world diverged at tick ${t}`);
      if (j.sample.bodies?.some((b) => b.waiting === true)) waitingTicks += 1;
    }
    assert.equal(stableStringify(wasmWorld.finish()), stableStringify(jsWorld.finish()));
    assert.ok(waitingTicks > 50, `expected substantial congestion/yielding in fuzz world, saw ${waitingTicks} waiting ticks`);
  });
});
