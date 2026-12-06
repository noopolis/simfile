import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { checkSeqContiguity, type CausalEvent } from "@noopolis/stele";
import YAML from "yaml";

import { createBrowserWorld } from "../browser/index.js";
import { parseCanonicalLedgerJsonl } from "../ledger/validation.js";
import { stableStringify } from "../ledger/stable.js";
import { evaluateProbe, type ProbeDefinition } from "../report/probes.js";
import { parseSimfileSource } from "../schema/parse.js";
import { CohortMembers } from "./cohort-members.js";
import { toCausalFixtureRecord } from "./causal-fixture.js";
import { runSimfileTrace } from "./trace-run.js";
import type { RuntimeTrace } from "./types.js";

// The cohort example: examples/small-town, whose residents are a cohort of forty. Its walkers keep
// bodily spacing and named people walk, so every walking crowd trip is recorded there; `loose` is the
// same town without spacing, where a rule and a probe that react to crowd travel record some crowd
// trips and the others are withheld.
const TICKS = 80;
const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const read = (file: string) => readFile(path.join(root, "examples/small-town", file), "utf8");
const [example, town] = await Promise.all([read("Simfile"), read("town.geojson")]);
const files = { "./town.geojson": town };

const loose = (source: string): string => {
  const world = YAML.parse(source) as Record<string, any>;
  delete world.navigation.foot_spacing;
  delete world.navigation.foot_starts;
  return YAML.stringify(world);
};

const reacting = (source = loose(example)): string => {
  const world = YAML.parse(source) as Record<string, any>;
  world.rules["park-visit"] = { fire: "once", when: { event: "presence.arrived", target: "market" }, do: [{ action: "variable:delta", variable: "bustle", value: 0.01 }] };
  world.probes["market-met"] = { when: { event: "goal.met", target: "market" }, expect: { at_least: 1 } };
  return YAML.stringify(world);
};

const trace = (source: string, tripDetail?: "crowd" | "everyone", seed = "small-town-1"): RuntimeTrace =>
  runSimfileTrace(parseSimfileSource(source, { files }).simfile, { runId: "cohorts", seed, ticks: TICKS, ...(tripDetail && { tripDetail }) });

const lines = (events: RuntimeTrace["events"]) => events.map(stableStringify);
const ofStream = (events: RuntimeTrace["events"], stream: string) => events.filter((event) => event.emitter?.stream_id === stream);

