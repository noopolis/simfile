import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { routePlannerWorld } from "../browser/cohortBenchmark.js";
import { parseSimfileSource } from "../schema/parse.js";
import { PlannerGraphCache } from "./planner-graph.js";
import { computeBaseWalkLengths, computeWalkLengths, patchWalkLengths, type WalkAdjacency } from "./planner-walk-lengths.js";

const random = (seed: number) => () => (seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0) / 2 ** 32;

// A directed street grid with uneven lengths, some one-way links, unreachable corners and, optionally, link waits.
const grid = (side: number, next: () => number, waits: boolean): WalkAdjacency => {
  const outgoing: [number, number, number?][][] = Array.from({ length: side * side }, () => []);
  const link = (from: number, to: number): void => {
    if (next() < 0.08) return;
    const length = 10 + Math.floor(next() * 400) / 7;
    outgoing[from]!.push(waits && next() < 0.2 ? [to, length, Math.floor(next() * 5)] : [to, length]);
  };
  for (let row = 0; row < side; row += 1) {
    for (let col = 0; col < side; col += 1) {
      const node = row * side + col;
      if (col + 1 < side) { link(node, node + 1); link(node + 1, node); }
      if (row + 1 < side) { link(node, node + side); link(node + side, node); }
    }
  }
  return outgoing;
};

describe("patched walk lengths", () => {
  it("equal a full recomputation bit for bit when an actor stands on its own nodes", () => {
    for (const [seed, waits] of [[1, false], [2, true], [3, false], [4, true]] as const) {
      const next = random(seed);
      const side = 14, nodeCount = side * side;
      const outgoing = grid(side, next, waits);
      const places = Array.from({ length: 40 }, (_, i) => `place-${String(i).padStart(2, "0")}`);
      // Two places share a node and one has none, as in real worlds.
      const defaults = new Map(places.flatMap((place, i) => i === 39 ? [] : [[place, i === 5 ? 4 * 7 : i * 4] as const]));
      const extras = [...new Set(Array.from({ length: 30 }, () => Math.floor(next() * nodeCount)))].sort((a, b) => a - b);
      const waitMetres = waits ? 1.3 * 60 : 0;
      const base = computeBaseWalkLengths(nodeCount, outgoing, places, defaults, extras, waits, waitMetres);
      assert.deepEqual(base.lengths, computeWalkLengths(nodeCount, outgoing, places, defaults, waits, waitMetres));
      assert.equal(patchWalkLengths(base, nodeCount, outgoing, places, defaults, waitMetres), base.lengths);
      for (let actor = 0; actor < 25; actor += 1) {
        const spots = new Map(defaults);
        const moves = 1 + Math.floor(next() * 4);
        for (let m = 0; m < moves; m += 1) spots.set(places[Math.floor(next() * places.length)]!, extras[Math.floor(next() * extras.length)]!);
        // Sometimes onto another place's node, so the shared-spot rule is exercised.
        if (actor % 5 === 0) spots.set(places[7]!, defaults.get(places[8]!)!);
        if (actor % 5 === 0 && !extras.includes(defaults.get(places[8]!)!)) continue;
        const patched = patchWalkLengths(base, nodeCount, outgoing, places, spots, waitMetres);
        assert.ok(patched, `actor ${actor} patches`);
        assert.deepEqual(patched, computeWalkLengths(nodeCount, outgoing, places, spots, waits, waitMetres), `seed ${seed} actor ${actor}`);
      }
      const elsewhere = new Map(defaults).set(places[0]!, nodeCount - 1);
      if (!extras.includes(nodeCount - 1)) assert.equal(patchWalkLengths(base, nodeCount, outgoing, places, elsewhere, waitMetres), undefined);
    }
  });

  it("serve the planner the same matrix for an actor with its own spots as a full recomputation", () => {
    const { simfile } = parseSimfileSource(routePlannerWorld(4));
    const plain = new PlannerGraphCache(simfile, 60);
    const defaults = new Map(plain.places.map((place) => [place, simfile.places[place]!.at!]));
    const [first, second] = plain.places;
    const own = new Map(defaults).set(first!, defaults.get(second!)!).set(second!, simfile.navigation!.nodes.length - 1);
    const ownKey = JSON.stringify(Object.fromEntries([...own].filter(([place, node]) => defaults.get(place) !== node)));
    const footPlaces = { "commuters.0": { [first!]: own.get(first!)!, [second!]: own.get(second!)! } };
    const patched = new PlannerGraphCache({ ...simfile, navigation: { ...simfile.navigation!, foot_places: footPlaces } }, 60);
    for (const speed of [0.9, 1.4]) {
      const expected = plain.searchGraph("", [], "commuters.0", "tram", ownKey, own, speed).walks!;
      assert.deepEqual(patched.searchGraph("", [], "commuters.0", "tram", ownKey, own, speed).walks, expected);
      assert.deepEqual(patched.searchGraph("", [], "commuters.1", "tram", "", defaults, speed).walks,
        plain.searchGraph("", [], "commuters.1", "tram", "", defaults, speed).walks);
    }
  });
});
