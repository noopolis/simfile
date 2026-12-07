import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BoxGrid, boxesMayOverlap, indexGrid, laterCandidates, unionBox, type Box } from "./clearance-grid.js";

const lcg = (seed: number) => () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;

/** Boxes from a few units to a few hundred across, a few huge, flat and NaN ones among them. */
function randomBoxes(count: number, seed: number): (Box | undefined)[] {
  const rand = lcg(seed);
  return Array.from({ length: count }, (_, i) => {
    if (i % 17 === 5) return undefined;
    const x = (rand() - 0.5) * 400, z = (rand() - 0.5) * 400, y = rand() * 2;
    const w = i % 23 === 7 ? 5000 : rand() * 12, d = i % 29 === 3 ? 0 : rand() * 12;
    const box = { minX: x, maxX: x + w, minY: y, maxY: y + 1 + rand() * 3, minZ: z, maxZ: z + d };
    return i % 31 === 11 ? { ...box, maxZ: NaN } : box;
  });
}

describe("clearance broad phase", () => {
  it("finds every box that may overlap a query, whatever its size or bounds", () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const boxes = randomBoxes(300, seed);
      const grid = new BoxGrid<number>(boxes.filter((b): b is Box => b !== undefined));
      boxes.forEach((b, i) => { if (b) grid.insert(i, b); });
      for (const [i, query] of boxes.entries()) {
        if (!query) continue;
        const near = grid.near(query);
        for (const [j, other] of boxes.entries()) {
          if (other && boxesMayOverlap(query, other)) assert.ok(!near || near.has(j), `seed ${seed}: ${i} misses ${j}`);
        }
      }
    }
  });

  it("hands each index the later overlapping indices in ascending order, as the all-pairs loop visits them", () => {
    for (const seed of [7, 8, 9]) {
      const boxes = randomBoxes(200, seed);
      const grid = indexGrid(boxes);
      assert.ok(grid, "two hundred boxes build a grid");
      for (let i = 0; i < boxes.length; i++) {
        const own = boxes[i];
        const all = boxes.flatMap((b, j) => (j > i && b && own && boxesMayOverlap(own, b) ? [j] : []));
        const got = laterCandidates(i, boxes, grid);
        assert.deepEqual(own ? got.filter((j) => boxesMayOverlap(own, boxes[j]!)) : [], all, `seed ${seed} index ${i}`);
        assert.deepEqual(got, [...got].sort((a, b) => a - b));
      }
    }
  });

  it("leaves a few boxes to the all-pairs loop and carries NaN through their bounds", () => {
    assert.equal(indexGrid(randomBoxes(10, 1)), undefined);
    assert.deepEqual(laterCandidates(0, [{ minX: 0, maxX: 1, minY: 0, maxY: 1, minZ: 0, maxZ: 1 }, undefined, { minX: 5, maxX: 6, minY: 0, maxY: 1, minZ: 5, maxZ: 6 }], undefined), [2]);
    const nan = unionBox([{ minX: 0, maxX: 1, minY: 0, maxY: 1, minZ: 0, maxZ: NaN }, { minX: 2, maxX: 3, minY: 0, maxY: 1, minZ: 0, maxZ: 1 }])!;
    assert.ok(Number.isNaN(nan.maxZ));
    assert.ok(boxesMayOverlap(nan, { minX: 0.5, maxX: 1.5, minY: 0, maxY: 1, minZ: 100, maxZ: 101 }), "NaN bounds never separate");
  });
});
