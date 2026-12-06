import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { multiServiceSettlementWorld } from "./coarseJumpBenchmark.js";
import { createBrowserWorld } from "./index.js";

describe("coarse jump speedup benchmark", () => {
  it("jumps 06:00 to 18:00 (8,640 ticks) on the 5,000-member multi-service baseline at >20x speedup with clean handoff", () => {
    const source = multiServiceSettlementWorld({
      members: 5000,
      namedCount: 60,
      services: 13,
      bodies: 18,
      simPerTick: "5s"
    });
    const START = 4320; // 06:00 at 5s/tick
    const END = 12960;  // 18:00 at 5s/tick (8,640 ticks)

    // 1. Full 12-hour coarse jump (06:00 -> 18:00) + handoff + 5 full settle ticks.
    const wJump = createBrowserWorld(source, { runId: "jump-12h", ticks: END + 10 });
    wJump.seek(START, { fidelity: "coarse", handoff: true });
    const tJump0 = performance.now();
    const jump = wJump.seek(END, { fidelity: "coarse", handoff: true });
    const jumpMs = performance.now() - tJump0;
    assert.equal(jump.tick, END);
    assert.equal(jump.stepped, 8640);
    assert.equal(jump.currentFidelity, "full");
    assert.equal(jump.handoff?.ok, true);
    for (let i = 0; i < 5; i += 1) {
      const step = wJump.step();
      assert.equal(step.sample.fidelity, "full");
    }

    // 2. Direct head-to-head comparison on 360 ticks (06:00 -> 06:30) from the exact same 06:00 state.
    const SLICE_TICKS = 360;
    const SLICE_END = START + SLICE_TICKS;

    const wCoarse = createBrowserWorld(source, { runId: "slice-coarse", ticks: SLICE_END + 5 });
    wCoarse.seek(START, { fidelity: "coarse", handoff: true });
    const tc0 = performance.now();
    const cRes = wCoarse.seek(SLICE_END, { fidelity: "coarse", handoff: true });
    const coarseMs = performance.now() - tc0;
    assert.equal(cRes.handoff?.ok, true);

    const wFull = createBrowserWorld(source, { runId: "slice-full", ticks: SLICE_END + 5 });
    wFull.seek(START, { fidelity: "coarse", handoff: true });
    const tf0 = performance.now();
    for (let t = START; t < SLICE_END; t += 1) wFull.step();
    const fullMs = performance.now() - tf0;

    const speedup = fullMs / Math.max(0.1, coarseMs);
    console.log(
      `coarse jump benchmark (5,000 members, 60 named, 18 bodies/13 services, 5s/tick): ` +
      `12h jump (8,640 ticks)=${jumpMs.toFixed(1)} ms (${(8640 / (jumpMs / 1000)).toFixed(0)} ticks/s); ` +
      `360-tick head-to-head: full=${fullMs.toFixed(1)} ms vs coarse=${coarseMs.toFixed(1)} ms (${speedup.toFixed(1)}x faster)`
    );
    assert.ok(speedup >= 20, `expected >= 20x speedup, got ${speedup.toFixed(2)}x (full=${fullMs.toFixed(1)} ms, coarse=${coarseMs.toFixed(1)} ms)`);
  });
});
