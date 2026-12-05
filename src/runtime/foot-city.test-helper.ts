import type { BodyPose, NavigationGates, NavigationSpec } from "../schema/movement.js";
import { FootJourney } from "./foot-journey.js";
import type { FootDetail } from "./foot-traffic.js";
import { footSlices } from "./foot-walker.js";
import { NavigationWorld } from "./navigation-world.js";
import { seededHash } from "./seeded-random.js";

// A synthetic city for interest-management checks: a street grid with two-lane sidewalks, a few
// single-file passages, and stops on short spurs where riders gather and wait. Most people walk
// errands between nearby corners; one in five heads for a stop, waits there, then walks on.
export interface FootCityOptions {
  walkers: number;
  size: number;
  block: number;
  tickSeconds: number;
  detail: FootDetail;
  seed?: number;
  // Stops shared by the riders; fewer stops make denser crowds.
  stops?: number;
  // Errands reach at most this many blocks along each axis.
  errand?: number;
}

interface Person {
  id: string;
  node: number;
  trips: number;
  next: number;
  walk?: FootJourney;
  stop?: number;
  waitUntil?: number;
}

const speed = 1.4;
const wait = 6;

export function footCity(o: FootCityOptions) {
  const seed = o.seed ?? 1,
    n = o.size,
    id = (x: number, z: number) => x * n + z;
  const nodes: BodyPose[] = [],
    links: NavigationSpec["links"] = [],
    singleFile: string[] = [];
  for (let x = 0; x < n; x++) for (let z = 0; z < n; z++) nodes.push([x * o.block, 0, z * o.block, 0]);
  const connect = (a: number, b: number) => {
    if (seededHash(seed, "passage", a * 7919 + b) % 40 === 0) {
      const section = "passage-" + a + "-" + b;
      singleFile.push(section);
      links.push([a, b, section], [b, a, section]);
    } else links.push([a, b, { lanes: 2 }], [b, a, { lanes: 2 }]);
  };
  for (let x = 0; x < n; x++)
    for (let z = 0; z < n; z++) {
      if (x + 1 < n) connect(id(x, z), id(x + 1, z));
      if (z + 1 < n) connect(id(x, z), id(x, z + 1));
    }
  const stops: { spur: number; corner: number }[] = [];
  for (let s = 0; s < (o.stops ?? Math.max(2, Math.round(o.walkers / 200))); s++) {
    const corner = seededHash(seed, "stop", s) % (n * n);
    const [x, y, z] = nodes[corner];
    nodes.push([x + 3, y, z + 3, 0]);
    links.push([corner, nodes.length - 1, { lanes: 2 }], [nodes.length - 1, corner, { lanes: 2 }]);
    stops.push({ spur: nodes.length - 1, corner });
  }
  const world = new NavigationWorld({ nodes, links, foot_spacing: 0.65, single_file: singleFile, foot_detail: o.detail });
  const people: Person[] = Array.from({ length: o.walkers }, (_, i) => ({
    id: "p" + String(i).padStart(6, "0"),
    node: seededHash(seed, "home", i) % (n * n),
    trips: 0,
    next: i % 12
  }));
  const corner = (node: number) => stops.find((s) => s.spur === node)?.corner ?? node;
  function route(from: number, to: number): number[] {
    const path = from === corner(from) ? [from] : [from, corner(from)];
    let [x, z] = [Math.floor(path.at(-1)! / n), path.at(-1)! % n];
    const [tx, tz] = [Math.floor(corner(to) / n), corner(to) % n];
    while (x !== tx) path.push(id((x += Math.sign(tx - x)), z));
    while (z !== tz) path.push(id(x, (z += Math.sign(tz - z))));
    if (to !== corner(to)) path.push(to);
    return path;
  }
  function depart(p: Person): void {
    const r = seededHash(seed, p.id, p.trips++),
      reach = o.errand ?? 8;
    let to: number;
    if (r % 5 === 0) to = stops[(r >>> 3) % stops.length].spur;
    else {
      const home = corner(p.node);
      const clamp = (v: number) => Math.max(0, Math.min(n - 1, v));
      const x = clamp(Math.floor(home / n) + ((r >>> 4) % (2 * reach + 1)) - reach),
        z = clamp((home % n) + ((r >>> 12) % (2 * reach + 1)) - reach);
      to = id(x, z);
    }
    const path = route(p.node, to);
    if (path.length < 2) {
      p.next += 1;
      return;
    }
    const lengths = [0];
    for (let i = 1; i < path.length; i++) {
      const a = nodes[path[i - 1]],
        b = nodes[path[i]];
      lengths.push(lengths[i - 1] + Math.hypot(b[0] - a[0], b[2] - a[2]));
    }
    const total = lengths.at(-1)!;
    const via = path.map((node, i) => [i === path.length - 1 ? 1 : lengths[i] / total, node]) as NavigationGates;
    const ticks = Math.max(1, Math.ceil(total / (speed * o.tickSeconds)));
    p.stop = to === corner(to) ? undefined : to;
    p.walk = new FootJourney(world, { via }, false, ticks, p.id, p.stop === undefined ? "release" : "wait");
    p.node = to;
  }
  // One tick: departures, then the shared foot clock, then each walk. A few people set out only
  // after the clock started, as riders stepping off mid-tick do, and see everyone's reservations.
  function step(tick: number): string[] {
    const late: Person[] = [];
    for (const p of people) {
      if (p.waitUntil !== undefined && tick >= p.waitUntil) {
        p.walk!.release();
        p.walk = undefined;
        p.waitUntil = undefined;
      }
      if (p.walk || tick < p.next) continue;
      if (seededHash(seed, p.id, 1000 + p.trips) % 10 === 0) late.push(p);
      else depart(p);
    }
    world.feet!.begin(tick);
    for (const p of late) depart(p);
    const poses: string[] = [];
    for (const p of people) {
      if (!p.walk || p.waitUntil !== undefined) continue;
      const interval = p.walk.advance(footSlices);
      poses.push(p.id + JSON.stringify(interval.pose) + p.walk.progress);
      if (!p.walk.done) continue;
      if (p.stop !== undefined) p.waitUntil = tick + wait;
      else p.walk = undefined;
      p.next = tick + 1;
    }
    return poses;
  }
  const census = () => world.feet!.census;
  return { step, census, moving: () => people.filter((p) => p.walk && p.waitUntil === undefined).length };
}
