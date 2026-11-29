import assert from "node:assert/strict";
import test from "node:test";

import { createViewerLiveSession, type LiveSessionTimer, type ViewerLiveActResult, type WorldMapRendererFrame } from "./index.js";

interface FakeStep { readonly tick: number; readonly actResults: readonly ViewerLiveActResult[] }

const fakeSession = (ticks: number, navigation = true) => {
  const calls: { acts: unknown[]; navigation: unknown[] } = { acts: [], navigation: [] };
  const session = {
    runId: "run-1", tick: 0, ticks, get done(): boolean { return this.tick >= ticks; },
    step(acts: readonly { act_id: string; at_tick: number }[] = []): FakeStep {
      calls.acts.push(...acts);
      const tick = this.tick++;
      return { tick, actResults: acts.map((act) => ({ accepted: true, act_id: act.act_id, apply_tick: act.at_tick })) };
    },
    ...(navigation ? { scheduleNavigation(changes: readonly unknown[]) { calls.navigation.push(...changes); return ["street/1"]; } } : {}),
  };
  return { session, calls };
};

const frameOf = (step: FakeStep): WorldMapRendererFrame => ({
  nodes: [], onSelect: () => {}, selectedNodeId: "", spatialSamples: [], tick: step.tick, tickDurationMs: 100,
});

const manualTimer = () => {
  let callback: (() => void) | undefined;
  const timer: LiveSessionTimer = { start: (cb) => (callback = cb, 1), stop: () => { callback = undefined; } };
  return { timer, fire: () => callback?.(), get running() { return !!callback; } };
};

test("a live channel steps, plays and pauses, and publishes each new frame", () => {
  const { session } = fakeSession(3);
  const clock = manualTimer();
  const live = createViewerLiveSession({ session, toFrame: frameOf, intervalMs: 50, timer: clock.timer });
  const ticks: number[] = [];
  const unsubscribe = live.subscribe((frame) => ticks.push(frame.tick));
  assert.equal(live.state, "paused");
  live.step();
  assert.deepEqual(ticks, [0]);
  live.play();
  assert.equal(live.state, "playing");
  live.step();
  assert.deepEqual(ticks, [0], "a manual step is ignored while playing");
  clock.fire();
  live.pause();
  assert.equal(clock.running, false);
  assert.deepEqual(ticks, [0, 1]);
  live.play();
  clock.fire();
  assert.equal(live.state, "done");
  assert.equal(clock.running, false, "the timer stops at the end of the run");
  unsubscribe();
  live.step();
  assert.deepEqual(ticks, [0, 1, 2]);
});

test("acts land on the next stepped tick and navigation changes carry the current tick", async () => {
  const { session, calls } = fakeSession(2);
  const live = createViewerLiveSession({ session, toFrame: frameOf, intervalMs: 50, timer: manualTimer().timer });
  const act = { act_id: "a1", action: "variable:set" as const, variable: "v", value: 1, actor: "viewer", principal_id: "viewer" };
  const results = live.submitActs([act]);
  live.step();
  assert.deepEqual(await results, [{ accepted: true, act_id: "a1", apply_tick: 0 }]);
  assert.deepEqual(calls.acts, [{ ...act, at_tick: 0 }]);
  assert.deepEqual(await live.scheduleNavigation?.([{ section: "street/1", closed: true }]), ["street/1"]);
  assert.deepEqual(calls.navigation, [{ section: "street/1", closed: true, tick: 1 }]);
  live.step();
  assert.deepEqual(await live.submitActs([{ ...act, act_id: "late" }]), [{ accepted: false, act_id: "late", code: "run_closed" }]);
});

test("a session without navigation exposes no navigation hook", () => {
  const live = createViewerLiveSession({ session: fakeSession(1, false).session, toFrame: frameOf, intervalMs: 50, timer: manualTimer().timer });
  assert.equal(live.scheduleNavigation, undefined);
});
