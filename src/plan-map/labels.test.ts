import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  alongPiece, aroundMark, labelPriority, placeLabels, sharedName, titleCase, uprightAngle, type LabelRequest,
} from "./labels.js";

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

  it("ranks the selected item over places, stops, streets, vehicles and walkers in one pass", () => {
    const order = ["selected", "place", "stop", "street", "vehicle", "walker"] as const;
    for (let i = 0; i < order.length; i += 1) assert.ok(i === 0 || labelPriority[order[i - 1]!] > labelPriority[order[i]!]);
    // Every kind wants the same spot; each has one fallback, stacked down the screen.
    const requests = order.map((kind, i) => label(kind, labelPriority[kind], [[150, 20], [150, 40 + i * 20]]));
    const placed = placeLabels(requests, viewport);
    assert.deepEqual(placed.map((p) => [p.id, p.y]), [
      ["selected", 20], ["place", 60], ["stop", 80], ["street", 100], ["vehicle", 120], ["walker", 140],
    ]);
  });

  it("slides a street name along its road to a free spot and keeps it on the road's angle", () => {
    const along = alongPiece(20, 100, 220, 100, 40);
    assert.equal(along[0]!.x, 120);
    assert.ok(along.every((c) => c.y === 100 && c.angle === 0 && c.x - 20 >= 20 + 3 && c.x + 20 <= 220 - 3));
    const placed = placeLabels([
      label("place:hall", labelPriority.place, [[120, 100]], 50),
      { candidates: along, height: 10, id: "street:main", priority: labelPriority.street, width: 40 },
    ], viewport);
    const street = placed.find((p) => p.id === "street:main")!;
    assert.ok(Math.abs(street.x - 120) >= 45, `slid clear of the place name, at ${street.x}`);
    assert.deepEqual(alongPiece(0, 0, 30, 0, 40), [], "no room on a piece shorter than the name");
  });

  it("moves a walker name around its dot when a street name holds the spot, and hides it when all are taken", () => {
    const street = label("street:main", labelPriority.street, [[100, 100]], 120);
    const spots = aroundMark(100, 108, 3, 20, 10);
    assert.equal(spots.length, 6);
    const placed = placeLabels([street, { candidates: spots, height: 10, id: "walker:ana", priority: labelPriority.walker, width: 20 }], viewport);
    const walker = placed.find((p) => p.id === "walker:ana")!;
    assert.ok(walker.y > 108, "below the dot, clear of the street name above it");
    const crowded = placeLabels([
      label("street:wide", labelPriority.street, [[100, 108]], 180),
      label("street:under", labelPriority.street, [[100, 124]], 180),
      label("street:over", labelPriority.street, [[100, 92]], 180),
      { candidates: spots, height: 10, id: "walker:ana", priority: labelPriority.walker, width: 20 },
    ], viewport, [], 1);
    assert.equal(crowded.find((p) => p.id === "walker:ana"), undefined);
  });
});

