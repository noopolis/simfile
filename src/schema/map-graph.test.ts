import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildMapGraph, normalHeading } from "./map-graph.js";
import { readInlineMap } from "./map-model.js";
import { mapWorld, refusesWith } from "./map.test-helper.js";
import { parseSimfileSource } from "./parse.js";

const graphOf = (points: Record<string, number[]>, ways: (string | Record<string, unknown>)[]) =>
  buildMapGraph(readInlineMap({ points, ways } as Parameters<typeof readInlineMap>[0]));

describe("map lowering: nodes and links", () => {
  it("reads [x, z], [x, z, elevation] and { at, heading in degrees }", () => {
    const { simfile } = parseSimfileSource(mapWorld(`map:
  points: { a: [1, 2], b: [3, 5, 4], c: { at: [6, 8, 7], heading: 90 }, d: { at: [9, 9] } }
  ways: [a - b - c - d]`));
    assert.deepEqual(simfile.navigation!.nodes, [[1, 0, 2, 0], [3, 4, 5, 0], [6, 7, 8, 1.5707963268], [9, 0, 9, 0]]);
  });

  it("refuses a point in any other form, naming the forms", () => {
    const form = "a point is [x, z], [x, z, elevation] or { at: [x, z], heading: degrees }";
    for (const value of ["[1]", "[1, 2, 3, 4]", "7", "oak", "[1, x]"])
      refusesWith(mapWorld(`map:
  points: { a: ${value}, b: [1, 2] }
  ways: [a - b]`), ["map", "points", "a"], form);
    refusesWith(mapWorld(`map:
  points: { a: { at: [1, 2], y: 3 }, b: [1, 3] }
  ways: [a - b]`), ["map", "points", "a"], "Unrecognized key: \"y\"");
  });

  it("sorts nodes by x, then z, then y, whatever the names", () => {
    const graph = graphOf({ zed: [0, 0], alpha: [5, 1], mid: [5, 0, 0], high: [5, 0, 9] }, ["zed - alpha - mid - high"]);
    assert.deepEqual(graph.positions, [[0, 0, 0], [5, 0, 0], [5, 9, 0], [5, 0, 1]]);
    assert.deepEqual([...graph.names].sort(), [["alpha", 3], ["high", 2], ["mid", 1], ["zed", 0]]);
  });

  it("makes two links for - and one for >, sorted by node numbers", () => {
    const graph = graphOf({ c: [2, 0], a: [0, 0], b: [1, 0] }, ["c > b", "a - b"]);
    assert.deepEqual(graph.links, [[0, 1], [1, 0], [2, 1]]);
  });

  it("joins ways that share a point into a junction", () => {
    const graph = graphOf({ hub: [0, 0], n: [0, -5], e: [5, 0], s: [0, 5] }, ["n - hub - s", "hub > e"]);
    const hub = graph.names.get("hub")!;
    assert.deepEqual([...graph.outgoing[hub]!.keys()].sort(), [graph.names.get("n"), graph.names.get("s"), graph.names.get("e")].sort());
  });

  it("puts a way's links in its section", () => {
    const graph = graphOf({ a: [0, 0], b: [1, 0], c: [2, 0] }, [{ chain: "a - b", section: "bridge" }, "b > c"]);
    assert.deepEqual(graph.links, [[0, 1, "bridge"], [1, 0, "bridge"], [1, 2]]);
  });

  it("keeps a way's human name beside its section, and carries lanes and width", () => {
    const source = readInlineMap({ points: { a: [0, 0], b: [1, 0] },
      ways: [{ chain: "a > b", name: "Canal Bridge", section: "east", lanes: 2, width: 3.5 }] });
    assert.equal(source.ways[0]!.name, "Canal Bridge");
    assert.equal(source.ways[0]!.section, "east");
    assert.deepEqual(buildMapGraph(source).links, [[0, 1, "east", { lanes: 2, width: 3.5 }]]);
    const options = graphOf({ a: [0, 0], b: [1, 0] }, [{ chain: "a > b", width: 1 }]);
    assert.deepEqual(options.links, [[0, 1, { width: 1 }]]);
  });

  it("lets ways of one name close together", () => {
    const { simfile } = parseSimfileSource(mapWorld(`map:
  points: { a: [0, 0], b: [1, 0], c: [2, 0] }
  ways:
    - { chain: a - b, name: Canal Walk, section: canal }
    - { chain: b - c, name: Canal Steps, section: canal }`, "navigation:\n  changes: [{ tick: 3, section: canal, closed: true }]"));
    assert.ok(simfile.navigation!.links.every((link) => link[2] === "canal"));
  });

  it("refuses a closure of a section no way declares", () => {
    assert.throws(() => parseSimfileSource(mapWorld(`map:
  points: { a: [0, 0], b: [1, 0] }
  ways: [a - b]`, "navigation:\n  changes: [{ tick: 3, section: canal, closed: true }]")), /unknown navigation section canal/u);
  });

  it("normalises headings to [0, 2π) with ten decimals", () => {
    assert.equal(normalHeading(-Math.PI / 2), 4.7123889804);
    assert.equal(normalHeading(2 * Math.PI), 0);
    assert.equal(Object.is(normalHeading(-0), -0), false);
    assert.equal(normalHeading(270 * Math.PI / 180), 4.7123889804);
  });

  it("lowers names in foot starts, places and clearance to node numbers", () => {
    const { simfile } = parseSimfileSource(mapWorld(`map:
  points: { door: [0, 0], gate: [9, 0], kiosk: [4, 0] }
  ways: [door - kiosk - gate]`, `navigation:
  foot_spacing: 0.6
  foot_starts: { ana: door }
  foot_places: { ana: { shop: kiosk } }
  foot_clearance: { gate: 1.2, door: 0.8 }`));
    const navigation = simfile.navigation!;
    assert.deepEqual(navigation.foot_starts, { ana: 0 });
    assert.deepEqual(navigation.foot_places, { ana: { shop: 1 } });
    assert.deepEqual(navigation.foot_clearance, { 0: 0.8, 2: 1.2 });
  });

  it("gives a body at a point that point's position and heading", () => {
    const { simfile } = parseSimfileSource(mapWorld(`map:
  points: { bay: { at: [3, 4, 1], heading: 180 }, exit: [9, 4] }
  ways: [bay - exit]`, "bodies: { cart: { place: home, at: bay, stall: exit, size: [2, 1, 1] } }"));
    assert.deepEqual(simfile.bodies!.cart!.at, [3, 1, 4, 3.1415926536]);
    assert.deepEqual(simfile.bodies!.cart!.stall, [9, 0, 4, 0]);
  });
});
