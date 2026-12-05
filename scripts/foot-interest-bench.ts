import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";

import { footCity } from "../src/runtime/foot-city.test-helper.ts";
import type { FootDetail } from "../src/runtime/foot-traffic.ts";

// Step time of the pedestrian engine at full detail and with interest management, on a synthetic
// city, plus a digest of every walker's motion so both runs can be compared tick by tick.
// Usage: node --import tsx scripts/foot-interest-bench.ts [walkers...] [--ticks=N] [--warmup=N]
const args = process.argv.slice(2);
const flag = (name: string, fallback: number) => Number(args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? fallback);
const sizes = args.filter((a) => !a.startsWith("--")).map(Number);
const warmup = flag("warmup", 30),
  ticks = flag("ticks", 10),
  grid = flag("grid", 121),
  block = flag("block", 50),
  tickSeconds = flag("tick", 5);

function measure(walkers: number, detail: FootDetail) {
  const city = footCity({ walkers, size: grid, block, tickSeconds, detail });
  const digest = createHash("sha256");
  for (let t = 0; t < warmup; t++) for (const pose of city.step(t)) digest.update(pose);
  const before = { ...city.census() };
  const started = performance.now();
  for (let t = warmup; t < warmup + ticks; t++) for (const pose of city.step(t)) digest.update(pose);
  const perTick = (performance.now() - started) / ticks;
  const after = city.census(),
    coarse = after.coarse - before.coarse,
    full = after.full - before.full;
  return { perTick, coarseShare: coarse / Math.max(1, coarse + full), moving: city.moving(), digest: digest.digest("hex").slice(0, 16) };
}

console.log(`grid ${grid}x${grid} at ${block} m, ${tickSeconds} s tick, ${warmup} warm-up ticks, ${ticks} measured`);
console.log("| walkers | moving | full ms/tick | adaptive ms/tick | speed-up | coarse share | real-time factor (adaptive) | same motion |");
console.log("|---|---|---|---|---|---|---|---|");
for (const walkers of sizes.length ? sizes : [100, 1000, 5000, 20000]) {
  const full = measure(walkers, "full"),
    lod = measure(walkers, "adaptive");
  console.log(
    `| ${walkers} | ${lod.moving} | ${full.perTick.toFixed(1)} | ${lod.perTick.toFixed(1)} | ${(full.perTick / lod.perTick).toFixed(1)}x | ` +
      `${(lod.coarseShare * 100).toFixed(0)}% | ${((tickSeconds * 1000) / lod.perTick).toFixed(0)}x | ${full.digest === lod.digest ? "yes" : "NO"} |`
  );
}
