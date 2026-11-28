import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { QueuedWorldAct } from "../runtime/types.js";
import { createBrowserWorld } from "./browserWorld.js";
import { WALK_SOURCE, walkAct } from "./browserWorld.test-helper.js";

const open = (ticks = 6) => createBrowserWorld(WALK_SOURCE, { runId: "acts", ticks });

describe("browser world acts use the native world.act rules", () => {
  it("applies an authorized act on its tick and mints the native agentic event", () => {
    const step = open().step([walkAct({ act_id: "set", value: 4 })]);
    assert.equal(step.sample.variables.signal, 4);
    assert.equal(step.sample.variables.pressure, Number((4 + step.sample.variables.drift!).toFixed(6)));
    const minted = step.events.find((event) => event.kind === "world.act");
    assert.deepEqual(step.actResults, [{ accepted: true, act_id: "set", apply_tick: 0, event_id: minted?.event_id }]);
    assert.equal(minted?.provenance, "agentic");
    assert.equal(minted?.actor, "ada");
    assert.equal(minted?.principal_id, "agent:ada");
    assert.deepEqual(minted?.payload, {
      sim_time: 0, provenance: "agentic", actor: "ada", target: "signal", scope: "global", act_id: "set", action: "variable:set", value: 4
    });
  });

  it("refuses with the native codes and never clamps or writes a refused value", () => {
    const step = open().step([
      walkAct({ act_id: "ghost", variable: "nope" }),
      walkAct({ act_id: "impostor", actor: "bo", principal_id: "agent:bo" }),
      walkAct({ act_id: "unfed", variable: "drift", value: 0.1 }),
      walkAct({ act_id: "derived", variable: "pressure", value: 1 }),
      walkAct({ act_id: "nan", value: Number.NaN }),
      walkAct({ act_id: "high", value: 10.5 }),
      walkAct({ act_id: "low", value: -1 }),
      walkAct({ act_id: "late", at_tick: 6 })
    ]);
    assert.deepEqual(step.actResults.map((result) => [result.act_id, result.accepted, result.code]), [
      ["ghost", false, "unknown_variable"],
      ["impostor", false, "not_authorized"],
      ["unfed", false, "not_authorized"],
      ["derived", false, "not_authorized"],
      ["nan", false, "not_finite"],
      ["high", false, "out_of_range"],
      ["low", false, "out_of_range"],
      ["late", false, "run_closed"]
    ]);
    assert.equal(step.sample.variables.signal, 0);
    assert.equal(step.events.some((event) => event.kind === "world.act"), false);
  });

  it("keeps act ids idempotent across ticks, whatever the first outcome was", () => {
    const session = open();
    const first = session.step([walkAct({ act_id: "once", value: 3 }), walkAct({ act_id: "refused", value: 99 })]);
    assert.deepEqual(first.actResults.map((result) => result.code), [undefined, "out_of_range"]);

    session.step();
    const retry = session.step([walkAct({ at_tick: 2, act_id: "once", value: 7 }), walkAct({ at_tick: 2, act_id: "refused", value: 5 })]);
    assert.deepEqual(retry.actResults, [
      { accepted: false, act_id: "once", code: "duplicate" },
      { accepted: false, act_id: "refused", code: "duplicate" }
    ]);
    assert.equal(retry.sample.variables.signal, 3);
    assert.equal(retry.events.some((event) => event.kind === "world.act"), false);
  });

  it("queues a future act, applies it on its own tick, and keeps its retry a duplicate", () => {
    const session = open();
    const queued = session.step([walkAct({ at_tick: 2, act_id: "later", value: 6 })]);
    assert.deepEqual(queued.actResults, [{ accepted: true, act_id: "later", apply_tick: 2 }]);
    assert.equal(queued.sample.variables.signal, 0);

    const between = session.step([walkAct({ at_tick: 1, act_id: "later", value: 1 })]);
    assert.deepEqual(between.actResults, [{ accepted: false, act_id: "later", code: "duplicate" }]);
    assert.equal(between.sample.variables.signal, 0);

    const applied = session.step();
    assert.equal(applied.sample.variables.signal, 6);
    const minted = applied.events.filter((event) => event.kind === "world.act");
    assert.equal(minted.length, 1);
    assert.equal((minted[0]?.payload as { act_id: string }).act_id, "later");
    assert.deepEqual(applied.actResults, []);
  });

  it("refuses an act addressed to a tick that is already sealed", () => {
    const session = open();
    session.step();
    session.step();
    const stale = session.step([walkAct({ at_tick: 0, act_id: "stale", value: 4 })]);
    assert.deepEqual(stale.actResults, [{ accepted: false, act_id: "stale", code: "run_closed" }]);
    assert.equal(stale.sample.variables.signal, 0);
  });

  it("lets the last accepted write on a shared tick win, as native does", () => {
    const step = open().step([walkAct({ act_id: "a", value: 2 }), walkAct({ act_id: "b", value: 8 })]);
    assert.equal(step.sample.variables.signal, 8);
    assert.equal(step.events.filter((event) => event.kind === "world.act").length, 2);
  });

  it("throws on a malformed act without registering any act or advancing the tick", () => {
    const session = open();
    const malformed: unknown[] = [
      { ...walkAct({ act_id: "bad" }), value: "4" },
      { ...walkAct({ act_id: "bad" }), action: "variable:add" },
      { ...walkAct({ act_id: "bad" }), at_tick: -1 },
      { ...walkAct({ act_id: "bad" }), act_id: "" },
      { ...walkAct({ act_id: "bad" }), principal_id: "" },
      { ...walkAct({ act_id: "bad" }), cause_event_ids: [""] }
    ];
    for (const act of malformed) {
      assert.throws(() => session.step([walkAct({ act_id: "good" }), act as QueuedWorldAct]), /world\.act/);
      assert.equal(session.tick, 0);
    }
    assert.throws(() => session.step("acts" as unknown as QueuedWorldAct[]), /must be an array/);
    const step = session.step([walkAct({ act_id: "good" }), walkAct({ act_id: "bad" })]);
    assert.deepEqual(step.actResults.map((result) => result.accepted), [true, true]);
    assert.equal(step.sample.tick, 0);
  });

  it("returns act result copies that cannot rewrite the session ledger", () => {
    const session = open();
    const queued = session.step([walkAct({ at_tick: 1, act_id: "later", value: 6 })]);
    queued.actResults[0]!.accepted = false;
    assert.equal(session.step().sample.variables.signal, 6);
  });
});
