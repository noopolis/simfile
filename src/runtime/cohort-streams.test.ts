import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import YAML from "yaml";

import { scaledSmallTown } from "../browser/cohortBenchmark.js";
import { stableStringify } from "../ledger/stable.js";
import { evaluateProbe, type ProbeDefinition } from "../report/probes.js";
import { reactiveEventAtoms } from "../schema/event-atoms.js";
import type { Simfile } from "../schema/model.js";
import { parseSimfileSource } from "../schema/parse.js";
import { runSimfileTrace } from "./trace-run.js";
import type { RuntimeOptions, RuntimeTrace } from "./types.js";

// What a withheld crowd stream may never hold: anything a rule, generator or probe reacts to, or
// anything that could change what a named person does. And the due-time queue must give exactly
// the run that reading every member every tick gives.
const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const read = (file: string) => readFile(path.join(root, "examples/small-town", file), "utf8");
const [example, town] = await Promise.all([read("Simfile"), read("town.geojson")]);
const files = { "./town.geojson": town };

/** The example town, changed by `edit`, without bodily spacing so some crowd trips are withheld. */
const town0 = (edit: (world: Record<string, any>) => void = () => {}): string => {
  const world = YAML.parse(example) as Record<string, any>;
  delete world.navigation.foot_spacing;
  delete world.navigation.foot_starts;
  edit(world);
  return YAML.stringify(world);
};

const run = (source: string, options: Partial<RuntimeOptions> = {}) => {
  const { simfile } = parseSimfileSource(source, { files });
  return { simfile, trace: runSimfileTrace(simfile, { runId: "streams", seed: "small-town-1", ticks: 80, tripDetail: "crowd", ...options }) };
};

/** No withheld event matches any `event:` atom of the world's rules, generators or probes. */
const assertNothingWithheldReacts = (simfile: Simfile, trace: RuntimeTrace): number => {
  const atoms = reactiveEventAtoms(simfile);
  const withheld = trace.events.filter((event) => event.emitter?.stream_id !== "world");
  for (const event of withheld)
    for (const atom of atoms)
      assert.ok(!(atom.event === event.kind && (atom.actor === undefined || atom.actor === event.actor)
        && (atom.target === undefined || atom.target === event.target) && (atom.scope === undefined || atom.scope === event.scope)),
      `${event.event_id} (${event.kind} ${event.actor} ${event.target}) is withheld but matches ${JSON.stringify(atom)}`);
  return withheld.length;
};

