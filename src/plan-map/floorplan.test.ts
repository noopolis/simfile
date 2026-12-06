import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { floorPlan, footprintSize, placeSeed, placeUse, restSpots, type FloorPlan, type PlaceUse, type Rect } from "./floorplan.js";
import type { Point } from "./geometry.js";
import { buildingFrame, framePoint, planPoint } from "./places.js";

const eps = 1e-6;
const area = (r: Rect) => (r.x1 - r.x0) * (r.y1 - r.y0);
const overlap = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
const within = (r: Rect, outer: Rect) => r.x0 >= outer.x0 - eps && r.x1 <= outer.x1 + eps && r.y0 >= outer.y0 - eps && r.y1 <= outer.y1 + eps;
const holds = (r: Rect, p: Point) => p[0] >= r.x0 - eps && p[0] <= r.x1 + eps && p[1] >= r.y0 - eps && p[1] <= r.y1 + eps;
const onEdge = (r: Rect, p: Point) => holds(r, p) && (Math.abs(p[0] - r.x0) < eps || Math.abs(p[0] - r.x1) < eps || Math.abs(p[1] - r.y0) < eps || Math.abs(p[1] - r.y1) < eps);

const uses: PlaceUse[] = ["home", "library", "works", "cafe", "building", "market", "park", "square"];
const sizes: Array<[number, number]> = [[12, 9], [24, 15], [26, 16], [10, 8], [40, 30]];
const plans = (): FloorPlan[] => uses.flatMap((use) => sizes.flatMap(([w, d]) => [1, 7, 42, placeSeed("oak")].map((seed) => floorPlan(use, w, d, seed))));

