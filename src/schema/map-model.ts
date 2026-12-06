import { z, ZodError } from "zod";

import { simfileIdentifierSchema } from "./identifier.js";
import { parseWayChain, type WayHop } from "./map-grammar.js";

/** Largest map file either runtime reads, in UTF-16 code units. It does not count toward the Simfile's own cap. */
export const MAP_FILE_MAX_CODE_UNITS = 16_777_216;

/** How close, in metres, two positions must be to count as one place: gates on paths, near-misses in map files. */
export const NEAR_METRES = 0.03;

export type IssuePath = (string | number)[];

/** A map error in the same shape as every other validation error: a field path and a message. */
export const mapError = (path: IssuePath, message: string): ZodError =>
  new ZodError([{ code: z.ZodIssueCode.custom, path, message }]);

/** Reports a schema issue under `base`, with the issue's own path continuing it. */
export const checkWith = <T>(schema: z.ZodType<T>, value: unknown, base: IssuePath): T => {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0]!;
  throw mapError([...base, ...issue.path.map((key) => typeof key === "number" ? key : String(key))], issue.message);
};

const coordinate = z.number().finite();
/** Both map forms write a position as [x, z] or [x, z, elevation], in metres. */
export const mapPositionSchema = z.union([z.tuple([coordinate, coordinate]), z.tuple([coordinate, coordinate, coordinate])]);
const pointRecord = z.object({ at: mapPositionSchema, heading: coordinate.optional() }).strict();
const wayRecord = z.object({
  chain: z.string(),
  name: z.string().min(1).optional(),
  section: z.string().min(1).optional(),
  lanes: z.number().int().min(1).optional(),
  width: coordinate.positive().optional(),
  classes: z.array(simfileIdentifierSchema).min(1).superRefine((values, context) => {
    if (new Set(values).size !== values.length) context.addIssue({ code: "custom", message: "classes must be unique" });
  }).optional()
}).strict();
const inlineMap = z.object({
  points: z.record(simfileIdentifierSchema, z.unknown())
    .refine((points) => Object.keys(points).length >= 2, { message: "a map needs at least two points" }),
  ways: z.array(z.unknown()).min(1)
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

/** A point of either map form: a position [x, y, z] in metres, y up, and an optional heading in degrees. */
export interface MapPoint {
  readonly name?: string;
  readonly at: readonly [number, number, number];
  readonly heading?: number;
  /** A presentation hint (home, library, cafe...): the engine ignores it, viewers may read it. */
  readonly use?: string;
  readonly origin: IssuePath;
}

/** A way of either map form; hops name points by their index in `MapSource.points`. */
export interface MapWay {
  readonly hops: readonly { from: number; to: number; oneWay: boolean }[];
  /** A human name for the way; only messages use it. */
  readonly name?: string;
  readonly section?: string;
  readonly lanes?: number;
  readonly width?: number;
  readonly classes?: readonly string[];
  readonly origin: IssuePath;
}

/** The form both map packagings read into before lowering. */
export interface MapSource {
  readonly points: readonly MapPoint[];
  readonly ways: readonly MapWay[];
}

/** A position as authors write it: [x, z], or [x, z, elevation] off the ground. */
export const authoredPosition = (at: readonly [number, number, number]): string =>
  `[${(at[1] === 0 ? [at[0], at[2]] : [at[0], at[2], at[1]]).join(", ")}]`;

export const pointLabel = (point: MapPoint): string => point.name ?? authoredPosition(point.at);

/** [x, z] or [x, z, elevation] to the internal [x, y, z]. */
export const fromAuthored = ([x, z, elevation]: readonly number[]): [number, number, number] => [x!, elevation ?? 0, z!];

const POINT_FORM = "a point is [x, z], [x, z, elevation] or { at: [x, z], heading: degrees }";
const WAY_FORM = "a way is a chain such as oak - market, or a record with a chain";

const readPoint = (name: string, value: unknown): MapPoint => {
  const origin: IssuePath = ["map", "points", name];
  if (Array.isArray(value)) {
    if (!mapPositionSchema.safeParse(value).success) throw mapError(origin, POINT_FORM);
    return { name, at: fromAuthored(value as number[]), origin };
  }
  if (typeof value !== "object" || value === null) throw mapError(origin, POINT_FORM);
  const { at, heading } = checkWith(pointRecord, value, origin);
  return { name, at: fromAuthored(at), ...(heading !== undefined && { heading }), origin };
};

const readWay = (entry: unknown, origin: IssuePath): { chain: string; chainAt: IssuePath; options: Omit<z.infer<typeof wayRecord>, "chain"> } => {
  if (typeof entry === "string") return { chain: entry, chainAt: origin, options: {} };
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    throw mapError(origin, `${WAY_FORM}, not ${JSON.stringify(entry)}`);
  }
  if (!Object.hasOwn(entry, "chain")) {
    // `- a - b: c` is YAML for the record { "a - b": "c" }.
    const glued = Object.entries(entry).find(([key]) => /\s[->]\s/u.test(key));
    throw mapError(origin, glued
      ? `YAML reads ${JSON.stringify(`${glued[0]}: ${String(glued[1])}`)} as a record because of the colon; a chain has no colon`
      : "a way record needs a chain, such as chain: oak - market");
  }
  const { chain, ...options } = checkWith(wayRecord, entry, origin);
  return { chain, chainAt: [...origin, "chain"], options };
};

/** Reads an inline map record (already structurally valid) into the shared map form. */
export const readInlineMap = (map: InlineMap): MapSource => {
  const names = Object.keys(map.points);
  const index = new Map(names.map((name, i) => [name, i]));
  const points = names.map((name) => readPoint(name, map.points[name]));
  const ways = map.ways.map((entry, i): MapWay => {
    const { chain, chainAt, options } = readWay(entry, ["map", "ways", i]);
    let hops: WayHop[];
    try {
      hops = parseWayChain(chain);
    } catch (error) {
      throw mapError(chainAt, (error as Error).message);
    }
    const resolve = (name: string): number => {
      const found = index.get(name);
      if (found === undefined) throw mapError(chainAt, `unknown point ${name}`);
      return found;
    };
    return { ...options, origin: chainAt, hops: hops.map((hop) => ({ from: resolve(hop.from), to: resolve(hop.to), oneWay: hop.oneWay })) };
  });
  return { points, ways };
};
