import { open, realpath } from "node:fs/promises";
import { dirname, relative, resolve, isAbsolute } from "node:path";

import YAML from "yaml";

import type { SimfileFiles } from "./map-lower.js";
import { mapError, MAP_FILE_MAX_CODE_UNITS, simfileMapSchema } from "./map-model.js";

/** UTF-8 spends at most 3 bytes on a UTF-16 code unit, so a larger file cannot fit the code-unit cap. */
const MAP_FILE_MAX_BYTES = 3 * MAP_FILE_MAX_CODE_UNITS;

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

const inside = (folder: string, file: string): boolean => {
  const path = relative(folder, file);
  return path !== "" && !path.startsWith("..") && !isAbsolute(path);
};

/**
 * Reads the files a Simfile on disk references, relative to its folder, in the shape
 * `parseSimfileSource` takes as `files`. Today that is at most one map file. The file must
 * resolve inside the Simfile's folder, links included, and its size is checked before reading.
 */
export const readSimfileFiles = async (simfilePath: string, source: string): Promise<SimfileFiles> => {
  const map = referencedMap(simfilePath, source);
  if (map === undefined) return {};
  let target: string, folder: string;
  try {
    folder = await realpath(dirname(resolve(simfilePath)));
    target = await realpath(resolve(folder, map));
  } catch {
    throw mapError(["map"], `cannot read map file ${map}`);
  }
  if (!inside(folder, target)) throw mapError(["map"], `map file ${map} links outside the Simfile's folder`);
  let handle;
  try {
    handle = await open(target, "r");
  } catch {
    throw mapError(["map"], `cannot read map file ${map}`);
  }
  try {
    const { size } = await handle.stat();
    if (size > MAP_FILE_MAX_BYTES) throw mapError(["map"], `map file ${map} exceeds ${MAP_FILE_MAX_CODE_UNITS} code units`);
    let text: string;
    try {
      text = await handle.readFile("utf8");
    } catch {
      throw mapError(["map"], `cannot read map file ${map}`);
    }
    return { [map]: text };
  } finally {
    await handle.close();
  }
};
