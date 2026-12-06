import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { CoarseEncounters } from "./coarse-encounters.js";
import { CoarseMovement } from "./coarse-movement.js";
import { FootJourney } from "./foot-journey.js";
import { NavigationWorld } from "./navigation-world.js";
import type { TransitState } from "./types.js";

describe("CoarseEncounters", () => {
  it("evaluates co-presence deterministically in sorted order and enforces pair cooldown", () => {
    const runOnce = (seed: string) => {
      const enc = new CoarseEncounters(
        seed,
        60,
        { window: "1m", place_rate: 1, link_rate: 0, cooldown: "5m", kinds: ["met", "talked"] },
        (actor) => actor === "alice" || actor === "bob"
      );
      const presence = { bob: "cafe", alice: "cafe" };
      const transit = new Map<string, TransitState>();
      const hits: { tick: number; kind: string; actors: readonly [string, string]; location: string }[] = [];
      for (let tick = 0; tick < 12; tick += 1) {
        for (const e of enc.evaluateTick(tick, presence, undefined, transit)) {
          hits.push({ tick, kind: e.kind, actors: e.actors, location: e.location });
        }
      }
      return hits;
    };

    const a = runOnce("enc-seed-1");
    const b = runOnce("enc-seed-1");
    assert.deepEqual(a, b, "identical seed produces identical encounter sequence");
    // Cooldown of 5 ticks with place_rate=1 fires at ticks 0, 5, 10.
    assert.deepEqual(a.map((h) => h.tick), [0, 5, 10]);
    for (const hit of a) {
      assert.deepEqual(hit.actors, ["alice", "bob"], "actors are sorted");
      assert.equal(hit.location, "cafe");
    }
  });

  it("emits link encounters for named-cohort pairs, applies delayed penalties, and skips cohort-cohort pair draws", () => {
    const world = new NavigationWorld({
      nodes: [[0, 0, 0, 0], [100, 0, 0, 0]],
      links: [[0, 1, "main_lane", { width: 2 }]]
    });
    world.coarseMode = true;
    const coarse = new CoarseMovement(world);
    const enc = new CoarseEncounters(
      "link-seed",
      10,
      { window: "20s", place_rate: 0, link_rate: 1, cooldown: "10m", kinds: ["delayed"] },
      (actor) => actor === "lead"
    );
    coarse.onLinkExit = (ev) => enc.onLinkExit(ev);

    const transit = new Map<string, TransitState>();
    const actors = ["lead", "crowd.0", "crowd.1"];
    for (const actor of actors) {
      const walk = new FootJourney(world, { via: [[0, 0], [1, 1]] }, false, 10, actor, "rest");
      transit.set(actor, { agent: actor, from: "a", to: "b", arrivalTick: 10, progress: 0 });
      coarse.trackWalk(walk, [actor], 0, transit, () => {});
    }

    const emitted = [];
    for (let tick = 0; tick < 4; tick += 1) {
      coarse.advance(tick, transit, () => {});
      emitted.push(...enc.evaluateTick(tick, {}, coarse, transit));
    }

    // Only pairs involving watched actor `lead` trigger pair draws (never crowd.0 + crowd.1).
    assert.equal(emitted.length, 2);
    assert.deepEqual(emitted.map((e) => e.actors), [["crowd.0", "lead"], ["crowd.1", "lead"]]);
    assert.ok(emitted.every((e) => e.kind === "encounter.delayed" && e.location === "main_lane" && (e.delayTicks ?? 0) >= 1));
    assert.ok((transit.get("lead")?.arrivalTick ?? 0) > 10, "delayed encounter extends link arrival tick");
  });

  it("emits link encounters for actors walking in opposite directions on the same undirected link", () => {
    const world = new NavigationWorld({
      nodes: [[0, 0, 0, 0], [100, 0, 0, 0]],
      links: [[0, 1, "shared_street", { width: 3 }]]
    });
    world.coarseMode = true;
    const coarse = new CoarseMovement(world);
    const enc = new CoarseEncounters(
      "opp-seed",
      10,
      { window: "20s", place_rate: 0, link_rate: 1, cooldown: "10m", kinds: ["met"] },
      (actor) => actor === "eastbound" || actor === "westbound"
    );
    coarse.onLinkExit = (ev) => enc.onLinkExit(ev);

    const transit = new Map<string, TransitState>();
    const wEast = new FootJourney(world, { via: [[0, 0], [1, 1]] }, false, 10, "eastbound", "rest");
    const wWest = new FootJourney(world, { via: [[0, 1], [1, 0]] }, false, 10, "westbound", "rest");
    transit.set("eastbound", { agent: "eastbound", from: "a", to: "b", arrivalTick: 10, progress: 0 });
    transit.set("westbound", { agent: "westbound", from: "b", to: "a", arrivalTick: 10, progress: 0 });
    coarse.trackWalk(wEast, ["eastbound"], 0, transit, () => {});
    coarse.trackWalk(wWest, ["westbound"], 0, transit, () => {});

    const emitted = [];
    for (let tick = 0; tick < 4; tick += 1) {
      coarse.advance(tick, transit, () => {});
      emitted.push(...enc.evaluateTick(tick, {}, coarse, transit));
    }
    assert.equal(emitted.length, 1);
    assert.deepEqual(emitted[0]!.actors, ["eastbound", "westbound"]);
    assert.equal(emitted[0]!.location, "shared_street");
  });
});
