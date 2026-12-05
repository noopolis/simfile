import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { boundedFaces, deriveBlocks, planarGraph } from "./faces.js";
import { signedArea, type Point, type Segment } from "./geometry.js";

const seg = (a: Point, b: Point): Segment => ({ a, b });
const areas = (faces: Point[][]) => faces.map((face) => Math.round(signedArea(face))).sort((a, b) => a - b);

describe("block faces", () => {
  it("finds the one face a closed loop of streets encloses", () => {
    const loop = [seg([0, 0], [10, 0]), seg([10, 0], [10, 10]), seg([10, 10], [0, 10]), seg([0, 10], [0, 0])];
    assert.deepEqual(areas(boundedFaces(planarGraph(loop))), [100]);
  });

  it("splits streets that cross without a shared point into four blocks", () => {
    const loop = [seg([0, 0], [10, 0]), seg([10, 0], [10, 10]), seg([10, 10], [0, 10]), seg([0, 10], [0, 0])];
    const cross = [seg([5, 0], [5, 10]), seg([0, 5], [10, 5])];
    const graph = planarGraph([...loop, ...cross]);
    assert.equal(graph.points.length, 9);
    assert.deepEqual(areas(boundedFaces(graph)), [25, 25, 25, 25]);
  });

  it("never closes a face for a dead end or a tree of streets", () => {
    const tree = [seg([0, 0], [10, 0]), seg([5, 0], [5, 8]), seg([10, 0], [14, 3])];
    assert.deepEqual(boundedFaces(planarGraph(tree)), []);
    const loopWithSpur = [seg([0, 0], [10, 0]), seg([10, 0], [10, 10]), seg([10, 10], [0, 10]), seg([0, 10], [0, 0]), seg([5, 5], [5, 10])];
    assert.deepEqual(areas(boundedFaces(planarGraph(loopWithSpur))), [100]);
  });

  it("frames the map, so the land beyond the outermost streets is a block too", () => {
    const blocks = deriveBlocks([seg([0, 5], [20, 5]), seg([10, 0], [10, 10])], { maxX: 20, maxY: 10, minX: 0, minY: 0 });
    assert.deepEqual(areas(blocks), [50, 50, 50, 50]);
    const floating = deriveBlocks([seg([5, 5], [15, 5])], { maxX: 20, maxY: 10, minX: 0, minY: 0 });
    assert.deepEqual(areas(floating), [200]);
  });

  it("drops slivers smaller than the minimum block", () => {
    const thin = [seg([0, 0], [10, 0]), seg([10, 0], [10, 0.2]), seg([10, 0.2], [0, 0.2]), seg([0, 0.2], [0, 0])];
    assert.deepEqual(deriveBlocks(thin, { maxX: 30, maxY: 30, minX: -30, minY: -30 }, 4).length, 1);
  });
});
