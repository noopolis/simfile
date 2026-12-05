import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ZodError } from "zod";

import type { SimfileFiles } from "./map-lower.js";
import { parseSimfileSource } from "./parse.js";

/** A small world around a map block; `extra` adds top-level YAML after it. */
export const mapWorld = (map: string, extra = ""): string => `simfile_version: "0.1"
name: map-world
clock: { seed: map-seed, tick: 1s }
places: { home: {}, shop: {} }
presence: { ana: home }
${map}
${extra}`;

export const lineMap = `map:
  points: { oak: [0, 0], market: [10, 0], works: [20, 0], depot: [20, 10] }
  ways: [oak - market - works, works > depot]`;

/** Asserts that parsing fails with exactly this field path and message. */
export const refusesWith = (source: string, path: (string | number)[], message: string, files?: SimfileFiles): void => {
  assert.throws(() => parseSimfileSource(source, { files }), (error: unknown) => {
    assert.ok(error instanceof ZodError, `expected a validation error, got ${String(error)}`);
    assert.deepEqual({ path: error.issues[0]!.path, message: error.issues[0]!.message }, { path, message });
    return true;
  });
};

export const MAP_REFERENCE = "./street.geojson";

/** Where the tram-street world lives: the fixture with its map file, and the same world written inline. */
export const TRAM_STREET = {
  inline: "fixtures/maps/tram-street-inline/Simfile",
  map: "fixtures/maps/tram-street/street.geojson",
  simfile: "fixtures/maps/tram-street/Simfile"
} as const;

/** The tram-street fixture, its map file text keyed as the Simfile writes it, and the inline twin. */
export const loadTramStreet = async () => {
  const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
  const read = (file: string) => readFile(path.join(root, file), "utf8");
  const [source, inline, map] = await Promise.all([read(TRAM_STREET.simfile), read(TRAM_STREET.inline), read(TRAM_STREET.map)]);
  return { files: { [MAP_REFERENCE]: map }, inline, map, path: path.join(root, TRAM_STREET.simfile), root, source };
};

/** The comment the sidecar form puts above its map reference. */
export const SIDECAR_COMMENT = "# The street, in metres, is a GeoJSON file beside this one.";

/** The tram-street world with its inline map (and the comment above it) swapped for a reference to its map file. */
export const sidecarSource = (inline: string): string =>
  inline.replace(/^(?:#.*\n)*map:\n(?:[ #].*\n|\n)*?(?=^navigation:)/mu, `${SIDECAR_COMMENT}\nmap: ${MAP_REFERENCE}\n\n`);

/** A GeoJSON Point feature with a Simfile id, or none. */
export const point = (id: string | undefined, coordinates: number[], extra: Record<string, unknown> = {}) =>
  ({ type: "Feature", properties: { ...(id && { id }), ...extra }, geometry: { type: "Point", coordinates } });
export const line = (coordinates: number[][], properties: Record<string, unknown> = {}) =>
  ({ type: "Feature", properties, geometry: { type: "LineString", coordinates } });
export const collection = (...features: unknown[]): string => JSON.stringify({ type: "FeatureCollection", features });
