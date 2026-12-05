import { drawExponential, drawNormal, drawUniform, drawUnit, type DrawStream } from "../kernel/stochastic.js";
import type { SimfileGenerator } from "../schema/model.js";
import { compileExpression, type CompiledExpression } from "./expression.js";

// A distribution parameter or transition entry, read when the draw happens.
export type DrawParameter = number | CompiledExpression;
export type GeneratorDraw =
  | { kind: "uniform"; min: number; max: number }
  | { kind: "normal"; mean: DrawParameter; deviation: DrawParameter }
  | { kind: "exponential"; mean: DrawParameter }
  | { kind: "markov"; transitions: DrawParameter[][] };

interface DrawScope {
  variables: Readonly<Record<string, number>>;
  tick: number;
  t: number;
}

const parameter = (value: number | string): DrawParameter =>
  typeof value === "number" ? value : compileExpression(value);

const read = (value: DrawParameter, scope: DrawScope): number => {
  const result = typeof value === "number" ? value : value.evaluate(scope);
  return Number.isFinite(result) ? result : 0;
};

export const compileGeneratorDraw = (generator: Exclude<SimfileGenerator, { kind: "deterministic" }>): GeneratorDraw => {
  if (generator.kind === "markov") {
    return { kind: "markov", transitions: generator.transitions.map((row) => row.map(parameter)) };
  }
  if (generator.normal) {
    return { kind: "normal", mean: parameter(generator.normal[0]), deviation: parameter(generator.normal[1]) };
  }
  if (generator.exponential !== undefined) {
    return { kind: "exponential", mean: parameter(generator.exponential) };
  }
  const [min = 0, max = 0] = generator.uniform ?? [];
  return { kind: "uniform", min, max };
};

// The next state of a chain: one unit draw walks the current row's move probabilities in state order. Entries clamp
// to [0, 1]; a row whose moves sum past 1 always moves, in proportion.
const nextState = (transitions: readonly DrawParameter[][], current: number, unit: number, scope: DrawScope): number => {
  const from = Math.min(transitions.length - 1, Math.max(0, Math.round(current)));
  const row = transitions[from] ?? [];
  const chances = row.map((entry, to) => to === from ? 0 : Math.min(1, Math.max(0, read(entry, scope))));
  const total = chances.reduce((sum, chance) => sum + chance, 0);
  let threshold = unit * Math.max(1, total);
  for (const [to, chance] of chances.entries()) {
    if (threshold < chance) {
      return to;
    }
    threshold -= chance;
  }
  return from;
};

/** Applies one draw generator: distributions add their draw to the target, a chain sets the next state. */
export const applyGeneratorDraw = (
  draw: GeneratorDraw,
  target: string,
  variables: Record<string, number>,
  stream: DrawStream,
  t: number
): void => {
  const scope: DrawScope = { variables, tick: stream.tick, t };
  const current = variables[target] ?? 0;
  if (draw.kind === "markov") {
    variables[target] = nextState(draw.transitions, current, drawUnit(stream), scope);
    return;
  }
  const value = draw.kind === "uniform" ? drawUniform({ ...stream, min: draw.min, max: draw.max })
    : draw.kind === "normal" ? drawNormal(stream, read(draw.mean, scope), read(draw.deviation, scope))
      : drawExponential(stream, read(draw.mean, scope));
  variables[target] = current + value;
};
