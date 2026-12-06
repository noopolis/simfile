import { authoredPosition, mapError, pointLabel, type IssuePath, type MapSource } from "./map-model.js";

export type Position = readonly [number, number, number];
type LinkOptions = { lanes?: number; width?: number; classes?: string[] };
export type LoweredLink =
  | [number, number]
  | [number, number, string]
  | [number, number, LinkOptions]
  | [number, number, string, LinkOptions];

/** The canonical network a map lowers to: nodes sorted by position, links sorted by node numbers. */
export interface MapGraph {
  readonly positions: Position[];
  /** Authored heading per node in radians, if any. */
  readonly authored: (number | undefined)[];
  readonly labels: string[];
  readonly origins: IssuePath[];
  readonly names: ReadonlyMap<string, number>;
  readonly links: LoweredLink[];
  /** Directed adjacency: from -> to -> length in metres. */
  readonly outgoing: ReadonlyMap<number, number>[];
}

const TURN = 2 * Math.PI;

/** Normalises radians to [0, 2π) and rounds to 1e-10 so every JS engine publishes the same bytes. */
export const normalHeading = (radians: number): number => {
  const rounded = Math.round((((radians % TURN) + TURN) % TURN) * 1e10) / 1e10;
  return rounded >= TURN ? 0 : rounded + 0;
};

export const degrees = (radians: number): number => Math.round(radians * 1800 / Math.PI) / 10;

/** Euclidean distance with sqrt only: unlike Math.hypot, it is exactly specified in every engine. */
export const distance = (a: Position, b: Position): number => {
  const x = a[0] - b[0], y = a[1] - b[1], z = a[2] - b[2];
  return Math.sqrt(x * x + y * y + z * z);
};

const byPosition = (a: Position, b: Position): number => a[0] - b[0] || a[2] - b[2] || a[1] - b[1];

/** Lowers points and ways to nodes and links. The result does not depend on source order. */
export const buildMapGraph = (source: MapSource): MapGraph => {
  const order = source.points.map((_, i) => i).sort((a, b) => byPosition(source.points[a]!.at, source.points[b]!.at));
  const nodeOf = new Array<number>(source.points.length);
  order.forEach((point, node) => { nodeOf[point] = node; });
  const points = order.map((i) => source.points[i]!);
  for (let node = 1; node < points.length; node++) {
    const a = points[node - 1]!, b = points[node]!;
    if (byPosition(a.at, b.at) === 0) {
      const [first, second] = [a, b].sort((p, q) => pointLabel(p) < pointLabel(q) ? -1 : 1);
      throw mapError(second!.origin, `points ${pointLabel(first!)} and ${pointLabel(second!)} share the position ${authoredPosition(a.at)}`);
    }
  }
  const positions = points.map((point) => point.at);
  const names = new Map<string, number>();
  points.forEach((point, node) => { if (point.name) names.set(point.name, node); });

  const declared = new Map<string, IssuePath>();
  const links: LoweredLink[] = [];
  const outgoing = positions.map(() => new Map<number, number>());
  for (const way of source.ways) {
    const section = way.section;
    const options: LinkOptions | undefined = way.lanes !== undefined || way.width !== undefined || way.classes !== undefined
      ? {
        ...(way.lanes !== undefined && { lanes: way.lanes }),
        ...(way.width !== undefined && { width: way.width }),
        ...(way.classes !== undefined && { classes: [...way.classes] })
      }
      : undefined;
    const add = (from: number, to: number) => {
      const key = `${from}>${to}`, first = declared.get(key);
      const label = `${pointLabel(points[from]!)} > ${pointLabel(points[to]!)}`;
      if (first === way.origin) throw mapError(way.origin, `this way joins ${label} twice`);
      if (first) throw mapError(way.origin, `${label} is already declared by ${first.join(".")}`);
      declared.set(key, way.origin);
      outgoing[from]!.set(to, distance(positions[from]!, positions[to]!));
      const link = [from, to, ...(section !== undefined ? [section] : []), ...(options ? [{ ...options }] : [])];
      links.push(link as LoweredLink);
    };
    for (const hop of way.hops) {
      const from = nodeOf[hop.from]!, to = nodeOf[hop.to]!;
      if (from === to) throw mapError(way.origin, `a way cannot join ${pointLabel(points[from]!)} to itself`);
      add(from, to);
      if (!hop.oneWay) add(to, from);
    }
  }
  links.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return {
    positions,
    authored: points.map((point) => point.heading === undefined ? undefined : normalHeading(point.heading * Math.PI / 180)),
    labels: points.map(pointLabel),
    origins: points.map((point) => point.origin),
    names,
    links,
    outgoing
  };
};
