import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { EngineIdentity } from "./stream-declaration.js";

export {
  declareStreams,
  streamDigest,
  verifyWithheldStream,
  type EngineIdentity,
  type StreamDeclaration,
  type StreamDeclarationInput,
  type StreamFinal,
  type WithheldStream
} from "./stream-declaration.js";

const sha256 = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");

/** The engine's own package version, read from the package this module ships in. */
export const engineVersion = (): string =>
  (JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }).version;

const ENGINE_FOLDERS = ["kernel", "ledger", "runtime", "schema"];
let engineBuild: string | undefined;

/**
 * The digest of the engine build that ran: sha256 over every module of the kernel, ledger, runtime
 * and schema folders this module ships beside (tests left out), by path, so a recompute can be
 * checked against the very build, not only its version.
 */
export const engineDigest = (): string => {
  if (engineBuild) return engineBuild;
  const root = fileURLToPath(new URL("../", import.meta.url));
  const lines: string[] = [];
  for (const folder of ENGINE_FOLDERS)
    for (const name of readdirSync(root + folder).sort())
      if (/\.(?:js|ts)$/u.test(name) && !/\.(?:test|test-helper)\.(?:js|ts)$/u.test(name) && !name.endsWith(".d.ts"))
        lines.push(`${folder}/${name} ${sha256(readFileSync(`${root}${folder}/${name}`, "utf8"))}`);
  return engineBuild = sha256(lines.join("\n"));
};

/** This installed engine's identity, read from the files it ships as; what a browser bundle is given at build time. */
export const engineIdentity = (): EngineIdentity => ({ version: engineVersion(), build_sha256: engineDigest() });
