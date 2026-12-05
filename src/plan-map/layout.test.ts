import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { boxCorners, distance, pointSegmentDistance, polygonsOverlap, type Point } from "./geometry.js";
import { buildPlanMap, trackBed, type PlanMapInput } from "./layout.js";
import { SIDEWALK } from "./sites.js";

// A small street: a main road with a cross street, a door spur, a square with stall spurs and a tram line.
const nodes: Point[] = [[0, 20], [40, 20], [80, 20], [40, 0], [40, 40], [45, 0], [40, 46], [34, 52], [46, 52]];
const input: PlanMapInput = {
  links: [[0, 1], [1, 2], [1, 3], [1, 4], [3, 5], [4, 6], [6, 7], [6, 8]].map(([from, to]) => ({ from: from!, to: to!, width: 3 })),
  lines: [{
    id: "line",
    stops: [{ at: [0, 23], id: "market-east" }, { at: [80, 23], id: "far" }, { at: [0.5, 23.2], id: "market-west" }],
    track: [[[0, 23], [80, 23]], [[80, 23], [0, 23]], [[0, 23], [0, 23]]],
  }],
  nodes,
  places: [
    { at: [45, 0], id: "home", kind: "room", label: "Home" },
    { at: [40, 50], id: "square", kind: "square", label: "Square" },
  ],
  streets: [{ name: "Main Road", points: [[0, 20], [40, 20], [80, 20]] }],
};

describe("plan map layout", () => {
  const layout = buildPlanMap(input);

  it("draws a short dead-end spur to a door and the spurs inside a square as paths", () => {
    const isPath = (a: Point, b: Point) => layout.paths.some((p) => (p.a === a && p.b === b) || (p.a === b && p.b === a));
    assert.ok(isPath(nodes[3]!, nodes[5]!), "door spur");
    assert.ok(isPath(nodes[6]!, nodes[7]!) && isPath(nodes[6]!, nodes[8]!), "stall spurs");
    // The cross street ends at the square, so its last link runs inside the plaza as a path too.
    assert.equal(layout.roads.length, 4);
  });

  it("keeps every building clear of streets, paths, tracks, plazas and each other", () => {
    const boxes = [...layout.buildings, ...layout.places.filter((p) => !p.square).map((p) => p.box)];
    assert.ok(layout.buildings.length > 10, `a built-up city, not ${layout.buildings.length} buildings`);
    const square = layout.places.find((p) => p.square)!;
    for (const box of boxes) {
      const corners = boxCorners(box);
      for (const road of layout.roads) {
        for (const corner of corners) assert.ok(pointSegmentDistance(corner, road) >= road.width / 2 + SIDEWALK - 1e-6);
      }
      for (const leg of layout.tracks) {
        for (let i = 1; i < leg.length; i += 1) {
          for (const corner of corners) assert.ok(pointSegmentDistance(corner, { a: leg[i - 1]!, b: leg[i]! }) >= trackBed);
        }
      }
      assert.ok(!polygonsOverlap(corners, boxCorners(square.box)));
    }
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) assert.ok(!polygonsOverlap(boxCorners(boxes[i]!), boxCorners(boxes[j]!)));
    }
  });

  it("puts a place's building near its door", () => {
    const home = layout.places.find((p) => p.id === "home")!;
    assert.equal(home.square, false);
    assert.ok(distance([home.box.cx, home.box.cy], [45, 0]) < 12);
  });

  it("draws a square as a plaza around its stalls", () => {
    const square = layout.places.find((p) => p.id === "square")!;
    assert.equal(square.square, true);
    for (const stall of [nodes[7]!, nodes[8]!]) {
      assert.ok(Math.abs(stall[0] - square.box.cx) <= square.box.halfW && Math.abs(stall[1] - square.box.cy) <= square.box.halfH);
    }
  });

  it("shares one platform between stops at the same spot and names it by their common words", () => {
    assert.deepEqual(layout.stops.map((stop) => [stop.ids, stop.label]), [[["market-east", "market-west"], "Market"], [["far"], "Far"]]);
  });

  it("splits a named street at its junctions, longest piece first", () => {
    const [main] = layout.streetNames;
    assert.equal(main!.name, "Main Road");
    assert.deepEqual(main!.pieces.map((piece) => distance(piece.a, piece.b)), [40, 40]);
  });

  it("lays out the same city every time", () => {
    assert.deepEqual(buildPlanMap(input), layout);
  });

  it("frames the land around the network, and only land streets enclose on every side is a block", () => {
    assert.ok(layout.frame.minX < 0 && layout.frame.maxX > 80 && layout.frame.minY < 0 && layout.frame.maxY > 52);
    assert.deepEqual(layout.blocks, [], "a tree of streets encloses nothing");
    const ring: Point[] = [[0, 0], [60, 0], [60, 40], [0, 40], [30, 0], [30, 40]];
    const grid = buildPlanMap({
      links: [[0, 4], [4, 1], [1, 2], [2, 5], [5, 3], [3, 0], [4, 5]].map(([from, to]) => ({ from: from!, to: to!, width: 4 })),
      lines: [],
      nodes: ring,
      places: [],
    });
    assert.deepEqual(grid.blocks.map((block) => block.length).sort(), [4, 4]);
  });
});
