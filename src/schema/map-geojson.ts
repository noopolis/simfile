import { z } from "zod";

import { simfileIdentifierSchema } from "./identifier.js";
import { checkJoins, type JoinSite } from "./map-joins.js";
import { findDuplicateKey } from "./map-json.js";
import {
  authoredPosition, checkWith, fromAuthored, mapError, mapPositionSchema, MAP_FILE_MAX_CODE_UNITS,
  type IssuePath, type MapPoint, type MapSource, type MapWay
} from "./map-model.js";

type Tags = Record<string, unknown>;
const feature = z.object({
  type: z.literal("Feature"),
  geometry: z.object({ type: z.string(), coordinates: z.unknown() }).passthrough(),
  properties: z.record(z.string(), z.unknown()).nullable().optional()
}).passthrough();
const collection = z.object({ type: z.literal("FeatureCollection"), features: z.array(z.unknown()) }).passthrough();

// Exported maps write tags as text, OpenStreetMap style: lanes "2", oneway "yes" or "-1".
const NUMBER_TEXT = /^-?\d+(?:\.\d+)?$/u;
const tagNumber = (tags: Tags, key: string, where: IssuePath, rule: (n: number) => boolean, wanted: string): number | undefined => {
  const value = tags[key];
  if (value === undefined) return undefined;
  const number = typeof value === "string" && NUMBER_TEXT.test(value.trim()) ? Number(value) : value;
  if (typeof number !== "number" || !Number.isFinite(number) || !rule(number)) {
    throw mapError(["map", ...where, "properties", key], `${key} is ${wanted}, not ${JSON.stringify(value)}`);
  }
  return number;
};
const ONEWAY: ReadonlyMap<unknown, "forward" | "both" | "backward"> = new Map<unknown, "forward" | "both" | "backward">([
  [true, "forward"], ["yes", "forward"], ["true", "forward"], ["1", "forward"],
  [false, "both"], ["no", "both"], ["false", "both"], ["0", "both"], ["-1", "backward"]
]);
const isMarked = (value: unknown): boolean =>
  value === true || (typeof value === "string" && value !== "no" && value !== "false" && value !== "0");

/** Longitude and latitude read as metres would make a map a few metres across. */
const looksGeographic = (positions: readonly (readonly number[])[]): boolean => {
  const xs = positions.map((p) => p[0]!), zs = positions.map((p) => p[1]!);
  const span = (values: number[]) => Math.max(...values) - Math.min(...values);
  return positions.length > 0 && xs.every((x) => Math.abs(x) <= 180) && zs.every((z) => Math.abs(z) <= 90)
    && span(xs) < 1 && span(zs) < 1 && positions.some((p) => !Number.isInteger(p[0]) || !Number.isInteger(p[1]));
};

/**
 * Reads a GeoJSON FeatureCollection in local planar metres into the shared map form.
 * Positions are [x, z] or [x, z, elevation]. Points named by an `id` property are points;
 * LineStrings are ways through their vertices, and a vertex at a point's exact position passes it.
 */
