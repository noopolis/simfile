import assert from "node:assert/strict";
import test from "node:test";
import type { BodyPose, NavigationSpec } from "../schema/movement.js";
import { formationRows } from "./foot-formation.js";
import { FootJourney } from "./foot-journey.js";
import { NavigationWorld } from "./navigation-world.js";
import { parseSimfileSource } from "../schema/parse.js";
import { runSimfileTrace } from "./trace-run.js";
import type { QueuedGoAct } from "./types.js";

test("row partitions from pairs through six walkers", () => {
  const matrix = [
    ["11", "2", "2", "2"], ["111", "21", "3", "3"], ["1111", "22", "31", "4"],
    ["11111", "221", "32", "32"], ["111111", "222", "33", "33"]
  ];
  matrix.forEach((row, i) => row.forEach((expected, j) =>
    assert.deepEqual(formationRows(i + 2, j + 1), [...expected].map(Number))));
});

function simulate(k: number, lanes: number[], stranger = false, stagger = false) {
  const nodes: BodyPose[] = Array.from({length: lanes.length + 1}, (_, i) => [i * 20, lanes.slice(0, i).filter(n => n === 1).length * 0.5, 0, 0]);
  const links: NavigationSpec["links"] = [];
  lanes.forEach((n, i) => {
    const options = n === 4 ? { width: 5 } : { lanes: n };
    links.push([i, i + 1, options], [i + 1, i, options]);
  });
  const world = new NavigationWorld({ nodes, links, foot_spacing: 1 });
  const ids = Array.from({ length: k }, (_, i) => String(i));
  const walks: FootJourney[] = [], arrivals: number[] = [], frames: BodyPose[][] = [];
  function join(id: string, reverse = false) {
    const via = nodes.map((_, i): [number, number] => [i / lanes.length, reverse ? lanes.length - i : i]);
    walks.push(new FootJourney(world, { via }, false, 10 * lanes.length, id, "release", undefined, undefined,
      reverse ? undefined : ids.filter(other => other !== id)));
  }
  ids.slice(0, stagger ? 1 : k).forEach(id => join(id));
  if (stranger) join("visitor", true);
  for (let tick = 1; tick <= 90; tick++) {
    if (stagger && tick === 2) join(ids[1]);
    world.feet!.begin(tick);
    const poses = walks.map(w => w.done ? undefined : w.advance(48));
    for (let slice = 1; slice < 48; slice++) {
      const points = poses.flatMap(interval => {
        if (!interval || slice > interval.used) return [];
        const p = interval.pose;
        if (!p?.trail || !p.trailTimes) return p?.at ? [p.at] : [];
        const t = slice / 48, times = p.trailTimes, j = times.findIndex(v => v >= t);
        if (j <= 0) return [];
        const a = p.trail[j - 1], b = p.trail[j], f = (t - times[j - 1]) / (times[j] - times[j - 1]);
        return [a.map((v, i) => v + f * (b[i] - v))];
      });
      for (const [i, a] of points.entries()) for (const b of points.slice(i + 1))
        assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) >= 1 - 1e-7, "overlap at tick " + tick);
    }
    walks.forEach((walk, i) => {
      if (walk.done) arrivals[i] ??= tick;
    });
    const frame = walks.flatMap(w => !w.done && w.pose.at ? [w.pose.at] : []);

    for (const [i, a] of frame.entries()) for (const b of frame.slice(i + 1))
      assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) >= 1 - 1e-7);
    if (frame.length === walks.length && walks.length >= k) frames.push(frame);
    if (walks.every(w => w.done)) break;
  }
  assert.equal(arrivals.filter(Boolean).length, walks.length);
  return { frames, arrivals };
}
const abreast = ([a, b]: BodyPose[]) => Math.abs(a[2] - b[2]) >= 1 && Math.abs(a[0] - b[0]) < 0.7;
const file = (row: BodyPose[]) => row.every(p => Math.abs(p[2]) < 0.05);
const byFront = (row: BodyPose[]) => row.slice().sort((a, b) => b[0] - a[0]);

