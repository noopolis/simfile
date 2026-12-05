// What the drawing needs from the Simfile, read with the engine's own parser (which
// lowers its map): the walkable network, the service lines, the bodies and where each place
// is, plus the city plan the console draws, built by the same code the console uses.
import { parseSimfileSource, readSimfileStreetNames } from '../../../../../src/schema/parse.ts';
import { buildViewerPlan } from '../../../../../src/runtime/viewer-plan.ts';
import { trackPath, type PlanMapInput, type TrackPath } from '../../../../../src/plan-map/index.ts';

export type Pose = [number, number, number, number];

export interface Geometry {
  nodes: Pose[];
  links: [number, number][];
  lines: { id: string; stops: { id: string; path: Pose[] }[] }[];
  bodies: Record<string, { line?: string; size: [number, number, number] }>;
  places: Record<string, { label: string; square: boolean; at?: [number, number] }>;
  agents: string[];
  starts: Record<string, Pose>;
  rules: Record<string, string>;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  plan: PlanMapInput;
  /** Each service line's track as one path, so vehicles are drawn on the rails. */
  tracks: Record<string, TrackPath>;
}

type Gates = [number, number][] | undefined;

const describeCondition = (when: unknown): string => {
  const w = when as Record<string, unknown>;
  if (typeof w.variable === 'string') {
    const parts = [w.above !== undefined ? `above ${w.above}` : '', w.below !== undefined ? `below ${w.below}` : ''];
    return `${w.variable} ${parts.filter(Boolean).join(' and ')}`;
  }
  if (typeof w.phase === 'string') return `phase is ${w.phase}`;
  if (typeof w.event === 'string') return `a ${w.event} event${w.actor ? ` from ${w.actor}` : ''}`;
  return 'its condition held';
};

export const readGeometry = (source: string, files: Record<string, string> = {}): Geometry => {
  const { simfile } = parseSimfileSource(source, { files });
  const nodes = (simfile.navigation?.nodes ?? []) as Pose[];
  // Links a service course runs along are track, drawn with the lines; the rest is walkable.
  const track = new Set(Object.values(simfile.services ?? {}).flatMap((service) => service.stops.flatMap((stop) =>
    (stop.via ?? []).slice(1).map(([, node], i) => `${stop.via![i]![1]}>${node}`))));
  const links = (simfile.navigation?.links ?? []).filter((link) => !track.has(`${link[0]}>${link[1]}`))
    .map((link) => [link[0], link[1]] as [number, number]);
  const lines = Object.entries(simfile.services ?? {}).map(([id, service]) => ({
    id,
    stops: service.stops.map((stop) => ({ id: stop.id, path: stop.path.map(([, x, y, z, h]) => [x, y, z, h] as Pose) })),
  }));
  const bodies = Object.fromEntries(Object.entries(simfile.bodies ?? {}).map(([id, body]) => [id, { size: body.size, ...(body.service ? { line: body.service.line } : {}) }]));

  // A place sits where the walks that start or end there do.
  const ends: Record<string, [number, number][]> = {};
  const mark = (place: string, node: number | undefined) => {
    if (node === undefined || !nodes[node]) return;
    (ends[place] ??= []).push([nodes[node][0], nodes[node][2]]);
  };
  for (const route of Object.values(simfile.routes)) {
    const ride = route.ride && !('blocked' in route.ride) ? route.ride : undefined;
    const walk = route.walk && !('blocked' in route.walk) ? route.walk : undefined;
    const first: Gates = (walk?.via ?? ride?.access?.via) as Gates;
    const last: Gates = (walk?.via ?? ride?.exit?.via) as Gates;
    mark(route.from, first?.[0]?.[1]);
    mark(route.to, last?.at(-1)?.[1]);
  }
  // Walks derived from the map start and end at place points and standing spots.
  for (const spots of Object.values(simfile.navigation?.foot_places ?? {}))
    for (const [place, node] of Object.entries(spots)) mark(place, node);
  for (const [id, place] of Object.entries(simfile.places)) mark(id, place.at);
  const starts: Record<string, Pose> = {};
  for (const [agent, node] of Object.entries(simfile.navigation?.foot_starts ?? {})) {
    if (nodes[node]) starts[agent] = nodes[node];
    mark(simfile.presence[agent] ?? '', node);
  }
  const places = Object.fromEntries(Object.entries(simfile.places).map(([id, place]) => {
    const points = ends[id] ?? [];
    const at = points.length
      ? [points.reduce((s, p) => s + p[0], 0) / points.length, points.reduce((s, p) => s + p[1], 0) / points.length] as [number, number]
      : undefined;
    return [id, { label: place.label ?? id, square: place.kind === 'square', at }];
  }));
  const rules = Object.fromEntries(Object.entries(simfile.rules).map(([id, rule]) => [id, describeCondition(rule.when)]));

  const xs = [...nodes.map((n) => n[0]), ...lines.flatMap((l) => l.stops.flatMap((s) => s.path.map((p) => p[0])))];
  const zs = [...nodes.map((n) => n[2]), ...lines.flatMap((l) => l.stops.flatMap((s) => s.path.map((p) => p[2])))];
  const plan: PlanMapInput = buildViewerPlan(simfile, readSimfileStreetNames(source, { files }))
    ?? { links: [], lines: [], nodes: [], places: [] };
  const tracks = Object.fromEntries(plan.lines.map((line) => [line.id, trackPath(line.track)]));
  return {
    nodes, links, lines, bodies, places, starts, rules, plan, tracks,
    agents: Object.keys(simfile.presence).sort(),
    bounds: { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) },
  };
};
