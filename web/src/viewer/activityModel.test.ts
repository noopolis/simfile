import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { TimelineEvent } from "../store/timeline.js";
import {
  activityBuckets,
  bucketIndexAt,
  causeBranches,
  latestActivityIndex,
  timelineActivity,
  timelineEventTicks,
} from "./activityModel.js";

const event = (t: number, type: string, payload: unknown = {}, causes: string[] = [], authority = "world"): TimelineEvent => ({
  authority, causes, eventId: `e${t}`, payload, recordedAt: "1970-01-01T00:00:00.000Z", seq: t, streamId: "world",
  subjects: [], t, type, viewClass: "other" as TimelineEvent["viewClass"],
});

describe("activity strip model", () => {
  it("keeps one bar per tick, empty ticks included, and splits agent decisions out", () => {
    const buckets = activityBuckets([{ agentic: false, tick: 0 }, { agentic: true, tick: 0 }, { agentic: false, tick: 3 }], 0, 4);
    assert.deepEqual(buckets.map((bucket) => [bucket.fromTick, bucket.total, bucket.agentic]), [[0, 2, 1], [1, 0, 0], [2, 0, 0], [3, 1, 0], [4, 0, 0]]);
  });

  it("groups ticks into wider bars for long records", () => {
    const buckets = activityBuckets([{ agentic: false, tick: 250 }], 0, 299, 100);
    assert.equal(buckets.length, 100);
    assert.deepEqual([buckets[83]!.fromTick, buckets[83]!.toTick, buckets[83]!.total], [249, 251, 1]);
    assert.equal(bucketIndexAt(buckets, 250.5), 83);
    assert.equal(bucketIndexAt(buckets, 1000), 99);
    assert.equal(bucketIndexAt([], 3), -1);
  });

  it("places run events on the world clock and leaves clock marks out of activity", () => {
    const events = [
      event(0, "clock.sync", { tick: 0 }),
      event(1, "presence.arrived"),
      event(2, "clock.sync", { tick: 1 }),
      event(3, "rule.fired"),
      event(4, "turn.output", {}, [], "daimon"),
    ];
    assert.deepEqual(timelineEventTicks(events), [0, 0, 1, 1, 1]);
    assert.deepEqual(timelineActivity(events), [{ agentic: false, tick: 0 }, { agentic: false, tick: 1 }, { agentic: true, tick: 1 }]);
    assert.equal(latestActivityIndex(events.map((item) => item.type), 2), 1);
    assert.equal(latestActivityIndex(["clock.sync"], 0), -1);
  });

  it("follows only recorded causes, without loops", () => {
    const left = event(5, "presence.left", {}, ["e3"]);
    const fired = event(3, "rule.fired", {}, ["e0", "missing"]);
    const clock = event(0, "clock.sync", {}, ["e5"]);
    const byId = new Map([["e5", left], ["e3", fired], ["e0", clock]]);
    const { branches } = causeBranches("e5", byId, (item, id) => ({ id, type: item.type }));
    assert.deepEqual(branches.map((branch) => branch.link.type), ["rule.fired"]);
    assert.deepEqual(branches[0]!.children.map((branch) => branch.link.type), ["clock.sync"]);
    assert.equal(branches[0]!.note, "1 cause not in the record");
  });

  it("shows every sibling cause of a planner-assisted departure and marks what it cannot show", () => {
    const left = event(9, "presence.left", {}, ["e2", "e4", "e6", "gone"]);
    const byId = new Map([["e9", left], ["e2", event(2, "rule.fired")], ["e4", event(4, "instrument.answered", {}, ["e1"])], ["e1", event(1, "instrument.published")], ["e6", event(6, "clock.sync")]]);
    const forest = causeBranches("e9", byId, (item, id) => ({ id, type: item.type }));
    assert.deepEqual(forest.branches.map((branch) => branch.link.type), ["rule.fired", "instrument.answered", "clock.sync"]);
    assert.deepEqual(forest.branches[1]!.children.map((branch) => branch.link.type), ["instrument.published"]);
    assert.equal(forest.note, "1 cause not in the record");
    const cut = causeBranches("e9", byId, (item, id) => ({ id, type: item.type }), { maxDepth: 1 });
    assert.equal(cut.branches[1]!.note, "1 more cause not followed");
  });
});
