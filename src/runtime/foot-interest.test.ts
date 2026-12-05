import assert from "node:assert/strict";
import test from "node:test";
import type { BodyPose, NavigationSpec } from "../schema/movement.js";
import { footCity, type FootCityOptions } from "./foot-city.test-helper.js";
import { traceAtBothDetails } from "./foot-detail.test-helper.js";
import { runSimfileTrace } from "./trace-run.js";
import { parseSimfileSource } from "../schema/parse.js";

// A small dense town: errands cross at corners, riders queue at three stops, a few single-file
// passages, and one walker in ten sets out mid-tick like a rider stepping off.
const town: Omit<FootCityOptions, "detail"> = { walkers: 260, size: 22, block: 24, tickSeconds: 5, stops: 3, errand: 5 };

function poses(detail: FootCityOptions["detail"], ticks: number) {
  const city = footCity({ ...town, detail });
  return { ticks: Array.from({ length: ticks }, (_, t) => city.step(t)), census: city.census() };
}

test("the same seed walks everyone the same way", () => {
  assert.deepEqual(poses("adaptive", 24).ticks, poses("adaptive", 24).ticks);
});

test("walkers apart follow their routes coarsely and every walker moves exactly as at full detail", () => {
  const full = poses("full", 40),
    adaptive = poses("adaptive", 40);
  for (let t = 0; t < 40; t++) assert.deepEqual(adaptive.ticks[t], full.ticks[t], "tick " + t);
  const { coarse, replayed } = adaptive.census;
  assert.equal(full.census.coarse, 0, "full detail never skips collision work");
  assert.ok(coarse > adaptive.census.full, "most walker-ticks are coarse: " + JSON.stringify(adaptive.census));
  assert.ok(adaptive.census.full > 0 && replayed > 0, "crowds stay in full detail and mid-tick bodies see coarse walkers");
});

// A long promenade with a doorway crowd at one end and walkers spread along it.
function promenade() {
  const nodes: BodyPose[] = [],
    links: NavigationSpec["links"] = [];
  for (let i = 0; i < 9; i++) nodes.push([i * 40, 0, 0, 0]);
  for (let i = 0; i + 1 < 9; i++) links.push([i, i + 1, { lanes: 2 }], [i + 1, i, { lanes: 2 }]);
  nodes.push([0, 0, 4, 0]);
  links.push([0, 9, "door"], [9, 0, "door"]);
  const people = Array.from({ length: 12 }, (_, i) => "w" + i);
  const west = [8, 7, 6, 5, 4, 3, 2, 1, 0];
  const course = (ids: number[]) => ids.map((n, i) => [i / (ids.length - 1), n]);
  // Everyone ends on a spot of their own beside the last corner.
  const spot = (end: number, i: number) => {
    const [x, , z] = nodes[end];
    nodes.push([x + (end === 9 ? (i - 1.5) * 1.2 : 0), 0, z + (end === 9 ? 2 : -2 - i * 1.2), 0]);
    links.push([end, nodes.length - 1], [nodes.length - 1, end]);
    return nodes.length - 1;
  };
  const by_agent = Object.fromEntries(
    people.map((id, i) => {
      // Four leave the far end together for the door; the rest start from corners of their own.
      const ids = i < 4 ? [...west, 9] : i % 2 ? west.slice(4 - (i - 5) / 2) : [...west].reverse().slice((i - 4) / 2);
      return [id, { via: course([...ids, spot(ids.at(-1)!, i)]) }];
    })
  );
  return {
    simfile_version: "0.1",
    name: "promenade",
    clock: { seed: "seed", tick: "5s" },
    places: { out: {}, in: {} },
    presence: Object.fromEntries(people.map((id) => [id, "out"])),
    routes: { along: { from: "out", to: "in", travel_ticks: 60, walk: { via: course(west), by_agent } } },
    navigation: { nodes, links, foot_spacing: 0.65, single_file: ["door"] },
    rules: {
      leave: { fire: "once", when: { event: "clock.sync" }, do: people.map((agent) => ({ action: "move", route: "along", agent, to: "in" })) }
    }
  };
}

test("a run through the whole engine is the same at both details and from the same seed", () => {
  const source = JSON.stringify(promenade()),
    options = { runId: "promenade", seed: "s", ticks: 150 };
  const trace = traceAtBothDetails(source, options);
  assert.deepEqual(runSimfileTrace(parseSimfileSource(source).simfile, options).samples, trace.samples);
  const arrived = trace.events.filter((e) => e.kind === "presence.arrived" && (e.payload as { tick: number }).tick > 0);
  assert.equal(arrived.length, 12, JSON.stringify(arrived.map((e) => e.payload)));
});

test("foot detail settings need foot spacing", () => {
  const spec = promenade();
  const { foot_spacing: _, ...navigation } = { ...spec.navigation, single_file: undefined, foot_detail: "full" };
  assert.throws(() => parseSimfileSource(JSON.stringify({ ...spec, navigation })), /foot_detail and foot_interest require foot_spacing/);
});
