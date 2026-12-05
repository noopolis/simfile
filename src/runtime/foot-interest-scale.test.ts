import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { footCity } from "./foot-city.test-helper.js";
import type { FootDetail } from "./foot-traffic.js";

// Step time of the pedestrian engine at full detail and with interest management on a synthetic
// city, with a digest of every walker's motion so both runs are compared. Opt in, it takes minutes:
// SIMFILE_FOOT_SCALE=100,1000,5000,20000 node --import tsx --test src/runtime/foot-interest-scale.test.ts
const sizes = (process.env.SIMFILE_FOOT_SCALE ?? "").split(",").filter(Boolean).map(Number);
const grid = 121,
  block = 50,
  tickSeconds = 5,
  warmup = 24,
  ticks = 8;

function measure(walkers: number, detail: FootDetail) {
  const city = footCity({ walkers, size: grid, block, tickSeconds, detail });
  const digest = createHash("sha256");
  for (let t = 0; t < warmup; t++) for (const pose of city.step(t)) digest.update(pose);
  const before = { ...city.census() },
    started = performance.now();
  for (let t = warmup; t < warmup + ticks; t++) for (const pose of city.step(t)) digest.update(pose);
  const perTick = (performance.now() - started) / ticks;
  const coarse = city.census().coarse - before.coarse,
    full = city.census().full - before.full;
  return { perTick, coarseShare: coarse / Math.max(1, coarse + full), moving: city.moving(), digest: digest.digest("hex") };
}

test("interest management scales a city of walkers without changing their motion", { skip: !sizes.length }, () => {
  const rows = [
    `grid ${grid}x${grid} at ${block} m, ${tickSeconds} s tick, ${warmup} warm-up ticks, ${ticks} measured`,
    "| walkers | moving | full ms/tick | adaptive ms/tick | speed-up | coarse share | real-time factor (adaptive) |",
    "|---|---|---|---|---|---|---|"
  ];
  for (const walkers of sizes) {
    const full = measure(walkers, "full"),
      lod = measure(walkers, "adaptive");
    assert.equal(lod.digest, full.digest, walkers + " walkers move identically at both details");
    rows.push(
      `| ${walkers} | ${lod.moving} | ${full.perTick.toFixed(1)} | ${lod.perTick.toFixed(1)} | ${(full.perTick / lod.perTick).toFixed(1)}x | ` +
        `${(lod.coarseShare * 100).toFixed(0)}% | ${((tickSeconds * 1000) / lod.perTick).toFixed(0)}x |`
    );
  }
  console.log(rows.join("\n"));
});
