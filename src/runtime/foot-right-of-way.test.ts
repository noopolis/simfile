import assert from "node:assert/strict";
import test from "node:test";
import type { FootAccount } from "./foot-traffic.js";
import { claimFootGates, openFootGates } from "./foot-right-of-way.js";

test("an intersection yields when its owner is blocked by a person waiting on another intersection", () => {
  const walker = (actor: string): FootAccount => ({
    actor,
    born: 0,
    diameter: 0.65,
    side: 1,
    hold: true,
    held: [],
    course() {
      throw new Error("no walk is being sampled");
    }
  });
  const entering = walker("last"),
    waiting = walker("front"),
    crossing = walker("middle");
  const gate = { section: "junction", direction: 1, start: 0, end: 1, exclusive: true };
  const assigned = new Map([[gate.section, waiting]]);
  waiting.yieldsTo = crossing;
  crossing.waitsFor = entering;
  assert.equal(openFootGates(entering, 1, [gate], assigned, 0, 0.1, true), true);
  assert.equal(openFootGates(entering, 1, [{ ...gate, approach: true }], assigned, 0, 0.1, true), false);
  const feeder = { ...gate, approach: true, entrance: 0.4 };
  assert.equal(openFootGates(entering, 1, [feeder], assigned, 0, 0.1, true), true);
  assert.deepEqual(claimFootGates(entering, [feeder], assigned, 0, 0.1), []);
  assert.equal(assigned.get(gate.section), waiting);
  assert.equal(openFootGates(entering, 1, [feeder], assigned, 0.4, 0.5, true), false);
  const alreadyInside = { ...feeder, passage: "stair" };
  entering.held = [{ ...gate, section: "stair" }];
  assert.equal(openFootGates(entering, 1, [alreadyInside], assigned, 0.6, 0.7, true), true);
  assert.equal(openFootGates(entering, 1, [alreadyInside], assigned, 0.399, 0.45, true), true);
  entering.held = [];
  crossing.waitsFor = undefined;
  assert.equal(openFootGates(entering, 1, [gate], assigned, 0, 0.1, true), false);
});