describe("cohorts", () => {
  it("draws each member from its index alone, so growing a cohort keeps its first members (prefix stability)", () => {
    const { simfile } = parseSimfileSource(example, { files });
    const grown = structuredClone(simfile);
    grown.cohorts!.residents!.count = 400;
    const [small, large] = [new CohortMembers(simfile, "seed-a"), new CohortMembers(grown, "seed-a")];
    for (let index = 0; index < 40; index += 1) {
      const id = `residents.${index}`;
      assert.deepEqual(large.setup(id), small.setup(id));
      for (const day of [0, 1, 6]) assert.deepEqual(large.goalOn(large.setup(id)!, 0, day), small.goalOn(small.setup(id)!, 0, day));
    }
    assert.equal(small.setup("residents.40"), undefined);
    assert.notDeepEqual(new CohortMembers(simfile, "seed-b").setup("residents.0"), small.setup("residents.0"));
    // Member draws are spread: different homes, works and paces across the cohort.
    const setups = Array.from({ length: 40 }, (_, index) => small.setup(`residents.${index}`)!);
    assert.equal(new Set(setups.map((setup) => setup.start)).size, 4);
    assert.ok(setups.every((setup) => setup.walkSpeed! >= 1.1 && setup.walkSpeed! <= 1.7 && setup.margin! >= 10 && setup.margin! <= 60));
  });

  it("writes a byte-identical world stream under crowd and everyone, and the same run", () => {
    const source = reacting();
    const [crowd, everyone] = [trace(source, "crowd"), trace(source, "everyone")];
    assert.deepEqual(lines(crowd.events), lines(everyone.events));
    assert.deepEqual(lines(crowd.recorded!.events), lines(ofStream(everyone.events, "world")));
    assert.deepEqual(lines(everyone.recorded!.events), lines(everyone.events));
    assert.ok(ofStream(crowd.events, "cohort:residents").length > 0, "some crowd trips are withheld");
    assert.ok(crowd.recorded!.events.some((event) => event.actor.startsWith("residents.")), "some crowd trips are recorded");
    assert.deepEqual(crowd.recorded!.streams, [{ stream: "world", seq: crowd.recorded!.events.length, withheld: false },
      { stream: "cohort:residents", seq: ofStream(crowd.events, "cohort:residents").length, withheld: true }]);
  });

  it("leaves no seq gap in any stream it writes, and a withheld stream is absent as a whole", () => {
    const crowd = trace(reacting(), "crowd"), everyone = trace(reacting(), "everyone");
    for (const events of [crowd.recorded!.events, everyone.recorded!.events]) {
      parseCanonicalLedgerJsonl(`${lines(events).join("\n")}\n`, { runId: "cohorts" });
      const { gaps } = checkSeqContiguity(events.map((event) => toCausalFixtureRecord(event) as unknown as CausalEvent));
      assert.deepEqual(gaps, []);
    }
    assert.ok(!crowd.recorded!.events.some((event) => event.emitter?.stream_id !== "world"));
    // Nothing recorded cites a withheld event: every cause of a world event is a world event.
    const world = new Set(crowd.recorded!.events.map((event) => event.event_id));
    for (const event of crowd.recorded!.events)
      for (const cause of event.cause_event_ids ?? []) assert.ok(world.has(cause), `${event.event_id} cites ${cause}`);
  });

  it("gives rules and probes the same verdicts under both settings, with their evidence in the world stream", () => {
    const source = reacting();
    const { simfile } = parseSimfileSource(source, { files });
    const verdicts = (run: RuntimeTrace) => Object.entries(simfile.probes).map(([id, probe]) =>
      evaluateProbe(id, { events: run.events, samples: run.samples }, probe as ProbeDefinition));
    const [crowd, everyone] = [trace(source, "crowd"), trace(source, "everyone")];
    assert.deepEqual(verdicts(crowd), verdicts(everyone));
    const met = verdicts(crowd).find((verdict) => verdict.probeId === "market-met")!;
    assert.equal(met.passed, true);
    const world = new Set(crowd.recorded!.events.map((event) => event.event_id));
    for (const id of met.evidence) assert.ok(world.has(id), `probe evidence ${id} is written`);
    assert.ok(crowd.events.some((event) => event.kind === "rule.fired" && event.actor === "park-visit"));
  });

  it("recomputes a withheld member's trips exactly as an everyone run records them", () => {
    const crowd = trace(reacting(), "crowd"), everyone = trace(reacting(), "everyone");
    const withheld = ofStream(crowd.events, "cohort:residents");
    const member = withheld[0]!.actor;
    const mine = (events: RuntimeTrace["events"]) => lines(events.filter((event) => event.actor === member));
    assert.deepEqual(mine(everyone.recorded!.events), mine(crowd.events));
    assert.ok(mine(crowd.recorded!.events).length < mine(crowd.events).length);
  });

  it("refuses parameters its policy does not declare, and member-shaped presence ids", () => {
    const world = YAML.parse(example) as Record<string, any>;
    world.cohorts.residents.params.skip_planner = 0.3;
    assert.throws(() => parseSimfileSource(YAML.stringify(world), { files }), /skip_planner/);
    const named = YAML.parse(example) as Record<string, any>;
    named.presence["residents.3"] = "oak";
    assert.throws(() => parseSimfileSource(YAML.stringify(named), { files }), /member id/);
    const agent = YAML.parse(example) as Record<string, any>;
    agent.cohorts.residents.policy = "agent";
    assert.throws(() => parseSimfileSource(YAML.stringify(agent), { files }), /mechanical policy/);
  });

  it("runs the same whatever order the file lists its records in", () => {
    const world = YAML.parse(example) as Record<string, any>;
    const reversed = (record: Record<string, unknown>) => Object.fromEntries(Object.entries(record).reverse());
    const shuffled = { ...reversed(world), places: reversed(world.places), routes: reversed(world.routes), presence: reversed(world.presence),
      cohorts: { ...reversed({ ...world.cohorts, extras: { ...world.cohorts.residents, count: 5 } }) } };
    world.cohorts.extras = { ...world.cohorts.residents, count: 5 };
    assert.deepEqual(lines(trace(YAML.stringify(shuffled), "everyone").events), lines(trace(YAML.stringify(world), "everyone").events));
  });

  it("uses observer-driven crowd detail by default and full spacing everywhere under foot_detail: full", () => {
    const fullWorld = YAML.parse(example) as Record<string, any>;
    fullWorld.navigation.foot_detail = "full";
    const adaptive = trace(example, "crowd");
    const full = trace(YAML.stringify(fullWorld), "crowd");
    // Under full detail, every walking crowd trip can meet named bodies and is recorded in world.
    assert.deepEqual(ofStream(full.events, "cohort:residents"), []);
    assert.ok(full.recorded!.events.filter((event) => event.kind === "presence.left" && event.actor.startsWith("residents.")).length >= 30);
    // Under default adaptive detail, trips touching observers are recorded in world while distant walks stay in cohort:residents.
    assert.ok(adaptive.recorded!.events.some((event) => event.kind === "presence.left" && event.actor.startsWith("residents.")));
    assert.ok(ofStream(adaptive.events, "cohort:residents").length > 0);
  });

  it("steps in the browser exactly as the CLI records, crowd trips as counts", () => {
    const source = loose(example);
    const native = trace(source);
    const browser = createBrowserWorld(source, { runId: "cohorts", ticks: TICKS, files });
    const events: RuntimeTrace["events"] = [], samples: RuntimeTrace["samples"] = [];
    while (!browser.done) {
      const step = browser.step();
      events.push(...step.events);
      samples.push(step.sample);
    }
    events.push(...browser.finish());
    assert.deepEqual(lines(events), lines(native.recorded!.events));
    assert.deepEqual(samples.map(stableStringify), native.recorded!.samples.map(stableStringify));
    // Members at rest hold no presence: the crowd is counts, all forty of them at the first tick.
    const first = samples[0]!;
    assert.deepEqual(Object.values(first.occupancy).flat().sort(), ["ana", "dee", "hal", "jo"]);
    assert.equal(Object.values(first.crowd!.at).reduce((sum, count) => sum + count, 0) + first.crowd!.travelling, 40);
    const recorded = (agent: string) => !agent.startsWith("residents.")
      || native.recorded!.events.some((event) => event.actor === agent && event.kind === "presence.left");
    assert.ok(samples.every((sample) => sample.transit.every((entry) => recorded(entry.agent))));
    // No withheld member is named anywhere the page is handed: not as a passenger either.
    assert.ok(samples.every((sample) => (sample.bodies ?? []).every((body) => (body.passengers ?? []).every(recorded))));
  });
});
