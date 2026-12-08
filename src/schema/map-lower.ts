import { reverseCourse } from "../kernel/course.js";
import {
  deriveLine, legCourse, locateGates, progressAlong, settleHeadings, type DerivedLine, type Station
} from "./map-courses.js";
import { readGeoJsonMap } from "./map-geojson.js";
import { shortestWay } from "./map-shortest.js";
import { buildMapGraph, type MapGraph } from "./map-graph.js";
import { mapError, readInlineMap, simfileMapSchema, type IssuePath, type MapSource } from "./map-model.js";

/** Text of the files a Simfile references, keyed by the reference exactly as written (`./street.geojson`). */
export type SimfileFiles = Readonly<Record<string, string>>;

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

const readMapSource = (map: unknown, files: SimfileFiles | undefined): MapSource => {
  const parsed = simfileMapSchema.safeParse(map);
  if (!parsed.success) {
    // Report the issue of the form the author meant: a string is a file reference, anything else inline.
    const issues = parsed.error.issues.flatMap((issue) => issue.code === "invalid_union"
      ? issue.errors[typeof map === "string" ? 0 : 1] ?? [issue] : [issue]);
    const issue = issues[0]!;
    throw mapError(["map", ...issue.path.map((key) => typeof key === "number" ? key : String(key))], issue.message);
  }
  if (typeof parsed.data !== "string") return readInlineMap(parsed.data);
  const reference = parsed.data;
  const text = files && Object.hasOwn(files, reference) ? files[reference] : undefined;
  if (typeof text !== "string") {
    throw mapError(["map"], `map file ${reference} was not provided; pass its text in files[${JSON.stringify(reference)}]`);
  }
  return readGeoJsonMap(text, reference);
};

/**
 * Lowers a Simfile document with a `map` to the low-level navigation form: nodes, links,
 * node numbers, gate markers and service courses. A document without `map` is returned
 * unchanged. The input is the raw YAML/JSON value; the output goes on to the schema.
 */
export const lowerSimfileMap = (document: unknown, files?: SimfileFiles): unknown => {
  if (!isRecord(document) || document.map === undefined) return document;
  const { map, ...rest } = document;
  const graph = buildMapGraph(readMapSource(map, files));
  const out: Json = structuredClone(rest);

  const point = (value: unknown, path: IssuePath): number => {
    if (typeof value !== "string") throw mapError(path, `expected a point name, not ${JSON.stringify(value)}`);
    const node = graph.names.get(value);
    if (node === undefined) throw mapError(path, `unknown point ${value}`);
    return node;
  };
  const points = (value: unknown, path: IssuePath): number[] | undefined =>
    Array.isArray(value) ? value.map((name, i) => point(name, [...path, i])) : undefined;

  // Services first: their derived courses settle the headings every other reference uses.
  const lines: { stops: Json[]; derived: DerivedLine }[] = [];
  for (const [lineId, line] of Object.entries(isRecord(out.services) ? out.services : {})) {
    const stops = isRecord(line) && Array.isArray(line.stops) ? line.stops.filter(isRecord) : [];
    const base: IssuePath = ["services", lineId, "stops"];
    const placed = stops.map((stop) => stop.at !== undefined);
    if (!placed.some(Boolean)) continue;
    if (!placed.every(Boolean)) throw mapError(base, "every stop of a line takes at, or every stop takes path");
    const located = stops.map((stop, i) => {
      if (stop.path !== undefined) throw mapError([...base, i], "a stop takes at or path, not both");
      if (stop.via !== undefined) throw mapError([...base, i, "via"], "a stop with at derives its via");
      return { id: String(stop.id), node: point(stop.at, [...base, i, "at"]), path: [...base, i, "at"] };
    });
    lines.push({ stops, derived: deriveLine(graph, lineId, base, located) });
  }
  const headings = settleHeadings(graph, lines.map((line) => line.derived));
  const pose = (node: number) => [...graph.positions[node]!, headings[node]!];
  for (const { stops, derived } of lines) {
    stops.forEach((stop, i) => {
      const { path, via } = legCourse(graph, headings, derived.legs[i]!);
      delete stop.at;
      Object.assign(stop, { path, via });
    });
  }

  lowerNavigation(out, graph, headings, point);
  for (const [id, place] of Object.entries(isRecord(out.places) ? out.places : {}))
    if (isRecord(place) && place.at !== undefined) place.at = point(place.at, ["places", id, "at"]);
  for (const [id, body] of Object.entries(isRecord(out.bodies) ? out.bodies : {})) {
    if (!isRecord(body)) continue;
    for (const key of ["at", "stall"] as const)
      if (body[key] !== undefined) body[key] = pose(point(body[key], ["bodies", id, key]));
  }

  const walking = (course: unknown, path: IssuePath, bothWays: boolean): void => {
    if (!isRecord(course)) return;
    for (const [actor, variant] of Object.entries(isRecord(course.by_agent) ? course.by_agent : {}))
      walking(variant, [...path, "by_agent", actor], bothWays);
    if (course.from !== undefined || course.to !== undefined || course.through !== undefined) {
      walkBetween(graph, course, path, bothWays, point);
      return;
    }
    const forward = points(course.via, [...path, "via"]);
    const backward = points(course.reverse_via, [...path, "reverse_via"]);
    if (forward) {
      requireWays(graph, forward, [...path, "via"], bothWays && !backward);
      course.via = gates(graph, forward);
    }
    if (backward) {
      requireWays(graph, backward, [...path, "reverse_via"], false);
      course.reverse_via = gates(graph, backward);
    }
  };
  for (const [id, route] of Object.entries(isRecord(out.routes) ? out.routes : {})) {
    if (!isRecord(route)) continue;
    const bothWays = route.direction !== "one_way";
    walking(route.walk, ["routes", id, "walk"], bothWays);
    if (isRecord(route.ride)) {
      walking(route.ride.access, ["routes", id, "ride", "access"], bothWays);
      walking(route.ride.exit, ["routes", id, "ride", "exit"], bothWays);
    }
    for (const [actor, binding] of Object.entries(isRecord(route.clearance) ? route.clearance : {})) {
      if (!isRecord(binding)) continue;
      const at: IssuePath = ["routes", id, "clearance", actor];
      walking(binding.access, [...at, "access"], bothWays);
      walking(binding.exit, [...at, "exit"], bothWays);
      locateOnPath(graph, binding, "via", binding.path, [...at, "via"], point);
      const reverse = binding.reverse_path ?? (Array.isArray(binding.path) ? reverseCourse(binding.path as Station[]) : undefined);
      locateOnPath(graph, binding, "reverse_via", reverse, [...at, "reverse_via"], point);
    }
  }
  for (const [lineId, line] of Object.entries(isRecord(out.services) ? out.services : {})) {
    if (!isRecord(line) || !Array.isArray(line.stops)) continue;
    line.stops.forEach((stop, i) => {
      if (isRecord(stop) && stop.via !== undefined && !lines.some((placed) => placed.stops.includes(stop)))
        locateOnPath(graph, stop, "via", stop.path, ["services", lineId, "stops", i, "via"], point);
    });
  }
  return out;
};

