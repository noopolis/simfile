import { readFile } from "node:fs/promises";
import { join } from "node:path";

import YAML from "yaml";

import { parseCanonicalLedgerJsonl } from "../ledger/validation.js";
import { verifyWithheldStream, type StreamDeclaration } from "../runtime/run-streams.js";
import type { RuntimeTraceEvent } from "../runtime/types.js";
import { formatCliError, simfileCliUsage } from "./cliShared.js";

/**
 * `simfile verify-streams <run> <recompute>`: checks every stream `<run>` withheld against the
 * `--trip-detail everyone` recompute in `<recompute>` (its last seq and digest), and that the
 * recompute's `world` stream is the run's ledger line for line.
 */
export const runVerifyStreamsCommand = async (argv: readonly string[]): Promise<number> => {
  if (argv.length !== 2 || argv.some((arg) => arg.startsWith("-"))) {
    process.stderr.write("verify-streams takes a run directory and its recompute directory\n");
    process.stderr.write(simfileCliUsage());
    return 1;
  }
  try {
    const [run, recompute] = argv as [string, string];
    const manifest = YAML.parse(await readFile(join(run, "manifest.yaml"), "utf8")) as { run_id?: string; streams?: StreamDeclaration };
    if (!manifest.streams) throw new Error(`${run} declares no streams; it is not a run with cohorts`);
    const runId = manifest.run_id;
    const written = (await readFile(join(run, "ledger.jsonl"), "utf8")).split("\n").filter(Boolean);
    const recomputed = await readFile(join(recompute, "ledger.jsonl"), "utf8");
    const events = parseCanonicalLedgerJsonl(recomputed, { ...(runId && { runId }) }) as RuntimeTraceEvent[];
    const world = recomputed.split("\n").filter(Boolean).filter((_, i) => events[i]!.emitter?.stream_id === "world");
    const problems = [
      ...(world.length === written.length && world.every((line, i) => line === written[i]) ? [] : ["the recompute's world stream differs from the run's ledger"]),
      ...manifest.streams.withheld.flatMap((stream) => verifyWithheldStream(stream, events) ?? [])
    ];
    for (const problem of problems) process.stderr.write(`${problem}\n`);
    if (problems.length > 0) return 1;
    process.stdout.write(`verified ${manifest.streams.withheld.length} withheld stream(s) of ${runId ?? run}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${formatCliError(error)}\n`);
    return 1;
  }
};
