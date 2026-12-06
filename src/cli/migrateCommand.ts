import { readFile, writeFile } from "node:fs/promises";

import { CURRENT_SIMFILE_VERSION, migrateSimfileSource } from "../schema/index.js";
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
    const migrated = migrateSimfileSource(await readFile(path, "utf8"), { path });
    if (!migrated.changed) {
      process.stdout.write(`${path} is already simfile_version "${CURRENT_SIMFILE_VERSION}"\n`);
      return 0;
    }
    if (check) {
      process.stderr.write(`${path} is simfile_version "${migrated.from}"; run simfile migrate ${path}\n`);
      return 1;
    }
    await writeFile(path, migrated.text, "utf8");
    process.stdout.write(`migrated ${path} from "${migrated.from}" to "${CURRENT_SIMFILE_VERSION}"\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${formatCliError(error)}\n`);
    return 1;
  }
};
