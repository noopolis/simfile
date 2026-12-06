// Measures two simulated days of examples/small-town scaled with a cohort, through the CLI's
// writer and through simfile/browser, each in a fresh Node process so its peak memory is its own.
// Run after `npm run build`: node dist/scripts/cohort-benchmark.js [1000,5000] [--feet]
import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { isMainModule } from "./entrypoint.ts";
import { resolvePackageRoot } from "./package-root.ts";

export interface CohortBenchmarkRow {
  entry: "cli" | "browser";
  members: number;
  feet: boolean;
  simfileBytes: number;
  ticks: number;
  meanMs: number;
  medianMs: number;
  p99Ms: number;
  peakMs: number;
  peakTick: number;
  steadyPeakMs: number;
  /** Live heap after the day, after a full collection. */
  liveHeapMB: number;
  /** Browser only: the ticks at the two midnights. */
  midnightMs?: number[];
  /** The process's peak resident memory. */
  peakRssMB: number;
  /** CLI only: the ledger written under the default `trip_detail: crowd`, and what `everyone` would write. */
  ledgerBytes?: number;
  everyoneLedgerBytes?: number;
}

// Two days and an hour, so the run crosses two midnights.
const TICKS = 2 * 1440 + 60;

// Each child imports the built package by file URL and prints one JSON row.
const child = (root: string, entry: "cli" | "browser", members: number, feet: boolean): string => `
import { readFileSync, statSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
const dist = ${JSON.stringify(pathToFileURL(path.join(root, "dist")).href)};
const example = ${JSON.stringify(path.join(root, "examples/small-town"))};
const { scaledSmallTown, summariseTicks } = await import(dist + "/browser/cohortBenchmark.js");
const files = { "./town.geojson": readFileSync(join(example, "town.geojson"), "utf8") };
const source = scaledSmallTown(readFileSync(join(example, "Simfile"), "utf8"), ${members}, { feet: ${feet} });
const row = { entry: ${JSON.stringify(entry)}, members: ${members}, feet: ${feet}, simfileBytes: Buffer.byteLength(source) };
if (row.entry === "browser") {
  const { createBrowserWorld } = await import(dist + "/browser/index.js");
  const world = createBrowserWorld(source, { runId: "bench", ticks: ${TICKS}, files });
  const times = [];
  for (let tick = 0; tick < ${TICKS}; tick += 1) { const start = performance.now(); world.step(); times.push(performance.now() - start); }
  Object.assign(row, summariseTicks(times), { midnightMs: [1440, 2880].map((tick) => Math.round(times[tick] * 100) / 100) });
} else {
  const { parseSimfileSource } = await import(dist + "/schema/index.js");
  const { writeRunRecord } = await import(dist + "/runtime/run-record.js");
  const { serializeCanonicalEvents } = await import(dist + "/runtime/trace-export.js");
  const scratch = ${JSON.stringify(path.join(root, ".simfile-dev", "cohort-benchmark"))};
  mkdirSync(scratch, { recursive: true });
  const outDir = mkdtempSync(join(scratch, "run-"));
  const simfile = parseSimfileSource(source, { files }).simfile;
  const start = performance.now();
  const record = await writeRunRecord({ outDir, runId: "bench", seed: simfile.clock.seed, simfile, sourcePath: "Simfile", sourceText: source, sourceFiles: files, ticks: ${TICKS} });
  const ms = performance.now() - start;
  Object.assign(row, { ticks: ${TICKS}, meanMs: Math.round(ms / ${TICKS} * 100) / 100, medianMs: null, p99Ms: null, peakMs: null, peakTick: null, steadyPeakMs: null,
    ledgerBytes: statSync(join(outDir, "ledger.jsonl")).size,
    everyoneLedgerBytes: serializeCanonicalEvents(record.trace.events).reduce((sum, line) => sum + Buffer.byteLength(line) + 1, 0) });
  rmSync(outDir, { recursive: true, force: true });
}
globalThis.gc();
row.liveHeapMB = Math.round(process.memoryUsage().heapUsed / 1e5) / 10;
row.peakRssMB = Math.round(process.resourceUsage().maxRSS / 1e2) / 10;
console.log(JSON.stringify(row));
`;

/** One measured day for each member count and entry, in a fresh process each. */
export const runCohortBenchmark = (counts: readonly number[], feet = false): CohortBenchmarkRow[] => {
  const root = resolvePackageRoot(import.meta.url);
  const rows: CohortBenchmarkRow[] = [];
  for (const members of counts) for (const entry of ["cli", "browser"] as const) {
    const result = spawnSync(process.execPath, ["--expose-gc", "--input-type=module", "-e", child(root, entry, members, feet)],
      { encoding: "utf8", timeout: 3_600_000, maxBuffer: 1 << 20 });
    if (result.status !== 0) throw new Error(`cohort benchmark ${entry} ${members} failed: ${result.stderr || result.error?.message}`);
    rows.push(JSON.parse(result.stdout.trim().split("\n").at(-1)!) as CohortBenchmarkRow);
  }
  return rows;
};

if (isMainModule(import.meta.url)) {
  const counts = (process.argv.slice(2).find((arg) => !arg.startsWith("--")) ?? "1000,5000").split(",").map(Number);
  for (const row of runCohortBenchmark(counts, process.argv.includes("--feet"))) console.log(JSON.stringify(row));
}
