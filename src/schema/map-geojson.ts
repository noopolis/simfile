import { z } from "zod";

import { simfileIdentifierSchema } from "./identifier.js";
import { mapError, mapWayOptionsSchema, MAP_FILE_MAX_CODE_UNITS, type IssuePath, type MapPoint, type MapSource, type MapWay } from "./map-model.js";

const coordinate = z.number().finite();
const position = z.union([z.tuple([coordinate, coordinate]), z.tuple([coordinate, coordinate, coordinate])]);
const pointProperties = z.object({
  name: simfileIdentifierSchema,
  elevation: coordinate.optional(),
  heading: coordinate.optional()
}).passthrough();
const wayProperties = mapWayOptionsSchema.extend({ oneway: z.boolean().optional() }).passthrough();
const feature = z.object({
  type: z.literal("Feature"),
  geometry: z.object({ type: z.string(), coordinates: z.unknown() }).passthrough(),
  properties: z.record(z.string(), z.unknown()).nullable().optional()
}).passthrough();
const collection = z.object({ type: z.literal("FeatureCollection"), features: z.array(z.unknown()) }).passthrough();

/**
 * Reads a GeoJSON FeatureCollection in local planar metres into the shared map form.
 * Positions are [x, z] or [x, z, elevation]. Named Points are points; LineStrings are
 * ways through their vertices, and a vertex at a named point's exact position passes it.
 */
export const readGeoJsonMap = (text: string, reference: string): MapSource => {
  // Errors inside the file continue the `map` path into it: map.features.3.properties.lanes.
  const fail = (where: IssuePath, message: string) => mapError(["map", ...where], message);
  if (text.length > MAP_FILE_MAX_CODE_UNITS) {
    throw mapError(["map"], `map file ${reference} exceeds ${MAP_FILE_MAX_CODE_UNITS} code units`);
  }
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    throw mapError(["map"], `map file ${reference} is not valid JSON`);
  }
  const parsed = collection.safeParse(document);
  if (!parsed.success) throw mapError(["map"], `map file ${reference} is not a GeoJSON FeatureCollection`);
  const check = <T>(schema: z.ZodType<T>, value: unknown, where: IssuePath): T => {
    const result = schema.safeParse(value);
    if (result.success) return result.data;
    const issue = result.error.issues[0]!;
    throw fail([...where, ...issue.path.map((key) => typeof key === "number" ? key : String(key))], issue.message);
  };

  const points: MapPoint[] = [];
  const named = new Map<string, number>();
  const byPosition = new Map<string, number>();
  const lines: { where: IssuePath; vertices: [number, number, number][]; properties: z.infer<typeof wayProperties> }[] = [];
  parsed.data.features.forEach((raw, i) => {
    const where: IssuePath = ["features", i];
    const { geometry, properties } = check(feature, raw, where);
    if (geometry.type === "Point") {
      const [x, z, third] = check(position, geometry.coordinates, [...where, "geometry", "coordinates"]);
      if (typeof properties?.name !== "string") throw fail(where, "a Point feature needs a name property");
      const { name, elevation, heading } = check(pointProperties, properties, [...where, "properties"]);
      if (third !== undefined && elevation !== undefined && third !== elevation) {
        throw fail(where, `point ${name} gives two elevations, ${third} and ${elevation}`);
      }
      const first = named.get(name);
      if (first !== undefined) throw fail(where, `point ${name} is declared twice, by features.${first} and features.${i}`);
      named.set(name, i);
      const at: [number, number, number] = [x, elevation ?? third ?? 0, z];
      byPosition.set(at.join(","), points.length);
      points.push({ name, at, ...(heading !== undefined && { heading }), origin: ["map", ...where] });
    } else if (geometry.type === "LineString") {
      const vertices = check(z.array(position).min(2), geometry.coordinates, [...where, "geometry", "coordinates"])
        .map(([x, z, y]): [number, number, number] => [x, y ?? 0, z]);
      lines.push({ where, vertices, properties: check(wayProperties, properties ?? {}, [...where, "properties"]) });
    } else {
      throw fail(where, `a map holds Point and LineString features, not ${geometry.type}`);
    }
  });

  // Vertices resolve after every named point is known, so feature order never matters.
  const ways = lines.map(({ where, vertices, properties }): MapWay => {
    const nodes = vertices.map((at) => {
      const key = at.join(",");
      let found = byPosition.get(key);
      if (found === undefined) {
        found = points.length;
        byPosition.set(key, found);
        points.push({ at, origin: ["map", ...where] });
      }
      return found;
    });
    const { oneway, name, section, lanes, width } = properties;
    return {
      ...(name !== undefined && { name }), ...(section !== undefined && { section }),
      ...(lanes !== undefined && { lanes }), ...(width !== undefined && { width }),
      origin: ["map", ...where],
      hops: nodes.slice(1).map((to, k) => ({ from: nodes[k]!, to, oneWay: oneway === true }))
    };
  });
  return { points, ways };
};
