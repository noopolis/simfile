import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { EventAtom } from "../schema/event-atoms.js";
import type { Simfile } from "../schema/model.js";
import { CohortMembers } from "./cohort-members.js";
import { TripStreams } from "./trip-streams.js";
import type { TransitState } from "./types.js";

// One cohort of three, one named person, and the stream each crowd event is given.
const cohort = { count: 3, policy: "p", grants: { senses: [], affordances: [] }, params: {}, anchors: { home: ["a"] }, goals: [{ at: "b" }] };
const members = new CohortMembers({ cohorts: { c: cohort } } as unknown as Pick<Simfile, "cohorts">, "seed");

const streams = (atoms: EventAtom[] = [], presence: Record<string, string> = { named: "a" }, transit = new Map<string, TransitState>(), contact = false) =>
  new TripStreams(members, atoms, ["named"], presence, transit, contact);

describe("trip streams", () => {
  it("numbers each crowd stream from 1 and returns what an undone departure took", () => {
    const s = streams();
    const undo = s.startTrip("c.0", { ends: ["x", "y"] });
    assert.deepEqual(s.slot("c.0", "instrument.answered", 7), { stream: "world", seq: 7, next: 8 });
    undo();
    s.startTrip("c.0", { ends: ["x", "y"] });
    assert.deepEqual(s.slot("c.0", "presence.left", 7), { stream: "cohort:c", seq: 1, next: 7 });
    assert.deepEqual(s.slot("named", "presence.left", 7), { stream: "world", seq: 7, next: 8 });
  });

  it("records a trip to or from a place a named person travels to or from", () => {
    const transit = new Map<string, TransitState>([["named", { agent: "named", from: "x", to: "q", arrivalTick: 9 }]]);
    const s = streams([], {}, transit);
    s.startTrip("c.0", { ends: ["q", "z"] });
    assert.equal(s.slot("c.0", "presence.left", 1).stream, "world");
    s.startTrip("c.1", { ends: ["r", "z"] });
    assert.equal(s.slot("c.1", "presence.left", 1).stream, "cohort:c");
    assert.equal(s.slot("c.1", "profile.switched", 1, "r").stream, "world", "a parked-car switch is recorded even on a crowd trip");
    s.startTrip("c.2", { ends: ["r", "z"], drives: true });
    assert.equal(s.slot("c.2", "presence.left", 1).stream, "world", "a private drive is recorded");
  });

  it("records a trip whose waypoints or goal places an atom watches, one that rides, and one that walks among named bodies", () => {
    const s = streams([{ event: "presence.arrived", target: "w" }, { event: "goal.missed", target: "mill" }]);
    s.startTrip("c.0", { ends: ["x", "y"], passed: ["w"] });
    assert.equal(s.slot("c.0", "presence.left", 1).stream, "world");
    s.startTrip("c.1", { ends: ["x", "y"], goals: ["mill"] });
    assert.equal(s.slot("c.1", "presence.left", 1).stream, "world");
    s.startTrip("c.2", { ends: ["x", "y"], rides: true });
    assert.equal(s.slot("c.2", "presence.left", 1).stream, "world");
    const touching = streams([], { named: "a" }, new Map(), true);
    touching.startTrip("c.0", { ends: ["x", "y"], walks: true });
    assert.equal(touching.slot("c.0", "presence.left", 1).stream, "world");
    touching.startTrip("c.1", { ends: ["x", "y"] });
    assert.equal(touching.slot("c.1", "presence.left", 1).stream, "cohort:c");
  });

  it("records service boardings and alightings on `world` even on an unrecorded crowd trip", () => {
    const s = streams();
    s.startTrip("c.0", { ends: ["x", "y"] });
    assert.equal(s.slot("c.0", "service.boarded", 7).stream, "world");
    assert.equal(s.slot("c.0", "service.alighted", 8).stream, "world");
    assert.equal(s.slot("c.0", "presence.left", 9).stream, "cohort:c", "other trip events stay on the cohort stream");
  });

  it("ends a trip with the tick it arrives in, so a later goal outcome is judged on its own place", () => {
    const s = streams();
    s.tick = 5;
    s.startTrip("c.0", { ends: ["x", "y"] });
    assert.equal(s.slot("c.0", "presence.arrived", 1).stream, "cohort:c");
    assert.equal(s.slot("c.0", "goal.met", 1, "y").stream, "cohort:c", "the outcome on arrival belongs to the trip");
    s.tick = 6;
    assert.equal(s.slot("c.0", "goal.missed", 1, "a").stream, "world", "a later outcome where the named person is, is recorded");
  });
});
