import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import YAML from "yaml";

import type { SimfileFiles } from "./map-lower.js";
import { mapError, simfileMapSchema } from "./map-model.js";

const referencedMap = (simfilePath: string, source: string): string | undefined => {
  let document: unknown;
  try {
    document = simfilePath.endsWith(".json") ? JSON.parse(source) : YAML.parse(source);
  } catch {
    return undefined; // the parser reports a malformed Simfile itself
  }
  const map = typeof document === "object" && document !== null ? (document as Record<string, unknown>).map : undefined;
  return typeof map === "string" && simfileMapSchema.safeParse(map).success ? map : undefined;
};

/**
 * Reads the files a Simfile on disk references, relative to its folder, in the shape
 * `parseSimfileSource` takes as `files`. Today that is at most one map file.
 */
export const readSimfileFiles = async (simfilePath: string, source: string): Promise<SimfileFiles> => {
  const map = referencedMap(simfilePath, source);
  if (map === undefined) return {};
  try {
    return { [map]: await readFile(resolve(dirname(simfilePath), map), "utf8") };
  } catch {
    throw mapError(["map"], `cannot read map file ${map}`);
  }
};