test("a pair folds through a gate and fans back out", () => {
  const { frames, arrivals } = simulate(2, [3, 1, 3]);
  assert.ok(frames.some(row => row[0][0] < 14 && abreast(row)));
  assert.ok(frames.some(row => row.every(p => p[0] > 20 && p[0] < 40) && file(row)));
  assert.ok(frames.some(row => row[0][0] > 45 && abreast(row)));
  assert.ok(Math.abs(arrivals[0] - arrivals[1]) <= 1);
});

test("trio tucks the middle walker, passes a stranger two then one, and reforms", () => {
  const { frames } = simulate(3, [3, 3], true);
  function arc(row: BodyPose[]) {
    const [a, b, c] = row.slice(0, 3).sort((a, b) => a[2] - b[2]);
    const lag = (a[0] + c[0]) / 2 - b[0];
    return b[2] - a[2] >= 1 && c[2] - b[2] >= 1 && lag > 0.1 && lag < 0.5;
  }
  assert.ok(frames.some(row => row[3][0] > 22 && arc(row)));
  assert.ok(frames.some(row => {
    const [a, b, c] = byFront(row.slice(0, 3));
    return Math.abs(row[3][0] - a[0]) < 3 && abreast([a, b]) && b[0] - c[0] > 0.6 &&
      c[2] > Math.min(a[2], b[2]) && c[2] < Math.max(a[2], b[2]) && a[2] + b[2] > 0.3;
  }));
  assert.ok(frames.some(row => row[3][0] < 12 && arc(row)));
});

test("quartet walks in pairs, three plus one, single file and four on a plaza", () => {
  const rows = simulate(4, [2, 3, 1, 1, 4, 4]).frames.map(byFront);
  assert.ok(rows.some(r => r[0][0] < 18 && abreast(r) && abreast(r.slice(2)) && r[1][0] - r[2][0] > 0.9));
  assert.ok(rows.some(r => r[0][0] < 34 && r[3][0] > 20 && r[0][0] - r[2][0] < 0.6 && r[2][0] - r[3][0] > 0.9));
  assert.ok(rows.some(r => r[0][0] < 80 && r[3][0] > 40 && file(r)));
  assert.ok(rows.some(r => r[3][0] > 82 && r[0][0] - r[3][0] < 0.7 && new Set(r.map(p => p[2])).size === 4));
});

test("a staggered leader clears the gate before slowing for the follower", () => {
  const { frames, arrivals } = simulate(2, [1, 3], false, true);
  assert.ok(frames.filter(row => row[0][0] < 20).every((row, i, all) =>
    !i || row[0][0] - all[i - 1][0][0] >= 1.79));
  assert.ok(frames.some((row, i) => i && row[0][0] > 22 && row[0][0] - frames[i-1][0][0] < 1.8));
  assert.ok(frames.some(row => row[0][0] > 26 && abreast(row)));
  assert.ok(Math.abs(arrivals[0] - arrivals[1]) <= 1);
});


const source = `simfile_version: "0.1"
name: companions
clock: { seed: social, tick: 1s, sim_per_tick: 1s }
places: { home: { at: door }, work: { at: desk }, park: { at: tree } }
presence: { a: home, b: home, c: home }
movement: { walk_speed: 2 }
map:
  points: { door: [0, 0], fork: [20, 0], desk: [60, 0], tree: [20, 30] }
  ways: [{ chain: door - fork - desk, lanes: 3 }, fork - tree]
navigation: { foot_spacing: 1 }
actors:
  a: { policy: agent, grants: { affordances: [affordance:go] } }
  b: { policy: agent, grants: { affordances: [affordance:go] } }
  c: { policy: agent, grants: { affordances: [affordance:go] } }
`;
const go = (actor: string, at_tick: number, input: QueuedGoAct["input"]): QueuedGoAct =>
  ({ at_tick, act_id: actor + at_tick, actor, principal_id: "agent:" + actor, action: "affordance:go", input });
function trace(worldActs: QueuedGoAct[]) {
  return runSimfileTrace(parseSimfileSource(source).simfile, { runId: "formation", seed: "social", ticks: 45, worldActs });
}
test("a companion request cannot change an independent walk in either direction", () => {
  for (const delay of [0, 3]) {
    const sample = (a: boolean, b: boolean) => trace([
      go("a", 1, { to: "work", ...(a && { with: ["b"] }) }),
      go("b", 1 + delay, { to: "work", ...(b && { with: ["a"] }) })
    ]).samples.map(s => s.transit.map(t => t.at));
    const alone = sample(false, false);
    assert.ok(alone.some(frame => frame.length === 2 && frame.every(Boolean)));
    assert.notDeepEqual(sample(true, true), alone, "reciprocal choices should change the pace");
    for (const oneway of [sample(true, false), sample(false, true)]) {
      assert.equal(oneway.length, alone.length);
      oneway.forEach((frame, i) => assert.deepEqual(frame, alone[i], `unrequested movement at step ${i} with delay ${delay}`));
    }
  }
});

