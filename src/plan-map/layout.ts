import { deriveBlocks, type Bounds } from "./faces.js";
import { footprintSize, placeSeed, placeUse, type FloorPlan, type PlaceUse } from "./floorplan.js";
import { boxCorners, distance, type Box, type Point, type Segment } from "./geometry.js";
import { sharedName, titleCase } from "./labels.js";
import { buildingFrame, footprintFor, groundFrame, insideBox, placePlan, squareBox, type PlanFrame } from "./places.js";
import { BuildingSites, lineStreets, SIDEWALK } from "./sites.js";

/** What a city plan needs, in plan metres (x right, y down): a `ViewerPlan` fits as is. */
export interface PlanMapInput {
  readonly lines: ReadonlyArray<{
    readonly id: string;
    readonly stops: ReadonlyArray<{ readonly at: Point; readonly id: string }>;
    readonly track: ReadonlyArray<ReadonlyArray<Point>>;
  }>;
  readonly links: ReadonlyArray<{ readonly from: number; readonly to: number; readonly width: number }>;
  readonly nodes: readonly Point[];
  readonly places: ReadonlyArray<{ readonly at: Point; readonly id: string; readonly kind: "room" | "square"; readonly label: string; readonly use?: string }>;
  /** Vehicles and the line each runs on, so a line's platforms are as long as its longest vehicle. */
  readonly bodies?: ReadonlyArray<{ readonly line?: string; readonly size: readonly [number, number] }>;
  /** Street names, when the map source gives them: each a named line through its points. */
  readonly streets?: ReadonlyArray<{ readonly name: string; readonly points: readonly Point[] }>;
}

export interface MapStreet extends Segment {
  readonly width: number;
}

export interface MapPlace {
  readonly box: Box;
  /** Where its floor plan sits on the map. */
  readonly frame: PlanFrame;
  readonly id: string;
  readonly label: string;
  /** A plausible plan from the place's use and footprint: presentation only. */
  readonly plan: FloorPlan;
  readonly square: boolean;
  readonly use: PlaceUse;
}

export interface MapStop {
  readonly ids: readonly string[];
  readonly label: string;
  readonly platform: Box;
}

export interface MapStreetName {
  readonly name: string;
  /** Straight pieces between junctions, longest first: where the name may go. */
  readonly pieces: readonly Segment[];
}

export interface PlanMapLayout {
  /** Land the streets enclose on every side; land that reaches the frame is open ground. */
  readonly blocks: readonly Point[][];
  readonly buildings: readonly Box[];
  readonly frame: Bounds;
  readonly paths: readonly MapStreet[];
  readonly places: readonly MapPlace[];
  readonly roads: readonly MapStreet[];
  readonly stops: readonly MapStop[];
  readonly streetNames: readonly MapStreetName[];
  readonly tracks: ReadonlyArray<readonly Point[]>;
}

/** A dead-end spur this short is a footpath to a door, not a street. */
const doorPath = 6;
/** Half the width of the bed one track runs on, in metres. */
export const trackBed = 1.7;
/** Network points this close to a square belong to it while blocks are first found. */
const squareReach = 16;

const nameRuns = (points: readonly Point[], junctions: ReadonlySet<string>): Segment[] => {
  const pieces: Segment[] = [];
  let start = points[0]!;
  for (let i = 1; i < points.length; i += 1) {
    const here = points[i]!;
    const next = points[i + 1];
    const turns = next !== undefined && Math.abs(Math.atan2(
      (here[0] - start[0]) * (next[1] - here[1]) - (here[1] - start[1]) * (next[0] - here[0]),
      (here[0] - start[0]) * (next[0] - here[0]) + (here[1] - start[1]) * (next[1] - here[1]),
    )) > 0.2;
    if (next === undefined || turns || junctions.has(`${here[0]},${here[1]}`)) {
      pieces.push({ a: start, b: here });
      start = here;
    }
  }
  return pieces;
};

