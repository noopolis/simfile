import { isMap, isScalar, type Document, type Pair, type YAMLMap } from "yaml";

import type { HolderAdditions, Version01Plan } from "./version.js";

/**
 * Writes a 0.1 to 0.2 plan into the source text itself, so only the keys that change are
 * rewritten: every other line, comment and layout choice stays exactly as the author wrote it.
 */

interface Edit { at: number; end: number; text: string; order: number }
type Range = [number, number, number];

const rangeOf = (node: unknown): Range => (node as { range: Range }).range;

const scalarText = (value: string): string => /^[a-z][a-z0-9:/_.-]*$/u.test(value) ? value : JSON.stringify(value);
const valueText = (value: string | string[]): string => Array.isArray(value) ? `[${value.map(scalarText).join(", ")}]` : scalarText(value);
const pairsText = (add: HolderAdditions): string[] =>
  (["access", "policy", "entity", "senses", "affordances"] as const).flatMap((key) => add[key] === undefined ? [] : [`${key}: ${valueText(add[key]!)}`]);

const lineStart = (source: string, at: number): number => source.lastIndexOf("\n", at - 1) + 1;
const lineEnd = (source: string, at: number): number => {
  const end = source.indexOf("\n", at);
  return end < 0 ? source.length : end;
};
/** The end of a node's own text, before any newlines a block node carries. */
const contentEnd = (source: string, end: number): number => {
  let at = end;
  while (at > 0 && /\s/u.test(source[at - 1]!)) at -= 1;
  return at;
};
/** Where a top-level key's block starts: the comment lines directly above it belong to it. */
const blockStart = (source: string, at: number): number => {
  let start = lineStart(source, at);
  while (start > 0) {
    const previous = lineStart(source, start - 1);
    if (!source.slice(previous, start).trimStart().startsWith("#")) break;
    start = previous;
  }
  return start;
};
const column = (source: string, at: number): number => at - lineStart(source, at);

const keyAt = (pair: Pair): number => rangeOf(pair.key)[0];
const valueEnd = (source: string, pair: Pair): number => contentEnd(source, rangeOf(pair.value ?? pair.key)[1]);

/** Removes one pair from a map, with its separator. */
const removePair = (source: string, map: YAMLMap, pair: Pair, order: number): Edit => {
  const index = map.items.indexOf(pair);
  if (!map.flow) return { at: lineStart(source, keyAt(pair)), end: lineEnd(source, valueEnd(source, pair)) + 1, text: "", order };
  if (index > 0) return { at: valueEnd(source, map.items[index - 1]!), end: valueEnd(source, pair), text: "", order };
  const next = map.items[1];
  return { at: keyAt(pair), end: next ? keyAt(next) : valueEnd(source, pair), text: "", order };
};

/** Puts pairs where `pair` stands, or removes it when there are none. */
const replacePair = (source: string, map: YAMLMap, pair: Pair, pairs: string[], order: number): Edit => {
  if (pairs.length === 0) return removePair(source, map, pair, order);
  const separator = map.flow ? ", " : `\n${" ".repeat(column(source, keyAt(pair)))}`;
  return { at: keyAt(pair), end: valueEnd(source, pair), text: pairs.join(separator), order };
};

/** Adds pairs after a map's last pair. */
const appendPairs = (source: string, map: YAMLMap, pairs: string[], order: number): Edit => {
  const last = map.items.at(-1);
  if (map.flow) {
    if (!last) {
      const close = source.lastIndexOf("}", rangeOf(map)[1]);
      return { at: close, end: close, text: ` ${pairs.join(", ")} `, order };
    }
    const at = valueEnd(source, last);
    return { at, end: at, text: `, ${pairs.join(", ")}`, order };
  }
  if (!last) throw new Error("cannot add to an empty block map");
  const indent = " ".repeat(column(source, keyAt(last)));
  const at = lineEnd(source, valueEnd(source, last));
  return { at, end: at, text: pairs.map((pair) => `\n${indent}${pair}`).join(""), order };
};

const topPair = (root: YAMLMap, key: string): Pair | undefined =>
  root.items.find((pair) => isScalar(pair.key) && pair.key.value === key);

export const renderVersion01Plan = (source: string, doc: Document, plan: Version01Plan, version: string): string => {
  const root = doc.contents;
  if (!isMap(root) || root.flow) throw new Error("simfile migrate reads a Simfile whose top level is a block map");
  const edits: Edit[] = [];
  const edit = (change: Omit<Edit, "order">) => edits.push({ ...change, order: edits.length });
  const versionNode = topPair(root, "simfile_version")!.value;
  const [start, end] = rangeOf(versionNode);
  edit({ at: start, end, text: source.slice(start, end).replace(/0\.1/u, version) });
  if (plan.sets.length > 0) {
    const first = ["actors", "cohorts"].map((key) => topPair(root, key)).filter((pair) => pair !== undefined)
      .map(keyAt).sort((a, b) => a - b)[0]!;
    const sets = plan.sets.map(([name, set]) => `  ${name}: { ${pairsText(set).join(", ")} }\n`).join("");
    edit({ at: blockStart(source, first), end: blockStart(source, first), text: `access:\n${sets}\n` });
  }
  const created: string[] = [];
  for (const holder of plan.holders) {
    const pairs = pairsText(holder.add);
    if (holder.node && holder.grants) edit(replacePair(source, holder.node, holder.grants, pairs, edits.length));
    else if (holder.node) edit(appendPairs(source, holder.node, pairs, edits.length));
    else created.push(`${holder.id}: { ${pairs.join(", ")} }`);
  }
  if (plan.world) edit(removePair(source, plan.world.map, plan.world.grants, edits.length));
  if (created.length > 0) {
    const actors = topPair(root, "actors");
    if (actors && isMap(actors.value)) edit(appendPairs(source, actors.value, created, edits.length));
    else {
      const at = blockStart(source, keyAt(topPair(root, "world")!));
      edit({ at, end: at, text: `actors:\n${created.map((line) => `  ${line}\n`).join("")}\n` });
    }
  }
  return edits.sort((a, b) => b.at - a.at || b.order - a.order)
    .reduce((text, change) => text.slice(0, change.at) + change.text + text.slice(change.end), source);
};
