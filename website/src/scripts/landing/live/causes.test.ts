import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RuntimeTraceEvent } from 'simfile/browser';
import { causeChain, causeTreeOf, clockText, describeEvent, ruleInputs } from './causes.ts';

const event = (id: number, kind: string, causes: number[], extra: Partial<RuntimeTraceEvent> = {}): RuntimeTraceEvent => ({
  event_id: `simfile:live:${id}`, kind, cause_event_ids: causes.map((c) => `simfile:live:${c}`), ...extra,
} as RuntimeTraceEvent);

const tick = event(34, 'clock.sync', [], { payload: { tick: 15, sim_time: 90 } });
const fired = event(35, 'rule.fired', [34], { actor: 'market-opens', payload: { rule: 'market-opens', variables: ['minutes'] } });
const left = event(36, 'presence.left', [35], { actor: 'ana', payload: { place: 'oak', route: 'oak-market' } });
const byId = new Map([tick, fired, left].map((e) => [e.event_id!, e]));
const names = { places: { oak: { label: 'Oak Lane' } }, rules: { 'market-opens': 'minutes above 1.5' } };

test('follows recorded cause ids back to the clock tick', () => {
  assert.deepEqual(causeChain(left, byId).map((s) => [s.event.kind, s.depth]),
    [['presence.left', 0], ['rule.fired', 1], ['clock.sync', 2]]);
});

test('stops at a cause id it has not seen, and never repeats an event', () => {
  const orphan = event(40, 'presence.arrived', [39]);
  assert.equal(causeChain(orphan, byId).length, 1);
  const loop = event(41, 'rule.fired', [41]);
  assert.equal(causeChain(loop, new Map([[loop.event_id!, loop]])).length, 1);
});

test('follows every sibling cause of a departure and marks a cause the record lacks', () => {
  const answered = event(37, 'instrument.answered', [34]);
  const planned = event(38, 'presence.left', [35, 37, 99], { actor: 'cy' });
  const all = new Map([tick, fired, left, answered, planned].map((e) => [e.event_id!, e]));
  assert.deepEqual(causeChain(planned, all).map((s) => [s.event.kind, s.depth]),
    [['presence.left', 0], ['rule.fired', 1], ['clock.sync', 2], ['instrument.answered', 1]]);
  assert.equal(causeTreeOf(planned, all).withheld, 1);
  assert.equal(causeTreeOf(planned, all, 1).children[0]!.truncated, 1);
});

test('describes events in plain words', () => {
  assert.equal(describeEvent(left, names), 'ana left Oak Lane on foot by oak-market');
  assert.equal(describeEvent({ ...left, payload: { place: 'oak' } }, names), 'ana left Oak Lane on foot');
  assert.equal(describeEvent({ ...left, kind: 'goal.met', payload: { place: 'oak' } }, names), 'ana reached Oak Lane in time for its goal');
  assert.equal(describeEvent({ ...left, kind: 'goal.late', payload: { place: 'oak', minutes_late: 2 } }, names), 'ana reached Oak Lane 2 minutes late');
  assert.equal(describeEvent({ ...left, kind: 'goal.missed', payload: { place: 'oak' } }, names), 'ana missed its goal at Oak Lane');
  assert.equal(describeEvent({ ...left, kind: 'presence.rerouted', payload: { to: 'oak' } }, names), 'ana turned toward Oak Lane on foot');
  assert.equal(describeEvent({ ...left, kind: 'instrument.answered', payload: { instrument: 'planner' } }, names), "ana followed planner's answer");
  assert.equal(describeEvent(fired, names), 'rule market-opens fired: minutes above 1.5');
  assert.equal(describeEvent(tick, names), 'tick 15 began at 01:30');
  assert.deepEqual(ruleInputs(fired, { minutes: 1.6 }), ['minutes = 1.6']);
  assert.equal(clockText(605), '10:05');
});