describe("floor plans", () => {
  it("reads a place's use from the map's `use` hint, never from its name", () => {
    assert.equal(placeUse("room", "home"), "home");
    assert.equal(placeUse("room", " Library "), "library");
    assert.equal(placeUse("room", "cafe"), "cafe");
    assert.equal(placeUse("room", "works"), "works");
    assert.equal(placeUse("room", "spaceport"), "building", "an unknown use is neutral");
    assert.equal(placeUse("room"), "building");
    assert.equal(placeUse("room", "market"), "building", "a room is never a market");
    assert.equal(placeUse("square", "market"), "market");
    assert.equal(placeUse("square", "park"), "park");
    assert.equal(placeUse("square"), "square");
  });

  it("draws a place named Cafe without a hint neutral, and Oak Row with use home as a home", () => {
    const cafe = floorPlan(placeUse("room"), ...footprintSize(placeUse("room"), placeSeed("cafe")), placeSeed("cafe"));
    assert.ok(cafe.rooms.every((room) => room.name === "Hall" || room.name === "Room"), "no name guessing");
    assert.equal(cafe.items.length, 0);
    const home = placeUse("room", "home");
    const oak = floorPlan(home, ...footprintSize(home, placeSeed("oak")), placeSeed("oak"));
    assert.deepEqual(oak.rooms.map((room) => room.name).sort(), ["Bath", "Bedroom", "Bedroom", "Hall", "Kitchen", "Living room"]);
    assert.ok(oak.items.some((item) => item.kind === "sofa"));
  });

  it("sizes a neutral building's plan by its footprint", () => {
    assert.equal(floorPlan("building", 12, 9, 1).rooms.length, 3);
    assert.equal(floorPlan("building", 18, 11, 1).rooms.length, 4);
    for (let seed = 0; seed < 60; seed += 1) {
      const [w, d] = footprintSize("building", seed);
      assert.ok(w >= 12 && w <= 18 && d >= 8 && d <= 11);
    }
  });

  it("keeps every room inside the footprint, with no two rooms overlapping and none left over", () => {
    for (const plan of plans()) {
      const footprint = { x0: 0, x1: plan.width, y0: 0, y1: plan.depth };
      for (const room of plan.rooms) assert.ok(within(room.rect, footprint), `${plan.use} ${room.id} lies inside its footprint`);
      for (let i = 0; i < plan.rooms.length; i += 1) {
        for (let j = i + 1; j < plan.rooms.length; j += 1) {
          assert.ok(overlap(plan.rooms[i]!.rect, plan.rooms[j]!.rect) < eps, `${plan.use}: ${plan.rooms[i]!.id} and ${plan.rooms[j]!.id} overlap`);
        }
      }
      const covered = plan.rooms.reduce((sum, room) => sum + area(room.rect), 0);
      assert.ok(Math.abs(covered - plan.width * plan.depth) < 1e-6, `${plan.use} rooms fill the footprint`);
    }
  });

  it("reaches every room of a building through its doors from the street", () => {
    for (const plan of plans().filter((candidate) => !["market", "park", "square"].includes(candidate.use))) {
      const rooms = new Map(plan.rooms.map((room) => [room.id, room]));
      for (const door of plan.doors) {
        for (const id of door.rooms) if (id !== "outside") assert.ok(onEdge(rooms.get(id)!.rect, door.at), `${plan.use} door sits in a wall of ${id}`);
      }
      const reached = new Set(["outside"]);
      for (let grew = true; grew;) {
        grew = false;
        for (const door of plan.doors) {
          const [a, b] = door.rooms;
          if (reached.has(a) !== reached.has(b)) {
            reached.add(a);
            reached.add(b);
            grew = true;
          }
        }
      }
      for (const room of plan.rooms) assert.ok(reached.has(room.id), `${plan.use} ${plan.width}x${plan.depth}: ${room.id} is reachable`);
      assert.ok(plan.doors.some((door) => door.rooms[0] === "outside" && door.at[1] === 0), "the entrance is in the front wall");
    }
  });

  it("keeps furniture inside its room, apart, and clear of the paths across open ground", () => {
    for (const plan of plans()) {
      const rooms = new Map(plan.rooms.map((room) => [room.id, room]));
      const solid = plan.items.filter((item) => item.kind !== "lawn");
      for (const item of plan.items) assert.ok(within(item.rect, rooms.get(item.room)!.rect), `${plan.use} ${item.kind} stays in ${item.room}`);
      for (let i = 0; i < solid.length; i += 1) {
        for (let j = i + 1; j < solid.length; j += 1) assert.ok(overlap(solid[i]!.rect, solid[j]!.rect) < eps, `${plan.use} furniture overlaps`);
      }
    }
    const market = floorPlan("market", 60, 36, 3, [{ a: [30, 0], b: [30, 36] }]);
    assert.ok(market.items.length > 20, "a market has rows of stalls");
    assert.ok(market.items.every((item) => item.rect.x1 < 30 - 1.5 || item.rect.x0 > 30 + 1.5), "stalls keep the walk through the market clear");
    const park = floorPlan("park", 40, 30, 3);
    assert.ok(park.items.some((item) => item.kind === "tree") && park.items.some((item) => item.kind === "lawn"));
  });

  it("stands occupants in the room kept for them, clear of furniture", () => {
    for (const plan of plans()) {
      const room = plan.rooms.find((candidate) => candidate.id === plan.rest)!;
      const spots = restSpots(plan, 6);
      assert.equal(spots.length, 6);
      for (const spot of spots) {
        assert.ok(holds(room.rect, spot), `${plan.use} occupant stands in ${room.id}`);
        assert.ok(!plan.items.some((item) => item.kind !== "lawn" && holds(item.rect, spot)), `${plan.use} occupant is not on furniture`);
      }
    }
    assert.equal(floorPlan("home", 12, 9, 1).rest, "living");
    assert.equal(floorPlan("library", 24, 15, 1).rest, "reading");
    assert.equal(floorPlan("works", 26, 16, 1).rest, "office");
  });

  it("draws the same plan for the same place every time", () => {
    assert.deepEqual(floorPlan("home", 12, 9, placeSeed("oak")), floorPlan("home", 12, 9, placeSeed("oak")));
    assert.deepEqual(plans(), plans());
  });

  it("puts a building's entrance on the side facing its door and maps plan points to the map and back", () => {
    const box = { angle: 0.3, cx: 50, cy: 40, halfH: 4.5, halfW: 6 };
    const door: Point = [50 - Math.sin(0.3) * 9, 40 + Math.cos(0.3) * 9];
    const frame = buildingFrame(box, door);
    assert.equal(frame.width, 12);
    const entrance = framePoint(frame, [6, 0]);
    assert.ok(Math.hypot(entrance[0] - door[0], entrance[1] - door[1]) < 4.6, "the middle of the front wall faces the door");
    for (const p of [[0, 0], [12, 9], [3.3, 7.1]] as Point[]) {
      const back = planPoint(frame, framePoint(frame, p));
      assert.ok(Math.abs(back[0] - p[0]) < 1e-9 && Math.abs(back[1] - p[1]) < 1e-9);
    }
  });
});
