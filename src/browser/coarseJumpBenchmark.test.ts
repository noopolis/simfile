import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { multiServiceSettlementWorld } from "./coarseJumpBenchmark.js";
import { createBrowserWorld } from "./index.js";

describe("coarse jump speedup benchmark", () => {
  it("benchmarks a busy 08:00-08:05 window like-for-like (full step vs coarse step) and reports seek separately", () => {
    const source = multiServiceSettlementWorld({
      members: 5000,
      namedCount: 60,
      services: 13,
      bodies: 18,
      simPerTick: "5s"
    });
    const START_DAY = 4320; // 06:00 at 5s/tick
    const END_DAY = 12960;  // 18:00 at 5s/tick (8,640 ticks)
    const BUSY_START = 5760; // 08:00 at 5s/tick (morning commute peak)
    const BUSY_TICKS = 60;   // 5 simulated minutes (08:00 -> 08:05)
    const BUSY_END = BUSY_START + BUSY_TICKS;

    // 1. Full 12-hour coarse seek (06:00 -> 18:00) + handoff + 5 full settle ticks.
    const wJump = createBrowserWorld(source, { runId: "jump-12h", ticks: END_DAY + 10 });
    wJump.seek(START_DAY, { fidelity: "coarse", handoff: true });
    const tJump0 = performance.now();
    const jump = wJump.seek(END_DAY, { fidelity: "coarse", handoff: true });
    const jumpMs = performance.now() - tJump0;
    assert.equal(jump.tick, END_DAY);
    assert.equal(jump.stepped, 8640);
    assert.equal(jump.currentFidelity, "full");
    assert.equal(jump.handoff?.ok, true);
    for (let i = 0; i < 5; i += 1) {
      const step = wJump.step();
      assert.equal(step.sample.fidelity, "full");
    }

    // 2. Like-for-like busy-window step comparison (08:00 -> 08:05, identical per-tick sampling).
    const wFull = createBrowserWorld(source, { runId: "busy-full", ticks: BUSY_END + 5 });
    const fullWarm = wFull.seek(BUSY_START, { fidelity: "coarse", handoff: true });
    assert.equal(fullWarm.handoff?.ok, true);
    const activeAtBusyStart = fullWarm.sample.crowd?.travelling ?? 0;
    assert.ok(activeAtBusyStart > 300, `expected active commute travel at 08:00, got ${activeAtBusyStart}`);

    const tf0 = performance.now();
    for (let t = BUSY_START; t < BUSY_END; t += 1) {
      const s = wFull.step();
      assert.equal(s.sample.fidelity, "full");
    }
    const fullStepMs = performance.now() - tf0;

    const wCoarseStep = createBrowserWorld(source, {
      runId: "busy-coarse-step",
      ticks: BUSY_END + 5,
      fidelitySchedule: [{ from_tick: BUSY_START, to_tick: BUSY_END, level: "coarse" }]
    });
    wCoarseStep.seek(BUSY_START, { fidelity: "coarse", handoff: false });
    const tcs0 = performance.now();
    for (let t = BUSY_START; t < BUSY_END; t += 1) {
      const s = wCoarseStep.step();
      assert.equal(s.sample.fidelity, "coarse");
    }
    const coarseStepMs = performance.now() - tcs0;

    // 3. Coarse seek on the exact same busy window (reported separately from like-for-like step).
    const wCoarseSeek = createBrowserWorld(source, { runId: "busy-coarse-seek", ticks: BUSY_END + 5 });
    wCoarseSeek.seek(BUSY_START, { fidelity: "coarse", handoff: true });
    const tck0 = performance.now();
    const seekRes = wCoarseSeek.seek(BUSY_END, { fidelity: "coarse", handoff: true });
    const coarseSeekMs = performance.now() - tck0;
    assert.equal(seekRes.handoff?.ok, true);

    const stepSpeedup = fullStepMs / Math.max(0.1, coarseStepMs);
    const seekSpeedup = fullStepMs / Math.max(0.1, coarseSeekMs);
    console.log(
      `coarse jump benchmark (5,000 members, 60 named, 18 bodies/13 shared-stop services, 5s/tick, active@08:00=${activeAtBusyStart}): ` +
      `busy 08:00-08:05 (60 ticks) like-for-like step: full=${fullStepMs.toFixed(1)} ms vs coarse=${coarseStepMs.toFixed(1)} ms (${stepSpeedup.toFixed(1)}x); ` +
      `busy seek+handoff=${coarseSeekMs.toFixed(1)} ms (${seekSpeedup.toFixed(1)}x vs full step); ` +
      `12h seek (8,640 ticks)=${jumpMs.toFixed(1)} ms (${(8640 / (jumpMs / 1000)).toFixed(0)} ticks/s)`
    );
    assert.ok(stepSpeedup >= 2, `expected coarse step to beat full step on busy window, got ${stepSpeedup.toFixed(2)}x`);
    assert.ok(seekSpeedup >= 5, `expected coarse seek to beat full step by >=5x on busy window, got ${seekSpeedup.toFixed(2)}x`);
  });
});