describe("crowd streams", () => {
  it("records a goal outcome during a crowd trip when its own place is watched, and probes cite only written events", () => {
    // Two goals with the same deadline, 00:02: work, pursued first, and the mill, open from
    // midnight and given up at once, which ends missed while many are still walking to work.
    const source = town0((world) => {
      world.cohorts.residents.count = 120;
      // Homes and work away from the named people, so only the mill's watcher can record a trip.
      world.cohorts.residents.anchors = { home: ["elm", "rose"], work: ["market"] };
      // Slow walkers: most are still on their way to work when the mill is given up.
      world.cohorts.residents.params.walk_speed = { uniform: [0.4, 0.6] };
      world.cohorts.residents.goals = [
        { at: "work", by: "00:02", late: "10m" },
        { at: "mill", not_before: "00:00", by: "00:02", give_up: "0m" }
      ];
      world.probes["mill-missed"] = { when: { event: "goal.missed", target: "mill" }, expect: { at_least: 1 } };
    });
    const { simfile, trace } = run(source);
    const missed = trace.events.filter((event) => event.kind === "goal.missed" && event.target === "mill");
    const onTheWay = missed.filter((event) => trace.samples[(event.payload as { tick: number }).tick]!.transit.some((entry) => entry.agent === event.actor && entry.to === "market"));
    assert.ok(onTheWay.length > 5, `${onTheWay.length} of ${missed.length} missed at the mill on the way to work`);
    assert.ok(missed.every((event) => event.emitter?.stream_id === "world"));
    assertNothingWithheldReacts(simfile, trace);
    const written = new Set(trace.recorded!.events.map((event) => event.event_id));
    for (const [id, probe] of Object.entries(simfile.probes))
      for (const evidence of evaluateProbe(id, { events: trace.events, samples: trace.samples }, probe as ProbeDefinition).evidence)
        assert.ok(written.has(evidence), `${id} cites ${evidence}, which is written`);
  });

  it("records every crowd trip that rides a vehicle, so a full vehicle never hides who filled it", () => {
    const source = town0((world) => {
      world.services.ring.capacity = 1;
      world.cohorts.residents.anchors = { home: ["rose"], work: ["library"] };
    });
    const { simfile, trace } = run(source);
    const rides = trace.events.filter((event) => event.kind === "service.boarded" && event.actor.startsWith("residents."));
    assert.ok(rides.length > 0, "members ride the ring");
    assert.ok(trace.events.filter((event) => event.actor.startsWith("residents.") && (event.kind.startsWith("service.")
      || (event.kind === "presence.left" && (event.payload as { service?: string }).service !== undefined)))
      .every((event) => event.emitter?.stream_id === "world"));
    assertNothingWithheldReacts(simfile, trace);
  });

  it("withholds nothing a rule or probe of the example reacts to", () => {
    const source = town0((world) => {
      world.rules.arrivals = { when: { event: "presence.arrived", target: "works" }, do: [{ action: "variable:delta", variable: "bustle", value: 0.001 }] };
      world.probes.late = { when: { event: "goal.late", target: "cafe" }, expect: { at_most: 100 } };
    });
    const { simfile, trace } = run(source);
    assert.ok(assertNothingWithheldReacts(simfile, trace) > 0);
  });

  it("runs exactly as reading every member every tick, over two midnights with a route planner", () => {
    const source = scaledSmallTown(example, 150, { feet: false });
    const ticks = 2 * 1440 + 60;
    const [queued, everyone] = [{}, { diagnostics: { wakeEveryMember: true } }].map((options) => run(source, { ticks, ...options }).trace);
    assert.deepEqual(queued!.events.map(stableStringify), everyone!.events.map(stableStringify));
    assert.ok(queued!.events.some((event) => event.kind === "instrument.answered"), "planner users followed answers");
    assert.ok(queued!.events.some((event) => event.kind.startsWith("goal.") && (event.payload as { day: number }).day === 1), "day 1 goals ran");
  });

  it("runs exactly as reading every member every tick when a closure changes the planner's answers", async () => {
    // fixtures/maps/closure-day with a cohort of planner users: the bridge closes at 05:00 and each
    // learns of it from a snapshot, which must wake it to plan again.
    const world = YAML.parse(await readFile(path.join(root, "fixtures/maps/closure-day/Simfile"), "utf8")) as Record<string, any>;
    world.cohorts = { neighbours: { count: 30, policy: "planning", grants: world.actors.pla.grants,
      params: { margin: { uniform: ["0s", "20m"] } }, anchors: { house: ["home"] },
      goals: [{ at: "work", by: { uniform: ["08:30", "09:30"] }, late: "2m" }] } };
    const parsed = parseSimfileSource(YAML.stringify(world)).simfile;
    const [queued, everyone] = [{}, { diagnostics: { wakeEveryMember: true } }].map((options) =>
      runSimfileTrace(parsed, { runId: "closure", seed: "closure-day-1", ticks: 660, tripDetail: "everyone", ...options }));
    assert.deepEqual(queued!.events.map(stableStringify), everyone!.events.map(stableStringify));
    assert.ok(queued!.events.filter((event) => event.kind === "presence.left" && event.actor.startsWith("neighbours.")).length === 30);
  });

  it("refuses a rule that moves a cohort member", () => {
    const source = town0((world) => { world.rules.coffee.do = [{ action: "move", agent: "residents.3", to: "park" }]; });
    assert.throws(() => parseSimfileSource(source, { files }), /cohort member/);
  });
});
