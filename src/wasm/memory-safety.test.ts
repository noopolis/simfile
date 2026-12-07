import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createBrowserWorld } from "../browser/index.js";
import { stableStringify } from "../ledger/stable.js";
import { runSimfileTrace } from "../runtime/trace-run.js";
import { parseSimfileSource } from "../schema/parse.js";
import { createWasmCoreInstance, initWasmCore, resetWasmCoreCache, WasmClearanceBridge } from "./index.js";

type CourseStation = [number, number, number, number, number];

const makeWaypointCourse = (
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  waypoints: number
): CourseStation[] => {
  const yaw = Math.atan2(z1 - z0, x1 - x0);
  const out: CourseStation[] = new Array(waypoints);
  const denom = Math.max(1, waypoints - 1);
  for (let i = 0; i < waypoints; i += 1) {
    const t = i / denom;
    out[i] = [t, x0 + (x1 - x0) * t, 0, z0 + (z1 - z0) * t, yaw];
  }
  return out;
};

describe("Wasm memory safety, arena growth, overflow guards, and JS fallback", () => {
  it("grows path arena beyond 4 doublings without throwing on many long courses", () => {
    // 120 active bodies x 1000 stations x 5 floats = 600,000 floats (> 4 doublings from 32,768).
    const bodyCount = 120;
    const waypoints = 1000;
    const places: Record<string, Record<string, never>> = {};
    const presence: Record<string, string> = {};
    const bodies: Record<string, { place: string; at: number[]; size: [number, number, number] }> = {};
    const routes: Record<string, unknown> = {};
    const rules: Record<string, unknown> = {};

    for (let i = 0; i < bodyCount; i += 1) {
      const id = `b${String(i).padStart(3, "0")}`;
      const z = i * 5;
      const course = makeWaypointCourse(0, z, 20, z, waypoints);
      places[`${id}-a`] = {};
      places[`${id}-b`] = {};
      presence[id] = `${id}-a`;
      bodies[id] = { place: `${id}-a`, at: course[0]!.slice(1), size: [2.4, 1.15, 0.95] };
      routes[id] = {
        from: `${id}-a`,
        to: `${id}-b`,
        travel_ticks: 2,
        direction: "one_way",
        clearance: { [id]: { body: id, path: course } }
      };
      rules[id] = {
        fire: "once",
        when: { variable: "open", above: 0 },
        do: [{ action: "move", agent: id, route: id, to: `${id}-b` }]
      };
    }

    const { simfile } = parseSimfileSource(JSON.stringify({
      simfile_version: "0.1",
      name: "wasm-many-long-courses",
      clock: { seed: "arena-grow", tick: "1s" },
      variables: { open: { scope: "global", initial: 1, range: "0..1" } },
      places,
      presence,
      bodies,
      routes,
      rules
    }));

    const js = runSimfileTrace(simfile, { runId: "grow", seed: "arena-grow", ticks: 4, wasmCore: false });
    const wasm = runSimfileTrace(simfile, { runId: "grow", seed: "arena-grow", ticks: 4, wasmCore: true });
    assert.deepEqual(wasm.events.map(stableStringify), js.events.map(stableStringify));
    assert.deepEqual(wasm.samples.map(stableStringify), js.samples.map(stableStringify));
    assert.deepEqual(wasm.diagnostics, []);
  });

  it("handles a 10,000-waypoint course without spilling sliceArena or leaking forecastArena", () => {
    // 4m span with 10,000 waypoints forces every forecast hull and sweep to process thousands of points.
    const courseA = makeWaypointCourse(-2, 0, 2, 0, 10_000);
    const courseB = makeWaypointCourse(0, -2, 0, 2, 10_000);
    const { simfile } = parseSimfileSource(JSON.stringify({
      simfile_version: "0.1",
      name: "wasm-10k-waypoints",
      clock: { seed: "long10k", tick: "1s" },
      variables: { open: { scope: "global", initial: 1, range: "0..1" } },
      places: { a0: {}, a1: {}, b0: {}, b1: {} },
      presence: { east: "a0", north: "b0" },
      bodies: {
        east: { place: "a0", at: courseA[0]!.slice(1), size: [2.4, 1.15, 0.95] },
        north: { place: "b0", at: courseB[0]!.slice(1), size: [2.4, 1.15, 0.95] }
      },
      routes: {
        route_a: { from: "a0", to: "a1", travel_ticks: 2, direction: "one_way", clearance: { east: { body: "east", path: courseA } } },
        route_b: { from: "b0", to: "b1", travel_ticks: 2, direction: "one_way", clearance: { north: { body: "north", path: courseB } } }
      },
      rules: {
        go_a: { fire: "once", when: { variable: "open", above: 0 }, do: [{ action: "move", agent: "east", route: "route_a", to: "a1" }] },
        go_b: { fire: "once", when: { variable: "open", above: 0 }, do: [{ action: "move", agent: "north", route: "route_b", to: "b1" }] }
      }
    }));

    const js = runSimfileTrace(simfile, { runId: "wp10k", seed: "long10k", ticks: 6, wasmCore: false });
    const wasm = runSimfileTrace(simfile, { runId: "wp10k", seed: "long10k", ticks: 6, wasmCore: true });
    assert.deepEqual(wasm.events.map(stableStringify), js.events.map(stableStringify));
    assert.deepEqual(wasm.samples.map(stableStringify), js.samples.map(stableStringify));
    assert.deepEqual(wasm.diagnostics, []);

    // Verify directly on WasmClearanceBridge that temp/slice slabs are reused across all 48 slices (no leak).
    const bridge = WasmClearanceBridge.create(48);
    assert.ok(bridge);
    const bodyA = { id: "a", size: [2.4, 1.15, 0.95] as [number, number, number], at: [...courseA[0]!.slice(1)] as [number, number, number, number], waiting: false, yieldPriority: 0, trail: [[...courseA[0]!.slice(1)] as [number, number, number, number]] };
    const bodyB = { id: "b", size: [2.4, 1.15, 0.95] as [number, number, number], at: [...courseB[0]!.slice(1)] as [number, number, number, number], waiting: false, yieldPriority: 0, trail: [[...courseB[0]!.slice(1)] as [number, number, number, number]] };
    const entryA = { body: bodyA, canDrive: true, trip: { path: courseA, progressSteps: 0, totalSteps: 96, motion: [0], hasReportMap: false, reportProgress: (p: number) => p } };
    const entryB = { body: bodyB, canDrive: true, trip: { path: courseB, progressSteps: 0, totalSteps: 96, motion: [0], hasReportMap: false, reportProgress: (p: number) => p } };
    bridge.stepBodies([entryA, entryB], [], 48);
    assert.ok(bridge.poolHighWaterBytes < 24 * 1024 * 1024, `expected bounded scratch pool (<24MB), got ${bridge.poolHighWaterBytes}`);
  });

  it("rejects i32-overflowing configure requests cleanly without corrupting low memory", () => {
    const inst = createWasmCoreInstance();
    assert.ok(inst);
    assert.equal(inst.configure(64, 48, 256, 1024, 32768) > 0, true);
    // pathFloatsCap * 8 overflows signed i32 (0x20000000 * 8 = 2^32 wraps to 0).
    assert.equal(inst.configure(64, 48, 256, 1024, 0x20000000), -1);
    // maxBodies * slicesPerTick * 32 overflows signed i32.
    assert.equal(inst.configure(10_000_000, 48, 256, 1024, 1024), -1);
    // Negative dimensions must be rejected cleanly.
    assert.equal(inst.configure(-1, 48, 256, 1024, 1024), -1);
  });

  it("returns an error code instead of trapping with unreachable on memory growth failure", () => {
    const inst = createWasmCoreInstance();
    assert.ok(inst);
    assert.equal(inst.configure(16, 48, 64, 128, 32768) > 0, true);
    // Cap memory at its current size, then request a layout larger than the cap.
    inst.setMemoryLimit(inst.memory.buffer.byteLength);
    assert.equal(inst.configure(256, 48, 1024, 4096, 2_000_000), -1);
    assert.equal(inst.memoryErrorCode(), 1);
  });

  it("falls back deterministically to JS and records reason once if Wasm fails mid-run", async () => {
    const courseA = makeWaypointCourse(-6, 0, 6, 0, 2);
    const courseB = makeWaypointCourse(0, -6, 0, 6, 2);
    const source = JSON.stringify({
      simfile_version: "0.1",
      name: "wasm-midrun-fallback",
      clock: { seed: "fb", tick: "1s" },
      variables: { open: { scope: "global", initial: 1, range: "0..1" } },
      places: { a0: {}, a1: {}, b0: {}, b1: {} },
      presence: { east: "a0", north: "b0" },
      bodies: {
        east: { place: "a0", at: courseA[0]!.slice(1), size: [2.4, 1.15, 0.95] },
        north: { place: "b0", at: courseB[0]!.slice(1), size: [2.4, 1.15, 0.95] }
      },
      routes: {
        route_a: { from: "a0", to: "a1", travel_ticks: 3, direction: "one_way", clearance: { east: { body: "east", path: courseA } } },
        route_b: { from: "b0", to: "b1", travel_ticks: 3, direction: "one_way", clearance: { north: { body: "north", path: courseB } } }
      },
      rules: {
        go_a: { fire: "once", when: { variable: "open", above: 0 }, do: [{ action: "move", agent: "east", route: "route_a", to: "a1" }] },
        go_b: { fire: "once", when: { variable: "open", above: 0 }, do: [{ action: "move", agent: "north", route: "route_b", to: "b1" }] }
      }
    });

    const jsWorld = createBrowserWorld(source, { runId: "fb", ticks: 8, wasmCore: false });
    const jsSteps = Array.from({ length: 8 }, () => stableStringify(jsWorld.step()));

    // Force Wasm stepBodies to throw mid-run (simulating a runtime Wasm failure after bridge creation).
    const origStep = WasmClearanceBridge.prototype.stepBodies;
    let warnCount = 0;
    const origWarn = console.warn;
    console.warn = () => { warnCount += 1; };
    WasmClearanceBridge.prototype.stepBodies = () => {
      throw new WebAssembly.RuntimeError("unreachable");
    };
    try {
      const wasmWorld = createBrowserWorld(source, { runId: "fb", ticks: 8, wasmCore: true });
      assert.equal(wasmWorld.wasmCoreActive, true);
      const fbSteps = Array.from({ length: 8 }, () => stableStringify(wasmWorld.step()));
      assert.deepEqual(fbSteps, jsSteps);
      assert.equal(wasmWorld.wasmCoreActive, false);
      assert.match(wasmWorld.wasmCoreFallbackReason ?? "", /Wasm clearance step failed at tick 1/);
      assert.equal(warnCount, 1, "fallback warning must be reported exactly once per world");
    } finally {
      WasmClearanceBridge.prototype.stepBodies = origStep;
      console.warn = origWarn;
    }
  });

  it("freezes cached courses and compacts dead paths so capPathFloats does not ratchet", () => {
    const bridge = WasmClearanceBridge.create(48);
    assert.ok(bridge);
    const initialCap = bridge.pathArenaCapacityFloats;
    const course0 = makeWaypointCourse(0, 0, 10, 0, 500);
    const body = { id: "c", size: [2, 1, 1] as [number, number, number], at: [0, 0, 0, 0] as [number, number, number, number], waiting: false, yieldPriority: 0, trail: [[0, 0, 0, 0] as [number, number, number, number]] };
    bridge.stepBodies([{ body, canDrive: true, trip: { path: course0, progressSteps: 0, totalSteps: 96, motion: [0], hasReportMap: false, reportProgress: (p: number) => p } }], [], 48);
    assert.equal(Object.isFrozen(course0), true, "cached ClearanceCourse must be frozen");
    assert.equal(Object.isFrozen(course0[0]), true, "cached course stations must be frozen");

    // Pump 30 distinct transient 500-station courses (75,000 total floats > initial 32,768),
    // one per tick: compaction must reclaim dead paths so capPathFloats never ratchets.
    for (let t = 0; t < 30; t += 1) {
      const transient = makeWaypointCourse(t, 0, t + 10, 0, 500);
      body.at = [t, 0, 0, 0];
      body.trail = [[t, 0, 0, 0]];
      bridge.stepBodies([{ body, canDrive: true, trip: { path: transient, progressSteps: 0, totalSteps: 96, motion: [0], hasReportMap: false, reportProgress: (p: number) => p } }], [], 48);
    }
    assert.equal(bridge.pathArenaCapacityFloats, initialCap, "compaction must keep capPathFloats stable");
    resetWasmCoreCache();
    void initWasmCore;
  });
});