const gates = (graph: MapGraph, nodes: number[]): [number, number][] => {
  const progress = progressAlong(graph, nodes);
  return nodes.map((node, i) => [progress[i]!, node]);
};

/**
 * A walk written by its ends takes the shortest way from `from` to `to`, through any
 * `through` points in order. On a two-way route it walks back the same way, or, where a
 * one-way link forbids that, by the shortest way back.
 */
const walkBetween = (graph: MapGraph, course: Json, path: IssuePath, bothWays: boolean,
  point: (value: unknown, path: IssuePath) => number): void => {
  if (course.via !== undefined || course.reverse_via !== undefined) throw mapError(path, "a walk takes from and to, or via, not both");
  if (course.from === undefined || course.to === undefined) throw mapError(path, "a walk takes both from and to");
  const through = course.through === undefined ? [] : Array.isArray(course.through) ? course.through : [course.through];
  const stops = [
    point(course.from, [...path, "from"]),
    ...through.map((name, i) => point(name, Array.isArray(course.through) ? [...path, "through", i] : [...path, "through"])),
    point(course.to, [...path, "to"])
  ];
  const along = (ends: number[]): number[] => ends.slice(1).reduce((nodes, end, i) => {
    const start = ends[i]!;
    if (start === end) throw mapError(path, `a walk from ${graph.labels[start]} to itself goes nowhere`);
    const way = shortestWay(graph, start, end);
    if (!way) throw mapError(path, `no way leads from ${graph.labels[start]} to ${graph.labels[end]}`);
    return [...nodes, ...way.slice(1)];
  }, [ends[0]!]);
  const forward = along(stops);
  for (const key of ["from", "through", "to"]) delete course[key];
  course.via = gates(graph, forward);
  // On a two-way route the walk back retraces the way there wherever its links allow.
  if (!bothWays || forward.every((node, i) => i === 0 || graph.outgoing[node]!.has(forward[i - 1]!))) return;
  course.reverse_via = gates(graph, along([...stops].reverse()));
};

