import assert from "node:assert/strict";
import test from "node:test";

import { queryFirstTickReceipt } from "./productionTopologyPorts.js";

test("a failing world clock read repeats until the first tick completes", async () => {
  let calls = 0;
  const receipt = await queryFirstTickReceipt(async () => {
    calls += 1;
    if (calls < 3) throw new Error("Target world clock query failed");
    return { completed_tick: 1 };
  }, new AbortController().signal, 1);
  assert.deepEqual(receipt, { completed_tick: 1 });
  assert.equal(calls, 3);
});

test("the world clock read gives up with its last error after its attempts", async () => {
  let calls = 0;
  await assert.rejects(queryFirstTickReceipt(async () => {
    calls += 1;
    throw new Error("Target world clock query failed");
  }, new AbortController().signal, 0), /Target world clock query failed/u);
  assert.equal(calls, 40);
});

test("an aborted run stops the world clock read at once", async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  await assert.rejects(queryFirstTickReceipt(async () => {
    calls += 1;
    throw new Error("Target world clock query failed");
  }, controller.signal, 1));
  assert.equal(calls, 1);
});
