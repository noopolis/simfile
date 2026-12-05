import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { hitTestLightMap, selectionForHit, type LightHitTargets } from "./lightHitTest.js";

const targets: LightHitTargets = {
  actorIds: ["ana", "bo"],
  actorRadius: 3,
  actorXY: new Float64Array([100, 100, 106, 100]),
  bodies: [{ halfLength: 10, halfWidth: 3, heading: Math.PI / 2, id: "tram-1", x: 300, y: 300 }],
  places: [{ id: "room:market", x0: 50, x1: 200, y0: 50, y1: 150 }],
};

describe("light map hit testing", () => {
  it("picks the nearest walker within reach", () => {
    assert.deepEqual(hitTestLightMap(targets, 101, 100), { id: "ana", kind: "actor" });
    assert.deepEqual(hitTestLightMap(targets, 105, 101), { id: "bo", kind: "actor" });
  });

  it("prefers walkers over the place they stand in", () => {
    assert.equal(hitTestLightMap(targets, 103, 100)?.kind, "actor");
    assert.deepEqual(hitTestLightMap(targets, 60, 140), { id: "room:market", kind: "place" });
  });

  it("tests bodies along their heading", () => {
    // Heading pi/2 points up the screen, so the body is tall and narrow.
    assert.equal(hitTestLightMap(targets, 300, 290)?.id, "tram-1");
    assert.equal(hitTestLightMap(targets, 312, 300), undefined);
  });

  it("misses empty space", () => {
    assert.equal(hitTestLightMap(targets, 500, 500), undefined);
  });

  it("selects nodes only: a body without a node is not selectable", () => {
    assert.equal(selectionForHit({ id: "tram-1", kind: "body" }), undefined);
    assert.equal(selectionForHit({ id: "tram-1", kind: "body", nodeId: "tram-node" }), "tram-node");
    assert.equal(selectionForHit({ id: "room:market", kind: "place" }), "room:market");
    assert.equal(selectionForHit(undefined), undefined);
  });
});
