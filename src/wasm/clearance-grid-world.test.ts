import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import { createBrowserWorld } from "../browser/index.js";
import { stableStringify } from "../ledger/stable.js";
import "./register-embedded.js";

/** Sixty shuttles of three sizes looping over an 8 by 8 street grid, so both broad phases build grids. */
function crowdedWorld(): string {
  let seed = 0x5eed9a1d;
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const size = 8, points: Record<string, { at: [number, number]; heading: number }> = {};
  const ways: { chain: string; width: number }[] = [], places: Record<string, { at: string }> = {};
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
    points[`p_${r}_${c}`] = { at: [c * 30 + (next() - 0.5) * 5, r * 30 + (next() - 0.5) * 5], heading: 0 };
    places[`pl_${r}_${c}`] = { at: `p_${r}_${c}` };
    if (c + 1 < size) ways.push({ chain: `p_${r}_${c} - p_${r}_${c + 1}`, width: 4.5 });
    if (r + 1 < size) ways.push({ chain: `p_${r}_${c} - p_${r + 1}_${c}`, width: 4.5 });
  }
  const services: Record<string, unknown> = {}, bodies: Record<string, unknown> = {}, used = new Set<string>();
  const profiles = ["p_high", "p_mid", "p_low"];
  for (let i = 0; bodies && Object.keys(bodies).length < 60 && i < 400; i++) {
    const r = Math.floor(next() * (size - 1)), c = Math.floor(next() * (size - 1));
    const loop = [`p_${r}_${c}`, `p_${r}_${c + 1}`, `p_${r + 1}_${c + 1}`, `p_${r + 1}_${c}`];
    const start = loop.find((p) => !used.has(p));
    if (!start) continue;
    used.add(start);
    const stops = loop.map((at, k) => ({ id: `s_${i}_${k}`, at, dwell_ticks: 1 + Math.floor(next() * 2), travel_ticks: 4 + Math.floor(next() * 5) }));
    services[`line_${i}`] = { mode: "shuttle", stops };
    bodies[`bus_${i}`] = {
      at: start, size: [3 + Math.round(next() * 70) / 10, 1.4 + Math.round(next() * 11) / 10, 2],
      profile: profiles[i % 3], service: { line: `line_${i}`, start: stops[loop.indexOf(start)]!.id }
    };
  }
  return JSON.stringify({
    simfile_version: "0.2", name: "clearance-grid-crowd", clock: { seed: "grid-crowd", tick: "1s", sim_per_tick: "5s" },
    movement_profiles: {
      p_high: { size: [10, 2.4, 2.4], speed: 12, yield_priority: 8 },
      p_mid: { size: [6, 2.0, 2.0], speed: 10, yield_priority: 4 },
      p_low: { size: [3.2, 1.4, 1.4], speed: 9, yield_priority: 1 }
    },
    places, map: { points, ways }, services, bodies
  });
}

describe("clearance broad phase in a crowded world", () => {
  it("steps sixty shuttles exactly as the all-pairs sweep did, in JS and in Wasm", () => {
    const source = crowdedWorld(), ticks = 400;
    const js = createBrowserWorld(source, { runId: "grid-crowd", ticks, wasmCore: false });
    const wasm = createBrowserWorld(source, { runId: "grid-crowd", ticks, wasmCore: true });
    assert.equal(wasm.wasmCoreActive, true);
    const digest = createHash("sha256");
    let waiting = 0;
    for (let t = 0; t < ticks; t++) {
      const j = stableStringify(js.step()), w = stableStringify(wasm.step());
      assert.equal(w, j, `diverged at tick ${t}`);
      digest.update(j);
      if (j.includes('"waiting":true')) waiting++;
    }
    assert.ok(waiting > 100, `expected congestion, saw ${waiting} ticks with a waiting body`);
    // Taken from the all-pairs sweep on main (863816b) before the grid existed.
    assert.equal(digest.digest("hex"), "44921fcc16d4b3b249feef88452b29f5c76c941d2c5561e89e65ac62b50c4e9f");
  });
});
