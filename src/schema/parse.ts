import YAML from "yaml";

import { resolveSimfileData } from "./data.js";
import { lowerSimfileMap, mapPlaceUses, mapStreetNames, type MapStreetName, type SimfileFiles } from "./map-lower.js";
import { simfileSchema, type Simfile } from "./model.js";
import { validateSimfileSemantics } from "./semantic.js";
import { lowerVersion01Raw } from "./version.js";

export interface ParseSimfileOptions {
  path?: string;
  /** Text of referenced map and data sidecar files, keyed by the reference as written: `{ "./street.geojson": text }`. */
  files?: SimfileFiles;
}

export interface ParseSimfileResult {
  simfile: Simfile;
  warnings: string[];
}

// A 0.1 source is lowered to 0.2's permission keys before anything else reads it.
const parseRawDocument = (source: string, path?: string): unknown => {
  const json = path?.endsWith(".json") === true;
  return lowerVersion01Raw(json ? JSON.parse(source) : YAML.parse(source), source, json);
};

export const parseSimfileSource = (
  source: string,
  options: ParseSimfileOptions = {}
): ParseSimfileResult => {
  const raw = lowerSimfileMap(
    resolveSimfileData(parseRawDocument(source, options.path), options.files),
    options.files
  );
  const simfile = simfileSchema.parse(raw);
  const warnings = validateSimfileSemantics(simfile);
  return { simfile, warnings };
};

/** The street names a Simfile's map gives, read beside parsing; none when it gives none or does not read. */
export const readSimfileStreetNames = (source: string, options: ParseSimfileOptions = {}): MapStreetName[] => {
  try {
    return mapStreetNames(parseRawDocument(source, options.path), options.files);
  } catch {
    return [];
  }
};

/** The presentation `use` hint a Simfile's map file gives each place; none when it gives none or does not read. */
export const readSimfilePlaceUses = (source: string, options: ParseSimfileOptions = {}): Record<string, string> => {
  try {
    return mapPlaceUses(parseRawDocument(source, options.path), options.files);
  } catch {
    return {};
  }
};
