import YAML from "yaml";

import { lowerSimfileMap, type SimfileFiles } from "./map-lower.js";
import { simfileSchema, type Simfile } from "./model.js";
import { validateSimfileSemantics } from "./semantic.js";

export interface ParseSimfileOptions {
  path?: string;
  /** Text of a referenced map file, keyed by the reference as written: `{ "./street.geojson": text }`. */
  files?: SimfileFiles;
}

export interface ParseSimfileResult {
  simfile: Simfile;
  warnings: string[];
}

const parseRawDocument = (source: string, path?: string): unknown => {
  if (path?.endsWith(".json")) {
    return JSON.parse(source);
  }

  return YAML.parse(source);
};

export const parseSimfileSource = (
  source: string,
  options: ParseSimfileOptions = {}
): ParseSimfileResult => {
  const raw = lowerSimfileMap(parseRawDocument(source, options.path), options.files);
  const simfile = simfileSchema.parse(raw);
  const warnings = validateSimfileSemantics(simfile);
  return { simfile, warnings };
};