/** Lays out a city plan from a street network: blocks, streets, paths, tracks, stops and buildings. */
export const buildPlanMap = (input: PlanMapInput): PlanMapLayout => {
  const { nodes } = input;
  const degree = nodes.map(() => 0);
  const seen = new Set<string>();
  const links = input.links.filter((link) => {
    const key = link.from < link.to ? `${link.from}:${link.to}` : `${link.to}:${link.from}`;
    if (seen.has(key) || !nodes[link.from] || !nodes[link.to] || link.from === link.to) return false;
    seen.add(key);
    degree[link.from]! += 1;
    degree[link.to]! += 1;
    return true;
  });
  const tracks = input.lines.flatMap((line) => line.track.filter((leg) => leg.length > 1).map((leg) => [...leg]));
  const everything = [...nodes, ...tracks.flat()];
  const xs = everything.map((p) => p[0]);
  const ys = everything.map((p) => p[1]);
  const [minX, maxX, minY, maxY] = everything.length
    ? [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
    : [-10, 10, -10, 10];
  // A wide frame, so the land reaches past the screen edge at a fitted view.
  const pad = Math.max(30, Math.max(maxX - minX, maxY - minY) * 0.35);
  const frame: Bounds = { maxX: maxX + pad, maxY: maxY + pad, minX: minX - pad, minY: minY - pad };
  const onFrame = (p: Point) => p[0] === frame.minX || p[0] === frame.maxX || p[1] === frame.minY || p[1] === frame.maxY;

  // A short dead end is a path to a door; links inside a square are paths across it.
  const doorSpur = (link: { from: number; to: number }) => {
    const a = nodes[link.from]!;
    const b = nodes[link.to]!;
    return (degree[link.from] === 1 || degree[link.to] === 1) && distance(a, b) <= doorPath;
  };
  const squares = input.places.filter((place) => place.kind === "square");
  const nearSquare = (p: Point) => squares.some((place) => distance(p, place.at) <= squareReach);
  const firstRoads = links.filter((link) => !doorSpur(link) && !nearSquare(nodes[link.from]!) && !nearSquare(nodes[link.to]!))
    .map((link) => ({ a: nodes[link.from]!, b: nodes[link.to]! }));
  const firstBlocks = deriveBlocks(firstRoads, frame).filter((block) => !block.some(onFrame));
  const inset = Math.max(1.5, ...links.map((link) => link.width / 2)) + SIDEWALK + 0.3;
  const plazas = squares.map((place) => ({ box: squareBox(place.at, nodes, firstBlocks, inset), place }));
  const roads: MapStreet[] = [];
  const paths: MapStreet[] = [];
  for (const link of links) {
    const a = nodes[link.from]!;
    const b = nodes[link.to]!;
    // A path into a square starts on the street beside it, a sidewalk and half a street out.
    const reach = inset + 0.5;
    const crossesPlaza = plazas.some(({ box }) =>
      (insideBox(a, box) && insideBox(b, box, reach)) || (insideBox(b, box) && insideBox(a, box, reach)));
    const deadEnd = degree[link.from] === 1 ? a : degree[link.to] === 1 ? b : undefined;
    const inPlaza = deadEnd !== undefined && plazas.some(({ box }) => insideBox(deadEnd, box));
    (doorSpur(link) || inPlaza || crossesPlaza ? paths : roads).push({ a, b, width: link.width });
  }
  const blocks = deriveBlocks(roads, frame).filter((block) => !block.some(onFrame));

  const sites = new BuildingSites(frame);
  for (const road of roads) sites.keepClear(road, road.width / 2 + SIDEWALK);
  for (const path of paths) sites.keepClear(path, 0.7);
  for (const leg of tracks) for (let i = 1; i < leg.length; i += 1) sites.keepClear({ a: leg[i - 1]!, b: leg[i]! }, trackBed + 0.9);
  for (const { box } of plazas) sites.keepPlaza(boxCorners(box));

  // A building faces the street its door path joins, so only streets set its angle.
  const streetsNear = (at: Point): number => {
    let best = 0;
    let bestDistance = Infinity;
    for (const road of roads.length ? roads : paths) {
      const d = Math.min(distance(road.a, at), distance(road.b, at), distance([(road.a[0] + road.b[0]) / 2, (road.a[1] + road.b[1]) / 2], at));
      if (d < bestDistance) {
        bestDistance = d;
        best = Math.atan2(road.b[1] - road.a[1], road.b[0] - road.a[0]);
      }
    }
    return best;
  };
  const places: MapPlace[] = [];
  for (const place of input.places) {
    const plaza = plazas.find((candidate) => candidate.place === place);
    const use = placeUse(place.kind, place.use);
    if (plaza) {
      const frame = groundFrame(plaza.box);
      const crossing = paths.filter((path) => insideBox(path.a, plaza.box, 1) || insideBox(path.b, plaza.box, 1));
      places.push({ box: plaza.box, frame, id: place.id, label: place.label, plan: placePlan(place.id, use, frame, crossing), square: true, use });
      continue;
    }
    const box = footprintFor(place.at, streetsNear(place.at), sites, footprintSize(use, placeSeed(place.id)));
    sites.add(box);
    const frame = buildingFrame(box, place.at);
    places.push({ box, frame, id: place.id, label: place.label, plan: placePlan(place.id, use, frame, []), square: false, use });
  }
  const buildings = lineStreets(roads, sites, nodes.flat());

  const stops: MapStop[] = [];
  for (const line of input.lines) {
    const longest = Math.max(0, ...(input.bodies ?? []).filter((body) => body.line === line.id).map((body) => body.size[0]));
    const halfW = Math.max(4.5, longest / 2 + 0.5);
    line.stops.forEach((stop, index) => {
      const incoming = line.track[(index - 1 + line.track.length) % line.track.length] ?? [];
      const behind = [...incoming].reverse().find((p) => distance(p, stop.at) > 0.5);
      const ahead = (line.track[index] ?? []).find((p) => distance(p, stop.at) > 0.5) ?? [stop.at[0] + 1, stop.at[1]];
      // A stop sits on the straight side of a turn: take whichever track segment at it is longer.
      const useBehind = behind !== undefined && distance(behind, stop.at) >= distance(ahead, stop.at);
      const angle = useBehind ? Math.atan2(stop.at[1] - behind[1], stop.at[0] - behind[0]) : Math.atan2(ahead[1] - stop.at[1], ahead[0] - stop.at[0]);
      // Platforms stand on the right of the direction of travel.
      const platform: Box = { angle, cx: stop.at[0] - Math.sin(angle) * 1, cy: stop.at[1] + Math.cos(angle) * 1, halfH: 0.55, halfW };
      const shared = stops.find((other) => distance([other.platform.cx, other.platform.cy], [platform.cx, platform.cy]) < 3);
      if (shared) {
        const ids = [...shared.ids, stop.id];
        stops[stops.indexOf(shared)] = { ...shared, ids, label: sharedName(ids.map(titleCase)) };
      } else {
        stops.push({ ids: [stop.id], label: titleCase(stop.id), platform });
      }
    });
  }

  const junctions = new Set(nodes.filter((_, i) => degree[i]! >= 3).map((n) => `${n[0]},${n[1]}`));
  const byName = new Map<string, Segment[]>();
  for (const street of input.streets ?? []) {
    if (street.points.length < 2) continue;
    byName.set(street.name, [...byName.get(street.name) ?? [], ...nameRuns(street.points, junctions)]);
  }
  const streetNames = [...byName].map(([name, pieces]) => ({
    name,
    pieces: pieces.sort((p, q) => distance(q.a, q.b) - distance(p.a, p.b)),
  }));
  return { blocks, buildings, frame, paths, places, roads, stops, streetNames, tracks };
};
