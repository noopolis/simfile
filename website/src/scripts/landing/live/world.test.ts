import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BrowserWorldSession } from 'simfile/browser';
import { LiveWorld } from './world.ts';

const session = (ticks: number): BrowserWorldSession => {
  let n = 0;
  return {
    get done() { return n >= ticks; },
    seed: 'seed',
    step() {
      const tick = n++;
      return { sample: { occupancy: {}, transit: [], sim_time: tick, tick, variables: {} }, events: [{ event_id: `e${tick}`, kind: 'x' }] };
    },
  } as unknown as BrowserWorldSession;
};
const geometry = { agents: [], starts: {} } as never;

test('keeps only the latest frames and events however long the session runs', () => {
  const world = new LiveWorld(() => session(1000), '', geometry, 1000, {}, 8);
  for (let t = 0; t < 1000; t++) world.frame(t);
  assert.equal(world.frames.length, 8);
  assert.equal(world.byId.size, 8);
  assert.equal(world.first, 992);
  assert.equal(world.dropped, true);
  assert.equal(world.stepped, 1000);
});

test('scrubs back over the retained window and says what was dropped', () => {
  const world = new LiveWorld(() => session(40), '', geometry, 40, {}, 10);
  for (let t = 0; t < 40; t++) world.frame(t);
  assert.equal(world.frameAt(30)?.sample.tick, 30);
  assert.equal(world.frameAt(29), undefined);
  assert.equal(world.frame(3).sample.tick, 30, 'a dropped tick shows the first retained frame');
  assert.equal(world.byId.has('e5'), false);
  assert.equal(world.byId.has('e35'), true);
});

test('keeps everything when the cap is not reached, and starts clean on reset', () => {
  const world = new LiveWorld(() => session(5), '', geometry, 5);
  for (let t = 0; t < 5; t++) world.frame(t);
  assert.equal(world.dropped, false);
  assert.equal(world.frames.length, 5);
  world.reset();
  assert.equal(world.frames.length, 0);
  assert.equal(world.first, 0);
});
