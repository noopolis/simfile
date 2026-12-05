import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { mapWorld, refusesWith } from "./map.test-helper.js";
import { parseSimfileSource } from "./parse.js";

// A square block: two ways round from a to c, the north one shorter; d > b is one-way.
const block = `map:
  points: { a: [0, 0], b: [10, 0], c: [10, 10], d: [0, 12] }
  ways: [a - b - c, a - d - c, d > b]`;
const route = (walk: string, extra = "") => mapWorld(block, `routes:
  r: { from: home, to: shop, travel_ticks: 4${extra}, walk: ${walk} }`);
const walkOf = (walk: string, extra = "") => parseSimfileSource(route(walk, extra)).simfile.routes.r!.walk as
  { via: [number, number][]; reverse_via?: [number, number][] };
const nodes = (gates: [number, number][] | undefined) => gates?.map(([, node]) => node);

describe("walks written by their ends", () => {
  it("takes the shortest way and gives the same course as the points written out", () => {
    const derived = walkOf("{ from: a, to: c }");
    assert.deepEqual(derived, walkOf("{ via: [a, b, c] }"));
    // Nodes sort by x then z: a 0, d 1, b 2, c 3.
    assert.deepEqual(nodes(derived.via), [0, 2, 3]);
    assert.equal(derived.reverse_via, undefined);
  });

  it("passes through named points in order", () => {
    assert.deepEqual(nodes(walkOf("{ from: a, through: d, to: c }").via), [0, 1, 3]);
    assert.deepEqual(nodes(walkOf("{ from: b, through: [a, d], to: c }", ", direction: one_way").via), [2, 0, 1, 3]);
  });

  it("walks back by the shortest way back when the way there is one-way", () => {
    const walk = walkOf("{ from: d, to: b }");
    assert.deepEqual(nodes(walk.via), [1, 2]);
    assert.deepEqual(nodes(walk.reverse_via), [2, 3, 1]);
    assert.equal(walkOf("{ from: d, to: b }", ", direction: one_way").reverse_via, undefined);
  });

  it("walks back the way it came, even where another equal way back keeps straighter", () => {
    const { simfile } = parseSimfileSource(mapWorld(`map:
  points: { e: [5, 0], l: [10, 0], c: [10, 10], m: [10, 20], side: [0, 10], g: [0, 20], s: [0, 30] }
  ways: [e - l - c - m - g - s, c - side - g]`, `routes:
  r: { from: home, to: shop, travel_ticks: 4, walk: { from: e, to: s } }`));
    const walk = simfile.routes.r!.walk as { via: [number, number][]; reverse_via?: unknown };
    assert.equal(walk.via.length, 6);
    assert.equal(walk.reverse_via, undefined);
  });

  it("derives each actor's own walk", () => {
    const { simfile } = parseSimfileSource(route("{ from: a, to: c, by_agent: { ana: { from: d, to: c } } }"));
    const walk = simfile.routes.r!.walk as { by_agent: Record<string, { via: [number, number][] }> };
    assert.deepEqual(nodes(walk.by_agent.ana!.via), [1, 3]);
  });

  it("refuses a walk with both ends and via, or with one end", () => {
    refusesWith(route("{ from: a, to: c, via: [a, b, c] }"), ["routes", "r", "walk"], "a walk takes from and to, or via, not both");
    refusesWith(route("{ from: a }"), ["routes", "r", "walk"], "a walk takes both from and to");
    refusesWith(route("{ through: b, via: [a, b] }"), ["routes", "r", "walk"], "a walk takes from and to, or via, not both");
  });

  it("refuses unknown ends, a walk to itself and ends no way joins", () => {
    refusesWith(route("{ from: a, to: nope }"), ["routes", "r", "walk", "to"], "unknown point nope");
    refusesWith(route("{ from: a, through: [b, nope], to: c }"), ["routes", "r", "walk", "through", 1], "unknown point nope");
    refusesWith(route("{ from: a, to: a }"), ["routes", "r", "walk"], "a walk from a to itself goes nowhere");
    refusesWith(mapWorld(`map:
  points: { a: [0, 0], b: [10, 0], c: [20, 0] }
  ways: [a - b, c > b]`, `routes:
  r: { from: home, to: shop, travel_ticks: 4, direction: one_way, walk: { from: a, to: c } }`),
    ["routes", "r", "walk"], "no way leads from a to c");
  });
});
