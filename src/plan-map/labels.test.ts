import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { placeLabels, sharedName, titleCase, uprightAngle, type LabelRequest } from "./labels.js";

const viewport = { height: 200, width: 300 };
const label = (id: string, priority: number, spots: Array<[number, number, number?]>, width = 40): LabelRequest => ({
  candidates: spots.map(([x, y, angle = 0]) => ({ angle, x, y })),
  height: 10,
  id,
  priority,
  width,
});

describe("label placement", () => {
  it("gives a contested spot to the higher priority and moves the other to its next candidate", () => {
    const placed = placeLabels([
      label("street", 1, [[100, 100], [100, 140]]),
      label("place", 5, [[100, 100]]),
    ], viewport);
    assert.deepEqual(placed.map((p) => [p.id, p.x, p.y]), [["place", 100, 100], ["street", 100, 140]]);
  });

  it("leaves out a label with no free spot instead of overlapping", () => {
    const placed = placeLabels([label("a", 2, [[100, 100]]), label("b", 1, [[110, 102], [95, 98]])], viewport);
    assert.deepEqual(placed.map((p) => p.id), ["a"]);
  });

  it("keeps labels inside the viewport", () => {
    const placed = placeLabels([label("edge", 1, [[5, 100], [60, 100]])], viewport);
    assert.deepEqual(placed.map((p) => p.x), [60]);
  });

  it("tests rotated labels by their true outline, not their bounding box", () => {
    // Two diagonal labels side by side: their bounding boxes overlap, their outlines do not.
    const placed = placeLabels([
      label("one", 2, [[100, 100, Math.PI / 4]], 60),
      label("two", 1, [[118, 82, Math.PI / 4]], 60),
    ], viewport, [], 1);
    assert.deepEqual(placed.map((p) => p.id), ["one", "two"]);
  });

  it("stays clear of obstacles such as the scale bar", () => {
    const bar = [[80, 90], [120, 90], [120, 110], [80, 110]] as const;
    const placed = placeLabels([label("place", 1, [[100, 100], [200, 100]])], viewport, [bar]);
    assert.deepEqual(placed.map((p) => p.x), [200]);
  });

  it("is the same whatever order the requests come in", () => {
    const requests = [label("a", 1, [[100, 100], [100, 130]]), label("b", 1, [[100, 100], [100, 160]])];
    assert.deepEqual(placeLabels(requests, viewport), placeLabels([...requests].reverse(), viewport));
  });

  it("turns text so it never reads upside down", () => {
    assert.equal(uprightAngle(Math.PI), 0);
    assert.ok(Math.abs(uprightAngle(-Math.PI * 0.75) - Math.PI / 4) < 1e-12);
    assert.equal(uprightAngle(Math.PI / 2), Math.PI / 2);
  });

  it("names stops and shared platforms readably", () => {
    assert.equal(titleCase("market-east"), "Market East");
    assert.equal(sharedName(["Market East", "Market West"]), "Market");
    assert.equal(sharedName(["West", "East"]), "West");
  });
});
