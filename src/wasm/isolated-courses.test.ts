import assert from "node:assert/strict";
import { test } from "node:test";
import "./register-embedded.js";
import { WasmClearanceBridge, type WasmActiveBodyEntry } from "./clearance-bridge.js";
import { advanceIsolated, isolatedCourses } from "./isolated-courses.js";

function entry(i: number): WasmActiveBodyEntry {
  const x = i * 100;
  return {
    body: { id: String(i), size: [4, 2, 2], at: [x, 0, 0, 0], trail: [[x, 0, 0, 0]], place: "start", waiting: false, yieldPriority: 1 },
    canDrive: true,
    trip: {
      path: [[0, x, 0, 0, 0], [0.1, x, 0, 0, 0], [0.32, x + 5, 0, 1, 0.4], [1, x, 0, 20, -1]],
      motion: [0], progressSteps: 0, totalSteps: 40 + i, stopAt: i % 2 ? i * 3.25 : undefined,
      hasReportMap: i % 3 === 0, reportProgress: p => p * 0.8
    }
  };
}

test("isolated courses match the full sweep and intersecting routes and parked bodies stay in it", () => {
  const bridge = WasmClearanceBridge.create(48)!;
  const fleet = () => Array.from({ length: 10 }, (_, i) => entry(i));
  const baseline = fleet(), actual = fleet();
  bridge.stepBodies(baseline, [], 48);
  const { isolated, shared } = isolatedCourses(actual, [], 48);
  assert.equal(isolated.length, 10);
  assert.equal(shared.length, 0);
  for (const body of isolated) advanceIsolated(body, 48);
  assert.deepEqual(JSON.parse(JSON.stringify(actual)), JSON.parse(JSON.stringify(baseline)));
  const traffic = fleet();
  traffic[4]!.body.at = [310, 0, 0, 0];
  const parked = entry(9).body;
  parked.at = [905, 0, 1, 0];
  assert.deepEqual(isolatedCourses(traffic, [parked], 48).shared.map(e => e.body.id), ["3", "4", "9"]);
});

test("later crossings do not block isolated travel, but the next yield forecast still counts", () => {
  const fleet = Array.from({ length: 10 }, (_, i) => entry(i));
  const lead = fleet[0]!;
  lead.trip.path.splice(0, 4, [0, 0, 0, 0, 0], [1, 150, 0, 0, 0]);
  const active = [{ ...lead, trip: { ...lead.trip, totalSteps: 150 } }, ...fleet.slice(1)];
  assert.equal(isolatedCourses(active, [], 48).isolated.length, 10);
  assert.deepEqual(isolatedCourses(active, [], 84).shared.map(e => e.body.id), ["0", "1"]);
});