const requireWays = (graph: MapGraph, nodes: number[], path: IssuePath, bothWays: boolean): void => {
  nodes.slice(1).forEach((to, i) => {
    const from = nodes[i]!;
    for (const [a, b] of bothWays ? [[from, to], [to, from]] : [[from, to]])
      if (!graph.outgoing[a!]!.has(b!)) throw mapError([...path, i + 1], `no way leads from ${graph.labels[a!]} to ${graph.labels[b!]}`);
  });
};

const locateOnPath = (graph: MapGraph, holder: Json, key: string, course: unknown, path: IssuePath,
  point: (value: unknown, path: IssuePath) => number): void => {
  const names = holder[key];
  if (names === undefined) return;
  if (!Array.isArray(names)) throw mapError(path, "expected a list of point names");
  const nodes = names.map((name, i) => point(name, [...path, i]));
  if (Array.isArray(course)) holder[key] = locateGates(graph, course as Station[], nodes, path);
};

const lowerNavigation = (out: Json, graph: MapGraph, headings: readonly number[],
  point: (value: unknown, path: IssuePath) => number): void => {
  const navigation: Json = isRecord(out.navigation) ? out.navigation : {};
  for (const key of ["nodes", "links"] as const)
    if (navigation[key] !== undefined)
      throw mapError(["navigation", key], "a world with a map generates navigation.nodes and links; remove them");
  const starts = isRecord(navigation.foot_starts) ? navigation.foot_starts : undefined;
  if (starts) for (const actor of Object.keys(starts)) starts[actor] = point(starts[actor], ["navigation", "foot_starts", actor]);
  const places = isRecord(navigation.foot_places) ? navigation.foot_places : undefined;
  for (const [actor, byPlace] of Object.entries(places ?? {}))
    if (isRecord(byPlace))
      for (const place of Object.keys(byPlace)) byPlace[place] = point(byPlace[place], ["navigation", "foot_places", actor, place]);
  if (isRecord(navigation.foot_clearance)) {
    navigation.foot_clearance = Object.fromEntries(Object.entries(navigation.foot_clearance)
      .map(([name, size]) => [String(point(name, ["navigation", "foot_clearance", name])), size]));
  }
  if (Array.isArray(navigation.openings)) {
    navigation.openings.forEach((opening, i) => {
      if (isRecord(opening) && opening.node !== undefined) {
        opening.node = point(opening.node, ["navigation", "openings", i, "node"]);
      }
    });
  }
  if (Array.isArray(navigation.conflicts)) {
    navigation.conflicts.forEach((conflict, i) => {
      if (isRecord(conflict) && conflict.node !== undefined) {
        conflict.node = point(conflict.node, ["navigation", "conflicts", i, "node"]);
      }
    });
  }
  out.navigation = {
    nodes: graph.positions.map((at, node) => [...at, headings[node]!]),
    links: graph.links,
    ...navigation
  };
};

/** A way the map names, as a line through its points in plan metres ([x, z]). */
export interface MapStreetName {
  name: string;
  points: [number, number][];
}

/**
 * The named ways of a Simfile's map, for viewers that print street names.
 * Names never reach the engine; this reads them beside the lowering.
 */
export const mapStreetNames = (document: unknown, files?: SimfileFiles): MapStreetName[] => {
  if (!isRecord(document) || document.map === undefined) return [];
  const source = readMapSource(document.map, files);
  return source.ways.flatMap((way) => {
    if (!way.name || way.hops.length === 0) return [];
    const at = (index: number): [number, number] => [source.points[index]!.at[0], source.points[index]!.at[2]];
    return [{ name: way.name, points: [at(way.hops[0]!.from), ...way.hops.map((hop) => at(hop.to))] }];
  });
};

/**
 * The presentation hint (`use`) a map file gives each place, for viewers that draw places
 * differently. A place takes the hint of the point it stands at, else of a point named like
 * it (`oak` or `oak-1`). The engine never sees hints; this reads them beside the lowering.
 */
export const mapPlaceUses = (document: unknown, files?: SimfileFiles): Record<string, string> => {
  if (!isRecord(document) || document.map === undefined || !isRecord(document.places)) return {};
  const points = readMapSource(document.map, files).points;
  const uses: Record<string, string> = {};
  for (const [id, place] of Object.entries(document.places)) {
    const at = isRecord(place) && typeof place.at === "string" ? place.at : undefined;
    const own = new RegExp(`^${id.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(-\\d+)?$`, "u");
    const found = points.find((point) => point.use !== undefined && point.name !== undefined && point.name === at)
      ?? points.find((point) => point.use !== undefined && point.name !== undefined && own.test(point.name));
    if (found?.use !== undefined) uses[id] = found.use;
  }
  return uses;
};
