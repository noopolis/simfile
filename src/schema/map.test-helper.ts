import assert from "node:assert/strict";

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

/** The tram-street example with its inline map swapped for a reference to fixtures/maps/tram-street.geojson. */
export const sidecarSource = (inline: string): string =>
  inline.replace(/^map:\n(?:[ #].*\n|\n)*?(?=^navigation:)/mu, `map: ${MAP_REFERENCE}\n\n`);

/** A GeoJSON Point feature with a Simfile id, or none. */
export const point = (id: string | undefined, coordinates: number[], extra: Record<string, unknown> = {}) =>
  ({ type: "Feature", properties: { ...(id && { id }), ...extra }, geometry: { type: "Point", coordinates } });
export const line = (coordinates: number[][], properties: Record<string, unknown> = {}) =>
  ({ type: "Feature", properties, geometry: { type: "LineString", coordinates } });
export const collection = (...features: unknown[]): string => JSON.stringify({ type: "FeatureCollection", features });