test("a solo replan leaves the other two walking together", () => {
  const ids = ["a", "b", "c"];
  const result = trace([...ids.map(id => go(id, 1, { to: "work", with: ids.filter(i => i !== id) })),
    go("c", 9, { to: "park", replan: true })]);
  assert.ok(result.events.some(e => e.kind === "presence.rerouted" && e.actor === "c"));
  const at = (tick: number) => result.samples.find(s => s.tick === tick)!.transit.map(t => t.at!);
  const before = at(7), after = at(16);
  assert.ok(Math.abs(before[0][2] - before[1][2]) > 2);
  assert.ok(abreast(after) && Math.abs(after[0][2] - after[1][2]) < 1.5 && after[2][2] > 5);
  assert.deepEqual(result.samples.at(-1)!.occupancy.park, ["c"]);
});
test("with accepts actor IDs and rejects malformed invitations", () => {
  const inputs = [[], [""], [" "], [1], "a", ["absent"]];
  const result = trace(inputs.map((value, i) => go("a", i + 1, { to: "work", with: value as string[] })));
  assert.deepEqual(result.actResults.map(r => r.code), [...Array(5).fill("invalid_input"), undefined]);
});
test("opposite-direction walkers across a gate never bond or stall", () => {
  const nodes: BodyPose[] = [[0, 0, 0, 0], [16, 0, 0, 0], [32, 0, 0, 0]];
  const links: NavigationSpec["links"] = [[0, 1, { lanes: 1 }], [1, 0, { lanes: 1 }], [1, 2, { lanes: 3 }], [2, 1, { lanes: 3 }]];
  const world = new NavigationWorld({ nodes, links, foot_spacing: 1 });
  const fwd = new FootJourney(world, { via: [[0, 0], [0.5, 1], [1, 2]] }, false, 16, "a", "release", undefined, undefined, ["b"]);
  const rev = new FootJourney(world, { via: [[0, 2], [0.5, 1], [1, 0]] }, false, 16, "b", "release", undefined, undefined, ["a"]);
  let ticks = 0;
  for (let t = 1; t <= 35 && (!fwd.done || !rev.done); t++) {
    world.feet!.begin(t);
    if (!fwd.done) fwd.advance(48);
    if (!rev.done) rev.advance(48);
    ticks = t;
  }
  assert.ok(fwd.done && rev.done && ticks <= 24, "opposite walkers stalled at tick " + ticks);
});

test("resumes the normal lane after passing a person and crossing a single-file section", () => {
  const nodes: BodyPose[] = [[0, 0, 0, 0], [12, 0, 0, 0], [17, 0, 0, 0], [29, 0, 0, 0], [5, 0, 1.25, 0]];
  const links: NavigationSpec["links"] = [[0, 1], [1, 2, { lanes: 1 }], [2, 3]];
  const world = new NavigationWorld({ nodes, links, foot_spacing: 1, foot_starts: { standing: 4 } });
  const via: [number, number][] = [[0, 0], [12 / 29, 1], [17 / 29, 2], [1, 3]];
  const walk = new FootJourney(world, { via }, false, 29, "walker", "release");
  const positions: BodyPose[] = [];
  for (let i = 1; i <= 40 && !walk.done; i++) {
    world.feet!.begin(i);
    const step = walk.advance(48);
    for (const [x, , z] of step.pose?.trail ?? []) assert.ok(Math.hypot(x - 5, z - 1.25) >= 1 - 1e-6);
    if (walk.pose.at) positions.push(walk.pose.at);
  }
  const side = (x: number) => positions.find(p => Math.abs(p[0] - x) < 0.3)?.[2];
  assert.ok(walk.done);
  assert.equal(side(5), 0);
  assert.equal(side(15), 0);
  assert.equal(side(23), side(3));
});
