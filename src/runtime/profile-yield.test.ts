import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseSimfileSource } from "../schema/parse.js";
import { createSimfileTraceSession } from "./trace-session.js";
import { runSimfileTrace } from "./trace-run.js";

describe("opening isolation, all-profile spacing/yielding, planner modes, cache speed, and vertical center distance", () => {
  it("matches timed opening classes only against mover classes, not shared link classes", () => {
    const { simfile } = parseSimfileSource(`
simfile_version: "0.2"
name: shared-link-opening
clock: { seed: "open-1", tick: 1s, sim_per_tick: 1s }
movement_profiles:
  walker: { speed: 5, size: [0.65, 0.65, 1.7], classes: [walkway] }
  tug: { speed: 5, size: [4.2, 2.0, 2.2], classes: [service_lane] }
places:
  start: { at: 0 }
  finish: { at: 2 }
presence:
  ped: start
  driver: start
instruments:
  nav: { kind: route_planner, latency: 0s, refresh: 1m }
access:
  can_plan: { senses: [sense:agenda, sense:here, "sense:instrument/nav"], affordances: [affordance:go] }
actors:
  ped: { profile: walker, policy: agent, access: can_plan }
  driver: { profile: tug, policy: agent, access: can_plan }
navigation:
  nodes:
    - [0, 0, 0, 0]
    - [5, 0, 0, 0]
    - [15, 0, 0, 0]
  links:
    - [0, 1, { lanes: 2, classes: [walkway, service_lane] }]
    - [1, 2, shared_gate, { lanes: 2, classes: [walkway, service_lane] }]
  openings:
    - section: shared_gate
      cycle_ticks: 10
      open_ticks: 2
      offset_ticks: 5
      classes: [service_lane]
rules:
  go_both:
    when: { event: clock.sync }
    fire: once
    do:
      - { action: move, agent: ped, to: finish }
      - { action: move, agent: driver, to: finish }
`);
    const session = createSimfileTraceSession(simfile, { runId: "open-iso", seed: "open-1", ticks: 12 });
    const step0 = session.step();
    const pedPlan = session.observe("ped", "sense:instrument/nav", undefined, { from: "start", to: "finish", depart_at: 0 });
    const tugPlan = session.observe("driver", "sense:instrument/nav", undefined, { from: "start", to: "finish", depart_at: 0 });
    assert.equal(pedPlan.ok, true);
    assert.equal(tugPlan.ok, true);
    const pedDur = (pedPlan.observation as { answer?: { duration: number } }).answer!.duration;
    const tugDur = (tugPlan.observation as { answer?: { duration: number } }).answer!.duration;
    assert.ok(tugDur > pedDur, `expected tug expected duration (${tugDur}s) > walker (${pedDur}s) on service_lane opening`);

    const events = [...step0.events];
    const samples = [step0.sample];
    for (let t = 1; t < 12; t += 1) {
      const s = session.step();
      events.push(...s.events);
      samples.push(s.sample);
    }
    const pedWaited = samples.some((s) => s.transit.some((tr) => tr.agent === "ped" && tr.navigation === "waiting"));
    const tugWaited = samples.some((s) => s.transit.some((tr) => tr.agent === "driver" && tr.navigation === "waiting"));
    assert.equal(pedWaited, false, "walkway mover must not be held by service_lane opening on shared link");
    assert.equal(tugWaited, true, "service_lane mover must be held by service_lane opening");
    const pedArr = events.find((e) => e.kind === "presence.arrived" && e.actor === "ped" && e.target === "finish");
    const tugArr = events.find((e) => e.kind === "presence.arrived" && e.actor === "driver" && e.target === "finish");
    assert.ok(pedArr && tugArr);
    assert.ok((pedArr.payload as { tick: number }).tick < (tugArr.payload as { tick: number }).tick,
      "walkway mover arrives before held service_lane mover");
  });

  it("enforces following-distance queuing on links and same-profile node yielding for large profiles", () => {
    const { simfile: queueWorld } = parseSimfileSource(`
simfile_version: "0.2"
name: large-queue
clock: { seed: "q-1", tick: 1s, sim_per_tick: 1s }
movement_profiles:
  tug: { speed: 5, size: [6, 2.5, 2.5], classes: [lane] }
places:
  p0: { at: 0 }
  p2: { at: 2 }
presence:
  tug_a: p0
  tug_b: p0
actors:
  tug_a: { profile: tug }
  tug_b: { profile: tug }
navigation:
  foot_spacing: 0.65
  nodes:
    - [0, 0, 0, 0]
    - [20, 0, 0, 0]
    - [40, 0, 0, 0]
  links:
    - [0, 1, { classes: [lane] }]
    - [1, 2, gate, { classes: [lane] }]
  openings:
    - section: gate
      cycle_ticks: 12
      open_ticks: 4
      offset_ticks: 6
rules:
  go:
    when: { event: clock.sync }
    fire: once
    do:
      - { action: move, agent: tug_a, to: p2 }
      - { action: move, agent: tug_b, to: p2 }
`);
    const qTrace = runSimfileTrace(queueWorld, { runId: "q", seed: "q-1", ticks: 20 });
    let minGap = Infinity;
    let sawCrowded = false;
    for (const sample of qTrace.samples) {
      const a = sample.transit.find((tr) => tr.agent === "tug_a");
      const b = sample.transit.find((tr) => tr.agent === "tug_b");
      if (b?.navigation === "crowded") sawCrowded = true;
      if (a?.at && b?.at && sample.tick >= 2) {
        const d = Math.hypot(a.at[0] - b.at[0], a.at[2] - b.at[2]);
        if (d < minGap) minGap = d;
      }
    }
    assert.equal(sawCrowded, true, "trailing large mover must queue behind leader");
    assert.ok(minGap >= 5.5, `large movers must maintain following spacing, got minGap=${minGap.toFixed(2)}m`);

    const { simfile: mergeWorld } = parseSimfileSource(`
simfile_version: "0.2"
name: large-merge
clock: { seed: "m-1", tick: 1s, sim_per_tick: 1s }
movement_profiles:
  tug: { speed: 5, size: [6, 2.5, 2.5], classes: [lane] }
places:
  n_start: { at: 0 }
  s_start: { at: 1 }
  east: { at: 3 }
presence:
  tug_a: n_start
  tug_b: s_start
actors:
  tug_a: { profile: tug }
  tug_b: { profile: tug }
navigation:
  foot_spacing: 0.65
  nodes:
    - [0, 0, 10, 0]
    - [0, 0, -10, 0]
    - [10, 0, 0, 0]
    - [30, 0, 0, 0]
  links:
    - [0, 2, { classes: [lane] }]
    - [1, 2, { classes: [lane] }]
    - [2, 3, { classes: [lane] }]
rules:
  go:
    when: { event: clock.sync }
    fire: once
    do:
      - { action: move, agent: tug_a, to: east }
      - { action: move, agent: tug_b, to: east }
`);
    const mTrace = runSimfileTrace(mergeWorld, { runId: "m", seed: "m-1", ticks: 20 });
    const aArr = mTrace.events.find((e) => e.kind === "presence.arrived" && e.actor === "tug_a" && e.target === "east");
    const bArr = mTrace.events.find((e) => e.kind === "presence.arrived" && e.actor === "tug_b" && e.target === "east");
    assert.ok(aArr && bArr, "both merging large movers arrive");
    assert.ok((aArr.payload as { tick: number }).tick < (bArr.payload as { tick: number }).tick,
      "same-profile merge yields deterministically so tug_a clears ahead of tug_b");
  });

  it("includes movement_profiles in GoalEngine.modes so planner policies with walk: 0 do not stall", () => {
    const { simfile } = parseSimfileSource(`
simfile_version: "0.2"
name: planner-profile-mode
clock: { seed: "pm-1", tick: 1m, sim_per_tick: 1m }
movement_profiles:
  cruiser: { speed: 10, size: [4, 2, 1.8], classes: [road], rest_classes: [bay] }
places:
  home_bay: { at: 0, classes: [bay] }
  work_bay: { at: 1, classes: [bay] }
presence:
  ada: home_bay
instruments:
  nav: { kind: route_planner, latency: 0s, refresh: 1m }
access:
  driver: { senses: [sense:agenda, sense:here, "sense:instrument/nav"], affordances: [affordance:go] }
policies:
  drive_only:
    kind: goal_seeker
    estimate: planner
    planner: nav
    modes: { cruiser: 2, walk: 0 }
actors:
  ada:
    profile: cruiser
    access: driver
    policy: drive_only
    goals:
      - { at: work_bay, not_before: "00:02", by: "00:20" }
navigation:
  nodes:
    - [0, 0, 0, 0]
    - [600, 0, 0, 0]
  links:
    - [0, 1, { classes: [road] }]
    - [1, 0, { classes: [road] }]
`);
    const trace = runSimfileTrace(simfile, { runId: "pm", seed: "pm-1", ticks: 25 });
    assert.ok(trace.events.some((e) => e.kind === "goal.met" && e.actor === "ada" && e.target === "work_bay"),
      "planner policy preferring cruiser with walk: 0 must plan and reach goal");
  });

  it("keys planner opening-wait walk matrices by refSpeed so fast and slow movers choose independently", () => {
    const { simfile } = parseSimfileSource(`
simfile_version: "0.2"
name: opening-ref-speed
clock: { seed: "rs-1", tick: 1s, sim_per_tick: 1s }
places:
  a: { at: 0 }
  b: { at: 2 }
presence:
  slow: a
  fast: a
instruments:
  nav: { kind: route_planner, latency: 0s, refresh: 1m }
access:
  asker: { senses: [sense:agenda, sense:here, "sense:instrument/nav"], affordances: [affordance:go] }
actors:
  slow: { speed: 2, policy: agent, access: asker }
  fast: { speed: 40, policy: agent, access: asker }
navigation:
  nodes:
    - [0, 0, 0, 0]
    - [60, 0, 100, 0]
    - [10, 0, 0, 0]
  links:
    - [0, 2, slow_gate]
    - [0, 1]
    - [1, 2]
  openings:
    - section: slow_gate
      cycle_ticks: 20
      open_ticks: 2
      offset_ticks: 0
`);
    const session = createSimfileTraceSession(simfile, { runId: "rs", seed: "rs-1", ticks: 2 });
    session.step();
    const slowAns = session.observe("slow", "sense:instrument/nav", undefined, { from: "a", to: "b", depart_at: 0 });
    const fastAns = session.observe("fast", "sense:instrument/nav", undefined, { from: "a", to: "b", depart_at: 0 });
    assert.equal(slowAns.ok, true);
    assert.equal(fastAns.ok, true);
    const slowDur = (slowAns.observation as { answer?: { duration: number } }).answer!.duration;
    const fastDur = (fastAns.observation as { answer?: { duration: number } }).answer!.duration;
    // Short gated link: 10m + 8.1t wait (~13s for slow, ~9s for fast). Bypass: ~228m (~114s for slow, ~6s for fast).
    assert.equal(slowDur, 13, "slow mover takes short gated route (5s travel + 8s wait)");
    assert.equal(fastDur, 6, "fast mover takes bypass route (6s travel) instead of reusing slow mover's gated matrix");
  });

  it("checks vertical separation by center distance |y1 - y2| < (h1 + h2) / 2", () => {
    const runAt = (lowY: number) => {
      const { simfile } = parseSimfileSource(`
simfile_version: "0.2"
name: vert-${lowY}
clock: { seed: "v-1", tick: 1s, sim_per_tick: 1s }
movement_profiles:
  high: { speed: 5, size: [4, 2, 6], classes: [air], yield_priority: 20 }
  low: { speed: 5, size: [4, 2, 2], classes: [ground], yield_priority: 5 }
places:
  h0: { at: 0 }
  h2: { at: 2 }
  l0: { at: 3 }
  l2: { at: 5 }
presence:
  hi: h0
  lo: l0
actors:
  hi: { profile: high }
  lo: { profile: low }
navigation:
  nodes:
    - [0, 0, 10, 0]
    - [10, 0, 0, 0]
    - [20, 0, 0, 0]
    - [0, ${lowY}, -10, 0]
    - [10, ${lowY}, 0, 0]
    - [20, ${lowY}, 0, 0]
  links:
    - [0, 1, { classes: [air] }]
    - [1, 2, { classes: [air] }]
    - [3, 1, { classes: [ground] }]
    - [1, 5, { classes: [ground] }]
rules:
  go:
    when: { event: clock.sync }
    fire: once
    do:
      - { action: move, agent: hi, to: h2 }
      - { action: move, agent: lo, to: l2 }
`);
      return runSimfileTrace(simfile, { runId: `v-${lowY}`, seed: "v-1", ticks: 12 });
    };
    // |0 - 4| = 4 >= (6 + 2) / 2 = 4 -> no conflict (would falsely conflict under [y, y+h]).
    const clear = runAt(4);
    assert.equal(clear.samples.some((s) => s.transit.some((tr) => tr.agent === "lo" && tr.navigation === "crowded")), false,
      "center distance 4 >= (6+2)/2 must not conflict");
    // |0 - 3| = 3 < 4 -> overlaps vertically and low yields to high.
    const overlap = runAt(3);
    assert.equal(overlap.samples.some((s) => s.transit.some((tr) => tr.agent === "lo" && tr.navigation === "crowded")), true,
      "center distance 3 < (6+2)/2 must conflict and yield");
  });
});
