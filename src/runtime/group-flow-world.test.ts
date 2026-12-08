import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { pedestrianLink } from "./group-flow-world.js";

describe("pedestrian links", () => {
  it("keeps walks and crossings and leaves roads, cycles and rails", () => {
    assert.equal(pedestrianLink([0, 1, { classes: ["w", "x"] }]), true);
    assert.equal(pedestrianLink([0, 1, "walk/side", { lanes: 1 }]), true);
    assert.equal(pedestrianLink([0, 1]), true);
    assert.equal(pedestrianLink([0, 1, "road/street", { classes: ["r", "s"] }]), false);
    assert.equal(pedestrianLink([0, 1, { classes: ["b"] }]), false);
    assert.equal(pedestrianLink([0, 1, { classes: ["t"] }]), false);
  });
});
