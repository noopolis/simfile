import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { locateGates, progressAlong, shortestWay } from "./map-courses.js";
import { buildMapGraph } from "./map-graph.js";
import { readInlineMap } from "./map-model.js";
import { mapWorld } from "./map.test-helper.js";
import { parseSimfileSource } from "./parse.js";

const graphOf = (points: Record<string, number[]>, ways: string[]) =>
  buildMapGraph(readInlineMap({ points, ways } as Parameters<typeof readInlineMap>[0]));
const named = (graph: ReturnType<typeof graphOf>, nodes: number[] | undefined) =>
  nodes?.map((node) => graph.labels[node]);

describe("map lowering: courses", () => {
  it("finds the shortest way along directed links", () => {
    const graph = graphOf({ a: [0, 0], b: [10, 0], c: [10, 10], d: [0, 12] }, ["a > b > c", "a - d - c"]);
    assert.deepEqual(named(graph, shortestWay(graph, graph.names.get("a")!, graph.names.get("c")!)), ["a", "b", "c"]);
    assert.deepEqual(named(graph, shortestWay(graph, graph.names.get("c")!, graph.names.get("a")!)), ["c", "d", "a"]);
    assert.equal(shortestWay(graph, graph.names.get("b")!, graph.names.get("a")!)?.length, 4);
  });

  it("breaks ties through the lower node number", () => {
    const graph = graphOf({ a: [0, 0], up: [5, -5], down: [5, 5], z: [10, 0] }, ["a - up - z", "a - down - z"]);
    assert.deepEqual(named(graph, shortestWay(graph, graph.names.get("a")!, graph.names.get("z")!)), ["a", "up", "z"]);
  });

  it("switches to the lower node number when a later, equal way is found", () => {
    // p settles first (9 m away) and reaches z at 14 m; q (10 m away, lower node number) ties at 14 m.
    const graph = graphOf({ a: [0, 0], p: [9, 0], q: [6, -8], z: [6, -4] }, ["a - p - z", "a - q - z"]);
    assert.ok(graph.names.get("q")! < graph.names.get("p")!);
    assert.deepEqual(named(graph, shortestWay(graph, graph.names.get("a")!, graph.names.get("z")!)), ["a", "q", "z"]);
  });

  it("returns nothing when no way leads there", () => {
    const graph = graphOf({ a: [0, 0], b: [1, 0], c: [5, 0] }, ["a > b", "c > b"]);
    assert.equal(shortestWay(graph, graph.names.get("a")!, graph.names.get("c")!), undefined);
  });

  it("measures progress by distance, from exactly 0 to exactly 1", () => {
    const graph = graphOf({ a: [0, 0], b: [3, 0], c: [3, 4], d: [3, 7] }, ["a - b - c - d"]);
    assert.deepEqual(progressAlong(graph, [0, 1, 2, 3]), [0, 0.3, 0.7, 1]);
  });

  it("finds named points on an authored path in order", () => {
    const graph = graphOf({ a: [0, 0], b: [4, 0], c: [8, 0] }, ["a - b - c"]);
    const path: [number, number, number, number, number][] = [[0, 0, 0, 0, 0], [0.5, 8, 0, 0, 0], [1, 0, 0, 0, 3.14]];
    assert.deepEqual(locateGates(graph, path, [1, 2, 1], ["via"]), [[0.25, 1], [0.5, 2], [0.75, 1]]);
    assert.throws(() => locateGates(graph, path, [2, 0, 2], ["via"]), /point c is not on the path after progress 1/u);
  });

  it("finds a point within 3 centimetres of the path and no farther", () => {
    const path: [number, number, number, number, number][] = [[0, 0, 0, 0, 0], [1, 10, 0, 0, 0]];
    const near = graphOf({ a: [0, 0], b: [5, 0.02], c: [10, 0] }, ["a - b - c"]);
    assert.deepEqual(locateGates(near, path, [1], ["via"]), [[0.5, 1]]);
    const off = graphOf({ a: [0, 0], b: [5, 0.05], c: [10, 0] }, ["a - b - c"]);
    assert.throws(() => locateGates(off, path, [1], ["via"]), /point b is not on the path/u);
  });

  it("derives a service course along the ways with headings from the longer segment", () => {
    const { simfile } = parseSimfileSource(mapWorld(`map:
  points: { west: [0, 0], east: [50, 0], tip: [54, 1], back: [50, 2], home: [0, 2], tail: [-4, 1] }
  ways: [west > east > tip > back > home > tail > west]`, `services:
  line:
    mode: tram
    stops:
      - { id: w, at: west, dwell_ticks: 1, travel_ticks: 2 }
      - { id: e, at: east, dwell_ticks: 1, travel_ticks: 2 }`));
    const [out, back] = simfile.services!.line!.stops;
    assert.deepEqual(out!.path, [[0, 0, 0, 0, 0], [1, 50, 0, 0, 0]]);
    // Nodes sort by position: tail, west, home, east, back, tip.
    assert.deepEqual(out!.via, [[0, 1], [1, 3]]);
    const turn = Math.sqrt(17), total = 2 * turn + 50 + 2 * turn;
    const p = [0, turn / total, (turn + turn) / total, (turn + turn + 50) / total, (turn + turn + 50 + turn) / total, 1];
    assert.deepEqual(back!.path, [
      [p[0], 50, 0, 0, 0], [p[1], 54, 0, 1, 1.5707963268], [p[2], 50, 0, 2, 3.1415926536],
      [p[3], 0, 0, 2, 3.1415926536], [p[4], -4, 0, 1, 4.7123889804], [p[5], 0, 0, 0, 0]
    ]);
    assert.deepEqual(simfile.navigation!.nodes.map((node) => node[3]), [4.7123889804, 0, 3.1415926536, 0, 3.1415926536, 1.5707963268]);
  });

  it("keeps an authored heading on a course", () => {
    const { simfile } = parseSimfileSource(mapWorld(`map:
  points: { a: [0, 0], b: { at: [10, 0], heading: 45 }, c: [10, 10] }
  ways: [a > b > c > a]`, `services:
  line:
    mode: shuttle
    stops:
      - { id: s1, at: a, dwell_ticks: 1, travel_ticks: 2 }
      - { id: s2, at: c, dwell_ticks: 1, travel_ticks: 2 }`));
    assert.equal(simfile.services!.line!.stops[0]!.path[1]![4], 0.7853981634);
  });

  const shuttle = (points: string, ways: string, stops: string[]) => parseSimfileSource(mapWorld(`map:
  points: ${points}
  ways: [${ways}]`, `services:
  line:
    mode: shuttle
    stops:
${stops.map((at, i) => `      - { id: s${i}, at: ${at}, dwell_ticks: 1, travel_ticks: 2 }`).join("\n")}`)).simfile;

  it("runs a two-stop line out and back facing along the track", () => {
    const simfile = shuttle("{ p: [0, 0], q: [100, 0] }", "p - q", ["p", "q"]);
    const [out, back] = simfile.services!.line!.stops;
    assert.deepEqual(out!.path, [[0, 0, 0, 0, 0], [1, 100, 0, 0, 0]]);
    assert.deepEqual(back!.path, [[0, 100, 0, 0, 0], [1, 0, 0, 0, 0]]);
    assert.deepEqual(simfile.navigation!.nodes.map((node) => node[3]), [0, 0]);
  });

  it("keeps a shuttle facing one way through its midpoints and around a bend", () => {
    const straight = shuttle("{ p: [0, 0], m: [50, 0], q: [100, 0] }", "p - m - q", ["p", "q"]);
    assert.deepEqual(straight.services!.line!.stops.map((stop) => stop.path.map((row) => row[4])), [[0, 0, 0], [0, 0, 0]]);
    const bent = shuttle("{ p: [0, 0], m: [100, 0], q: [100, 100] }", "p - m - q", ["p", "q"]);
    const quarter = 1.5707963268, eighth = 0.7853981634;
    assert.deepEqual(bent.services!.line!.stops.map((stop) => stop.path.map((row) => row[4])),
      [[0, eighth, quarter], [quarter, eighth, 0]]);
  });

  it("turns a shuttle back at a middle stop and keeps its heading there", () => {
    const simfile = shuttle("{ p: [0, 0], m: [50, 0], q: [100, 0] }", "p - m - q", ["p", "q", "m"]);
    assert.deepEqual(simfile.services!.line!.stops.map((stop) => stop.path.map((row) => row[4])),
      [[0, 0, 0], [0, 0], [0, 0]]);
  });

  it("lets two lines pass one two-way track in opposite directions", () => {
    const stop = (id: string, at: string) => `{ id: ${id}, at: ${at}, dwell_ticks: 1, travel_ticks: 2 }`;
    const simfile = parseSimfileSource(mapWorld(`map:
  points: { a: [0, 0], b: [10, 0], c: [20, 0] }
  ways: [a - b - c]`, `services:
  west: { mode: tram, stops: [${stop("w1", "c")}, ${stop("w2", "a")}] }
  east: { mode: tram, stops: [${stop("e1", "a")}, ${stop("e2", "c")}] }`)).simfile;
    // east settles first by id; west drives the same track backwards.
    for (const line of ["east", "west"])
      assert.deepEqual(simfile.services![line]!.stops.map((s) => s.path.map((row) => row[4])), [[0, 0, 0], [0, 0, 0]], line);
  });
});
