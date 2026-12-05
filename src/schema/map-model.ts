import { z, ZodError } from "zod";

import { simfileIdentifierSchema } from "./identifier.js";
import { parseWayChain, type WayHop } from "./map-grammar.js";

/** Largest map file either runtime reads, in UTF-16 code units. It does not count toward the Simfile's own cap. */
export const MAP_FILE_MAX_CODE_UNITS = 16_777_216;

export type IssuePath = (string | number)[];

/** A map error in the same shape as every other validation error: a field path and a message. */
export const mapError = (path: IssuePath, message: string): ZodError =>
  new ZodError([{ code: z.ZodIssueCode.custom, path, message }]);

const coordinate = z.number().finite();
const position = z.union([
  z.tuple([coordinate, coordinate]),
  z.tuple([coordinate, coordinate, coordinate]),
  z.tuple([coordinate, coordinate, coordinate, coordinate])
]);
export const mapWayOptionsSchema = z.object({
  name: simfileIdentifierSchema.optional(),
  section: z.string().min(1).optional(),
  lanes: z.number().int().min(1).optional(),
  width: coordinate.positive().optional()
}).strict();
const way = z.union([z.string(), mapWayOptionsSchema.extend({ chain: z.string() }).strict()]);
const inlineMap = z.object({
  points: z.record(simfileIdentifierSchema, position)
    .refine((points) => Object.keys(points).length >= 2, { message: "a map needs at least two points" }),
  ways: z.array(way).min(1)
}).strict();
const mapReference = z.string().superRefine((value, context) => {
  const segments = value.slice(2).split("/");
  if (!value.startsWith("./") || !/\.(geojson|json)$/u.test(value)
    || segments.some((segment) => !/^[a-z0-9._-]+$/iu.test(segment) || segment === "." || segment === "..")) {
    context.addIssue({ code: z.ZodIssueCode.custom,
      message: "a map file is a ./ path inside the Simfile's folder ending in .geojson or .json" });
  }
});
export const simfileMapSchema = z.union([mapReference, inlineMap]);
export type InlineMap = z.infer<typeof inlineMap>;

/** A point of either map form: a position [x, y, z] in metres and an optional heading in degrees. */
export interface MapPoint {
  readonly name?: string;
  readonly at: readonly [number, number, number];
  readonly heading?: number;
  readonly origin: IssuePath;
}

/** A way of either map form; hops name points by their index in `MapSource.points`. */
export interface MapWay {
  readonly hops: readonly { from: number; to: number; oneWay: boolean }[];
  readonly name?: string;
  readonly section?: string;
  readonly lanes?: number;
  readonly width?: number;
  readonly origin: IssuePath;
}

/** The form both map packagings read into before lowering. */
export interface MapSource {
  readonly points: readonly MapPoint[];
  readonly ways: readonly MapWay[];
}

export const pointLabel = (point: MapPoint): string => point.name ?? `[${point.at.join(", ")}]`;

/** Reads an inline map record (already structurally valid) into the shared map form. */
export const readInlineMap = (map: InlineMap): MapSource => {
  const names = Object.keys(map.points);
  const index = new Map(names.map((name, i) => [name, i]));
  const points = names.map((name): MapPoint => {
    const p = map.points[name]!;
    const at: [number, number, number] = p.length === 2 ? [p[0], 0, p[1]] : [p[0], p[1], p[2]];
    return { name, at, ...(p.length === 4 && { heading: p[3] }), origin: ["map", "points", name] };
  });
  const ways = map.ways.map((entry, i): MapWay => {
    const origin: IssuePath = typeof entry === "string" ? ["map", "ways", i] : ["map", "ways", i, "chain"];
    let hops: WayHop[];
    try {
      hops = parseWayChain(typeof entry === "string" ? entry : entry.chain);
    } catch (error) {
      throw mapError(origin, (error as Error).message);
    }
    const resolve = (name: string): number => {
      const found = index.get(name);
      if (found === undefined) throw mapError(origin, `unknown point ${name}`);
      return found;
    };
    const { chain: _chain, ...options } = typeof entry === "string" ? { chain: entry } : entry;
    return { ...options, origin, hops: hops.map((hop) => ({ from: resolve(hop.from), to: resolve(hop.to), oneWay: hop.oneWay })) };
  });
  return { points, ways };
};
