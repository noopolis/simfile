import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createBrowserWorld } from "../browser/browserWorld.js";
import { parseSimfileSource } from "../schema/parse.js";
import { ClearanceWorld } from "./clearance-world.js";
import { createSimfileTraceSession } from "./trace-session.js";
import { runSimfileTrace } from "./trace.js";

const MULTI_PROFILE_WORLD = `simfile_version: "0.2"
name: multi-profile-link-loads
clock: { seed: ll-1, tick: 1s, sim_per_tick: 10s }
places:
  west: { at: p0, classes: [apron] }
  east: { at: p2, classes: [apron] }
map:
  points:
    p0: [0, 0]
    p1: [120, 0]
    p2: [240, 0]
  ways:
    - { chain: "p0 - p1", section: corr_west, lanes: 2, width: 6, classes: [walkway, lane] }
    - { chain: "p1 - p2", section: corr_east, lanes: 2, width: 6, classes: [walkway, lane] }
movement_profiles:
  walker: { speed: 1.4, classes: [walkway], rest_classes: [apron], yield_priority: 10 }
  rider: { speed: 4.5, classes: [lane], rest_classes: [apron], yield_priority: 6 }
navigation:
  foot_spacing: 0.65
access:
  op: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }
policies:
  goer: { kind: goal_seeker, margin: 0s }
presence:
  lead_w: west
  lead_r: west
actors:
  lead_w: { policy: goer, access: op, profile: walker, goals: [{ at: east, by: "00:00" }] }
  lead_r: { policy: goer, access: op, profile: rider, goals: [{ at: east, by: "00:00" }] }
cohorts:
  walkers:
    count: 6
    policy: goer
    access: op
    profile: walker
    anchors: { start: [west], dest: [east] }
    goals: [{ at: dest, by: "00:00" }]
  riders:
    count: 4
    policy: goer
    access: op
    profile: rider
    anchors: { start: [west], dest: [east] }
    goals: [{ at: dest, by: "00:00" }]
`;

const WORLD_01_NO_PROFILES = `simfile_version: "0.1"
name: legacy-compat
clock: { seed: c01, tick: 1m }
variables:
  level: { initial: 1, range: "0..10", scope: global }
places:
  home: {}
  work: {}
presence:
  a: home
routes:
  r1: { from: home, to: work, travel_ticks: 2, direction: bidirectional }
rules:
  go_work:
    when: { variable: level, above: 0 }
    fire: once
    do:
      - { action: move, agent: a, to: work, route: r1 }
`;

