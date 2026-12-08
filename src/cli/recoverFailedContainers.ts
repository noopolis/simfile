import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import type { ComposedPhaseJournal } from "../compose/journalSchema.js";

const run = promisify(execFile);
const refPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u;

const push = (refs: string[], value: unknown): void => {
  if (typeof value === "string" && refPattern.test(value) && !refs.includes(value)) {
    refs.push(value);
  }
};

/** Stops containers this run started. Names come from the journal and its world records. */
export const removeFailedRunContainers = async (
  journal: ComposedPhaseJournal,
): Promise<readonly string[]> => {
  const refs: string[] = [];
  push(refs, journal.execution?.provider.organization_container_name);
  const home = journal.execution?.provider.process_environment?.SPAWNFILE_HOME
    ?? journal.bootstrap?.provider.process_environment.SPAWNFILE_HOME;
  if (home !== undefined) {
    const directory = path.join(home, "target", "world-authority");
    const names = await readdir(directory).catch(() => [] as string[]);
    for (const name of names) {
      if (!name.endsWith(".service.json")) continue;
      try {
        const parsed = JSON.parse(await readFile(path.join(directory, name), "utf8")) as {
          container_id?: unknown;
        };
        push(refs, parsed.container_id);
      } catch { /* a broken record does not hide the containers we can name */ }
    }
  }
  const docker = journal.bootstrap?.provider.docker_command ?? "docker";
  const removed: string[] = [];
  for (const ref of refs) {
    try {
      await run(docker, ["rm", "--force", ref], { timeout: 30_000 });
      removed.push(ref);
    } catch { /* an already-gone container is not listed as removed */ }
  }
  return removed;
};
