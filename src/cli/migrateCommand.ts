import { readFile, writeFile } from "node:fs/promises";

import {
  CURRENT_SIMFILE_VERSION,
  migrateSimfileSource,
  parseSimfileSource,
  readSimfileFiles,
  type ParseSimfileResult
} from "../schema/index.js";
import { deepEqual } from "../schema/version.js";
import { formatCliError, simfileCliUsage } from "./cliShared.js";

/**
 * `simfile migrate <path> [--check]`: rewrites a 0.1 Simfile as 0.2 in place. With `--check` it
 * writes nothing and exits 1 when the file still needs migrating, for CI.
 */
export const runMigrateCommand = async (argv: readonly string[]): Promise<number> => {
  const check = argv.includes("--check");
  const rest = argv.filter((arg) => arg !== "--check");
  const unknown = rest.find((arg) => arg.startsWith("-"));
  if (unknown !== undefined || rest.length !== 1) {
    process.stderr.write(`${unknown !== undefined ? `Unknown flag ${unknown}` : rest.length === 0 ? "Missing Simfile path" : `Unexpected positional argument ${rest[1]}`}\n`);
    process.stderr.write(simfileCliUsage());
    return 1;
  }
  const path = rest[0]!;
  try {
    const source = await readFile(path, "utf8");
    const files = await readSimfileFiles(path, source).catch(() => undefined);
    const migrated = migrateSimfileSource(source, { path, files });
    if (!migrated.changed) {
      process.stdout.write(`${path} is already simfile_version "${CURRENT_SIMFILE_VERSION}"\n`);
      return 0;
    }
    if (check) {
      process.stderr.write(`${path} is simfile_version "${migrated.from}"; run simfile migrate ${path}\n`);
      return 1;
    }
    let before: ParseSimfileResult | undefined;
    try { before = parseSimfileSource(source, { path, files }); } catch { before = undefined; }
    if (before !== undefined) {
      const after = parseSimfileSource(migrated.text, { path, files });
      if (!deepEqual({ ...after.simfile, simfile_version: undefined }, { ...before.simfile, simfile_version: undefined })) {
        throw new Error("migration verification failed: rewritten 0.2 model does not match the lowered 0.1 model");
      }
    }
    await writeFile(path, migrated.text, "utf8");
    process.stdout.write(`migrated ${path} from "${migrated.from}" to "${CURRENT_SIMFILE_VERSION}"\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${formatCliError(error)}\n`);
    return 1;
  }
};
