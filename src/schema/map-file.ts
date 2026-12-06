import { open, realpath } from "node:fs/promises";
import { dirname, relative, resolve, isAbsolute } from "node:path";

import YAML from "yaml";

import {
  DATA_FILE_MAX_CODE_UNITS,
  DATA_TOTAL_MAX_CODE_UNITS,
  extractDataReferences
} from "./data.js";
import type { SimfileFiles } from "./map-lower.js";
import { mapError, MAP_FILE_MAX_CODE_UNITS, simfileMapSchema, type IssuePath } from "./map-model.js";

/** UTF-8 spends at most 3 bytes on a UTF-16 code unit, so a larger file cannot fit the code-unit cap. */
const MAP_FILE_MAX_BYTES = 3 * MAP_FILE_MAX_CODE_UNITS;
const DATA_FILE_MAX_BYTES = 3 * DATA_FILE_MAX_CODE_UNITS;
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

const parseDocumentLoose = (simfilePath: string, source: string): unknown => {
  try {
    return simfilePath.endsWith(".json") ? JSON.parse(source) : YAML.parse(source);
  } catch {
    return undefined; // the parser reports a malformed Simfile itself
  }
};

const referencedMap = (document: unknown): string | undefined => {
  const map = typeof document === "object" && document !== null ? (document as Record<string, unknown>).map : undefined;
  return typeof map === "string" && simfileMapSchema.safeParse(map).success ? map : undefined;
};

const inside = (folder: string, file: string): boolean => {
  const path = relative(folder, file);
  return path !== "" && !path.startsWith("..") && !isAbsolute(path);
};

interface ReadBoundedOptions {
  readonly folder: string;
  readonly reference: string;
  readonly label: string;
  readonly issuePath: IssuePath;
  readonly maxCodeUnits: number;
  readonly maxBytes: number;
  readonly fatalUtf8: boolean;
}

const readConfinedFile = async (options: ReadBoundedOptions): Promise<string> => {
  const { folder, reference, label, issuePath, maxCodeUnits, maxBytes, fatalUtf8 } = options;
  let target: string;
  try {
    target = await realpath(resolve(folder, reference));
  } catch {
    throw mapError(issuePath, `cannot read ${label} ${reference}`);
  }
  if (!inside(folder, target)) {
    throw mapError(issuePath, `${label} ${reference} links outside the Simfile's folder`);
  }
  let handle;
  try {
    handle = await open(target, "r");
  } catch {
    throw mapError(issuePath, `cannot read ${label} ${reference}`);
  }
  try {
    const { size } = await handle.stat();
    if (size > maxBytes) {
      throw mapError(issuePath, `${label} ${reference} exceeds ${maxCodeUnits} code units`);
    }
    let text: string;
    try {
      if (fatalUtf8) {
        const bytes = await handle.readFile();
        text = UTF8_DECODER.decode(bytes);
      } else {
        text = await handle.readFile("utf8");
      }
    } catch {
      throw mapError(issuePath, `cannot read ${label} ${reference}`);
    }
    if (text.length > maxCodeUnits) {
      throw mapError(issuePath, `${label} ${reference} exceeds ${maxCodeUnits} code units`);
    }
    return text;
  } finally {
    await handle.close();
  }
};

/**
 * Reads the files a Simfile on disk references, relative to its folder, in the shape
 * `parseSimfileSource` takes as `files`: any referenced `map` file and any `data` sidecar
 * files. Every file must resolve inside the Simfile's folder, symlinks included, and its
 * size is checked before reading.
 */
export const readSimfileFiles = async (simfilePath: string, source: string): Promise<SimfileFiles> => {
  const document = parseDocumentLoose(simfilePath, source);
  const map = referencedMap(document);
  const dataRefs = extractDataReferences(document);
  if (map === undefined && dataRefs.length === 0) return {};

  let folder: string;
  try {
    folder = await realpath(dirname(resolve(simfilePath)));
  } catch {
    if (map !== undefined) throw mapError(["map"], `cannot read map file ${map}`);
    const first = dataRefs[0]!;
    throw mapError(["data", first.section, "path"], `cannot read data file ${first.path}`);
  }

  const files: Record<string, string> = {};
  if (map !== undefined) {
    files[map] = await readConfinedFile({
      folder,
      reference: map,
      label: "map file",
      issuePath: ["map"],
      maxCodeUnits: MAP_FILE_MAX_CODE_UNITS,
      maxBytes: MAP_FILE_MAX_BYTES,
      fatalUtf8: false
    });
  }

  let totalDataCodeUnits = 0;
  for (const ref of dataRefs) {
    if (Object.hasOwn(files, ref.path)) continue;
    const text = await readConfinedFile({
      folder,
      reference: ref.path,
      label: "data file",
      issuePath: ["data", ref.section, "path"],
      maxCodeUnits: DATA_FILE_MAX_CODE_UNITS,
      maxBytes: DATA_FILE_MAX_BYTES,
      fatalUtf8: true
    });
    totalDataCodeUnits += text.length;
    if (totalDataCodeUnits > DATA_TOTAL_MAX_CODE_UNITS) {
      throw mapError(
        ["data"],
        `data files exceed combined limit of ${DATA_TOTAL_MAX_CODE_UNITS} code units`
      );
    }
    files[ref.path] = text;
  }
  return files;
};