export const readGeoJsonMap = (source: string, reference: string): MapSource => {
  // Errors inside the file continue the `map` path into it: map.features.3.properties.lanes.
  const fail = (where: IssuePath, message: string) => mapError(["map", ...where], message);
  if (source.length > MAP_FILE_MAX_CODE_UNITS) {
    throw mapError(["map"], `map file ${reference} exceeds ${MAP_FILE_MAX_CODE_UNITS} code units`);
  }
  const text = source.startsWith("﻿") ? source.slice(1) : source;
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    throw mapError(["map"], `map file ${reference} is not valid JSON`);
  }
  const repeated = findDuplicateKey(text);
  if (repeated) throw fail(repeated.path, `key ${repeated.key} appears twice`);
  const parsed = collection.safeParse(document);
  if (!parsed.success) throw mapError(["map"], `map file ${reference} is not a GeoJSON FeatureCollection`);
  if (parsed.data.crs !== undefined) {
    throw fail(["crs"], `map file ${reference} names a coordinate system; a map file is in local metres and names none`);
  }
  const check = <T>(schema: z.ZodType<T>, value: unknown, where: IssuePath): T => checkWith(schema, value, ["map", ...where]);

  const points: MapPoint[] = [];
  const named = new Map<string, number>();
  const sites = new Map<string, { point: number; site: JoinSite }>();
  const lines: { where: IssuePath; vertices: number[][]; tags: Tags }[] = [];
  parsed.data.features.forEach((raw, i) => {
    const where: IssuePath = ["features", i];
    const { geometry, properties } = check(feature, raw, where);
    const tags: Tags = properties ?? {};
    if (geometry.type === "Point") {
      const coordinates = check(mapPositionSchema, geometry.coordinates, [...where, "geometry", "coordinates"]);
      if (tags.id === undefined) throw fail(where, "a Point feature needs an id property");
      const id = check(simfileIdentifierSchema, tags.id, [...where, "properties", "id"]);
      if (tags.elevation !== undefined) throw fail([...where, "properties", "elevation"], "give a point's elevation as its third coordinate");
      const heading = tagNumber(tags, "heading", where, () => true, "a number of degrees");
      const use = typeof tags.use === "string" && tags.use.trim() ? tags.use.trim() : undefined;
      const first = named.get(id);
      if (first !== undefined) throw fail(where, `point ${id} is declared twice, by features.${first} and features.${i}`);
      named.set(id, i);
      const at = fromAuthored(coordinates);
      const site: JoinSite = { at, label: `point ${id} (features.${i})`, origin: ["map", ...where], crossing: false };
      sites.set(at.join(","), { point: points.length, site });
      points.push({ name: id, at, ...(heading !== undefined && { heading }), ...(use !== undefined && { use }), origin: ["map", ...where] });
    } else if (geometry.type === "LineString") {
      lines.push({ where, tags, vertices: check(z.array(mapPositionSchema).min(2), geometry.coordinates, [...where, "geometry", "coordinates"]) });
    } else {
      throw fail(where, `a map holds Point and LineString features, not ${geometry.type}`);
    }
  });
  if (!lines.length) throw mapError(["map"], `map file ${reference} has no LineString features; a map needs at least one way`);
  if (looksGeographic([...lines.flatMap((line) => line.vertices), ...points.map((p) => [p.at[0], p.at[2]])])) {
    throw mapError(["map"], `map file ${reference} looks like longitude and latitude; a map file is in local metres`);
  }

  // Vertices resolve after every named point is known, so feature order never matters.
  const ways = lines.map(({ where, vertices, tags }): MapWay => {
    const name = typeof tags.name === "string" && tags.name ? tags.name : undefined;
    const section = tags.section === undefined ? undefined : check(z.string().min(1), tags.section, [...where, "properties", "section"]);
    const lanes = tagNumber(tags, "lanes", where, (n) => Number.isInteger(n) && n >= 1, "a whole number of at least 1");
    const width = tagNumber(tags, "width", where, (n) => n > 0, "a positive number of metres");
    let classes: string[] | undefined;
    if (tags.classes !== undefined) {
      const raw = typeof tags.classes === "string"
        ? tags.classes.split(/[\s,]+/u).map((entry) => entry.trim()).filter(Boolean)
        : tags.classes;
      classes = check(z.array(simfileIdentifierSchema).min(1).superRefine((values, context) => {
        if (new Set(values).size !== values.length) context.addIssue({ code: "custom", message: "classes must be unique" });
      }), raw, [...where, "properties", "classes"]);
    }
    const oneway = tags.oneway === undefined ? "both" : ONEWAY.get(tags.oneway);
    if (!oneway) throw fail([...where, "properties", "oneway"], `oneway is yes, no or -1, not ${JSON.stringify(tags.oneway)}`);
    const crossing = isMarked(tags.bridge) || isMarked(tags.tunnel);
    const wayLabel = `${name ? `${JSON.stringify(name)} ` : ""}(features.${where[1]})`;
    const nodes = vertices.map((position) => {
      const at = fromAuthored(position);
      const key = at.join(",");
      let found = sites.get(key);
      if (!found) {
        found = { point: points.length, site: { at, label: `the vertex ${authoredPosition(at)} of way ${wayLabel}`, origin: ["map", ...where], crossing } };
        sites.set(key, found);
        points.push({ at, origin: ["map", ...where] });
      } else if (crossing && !found.site.crossing) {
        found.site = { ...found.site, crossing };
      }
      return found.point;
    });
    if (oneway === "backward") nodes.reverse();
    return {
      ...(name !== undefined && { name }), ...(section !== undefined && { section }),
      ...(lanes !== undefined && { lanes }), ...(width !== undefined && { width }),
      ...(classes !== undefined && { classes }),
      origin: ["map", ...where],
      hops: nodes.slice(1).map((to, k) => ({ from: nodes[k]!, to, oneWay: oneway !== "both" }))
    };
  });
  checkJoins([...sites.values()].map(({ site }) => site));
  return { points, ways };
};