describe("per-link loads and coarse seek sampling", () => {
  it("reports per-link load, capacity, and profile split in full fidelity", () => {
    const { simfile } = parseSimfileSource(MULTI_PROFILE_WORLD);
    const trace = runSimfileTrace(simfile, { runId: "ll-full", seed: "ll-1", ticks: 12 });
    const shared = trace.samples.find((s) => {
      const links = Object.values(s.flows?.byLink ?? {});
      return links.some((entry) => entry.corridor === "corr_west" && (entry.byProfile.walker ?? 0) > 0 && (entry.byProfile.rider ?? 0) > 0);
    });
    assert.ok(shared?.flows?.byLink, "expected a tick where walkers and riders share corr_west");
    const westLink = Object.values(shared.flows.byLink).find((entry) => entry.corridor === "corr_west")!;
    assert.equal(westLink.link, `${westLink.from}>${westLink.to}`);
    assert.equal(westLink.load, (westLink.byProfile.walker ?? 0) + (westLink.byProfile.rider ?? 0));
    assert.ok(westLink.load >= 2, `expected combined load >= 2, got ${westLink.load}`);
    assert.ok(westLink.capacity >= 4, `expected positive link capacity >= 4, got ${westLink.capacity}`);
  });

  it("samples per-link loads during coarse seeks with sampleEvery and onSample without changing determinism", () => {
    const { simfile } = parseSimfileSource(MULTI_PROFILE_WORLD);
    const a = createSimfileTraceSession(simfile, { runId: "ll-seek", seed: "ll-1", ticks: 24 });
    const b = createSimfileTraceSession(simfile, { runId: "ll-seek", seed: "ll-1", ticks: 24 });
    const streamed: number[] = [];
    const resA = a.seek(14, { fidelity: "coarse", sampleEvery: 2, onSample: (s) => streamed.push(s.tick) });
    const resB = b.seek(14, { fidelity: "coarse" });

    assert.equal(resA.samples?.length, 7);
    assert.deepEqual(streamed, resA.recorded.samples?.map((s) => s.tick));
    assert.deepEqual(resA.sample, resB.sample, "sampling during seek must not change the final seek state");
    assert.deepEqual(resA.events, resB.events, "sampling during seek must not change emitted events");

    const coarseWithLinks = resA.recorded.samples!.find((s) => {
      const links = Object.values(s.flows?.byLink ?? {});
      return s.fidelity === "coarse" && links.some((l) => l.load > 0 && Object.keys(l.byProfile).length > 0);
    });
    assert.ok(coarseWithLinks?.flows?.byLink, "coarse seek samples include per-link loads split by profile");
    for (const entry of Object.values(coarseWithLinks.flows.byLink)) {
      const sum = Object.values(entry.byProfile).reduce((acc, n) => acc + n, 0);
      assert.equal(entry.load, sum);
      assert.ok(entry.capacity > 0);
    }
  });

  it("exposes coarse seek samples and link loads through createBrowserWorld", () => {
    const world = createBrowserWorld(MULTI_PROFILE_WORLD, { runId: "ll-browser", seed: "ll-1", ticks: 20 });
    const seen: number[] = [];
    const seek = world.seek(10, { fidelity: "coarse", sampleEvery: 2, onSample: (s) => seen.push(s.tick) });
    assert.equal(seek.samples?.length, 5);
    assert.deepEqual(seen, seek.samples?.map((s) => s.tick));
    assert.ok(seek.samples!.some((s) => Object.keys(s.flows?.byLink ?? {}).length > 0));
    const step = world.step();
    assert.ok(step.sample.flows !== undefined);
  });

  it("leaves Simfile 0.1 traces without flows byte-identical", () => {
    const { simfile } = parseSimfileSource(WORLD_01_NO_PROFILES);
    const trace = runSimfileTrace(simfile, { runId: "compat", seed: "c01", ticks: 6 });
    for (const sample of trace.samples) {
      assert.equal("flows" in sample, false, "0.1 runs without movement_profiles or coarse fidelity must omit flows");
    }
  });

  it("attributes moving service bodies in flows() without calling services.sample()", () => {
    const world = new ClearanceWorld(
      {
        bus_1: { at: [0, 0, 0, 0], size: [10, 2.4, 2.4], service: { line: "line_a", start: "s0" } }
      },
      {
        line_a: {
          mode: "bus",
          stops: [
            {
              id: "s0",
              dwell_ticks: 0,
              travel_ticks: 4,
              path: [[0, 0, 0, 0, 0], [1, 80, 0, 0, 0]],
              via: [[0, 0], [1, 1]]
            },
            {
              id: "s1",
              dwell_ticks: 0,
              travel_ticks: 4,
              path: [[0, 80, 0, 0, Math.PI], [1, 0, 0, 0, Math.PI]],
              via: [[0, 1], [1, 0]]
            }
          ]
        }
      },
      {
        nodes: [[0, 0, 0, 2], [80, 0, 0, 2]],
        links: [[0, 1, "corr_bus", { width: 6, lanes: 2 }]]
      }
    );
    world.advance(0, new Map());
    let sampleCalls = 0;
    const origSample = world.services!.sample.bind(world.services!);
    world.services!.sample = (id) => {
      sampleCalls += 1;
      return origSample(id);
    };
    const flows = world.flows(new Map());
    assert.equal(sampleCalls, 0, "flows() must not call services.sample() or sort service passengers");
    assert.equal(flows.byLink?.["0>1"]?.corridor, "corr_bus");
    assert.equal(flows.byLink?.["0>1"]?.byProfile.bus, 1);
  });
});
