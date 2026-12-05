import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseSimfileSource } from "../schema/parse.js";
import { runSimfileTrace } from "./trace.js";

const parse = (source: string) => parseSimfileSource(source, { path: "Simfile.yaml" }).simfile;
const run = (source: string, ticks: number, seed = "draw-seed") =>
  runSimfileTrace(parse(source), { runId: "run-draws", seed, ticks }).samples.map((sample) => sample.variables);
const share = (values: readonly number[], state: number) => values.filter((value) => value === state).length / values.length;

// Two genres use the chain: a market that switches between calm and panic, and a sky that is
// fair, overcast or wet with a seasonal pull toward wet.
const MARKET = `
simfile_version: "0.1"
name: market-regimes
clock: { seed: market, tick: 1s, sim_per_tick: 1h }
variables:
  mood: { scope: global, initial: 0, range: 0..1 }
generators:
  mood_chain:
    kind: markov
    variable: mood
    transitions:
      - [0, 0.02]
      - [0.08, 0]
`;
const SKY = `
simfile_version: "0.1"
name: seasonal-sky
clock: { seed: sky, tick: 1s, sim_per_tick: 6h }
variables:
  regime: { scope: global, initial: 0, range: 0..2 }
  amount: { scope: global, initial: 0, range: 0..1000 }
  anomaly: { scope: global, initial: 0, range: -50..50 }
generators:
  a_regime:
    kind: markov
    variable: regime
    transitions:
      - [0, 0.2, "0.1 + 0.1 * cos(2 * pi * t / 360d)"]
      - [0.2, 0, 0.2]
      - [0.3, 0.2, 0]
  b_amount_reset: { kind: deterministic, variable: amount, set_eq: "0" }
  c_amount: { kind: stochastic, variable: amount, when: { variable: regime, above: 1.5 }, exponential: "4 + 2 * cos(2 * pi * t / 360d)" }
  d_anomaly_relax: { kind: deterministic, variable: anomaly, delta_eq: "-0.5 * anomaly" }
  e_anomaly: { kind: stochastic, variable: anomaly, normal: [0, "1.5"] }
`;

describe("markov and parameterised stochastic generators", () => {
  it("settles a constant chain at its stationary shares", () => {
    const moods = run(MARKET, 40000).map((variables) => variables.mood ?? -1);
    assert.deepEqual([...new Set(moods)].sort(), [0, 1]);
    assert.ok(Math.abs(share(moods, 1) - 0.02 / 0.1) < 0.02, `panic share ${share(moods, 1)}`);
  });

  it("reads expression entries each tick, so a chain and its draws can follow the calendar", () => {
    const samples = run(SKY, 1440 * 4);
    const winter = samples.filter((_, tick) => (tick % 1440) < 240 || (tick % 1440) >= 1200);
    const summer = samples.filter((_, tick) => (tick % 1440) >= 480 && (tick % 1440) < 960);
    const wet = (part: typeof samples) => share(part.map((variables) => variables.regime ?? -1), 2);
    assert.ok(wet(winter) > wet(summer) + 0.03, `wet share winter ${wet(winter)} summer ${wet(summer)}`);
    const amounts = (part: typeof samples) => part.filter((variables) => variables.regime === 2).map((variables) => variables.amount ?? 0);
    const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
    assert.ok(mean(amounts(winter)) > 5 && mean(amounts(summer)) < 3, "the exponential mean follows its expression");
    assert.ok(samples.every((variables) => variables.regime === 2 || variables.amount === 0), "the draw only fires while gated");
    const anomalies = samples.map((variables) => variables.anomaly ?? 0);
    const deviation = Math.sqrt(mean(anomalies.map((value) => value ** 2)));
    assert.ok(Math.abs(deviation - 1.5 / Math.sqrt(1 - 0.25)) < 0.12, `anomaly deviation ${deviation}`);
  });

  it("replays identically from the same seed and differs under another", () => {
    assert.deepEqual(run(SKY, 500), run(SKY, 500));
    assert.notDeepEqual(run(SKY, 500), run(SKY, 500, "other-seed"));
  });

  it("refuses malformed chains and draws", () => {
    const world = (generator: string) => `
simfile_version: "0.1"
name: refused
clock: { seed: refused, tick: 1s }
variables:
  state: { scope: global, initial: 0, range: 0..1 }
generators:
  chain: ${generator}
`;
    for (const [generator, message] of [
      ["{ kind: markov, variable: state, transitions: [[0, 0.1], [0.1]] }", /square matrix/u],
      ["{ kind: markov, variable: state, transitions: [[0.5, 0.1], [0.1, 0]] }", /diagonal/u],
      ["{ kind: markov, variable: state, transitions: [[0, 0.1, 0], [0.1, 0, 0], [0, 0.1, 0]] }", /must fit variable range/u],
      ["{ kind: markov, variable: state, transitions: [[0, missing], [0.1, 0]] }", /unknown variable missing/u],
      ["{ kind: stochastic, variable: state, uniform: [0, 1], normal: [0, 1] }", /exactly one of uniform, normal, or exponential/u],
      ["{ kind: stochastic, variable: state }", /exactly one of uniform, normal, or exponential/u],
      ["{ kind: stochastic, variable: state, exponential: \"elsewhere * 2\" }", /unknown variable elsewhere/u]
    ] as const) {
      assert.throws(() => parse(world(generator)), message, generator);
    }
  });
});
