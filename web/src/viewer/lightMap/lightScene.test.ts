import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { ViewerContractTrace } from "../types.js";
import { buildViewerWorld } from "../worldModel.js";
import {
  buildLightStaticScene,
  hasLightMapContent,
  initialsOf,
  placeLightFrame,
  placeSlots,
  shortName,
  type LightWorldInput,
} from "./lightScene.js";

const trace = (): ViewerContractTrace => ({
  agents: [
    { id: "ana", label: "ana", scope: "agent:ana" },
    { id: "bo", label: "bo", scope: "agent:bo" },
    { id: "cy", label: "Cy Rowe", scope: "agent:cy" },
  ],
  corridors: [{ from_room: "oak", id: "oak-market", path: [{ x: -2, y: 0 }, { x: 2, y: 0 }], to_room: "market" }],
  ledger_facts: [],
  presence: [
    { actor: "ana", room: "oak", tick: 0, type: "presence.arrived" },
    { actor: "bo", room: "oak", tick: 0, type: "presence.arrived" },
    { actor: "cy", room: "oak", tick: 0, type: "presence.arrived" },
    { actor: "cy", arrived_at: 10, from_room: "oak", path_id: "oak-market", started_at: 2, tick: 2, to_room: "market", type: "presence.in_transit" },
    { actor: "cy", room: "market", tick: 10, type: "presence.arrived" },
  ],
  rooms: [
    { id: "oak", kind: "room", label: "Oak Lane", members: ["ana", "bo", "cy"], scene: [-2, 0, 0], scale: [1.4, 0.9], scope: "room:oak" },
    { id: "market", kind: "square", label: "Market", members: [], scene: [2, 0, 0], scale: [1.4, 0.9], scope: "room:market" },
  ],
  run_id: "light-scene",
  run_name: "light-scene",
  signals: [],
  spatial_samples: [
    { occupancy: { market: [], oak: ["ana", "bo", "cy"] }, objects: [{ id: "tram-1", position: [-3, 1], velocity: [0, 0] }], tick: 0, transit: [] },
    { occupancy: { market: [], oak: ["ana", "bo"] }, objects: [{ id: "tram-1", position: [-1, 1], velocity: [1, 0] }], tick: 4, transit: [{ agent: "cy", from_room: "oak", path_id: "oak-market", ticks_remaining: 6, to_room: "market" }] },
    { occupancy: { market: ["cy"], oak: ["ana", "bo"] }, objects: [{ id: "tram-1", position: [3, 1], velocity: [0, 0] }], tick: 10, transit: [] },
  ],
  tick_duration_ms: 1000,
  version: "viewer.trace.v1",
});

const input = (): LightWorldInput => {
  const world = buildViewerWorld(trace());
  return {
    nodes: world.nodes,
    presenceByAgent: world.presenceByAgent,
    roomPaths: world.roomPaths,
    roomScale: 1,
    rooms: world.roomGeometries,
    spatialSamples: world.spatialSamples,
    tickDurationMs: world.tickDurationMs,
  };
};

describe("light map scene", () => {
  it("reads names and initials from labels and scoped ids", () => {
    assert.equal(shortName("object:analyst"), "analyst");
    assert.equal(initialsOf("ana"), "AN");
    assert.equal(initialsOf("Cy Rowe"), "CR");
    assert.equal(initialsOf("::"), "?");
  });

  it("builds places, streets and bounds that hold every sampled object", () => {
    const scene = buildLightStaticScene(input());
    assert.deepEqual(scene.places.map((place) => [place.id, place.label, place.square]), [
      ["oak", "Oak Lane", false],
      ["market", "Market", true],
    ]);
    assert.equal(scene.streets.length, 1);
    assert.ok(scene.bounds.minX <= -3 && scene.bounds.maxX >= 3 && scene.bounds.maxY >= 1);
  });

  it("seats resting walkers on stable slots inside their place", () => {
    const world = input();
    const scene = buildLightStaticScene(world);
    const frame = placeLightFrame(world, scene, 0);
    const oak = scene.places.find((place) => place.id === "oak")!;
    assert.equal(frame.occupancy.get("oak"), 3);
    for (const actor of frame.actors) {
      assert.equal(actor.moving, false);
      assert.equal(actor.placeId, "oak");
      assert.ok(Math.abs(actor.x - oak.x) < oak.halfW && Math.abs(actor.y - oak.y) < oak.halfH);
    }
    const again = placeLightFrame(world, scene, 0);
    assert.deepEqual(again.actors, frame.actors);
  });

  it("moves a walker along its street while in transit and counts the tick's occupancy", () => {
    const world = input();
    const scene = buildLightStaticScene(world);
    const frame = placeLightFrame(world, scene, 6);
    const cy = frame.actors.find((actor) => actor.id === "cy")!;
    assert.equal(cy.moving, true);
    assert.equal(cy.placeId, undefined);
    assert.ok(cy.x > -2 && cy.x < 2);
    assert.equal(frame.occupancy.get("oak"), 2);
    const arrived = placeLightFrame(world, scene, 10);
    assert.equal(arrived.actors.find((actor) => actor.id === "cy")?.placeId, "market");
    assert.equal(arrived.occupancy.get("market"), 1);
  });

  it("places bodies from sampled objects with a heading from their velocity", () => {
    const world = input();
    const scene = buildLightStaticScene(world);
    const [body] = placeLightFrame(world, scene, 4).bodies;
    assert.equal(body?.id, "tram-1");
    assert.equal(body?.nodeId, undefined);
    assert.deepEqual([body?.x, body?.y], [-1, 1]);
    assert.equal(body?.heading, 0);
  });

  it("lays out distinct slots inside the place, centred on full rows", () => {
    const place = { halfH: 1, halfW: 2, id: "p", label: "p", square: false, x: 5, y: -1 };
    assert.deepEqual(placeSlots(place, 0), []);
    const slots = placeSlots(place, 6);
    assert.equal(new Set(slots.map(([x, y]) => `${x},${y}`)).size, 6);
    for (const [x, y] of slots) assert.ok(Math.abs(x - 5) < 2 && Math.abs(y + 1) < 1);
    const meanX = slots.reduce((sum, [x]) => sum + x, 0) / slots.length;
    assert.ok(Math.abs(meanX - 5) < 1e-9);
  });

  it("knows when a world has nothing to map", () => {
    assert.equal(hasLightMapContent({ roomPaths: [], rooms: [], spatialSamples: [] }), false);
    assert.equal(hasLightMapContent(input()), true);
  });
});
