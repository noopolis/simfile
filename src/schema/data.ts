import YAML from "yaml";
import { z } from "zod";

import { sha256Hex } from "../kernel/sha256.js";
import { findDuplicateKey } from "./map-json.js";
import { mapError, type IssuePath } from "./map-model.js";
import type { SimfileFiles } from "./map-lower.js";

/** Closed set of static world data sections that may live in external sidecar files. */
export const DATA_SECTIONS = ["places", "navigation", "routes", "services", "bodies"] as const;
export type SimfileDataSection = (typeof DATA_SECTIONS)[number];

/** Largest sidecar data file either runtime reads, in UTF-16 code units. Does not count toward the Simfile's own cap. */
export const DATA_FILE_MAX_CODE_UNITS = 16_777_216;

/** Largest combined size of all sidecar data files referenced by one Simfile, in UTF-16 code units. */
export const DATA_TOTAL_MAX_CODE_UNITS = 67_108_864;

const DATA_PATH_MAX_CODE_UNITS = 256;
const DATA_PATH_SEGMENT = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/u;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;

export const simfileDataPathSchema = z.string().min(1).max(DATA_PATH_MAX_CODE_UNITS).superRefine((value, context) => {
  const segments = value.slice(2).split("/");
  if (
    !value.startsWith("./")
    || value.startsWith("/")
    || value.includes("\\")
    || value.includes("\0")
    || value.includes("?")
    || value.includes("#")
    || /^[A-Za-z][A-Za-z0-9+.-]*:/u.test(value)
    || !/\.(json|yaml|yml)$/u.test(value)
    || segments.some((segment) => !DATA_PATH_SEGMENT.test(segment))
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "a data sidecar path must be a ./ path inside the Simfile's folder ending in .json, .yaml, or .yml"
    });
  }
});

export const simfileDataRefSchema = z.object({
  path: simfileDataPathSchema,
  sha256: z.string().regex(SHA256_PATTERN, {
    message: "data sidecar sha256 must be a 64-character lowercase hexadecimal digest"
  })
}).strict();

export const simfileDataSchema = z.object({
  places: simfileDataRefSchema.optional(),
  navigation: simfileDataRefSchema.optional(),
  routes: simfileDataRefSchema.optional(),
  services: simfileDataRefSchema.optional(),
  bodies: simfileDataRefSchema.optional()
}).strict().superRefine((value, context) => {
  const entries = Object.entries(value).filter((entry): entry is [SimfileDataSection, SimfileDataRef] => entry[1] !== undefined);
  if (entries.length === 0) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "data must reference at least one section"
    });
    return;
  }
  const seen = new Map<string, SimfileDataSection>();
  for (const [section, ref] of entries) {
    const prior = seen.get(ref.path);
    if (prior !== undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: [section, "path"],
        message: `data file ${ref.path} is already referenced by data.${prior}`
      });
    } else {
      seen.set(ref.path, section);
    }
  }
});

export type SimfileDataRef = z.infer<typeof simfileDataRefSchema>;
export type SimfileData = z.infer<typeof simfileDataSchema>;

export interface DataFileReference {
  readonly section: SimfileDataSection;
  readonly path: string;
}

type RawRecord = Record<string, unknown>;
const isRecord = (value: unknown): value is RawRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Extracts structurally valid sidecar path references from a raw parsed document so
 * host readers (such as `readSimfileFiles`) know which files to read from disk.
 * Invalid entries are skipped so `resolveSimfileData` reports their schema errors.
 */
export const extractDataReferences = (document: unknown): DataFileReference[] => {
  if (!isRecord(document) || !isRecord(document.data)) return [];
  const refs: DataFileReference[] = [];
  const seen = new Set<string>();
  for (const section of DATA_SECTIONS) {
    const entry = document.data[section];
    if (!isRecord(entry) || typeof entry.path !== "string") continue;
    if (!simfileDataPathSchema.safeParse(entry.path).success) continue;
    if (seen.has(entry.path)) continue;
    seen.add(entry.path);
    refs.push({ section, path: entry.path });
  }
  return refs;
};

const parseSidecarPayload = (text: string, reference: string, section: SimfileDataSection): RawRecord => {
  const pathOrigin: IssuePath = ["data", section, "path"];
  let parsed: unknown;
  if (reference.endsWith(".json")) {
    try {
      parsed = JSON.parse(text) as unknown;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw mapError(pathOrigin, `invalid JSON in data file ${reference}: ${detail}`);
    }
    const duplicate = findDuplicateKey(text);
    if (duplicate !== undefined) {
      throw mapError(
        ["data", section, ...duplicate.path, duplicate.key],
        `duplicate key ${JSON.stringify(duplicate.key)} in data file ${reference}`
      );
    }
  } else {
    const doc = YAML.parseDocument(text, { uniqueKeys: true });
    if (doc.errors.length > 0) {
      throw mapError(pathOrigin, `invalid YAML in data file ${reference}: ${doc.errors[0]!.message}`);
    }
    parsed = doc.toJS() as unknown;
  }
  if (!isRecord(parsed)) {
    throw mapError(["data", section], `data file ${reference} must hold a mapping for ${section}`);
  }
  return parsed;
};

/**
 * Resolves external `data` sidecars into their top-level Simfile sections, verifying
 * path format, size bounds, UTF-8 SHA-256 digests, and one-reading exclusivity.
 * A document without `data` is returned unchanged.
 */
export const resolveSimfileData = (document: unknown, files?: SimfileFiles): unknown => {
  if (!isRecord(document) || document.data === undefined) return document;
  const parsedData = simfileDataSchema.safeParse(document.data);
  if (!parsedData.success) {
    const issue = parsedData.error.issues[0]!;
    throw mapError(
      ["data", ...issue.path.map((segment) => (typeof segment === "number" ? segment : String(segment)))],
      issue.message
    );
  }

  const out: RawRecord = { ...document };
  delete out.data;

  const resolved: { section: SimfileDataSection; ref: SimfileDataRef; text: string }[] = [];
  let totalCodeUnits = 0;
  for (const section of DATA_SECTIONS) {
    const ref = parsedData.data[section];
    if (ref === undefined) continue;
    if (Object.hasOwn(document, section)) {
      throw mapError(
        ["data", section],
        `data.${section} cannot be combined with inline ${section}`
      );
    }
    const text = files && Object.hasOwn(files, ref.path) ? files[ref.path] : undefined;
    if (typeof text !== "string") {
      throw mapError(
        ["data", section, "path"],
        `data file ${ref.path} was not provided; pass its text in files[${JSON.stringify(ref.path)}]`
      );
    }
    if (text.length > DATA_FILE_MAX_CODE_UNITS) {
      throw mapError(
        ["data", section, "path"],
        `data file ${ref.path} exceeds ${DATA_FILE_MAX_CODE_UNITS} code units`
      );
    }
    totalCodeUnits += text.length;
    if (totalCodeUnits > DATA_TOTAL_MAX_CODE_UNITS) {
      throw mapError(
        ["data"],
        `data files exceed combined limit of ${DATA_TOTAL_MAX_CODE_UNITS} code units`
      );
    }
    resolved.push({ section, ref, text });
  }

  for (const { section, ref, text } of resolved) {
    const actualDigest = sha256Hex(text);
    if (actualDigest !== ref.sha256) {
      throw mapError(
        ["data", section, "sha256"],
        `data file ${ref.path} sha256 mismatch: expected ${ref.sha256}, got ${actualDigest}`
      );
    }
    out[section] = parseSidecarPayload(text, ref.path, section);
  }
  return out;
};
