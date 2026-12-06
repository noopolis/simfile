import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { parseSimfileSource } from "../schema/parse.js";
import { createSimfileTraceSession } from "./trace-session.js";
import { runSimfileTrace } from "./trace-run.js";
import type { AgendaObservation } from "./goal-types.js";
import type { RuntimeTraceEvent } from "./types.js";

// A world with no planner installed: everyone leaves by its own rule of thumb.
const RULE_OF_THUMB = readFileSync(new URL("../../fixtures/maps/rule-of-thumb/Simfile", import.meta.url), "utf8");
const run = (seed = "rule-of-thumb-1", source = RULE_OF_THUMB) =>
  runSimfileTrace(parseSimfileSource(source).simfile, { runId: "thumb", seed, ticks: 2 * 1440 }).events;
const morning = (events: readonly RuntimeTraceEvent[], kind: string, actor: string) => events
  .filter((event) => event.kind === kind && event.actor === actor && (event.payload as { tick: number }).tick % 1440 < 720)
  .map((event) => event.payload as { tick: number; arrived?: number; by?: number });

describe("leaving by rule of thumb, with no planner", () => {
  it("is early when the rule overestimates and late when it underestimates, until experience corrects it", () => {
    const events = run();
    assert.equal(events.some((event) => event.kind.startsWith("instrument.")), false, "no planner is installed");
    const [gaius] = morning(events, "goal.met", "gaius");
    assert.equal(gaius!.by! - gaius!.arrived!, 600, "an hour for a fifty-minute walk: ten minutes early");
    assert.deepEqual(morning(events, "goal.late", "livia").map((outcome) => outcome.arrived! - outcome.by!), [600], "forty minutes: ten late");
    const [day0, day1] = morning(events, "presence.left", "livia").map((left) => left.tick % 1440);
    assert.deepEqual([day0, day1], [500, 495], "her habit moves halfway toward the fifty minutes it took");
    assert.equal(morning(events, "goal.met", "livia").length, 1, "and the next day she is within her five minutes");
  });

  it("draws each actor's own error on its rule of thumb once, from the seed", () => {
    const leaves = (seed: string) => morning(run(seed), "presence.left", "marcus").map((left) => left.tick % 1440);
    assert.deepEqual(leaves("rule-of-thumb-1"), leaves("rule-of-thumb-1"));
    const first = leaves("rule-of-thumb-1")[0]!;
    assert.ok(first >= 510 - 20 && first <= 510 + 20, `fifty minutes, give or take twenty: left at ${first}`);
    assert.ok(new Set(["a", "b", "c", "d"].map((seed) => leaves(seed)[0])).size > 1, "other seeds, other misjudgments");
  });

  it("shows the rule of thumb in the agenda, and an uninstalled planner cannot be read", () => {
    const source = `${RULE_OF_THUMB}  ana:\n    policy: agent\n    grants: { senses: [sense:agenda] }\n    goals: [{ at: forum, by: "09:00", takes: 1h }]\n`
      .replace("presence: { gaius: domus,", "presence: { ana: domus, gaius: domus,");
    const world = createSimfileTraceSession(parseSimfileSource(source).simfile, { runId: "thumb", seed: "rule-of-thumb-1", ticks: 2 });
    world.step();
    const agenda = world.observe("ana", "sense:agenda");
    assert.ok(agenda.ok);
    assert.deepEqual((agenda.observation as AgendaObservation).goals[0]!.takes, { about: 3600, error: 0 });
    assert.deepEqual(world.observe("ana", "sense:instrument/planner"), { ok: false, code: "unknown_sense" });
    assert.throws(() => parseSimfileSource(source.replace("senses: [sense:agenda] }", "senses: [sense:agenda, sense:instrument/planner] }")),
      /no instrument planner is declared/u);
    assert.throws(() => parseSimfileSource(source.replace("takes: 1h }]", "takes: 0s }]")), /a trip takes more than 0s/u);
    assert.throws(() => parseSimfileSource(source.replace("takes: 1h }]", "takes: { about: 1h, spread: 5m } }]")), /spread/u);
  });
});
