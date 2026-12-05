import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildMapGraph } from "./map-graph.js";
import { readInlineMap } from "./map-model.js";
import { shortestWay } from "./map-shortest.js";

const graphOf = (points: Record<string, number[]>, ways: string[]) =>
  buildMapGraph(readInlineMap({ points, ways } as Parameters<typeof readInlineMap>[0]));
const way = (graph: ReturnType<typeof graphOf>, from: string, to: string) =>
  shortestWay(graph, graph.names.get(from)!, graph.names.get(to)!)?.map((node) => graph.labels[node]);

describe("map lowering: shortest ways", () => {
  it("finds the shortest way along directed links", () => {
    const graph = graphOf({ a: [0, 0], b: [10, 0], c: [10, 10], d: [0, 12] }, ["a > b > c", "a - d - c"]);
    assert.deepEqual(way(graph, "a", "c"), ["a", "b", "c"]);
    assert.deepEqual(way(graph, "c", "a"), ["c", "d", "a"]);
    assert.equal(shortestWay(graph, graph.names.get("b")!, graph.names.get("a")!)?.length, 4);
  });

  it("breaks ties through the lower node number", () => {
    const graph = graphOf({ a: [0, 0], up: [5, -5], down: [5, 5], z: [10, 0] }, ["a - up - z", "a - down - z"]);
    assert.deepEqual(way(graph, "a", "z"), ["a", "up", "z"]);
  });

  it("switches to the lower node number when a later, equal way is found", () => {
    // p settles first (9 m away) and reaches z at 14 m; q (10 m away, lower node number) ties at 14 m.
    const graph = graphOf({ a: [0, 0], p: [9, 0], q: [6, -8], z: [6, -4] }, ["a - p - z", "a - q - z"]);
    assert.ok(graph.names.get("q")! < graph.names.get("p")!);
    assert.deepEqual(way(graph, "a", "z"), ["a", "q", "z"]);
  });

  it("returns nothing when no way leads there", () => {
    const graph = graphOf({ a: [0, 0], b: [1, 0], c: [5, 0] }, ["a > b", "c > b"]);
    assert.equal(shortestWay(graph, graph.names.get("a")!, graph.names.get("c")!), undefined);
  });

  it("prefers the equal way with fewer turns", () => {
    // Both ways from s are 25 m: along a - b turns once, at b; up the side turns at a and at up.
    const graph = graphOf({ s: [-5, 0], a: [0, 0], b: [10, 0], z: [10, 10], up: [0, 10] }, ["s - a - b - z", "a - up - z"]);
    assert.ok(graph.names.get("up")! < graph.names.get("b")!);
    assert.deepEqual(way(graph, "s", "z"), ["s", "a", "b", "z"]);
  });

  it("keeps straight on longer when equal ways turn as often", () => {
    // Both ways are 45 m with three turns; at c one goes straight on and the other turns.
    const graph = graphOf({ e: [5, 0], l: [10, 0], c: [10, 10], m: [10, 20], side: [0, 10], g: [0, 20], s: [0, 30] },
      ["e - l - c - m - g - s", "c - side - g"]);
    assert.ok(graph.names.get("side")! < graph.names.get("m")!);
    assert.deepEqual(way(graph, "e", "s"), ["e", "l", "c", "m", "g", "s"]);
  });
});
