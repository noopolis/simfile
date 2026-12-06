import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { formatFidelitySchedule, parseFidelityOverrideSpec } from "./fidelity.js";
import { parseSimfileSource } from "./parse.js";

describe("fidelity schema", () => {
  it("parses Simfile 0.2 fidelity spans and encounter settings with defaults", () => {
    const source = `
simfile_version: "0.2"
name: fidelity-check
clock:
  seed: f-1
  tick: 1s
  sim_per_tick: 5s
fidelity:
  default: full
  spans:
    - { from: "06:00", to: "18:00", level: coarse }
    - { from: 100, to: 200, level: full }
  encounters:
    window: 1m
    place_rate: 0.12
    link_rate: 0.04
    cooldown: 15m
    kinds: [met, talked, delayed]
rules:
  on_encounter:
    when: { event: encounter.talked }
    do: [{ action: variable:delta, variable: chats, value: 1 }]
variables:
  chats: { scope: global, initial: 0, range: 0..100 }
`;
    const { simfile } = parseSimfileSource(source);
    assert.equal(simfile.fidelity?.default, "full");
    assert.equal(simfile.fidelity?.spans.length, 2);
    assert.deepEqual(simfile.fidelity?.encounters, {
      window: "1m",
      place_rate: 0.12,
      link_rate: 0.04,
      cooldown: "15m",
      kinds: ["met", "talked", "delayed"]
    });
  });

  it("refuses fidelity key in Simfile 0.1", () => {
    const source = `
simfile_version: "0.1"
name: legacy
clock: { seed: s-1, tick: 1s }
fidelity: { default: coarse }
`;
    assert.throws(() => parseSimfileSource(source), /fidelity is a 0\.2 key/u);
  });

  it("rejects inverted spans, duplicate encounter kinds, and invalid rates", () => {
    const inverted = `
simfile_version: "0.2"
name: bad-span
clock: { seed: s-1, tick: 1s }
fidelity:
  spans: [{ from: "18:00", to: "06:00", level: coarse }]
`;
    assert.throws(() => parseSimfileSource(inverted), /must be after from/u);

    const dupKinds = `
simfile_version: "0.2"
name: bad-kinds
clock: { seed: s-1, tick: 1s }
fidelity:
  encounters: { kinds: [met, met] }
`;
    assert.throws(() => parseSimfileSource(dupKinds), /must not contain duplicates/u);

    const badRate = `
simfile_version: "0.2"
name: bad-rate
clock: { seed: s-1, tick: 1s }
fidelity:
  encounters: { place_rate: 1.5 }
`;
    assert.throws(() => parseSimfileSource(badRate));
  });

  it("parses and formats CLI --fidelity override strings", () => {
    const parsed = parseFidelityOverrideSpec("720..1440=full,0..720=coarse");
    assert.deepEqual(parsed, [
      { from_tick: 0, to_tick: 720, level: "coarse" },
      { from_tick: 720, to_tick: 1440, level: "full" }
    ]);
    assert.equal(formatFidelitySchedule(parsed), "0..720=coarse,720..1440=full");
    assert.throws(() => parseFidelityOverrideSpec("0..100=coarse,50..200=full"), /Overlapping/u);
    assert.throws(() => parseFidelityOverrideSpec("100..100=coarse"), /start tick must be less than end tick/u);
    assert.throws(() => parseFidelityOverrideSpec("0..100=unknown"), /Invalid --fidelity span/u);
  });
});
