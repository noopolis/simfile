import assert from "node:assert/strict";
import { test } from "node:test";

import type { BodySpec, ServiceSpec } from "../schema/movement.js";
import { Timetable } from "./planner-timetable.js";

test("shared stop queries respect dwell, different destinations and overnight closures in either order", () => {
  const line: ServiceSpec = {
    mode: "bus", hours: { from: "23:00", to: "02:00", depot: "a" },
    stops: ["a", "b", "c"].map((id, i) => ({
      id, dwell_ticks: 2, travel_ticks: 4 + i, path: [[0, 0, 0, 0, 0], [1, 1, 0, 0, 0]]
    }))
  };
  const bus = (start: string): BodySpec => ({ at: [0, 0, 0, 0], size: [4, 2, 2], service: { line: "city", start } });
  const open = () => new Timetable({ city: line }, { first: bus("a"), second: bus("b") }, 60);
  const table = open();
  for (const tick of [0, 1, 2, 3, 5, 6, 8, 16, 11, 120, 123, 130, 1200, 119, 1380, 1441, 2]) {
    for (const end of ["b", "c"]) {
      assert.deepEqual(table.next("city", "a", end, tick), open().next("city", "a", end, tick));
      assert.deepEqual(table.last("city", "a", end, tick), open().last("city", "a", end, tick));
    }
  }
});
